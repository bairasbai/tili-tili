import base64
import json
import os
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


UI = 'http://127.0.0.1:3000'
FIXTURE = json.loads(Path(os.environ['E2E_FIXTURE_FILE']).read_text(encoding='utf-8'))['wp01Pdf']
PDF = base64.b64decode(FIXTURE['bytes'])
LABELS = {
    'ru': ('Редакции и согласование', 'Прикрепить PDF до 10 МиБ', 'Нужен PDF размером до 10 МиБ', 'Скачать PDF'),
    'en': ('Versions and approval', 'Attach a PDF up to 10 MiB', 'Choose a PDF up to 10 MiB', 'Download PDF'),
}


def tab_to(page, target):
    expect(target).to_be_visible()
    for _ in range(60):
        if target.evaluate('el => el === document.activeElement'):
            break
        page.keyboard.press('Tab')
    expect(target).to_be_focused()


def choose(page, field, filename, mime, content):
    tab_to(page, field)
    # While the contract is refreshing, the focused input blocks its native file picker.
    expect(field).to_be_enabled()
    assert field.evaluate("el => el.parentElement.matches(':focus-within')")
    with page.expect_file_chooser() as chooser:
        page.keyboard.press('Enter')
    chooser.value.set_files({'name': filename, 'mimeType': mime, 'buffer': content})


def verify(browser, lang, errors):
    fixture = FIXTURE[lang]
    region_name, file_name, error, download_name = LABELS[lang]
    deal, document = fixture['dealId'], fixture['documentId']
    attachments = f'/api/deals/{deal}/documents/{document}/attachments'
    context = browser.new_context(viewport={'width': 390, 'height': 844}, accept_downloads=True)
    context.add_init_script(f"""localStorage.setItem('tt_auth', JSON.stringify({json.dumps(fixture['owner'])}));
      localStorage.setItem('tt_onboarded', '1');
      localStorage.setItem('tt_wedding_id', JSON.stringify({json.dumps(fixture['weddingId'])}));
      localStorage.setItem('tt_lang', {json.dumps(lang)});""")
    try:
        page = context.new_page()
        page.on('pageerror', lambda fault: errors.append(type(fault).__name__))
        # Keep Chromium interception enabled from before navigation. Subscribing
        # only at Enter can race the browser's acknowledgement of interception.
        file_pickers = []
        page.on('filechooser', lambda chooser: file_pickers.append(chooser))
        page.bring_to_front()
        page.goto(UI + '/wedding/documents?document=' + document)
        region = page.get_by_role('region', name=region_name)
        field = region.get_by_label(file_name, exact=True)
        grants = []
        page.on('request', lambda request: grants.append(request)
                if request.method == 'POST' and urlparse(request.url).path == attachments else None)
        choose(page, field, 'wrong.txt', 'text/plain', b'synthetic non-PDF')
        expect(region.get_by_role('alert')).to_have_text(error)
        expect(region).to_be_focused()
        assert not grants
        for width in (320, 390, 480):
            page.set_viewport_size({'width': width, 'height': 844})
            assert field.evaluate('el => el.parentElement.getBoundingClientRect().right <= innerWidth')
        with page.expect_response(lambda res: res.request.method == 'POST' and urlparse(res.url).path == attachments) as issued:
            with page.expect_response(lambda res: res.request.method == 'POST' and urlparse(res.url).path.startswith(attachments + '/')
                                      and urlparse(res.url).path.endswith('/complete')) as checked:
                choose(page, field, 'source.pdf', 'application/pdf', PDF)
        assert issued.value.status == 201 and checked.value.status == 200
        assert len(file_pickers) == 2
        assert checked.value.json()['state'] == 'ready'
        assert len(grants) == 1
        download = region.get_by_role('button', name=download_name, exact=True)
        expect(download).to_be_visible()
        expect(region.get_by_role('alert')).to_have_count(0)
        expect(region).to_be_focused()
        content_path = attachments + '/' + issued.value.json()['uploadId'] + '/content'
        tab_to(page, download)
        assert download.evaluate("el => el.matches(':focus-visible') && parseFloat(getComputedStyle(el).outlineWidth) >= 2")
        with page.expect_download() as saved, page.expect_response(lambda res: urlparse(res.url).path == content_path) as read:
            page.keyboard.press('Enter')
        assert read.value.status == 200 and read.value.headers.get('cache-control') == 'private, no-store'
        assert saved.value.suggested_filename == 'contract.pdf'
        assert sha256(Path(saved.value.path()).read_bytes()).digest() == sha256(PDF).digest()
        expect(download).to_be_focused()
    finally:
        context.close()


