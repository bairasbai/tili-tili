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



def neon_day_x_pdf():
    import subprocess
    from urllib.parse import urlparse
    from playwright.sync_api import TimeoutError as DownloadTimeout

    expected='6b0b29b40ea84902796bc3abc2cef8ac88cdac33'
    fixture=json.loads(Path(os.environ['E2E_FIXTURE_FILE']).read_text(encoding='utf-8'))['wp01Pdf']
    venue_num='+1 202-555-0101'
    team_num='+1 202-555-0199'
    languages={
      'ru':('Папка Дня X','Скачать PDF Дня X','Контакты команды и подрядчиков','Свет для съёмки','остаются в PDF'),
      'en':('Wedding day brief','Download wedding day PDF','Team and vendor contacts','Photo light','stay in the PDF'),
    }
    passed=[]
    with sync_playwright() as playwright:
        channel=os.environ.get('E2E_CHROMIUM_CHANNEL')
        with playwright.chromium.launch(headless=True, **({'channel':channel} if channel else {})) as browser:
            for lang,labels in languages.items():
                source=fixture[lang]
                wid=source['weddingId']
                prefix=f'/api/weddings/{wid}'
                with browser.new_context(viewport={'width':390,'height':844},accept_downloads=True,service_workers='block') as ctx:
                    ctx.add_init_script(f"""localStorage.setItem('tt_auth',JSON.stringify({json.dumps(source['owner'])}));
                    localStorage.setItem('tt_wedding_id',JSON.stringify({json.dumps(wid)}));
                    localStorage.setItem('tt_onboarded','1'); localStorage.setItem('tt_lang',{json.dumps(lang)});""")
                    page=ctx.new_page()
                    errors=[]
                    mode='normal'
                    auth_reads=0
                    held=[]
                    denied=[]
                    downloads=[]
                    page.on('pageerror',lambda e:errors.append(type(e).__name__))
                    def handle(route):
                        nonlocal auth_reads
                        path=urlparse(route.request.url).path
                        if route.request.method!='GET':
                            return route.continue_()
                        if path==prefix and mode!='normal':
                            auth_reads+=1
                            if auth_reads==3 and mode=='revoke':
                                denied.append(True)
                                return route.fulfill(status=403,json={'error':{'code':'forbidden','message':'Synthetic revoked role'}})
                            if auth_reads==3 and mode=='hide':
                                held.append(route)
                                return
                        if path==prefix+'/timeline':
                            return route.fulfill(status=200,headers={'etag':'"dayx-pdf-smoke-v1"'},json=[
                                {'id':'pdf-fixture-timeline','eventId':None,'name':'Ceremony','location':f'Venue {venue_num}',
                                 'startsAt':'2027-07-12T13:00:00Z','endsAt':'2027-07-12T14:00:00Z'}])
                        if path==prefix+'/events':
                            return route.fulfill(status=200,headers={'etag':'"dayx-pdf-smoke-v1"'},json=[])
                        if path==prefix+'/slots':
                            return route.fulfill(status=200,json=[
                                {'id':'pdf-fixture-slot','label':'Team fixture','categoryId':'photo','tileState':'booked',
                                 'deal':{'id':'pdf-fixture-deal','state':'booked','externalName':'Test team','externalPhone':team_num}}])
                        return route.continue_()
                    ctx.route('**/api/**',handle)
                    page.goto('http://127.0.0.1:3000/dayx')
                    tab=page.get_by_role('tab',name=labels[0],exact=True)
                    tab.click()
                    button=page.get_by_role('button',name=labels[1],exact=True)
                    contacts=page.get_by_role('checkbox',name=labels[2],exact=True)
                    expect(button).to_be_enabled()
                    expect(contacts).not_to_be_checked()
                    expect(page.get_by_text(labels[4],exact=False)).to_be_visible()
                    def download(includes_team):
                        with page.expect_download(timeout=20000) as result:
                            button.click()
                        d=result.value
                        assert d.suggested_filename=='tili-day-x.pdf' and d.failure() is None
                        output=subprocess.check_output(['pdftotext','-layout',str(d.path()),'-'],text=True)
                        assert venue_num in output and (team_num in output)==includes_team
                    download(False)
                    contacts.check()
                    download(True)
                    contacts.uncheck()
                    mode='revoke'
                    auth_reads=0
                    try:
                        with page.expect_download(timeout=8000):
                            button.click()
                    except DownloadTimeout:
                        pass
                    else:
                        raise AssertionError('revoked export produced a download')
                    assert denied and auth_reads>=3, 'final access check not reached'
                    mode='normal'
                    expect(button).to_be_enabled(timeout=12000)
                    mode='hide'
                    auth_reads=0
                    page.on('download',lambda d:downloads.append(d.suggested_filename))
                    button.click()
                    for _ in range(150):
                        if held:
                            break
                        page.wait_for_timeout(100)
                    assert len(held)==1 and auth_reads==3, 'final access check not held'
                    page.get_by_role('tab',name=labels[3],exact=True).click()
                    tab.click()
                    held[0].continue_()
                    mode='normal'
                    expect(button).to_be_enabled()
                    page.wait_for_timeout(1200)
                    assert not downloads, 'retired operation downloaded on return'
                    download(False)
                    assert not errors,errors
                    passed.append(lang)
    (Path(os.environ['E2E_RESULT_DIR'])/'neon-day-x-pdf-result.json').write_text(json.dumps({
        'appSha':expected,'languages':passed,'bytes_checked':True,'revocation_checked':True,'tab_retirement_checked':True
    }))
    print('NEON_DAY_X_PDF: ' + ', '.join(passed))


if __name__ == '__main__':
    main()
    neon_day_x_pdf()