def main():
    errors, passed = [], []
    with sync_playwright() as playwright:
        channel = os.environ.get('E2E_CHROMIUM_CHANNEL')
        browser = playwright.chromium.launch(headless=True, **({'channel': channel} if channel else {}))
        try:
            for lang in LABELS:
                verify(browser, lang, errors)
                passed.append('private-pdf-keyboard-' + lang)
            assert not errors, errors
        finally:
            browser.close()
    result = Path(os.environ['E2E_RESULT_DIR']) / 'wp01-private-pdf-result.json'
    result.parent.mkdir(parents=True, exist_ok=True)
    result.write_text(json.dumps({'passed': passed, 'page_errors': errors}), encoding='utf-8')
    print('WP01 passed: ' + ', '.join(passed))



def day_x_role_pdf_contains(data, marker, phone):
    """Read the actual rendered field, including one immediate wrapped line."""
    import re
    import subprocess
    import unicodedata
    from xml.etree import ElementTree

    pattern = re.compile(r'\+\s*1\s*202\s*[-\u2010-\u2014\u2212]\s*555\s*[-\u2010-\u2014\u2212]\s*' + phone[-4:])
    xml = subprocess.run(['pdftotext', '-enc', 'UTF-8', '-bbox-layout', '-', '-'], input=data,
                         capture_output=True, check=True).stdout
    for page in ElementTree.fromstring(xml).findall('.//{*}page'):
        width, height = float(page.get('width')), float(page.get('height'))
        def inside(line):
            return (0 <= float(line.get('xMin')) < float(line.get('xMax')) <= width
                    and 0 <= float(line.get('yMin')) < float(line.get('yMax')) <= height)
        for block in page.findall('.//{*}block'):
            lines = block.findall('./{*}line')
            for index, line in enumerate(lines):
                words = [unicodedata.normalize('NFKC', w.text) for w in line.findall('./{*}word') if w.text]
                if marker not in words or not inside(line):
                    continue
                fragment = ' '.join(words[words.index(marker)+1:])
                if fragment.startswith('| '):
                    fragment = fragment[1:].lstrip()
                if pattern.fullmatch(fragment):
                    return True
                if fragment.startswith('+') and index + 1 < len(lines):
                    adjacent = lines[index+1]
                    if inside(adjacent) and 0 < float(adjacent.get('yMin')) - float(line.get('yMin')) <= 25:
                        second = ' '.join(unicodedata.normalize('NFKC', w.text)
                                          for w in adjacent.findall('./{*}word') if w.text)
                        if pattern.fullmatch(fragment + ' ' + second):
                            return True
    return False


def neon_day_x_pdf_roles():
    import subprocess
    import time

    expected = 'da6d2626cf3764f04c7fa7dc8713cf6263334001'
    assert 'parent ' + expected in subprocess.check_output(['git', 'cat-file', '-p', 'HEAD'], text=True).splitlines()
    blobs = {"Тили-тили/app/src/pages/Smart.tsx":"6fd17fda4e3ab80328f7a5e3f9adcecebbcc992b","Тили-тили/app/src/components/DayXMasterPdfCard.tsx":"00f881a8bf37cfe8cf51cbb3b6c7c7a42a1b5df1","Тили-тили/app/src/components/OwnedPdfButton.tsx":"268245371a1e6288c7557043c672ac9cd042b7ef","Тили-тили/app/src/lib/localPdf.ts":"b4ca429e892e6e0ddada6a769409cad5c3c12735","Тили-тили/app/src/components/ToolTabs.tsx":"cc5d005f8fcd3159f91251963039543568c586b4","Тили-тили/app/src/lib/dayXBrief.ts":"bb6b5f89bedea89d453f839fcd502b7d4695e0b2"}
    for path, blob in blobs.items():
        assert subprocess.check_output(['git', 'rev-parse', f'HEAD:{path}'], text=True).strip() == blob, 'QA product blob changed'
    fixtures = json.loads(Path(os.environ['E2E_FIXTURE_FILE']).read_text(encoding='utf-8'))['dayXPdfRoles']
    languages = {
        'ru': ('Папка Дня X', 'Скачать PDF Дня X', 'Контакты команды и подрядчиков'),
        'en': ('Wedding day brief', 'Download wedding day PDF', 'Team and vendor contacts'),
    }
    venue_phone, team_phone = '+1 202-555-0101', '+1 202-555-0199'
    completed = []

    def headers(tokens):
        return {'Authorization': 'Bearer ' + tokens['accessToken']}

    def actor_id(tokens):
        claim = tokens['accessToken'].split('.')[1]
        decoded = json.loads(base64.urlsafe_b64decode(claim + '=' * (-len(claim) % 4)))
        assert decoded['sid'], 'fixture has no session claim'
        return decoded['sub']

    def preload(context, accounts, wedding_id, lang):
        context.add_init_script(f"""localStorage.setItem('tt_auth',JSON.stringify({json.dumps(accounts)}));
            localStorage.setItem('tt_wedding_id',JSON.stringify({json.dumps(wedding_id)}));
            localStorage.setItem('tt_onboarded','1'); localStorage.setItem('tt_lang',{json.dumps(lang)});""")

    with sync_playwright() as playwright:
        channel = os.environ.get('E2E_CHROMIUM_CHANNEL')
        with playwright.chromium.launch(headless=True, **({'channel': channel} if channel else {})) as browser:
            for lang, (tab_name, download_name, contact_name) in languages.items():
                fx = fixtures[lang]
                wid = fx['weddingId']
                path = f'/api/weddings/{wid}'
                request_paths = {path: 'wedding', path+'/timeline': 'timeline', path+'/events': 'events', path+'/slots': 'slots'}
                owner_headers = headers(fx['owner'])
                for role in ('helper', 'coordinator'):
                    with browser.new_context(viewport={'width':390,'height':844},accept_downloads=True,service_workers='block') as ctx:
                        tokens = fx[role]
                        own_headers = headers(tokens)
                        live = ctx.request.get(UI + path, headers=own_headers)
                        assert live.status == 200, (lang, role, 'membership preflight', live.status)
                        assert any(m['role'] == role and m['user']['id'] == actor_id(tokens) for m in live.json()['members'])
                        timeline = ctx.request.get(UI + path + '/timeline', headers=own_headers)
                        slots = ctx.request.get(UI + path + '/slots', headers=own_headers)
                        assert timeline.status == slots.status == 200
                        assert any(r.get('name') == 'RoleMatrixCeremony' and r.get('location') == 'Venue ' + venue_phone
                                   for r in timeline.json()), 'wrong or altered programme fixture'
                        assert any((s.get('deal') or {}).get('externalPhone') == team_phone for s in slots.json()), 'team contact missing from genuine role response'
                        preload(ctx, tokens, wid, lang)
                        page = ctx.new_page()
                        downloads, errors, held, order, sections = [], [], [], [], []
                        phase = 'open'
                        page.on('pageerror', lambda error: errors.append(type(error).__name__))
                        page.on('download', lambda offered: downloads.append(offered.suggested_filename))
                        sequence = ['wedding', 'selected', 'wedding', 'wedding', 'selected', 'wedding']

                        def route_export(route):
                            name = request_paths.get(urlparse(route.request.url).path)
                            if phase in ('default','opt-in','revoke') and route.request.method == 'GET' and name:
                                if name == 'wedding':
                                    order.append(name)
                                else:
                                    if not order or order[-1] != 'selected':
                                        order.append('selected')
                                    sections.append(name)
                                if phase == 'revoke' and order == sequence and name == 'wedding':
                                    held.append(route)
                                    return
                            return route.continue_()

                        def begin(next_phase):
                            nonlocal phase
                            order.clear()
                            sections.clear()
                            phase = next_phase

                        def expected_reads(include_contacts):
                            assert order == sequence, (lang, role, phase, order)
                            assert sorted(sections) == sorted(['timeline','events'] * 2 + ['slots'] * (2 if include_contacts else 0)), \
                                (lang, role, phase, sections)

                        ctx.route('**/api/**', route_export)
                        page.goto(UI + '/dayx')
                        tab = page.get_by_role('tab',name=tab_name,exact=True)
                        tab.click(timeout=12000)
                        button = page.get_by_role('button',name=download_name,exact=True)
                        contacts = page.get_by_role('checkbox',name=contact_name,exact=True)
                        expect(button).to_be_enabled()
                        expect(contacts).not_to_be_checked()
                        expect(page.get_by_text('Venue '+venue_phone,exact=True)).to_be_visible()

                        def download(with_contacts):
                            begin('opt-in' if with_contacts else 'default')
                            with page.expect_download(timeout=20000) as opened:
                                button.click()
                            export = opened.value
                            expected_reads(with_contacts)
                            assert export.suggested_filename == 'tili-day-x.pdf' and export.failure() is None
                            data = Path(export.path()).read_bytes()
                            assert data.startswith(b'%PDF-')
                            assert day_x_role_pdf_contains(data,'Venue',venue_phone), 'fixture venue phone missing in role PDF'
                            assert day_x_role_pdf_contains(data,'TeamContactFixture',team_phone) == with_contacts, \
                                'role PDF did not respect the contact selection'
                            text = subprocess.run(['pdftotext','-enc','UTF-8','-raw','-','-'], input=data,
                                                  capture_output=True, check=True).stdout.decode()
                            assert tab_name in text and 'RoleMatrixCeremony' in text
                            assert with_contacts == ('TeamContactFixture' in text), 'wrong team section text in role PDF'
                            assert with_contacts or team_phone not in text, 'team number leaked outside the contact section'

                        download(False)
                        contacts.check()
                        download(True)
                        contacts.uncheck()
                        downloads.clear()
                        begin('revoke')
                        button.click()
                        deadline = time.monotonic() + 12
                        while not held and time.monotonic() < deadline:
                            page.wait_for_timeout(50)
                        assert len(held) == 1, (lang, role, 'final authority request was not held', order, sections)
                        expected_reads(False)
                        # The app owns the waiting final GET. Owner uses the real HTTP
                        # command on a disposable membership; no mocking of deny response.
                        revoked = ctx.request.delete(UI + path + '/members/' + actor_id(tokens), headers=owner_headers)
                        assert revoked.status == 204, (lang, role, 'real revoke', revoked.status)
                        denied = ctx.request.get(UI + path, headers=own_headers)
                        assert denied.status == 404, (lang, role, 'independent real post-revoke GET', denied.status)
                        phase = 'after-revoke'
                        with page.expect_response(lambda res: urlparse(res.url).path == path and
                                                  res.status == 404 and res.request.method == 'GET') as final:
                            held[0].continue_()
                        final.value.finished()
                        page.wait_for_timeout(1200)
                        assert not downloads, (lang, role, 'revoked export still downloaded')
                        assert not errors, errors
                        completed.append({'lang':lang,'role':role,'positive_pdf':2,'real_revoke_status':204,'final_authorization_status':404})
                        print('NEON_DAY_X_ROLE ' + json.dumps(completed[-1]), flush=True)

                with browser.new_context(viewport={'width':390,'height':844},accept_downloads=True,service_workers='block') as ctx:
                    outsider = fx['offlineOwner']
                    outside_headers = headers(outsider)
                    for suffix in ('','/timeline','/events','/slots'):
                        assert ctx.request.get(UI + path + suffix, headers=outside_headers).status == 404, \
                            (lang, 'wrong wedding read unexpectedly allowed', suffix)
                    supported = ctx.request.get(UI + '/api/weddings',headers=outside_headers)
                    assert supported.status == 200 and supported.json() == [], 'expected genuine authenticated test outsider'
                    preload(ctx, outsider, wid, lang)
                    page = ctx.new_page()
                    with page.expect_response(lambda res: urlparse(res.url).path == '/api/weddings' and res.status == 200):
                        page.goto(UI + '/dayx')
                    expect(page.locator('[data-testid="route-loading"]')).to_have_count(0)
                    expect(page.get_by_role('tab',name=tab_name,exact=True)).to_have_count(0)
                    expect(page.get_by_role('button',name=download_name,exact=True)).to_have_count(0)
                    expect(page.get_by_text('RoleMatrixCeremony',exact=True)).to_have_count(0)
                    completed.append({'lang':lang,'role':'outsider','protected_reads_404':4,'private_export_ui':False})
                    print('NEON_DAY_X_ROLE ' + json.dumps(completed[-1]), flush=True)
    assert len(completed) == 6
    (Path(os.environ['E2E_RESULT_DIR'])/'neon-day-x-role-result.json').write_text(json.dumps({
        'appSha':expected, 'passed':completed, 'roles_mocked':False,
    }))
    print('NEON_DAY_X_ROLE_MATRIX: helper, coordinator, outsider; ru, en')


if __name__ == '__main__':
    main()
    neon_day_x_pdf_roles()
