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



def day_x_pdf_layout(data, expected_markers, expect_team=True):
    """Only summary counts. Never record PDF bytes, document strings, or coordinates."""
    import subprocess
    from xml.etree import ElementTree

    xml = subprocess.run(['pdftotext', '-enc', 'UTF-8', '-bbox-layout', '-', '-'], input=data,
                         capture_output=True, check=True).stdout
    pages = ElementTree.fromstring(xml).findall('.//{*}page')
    seen, page_counts = [], []
    out_of_bounds = 0
    shape_ok = True
    marked_pages = 0
    known = set(expected_markers)
    for page in pages:
        width, height = float(page.get('width')), float(page.get('height'))
        shape_ok = shape_ok and 594 <= width <= 597 and 840 <= height <= 844
        words = [word for word in page.findall('.//{*}word') if word.text and word.text.strip()]
        page_words = [word.text.strip() for word in words]
        page_counts.append(len(words))
        markers = [word for word in page_words if word in known]
        seen.extend(markers)
        marked_pages += bool(markers or 'Venue' in page_words or (expect_team and 'TeamContactFixture' in page_words))
        for word in words:
            x1, x2, y1, y2 = (float(word.get(name)) for name in ('xMin', 'xMax', 'yMin', 'yMax'))
            out_of_bounds += not (0 <= x1 < x2 <= width and 0 <= y1 < y2 <= height)
    return {
        'pages': len(pages), 'every_page_nonempty': bool(page_counts) and all(count > 0 for count in page_counts),
        'pages_with_fixture_material': marked_pages, 'expected_marker_count': len(expected_markers), 'found_marker_count': len(seen),
        'distinct_marker_count': len(set(seen)), 'ordered_markers_exactly_once': seen == list(expected_markers),
        'first_marker_matches': bool(seen) and seen[0] == expected_markers[0],
        'last_marker_matches': bool(seen) and seen[-1] == expected_markers[-1],
        'page_shapes_a4': shape_ok, 'out_of_bounds_word_boxes': out_of_bounds,
    }


def make_day_x_long_rows(locale, venue_num):
    from datetime import datetime, timedelta, timezone

    headings = [
        'Breakfast and welcome desk', 'Arrival of the photographers', 'Make-up and hair preparation',
        'Delivery of flowers and bouquets', 'Sound check in the ceremony hall', 'Walk-through for hosts',
        'Guest shuttle arrives', 'Music rehearsal and final equipment test', 'Family group photographs',
        'Check the seating labels', 'Welcome drinks and light refreshments', 'Procession preparation',
        'Review of the ceremony reading', 'Weather back-up route briefing', 'Final check of guest access',
    ]
    russian = [
        'Завтрак и стойка приветствия', 'Прибытие фотографов', 'Макияж и укладка', 'Доставка цветов и букетов',
        'Проверка звука в церемониальном зале', 'Прогон ведущих', 'Прибытие автобуса с гостями',
        'Репетиция музыкантов и проверка оборудования', 'Семейные фотографии', 'Проверка карточек рассадки',
        'Приветственные напитки и закуски', 'Подготовка к выходу', 'Проверка текста церемонии',
        'Инструктаж по резервному маршруту', 'Проверка доступности входа',
    ]
    detail = ('Confirm readiness with the coordinator and briefing notes for the next team.'
              if locale == 'en' else 'Сверить готовность с координатором и передать указания следующей команде.')
    place = ('Historic estate, south gallery and covered courtyard; use the clearly marked accessible entrance near the welcome desk.'
             if locale == 'en' else 'Усадьба, южная галерея и крытый двор. Вход со стороны стойки приветствия по обозначенному доступному маршруту.')
    start = datetime(2027, 7, 12, 8, tzinfo=timezone.utc)
    rows, markers = [], []
    for index, heading in enumerate(headings if locale == 'en' else russian, start=1):
        stamp = start + timedelta(minutes=(index-1)*15)
        marker = f'DXTAIL{index:02d}X'
        markers.append(marker)
        rows.append({'id': f'00000000-0000-4000-8000-{index:012d}', 'eventId': None,
                     'name': f'{heading} · {detail}', 'location': f'{place} {marker}',
                     'startsAt': stamp.isoformat(), 'endsAt': (stamp+timedelta(minutes=12)).isoformat()})
    rows.append({'id': 'pdf-fixture-timeline', 'eventId': None, 'name': 'Ceremony',
                 'location': f'Venue {venue_num}', 'startsAt': '2027-07-12T13:00:00Z',
                 'endsAt': '2027-07-12T14:00:00Z'})
    assert len(rows) == 16 and len(set(markers)) == 15
    assert all(0 < len(row['name']) <= 200 and len(row['location']) <= 300 for row in rows)
    assert all(datetime.fromisoformat(left['endsAt']) < datetime.fromisoformat(right['startsAt'])
               for left, right in zip(rows, rows[1:]))
    return rows, markers


def neon_day_x_pdf():
    import base64
    import subprocess
    import time

    expected = 'da6d2626cf3764f04c7fa7dc8713cf6263334001'
    assert 'parent ' + expected in subprocess.check_output(['git', 'cat-file', '-p', 'HEAD'], text=True).splitlines()
    evidence = Path(os.environ['E2E_RESULT_DIR'])
    blobs = {"Тили-тили/app/src/pages/Smart.tsx":"6fd17fda4e3ab80328f7a5e3f9adcecebbcc992b","Тили-тили/app/src/components/DayXMasterPdfCard.tsx":"00f881a8bf37cfe8cf51cbb3b6c7c7a42a1b5df1","Тили-тили/app/src/components/OwnedPdfButton.tsx":"268245371a1e6288c7557043c672ac9cd042b7ef","Тили-тили/app/src/lib/localPdf.ts":"b4ca429e892e6e0ddada6a769409cad5c3c12735","Тили-тили/app/src/components/ToolTabs.tsx":"cc5d005f8fcd3159f91251963039543568c586b4","Тили-тили/app/src/lib/dayXBrief.ts":"bb6b5f89bedea89d453f839fcd502b7d4695e0b2"}
    for path, expected_blob in blobs.items():
        blob = subprocess.check_output(['git', 'rev-parse', f'HEAD:{path}'], text=True).strip()
        assert blob == expected_blob, 'QA checkout does not match pinned PDF product code'
    fixture = json.loads(Path(os.environ['E2E_FIXTURE_FILE']).read_text(encoding='utf-8'))['wp01Pdf']
    venue_num, team_num = '+1 202-555-0101', '+1 202-555-0199'
    languages = {
        'ru': ('Папка Дня X', 'Скачать PDF Дня X', 'Контакты команды и подрядчиков', 'Свет для съёмки', 'остаются в PDF'),
        'en': ('Wedding day brief', 'Download wedding day PDF', 'Team and vendor contacts', 'Photo light', 'stay in the PDF'),
    }
    passed = []

    with sync_playwright() as playwright:
        channel = os.environ.get('E2E_CHROMIUM_CHANNEL')
        with playwright.chromium.launch(headless=True, **({'channel': channel} if channel else {})) as browser:
            for lang, labels in languages.items():
                long_rows, tail_markers = make_day_x_long_rows(lang, venue_num)
                source = fixture[lang]
                wid = source['weddingId']
                prefix = f'/api/weddings/{wid}'
                routes = {prefix: 'wedding', prefix+'/timeline': 'timeline', prefix+'/events': 'events',
                          prefix+'/slots': 'slots', '/api/weddings': 'wedding-list', '/api/users/me': 'me'}
                events, errors, read_order, held = [], [], [], []
                phase = 'preflight'
                with browser.new_context(viewport={'width': 390, 'height': 844}, accept_downloads=True,
                                         service_workers='block') as ctx:
                    # Verify live disposable fixture authority without logging JWTs, IDs or JSON.
                    token = source['owner']['accessToken']
                    payload = token.split('.')[1]
                    claims = json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4)))
                    assert claims.get('sub') and claims.get('sid'), 'fixture has no Day X session scope'
                    probe = ctx.request.get(f'{UI}{prefix}', headers={'Authorization': 'Bearer ' + token})
                    assert probe.status == 200, f'disposable wedding preflight returned {probe.status}'
                    assert any(member.get('user', {}).get('id') == claims['sub'] and member.get('role') == 'couple'
                               for member in probe.json().get('members', [])), 'fixture has no couple membership'
                    ctx.add_init_script(f"""localStorage.setItem('tt_auth',JSON.stringify({json.dumps(source['owner'])}));
                    localStorage.setItem('tt_wedding_id',JSON.stringify({json.dumps(wid)}));
                    localStorage.setItem('tt_onboarded','1'); localStorage.setItem('tt_lang',{json.dumps(lang)});""")
                    page = ctx.new_page()
                    page.on('pageerror', lambda error: errors.append(type(error).__name__))
                    page.on('response', lambda res: events.append([routes[urlparse(res.url).path], res.status])
                            if urlparse(res.url).path in routes else None)
                    downloads = []
                    page.on('download', lambda result: downloads.append(result.suggested_filename))
                    expected_reads = ['wedding', 'selected', 'wedding', 'wedding', 'selected', 'wedding']
                    read_sections = []

                    def handle(route):
                        path = urlparse(route.request.url).path
                        name = routes.get(path)
                        if route.request.method != 'GET':
                            return route.continue_()
                        if phase in ('default', 'opt-in', 'revoke', 'hide') and name in ('wedding', 'timeline', 'events', 'slots'):
                            if name == 'wedding':
                                read_order.append(name)
                            else:
                                if not read_order or read_order[-1] != 'selected':
                                    read_order.append('selected')
                                read_sections.append(name)
                            # Four real wedding access requests: before/after the selected reads
                            # during preflight and before/after the selected reads after PDF render.
                            if read_order == expected_reads and name == 'wedding':
                                if phase == 'revoke':
                                    return route.fulfill(status=403, json={'error': {
                                        'code': 'forbidden', 'message': 'Synthetic fixture membership revoked'}})
                                if phase == 'hide':
                                    held.append(route)
                                    return

                        if name in ('timeline', 'slots'):
                            upstream = route.fetch()
                            if not upstream.ok:
                                return route.fulfill(response=upstream)
                            rows = upstream.json()
                            if name == 'timeline':
                                return route.fulfill(status=200, headers={'etag': upstream.headers['etag']}, json=long_rows)
                            selected = next((slot for slot in rows if (slot.get('deal') or {}).get('state') == 'booked'), None)
                            assert selected is not None, 'disposable fixture has no booked team slot'
                            selected['deal']['externalPhone'] = team_num
                            vendor = selected['deal'].get('vendor')
                            if vendor:
                                vendor['name'] = 'TeamContactFixture'
                            else:
                                selected['deal']['externalName'] = 'TeamContactFixture'
                            return route.fulfill(status=200, json=rows)
                        return route.continue_()

                    def diagnostics():
                        matches = page.get_by_role('tab').all_text_contents()
                        safe_tabs = {name for values in languages.values() for name in (values[0], values[3])}
                        safe_tabs.update(('Контакты и сумка', 'Contacts and kit'))
                        info = {
                            'language': lang, 'phase': phase,
                            'location': ({'/dayx': 'dayx', '/auth': 'auth', '/': 'root', '/home': 'home'}
                                         .get(urlparse(page.url).path, 'other')),
                            'statuses': events[-24:],
                            'tabs': [name if name in safe_tabs else 'other' for name in matches],
                            'page_error_types': errors,
                            'read_order': read_order,
                            'read_sections': read_sections,
                        }
                        (evidence / f'neon-day-x-pdf-{lang}-diagnostics.json').write_text(json.dumps(info))
                        print('NEON_DAY_X_PDF_DIAGNOSTIC ' + json.dumps(info))

                    def start(next_phase):
                        nonlocal phase
                        read_order.clear()
                        read_sections.clear()
                        phase = next_phase

                    def require_reads(team=False):
                        assert read_order == expected_reads, 'expected exactly four bracketed access reads'
                        assert sorted(read_sections) == sorted(['timeline', 'events'] * 2 + ['slots'] * (2 if team else 0)), \
                            'export accessed the wrong selected sections'

                    def wait_until(predicate, reason):
                        deadline = time.monotonic() + 12
                        while not predicate() and time.monotonic() < deadline:
                            page.wait_for_timeout(50)
                        assert predicate(), reason

                    ctx.route('**/api/**', handle)
                    try:
                        phase = 'open'
                        page.goto(UI + '/dayx')
                        wait_until(lambda: urlparse(page.url).path == '/dayx', 'Day X route did not open')
                        tab = page.get_by_role('tab', name=labels[0], exact=True)
                        expect(tab).to_be_visible(timeout=12000)
                        tab.click()
                        button = page.get_by_role('button', name=labels[1], exact=True)
                        contacts = page.get_by_role('checkbox', name=labels[2], exact=True)
                        expect(button).to_be_enabled()
                        expect(contacts).not_to_be_checked()
                        expect(page.get_by_text(labels[4], exact=False)).to_be_visible()
                        expect(page.locator('[data-timeline-block="pdf-fixture-timeline"]').get_by_text(
                            f'Venue {venue_num}', exact=True)).to_be_visible()
                        expect(page.locator('[data-timeline-block="pdf-fixture-timeline"]').get_by_text(
                            'Ceremony', exact=True)).to_be_visible()

                        def download(includes_team):
                            start('opt-in' if includes_team else 'default')
                            with page.expect_download(timeout=20000) as result:
                                button.click()
                            d = result.value
                            require_reads(includes_team)
                            assert d.suggested_filename == 'tili-day-x.pdf' and d.failure() is None
                            import re
                            import unicodedata

                            path = Path(d.path())
                            pdf = path.read_bytes()
                            horizontal = r'[ \t\u00a0\u2000-\u200a\u202f]*'
                            separator = r'[-\u2010-\u2014\u2212]'
                            digits = lambda suffix: re.compile(
                                r'(?<![0-9])\+' + horizontal + '1' + horizontal + '202' +
                                horizontal + separator + horizontal + '555' + horizontal +
                                separator + horizontal + suffix + '(?![0-9])'
                            )
                            observables = {}
                            for extraction in ('-layout', '-raw'):
                                output = subprocess.check_output(['pdftotext', '-enc', 'UTF-8', extraction, str(path), '-'], text=True)
                                normalized = unicodedata.normalize('NFKC', output)
                                # Never stitch across lines, rows, or arbitrary punctuation.
                                phone = lambda suffix: any(digits(suffix).search(line) for line in normalized.splitlines())
                                observables[extraction] = {
                                    'characters': len(output.strip()), 'exact_venue': venue_num in output,
                                    'exact_team': team_num in output, 'venue': phone('0101'), 'team': phone('0199'),
                                    'venue_marker': 'Venue' in normalized, 'timeline_marker': 'Ceremony' in normalized,
                                    'title_marker': labels[0] in normalized,
                                }
                            info = {'appSha': expected, 'lang': lang, 'phase': phase, 'bytes': len(pdf),
                                    'sha256': sha256(pdf).hexdigest(), 'pdf_signature': pdf.startswith(b'%PDF-'),
                                    'read_order': read_order.copy(), 'extractions': observables}
                            print('NEON_DAY_X_PDF_EXTRACT ' + json.dumps(info), flush=True)
                            def fixture_geometry(data, marker, suffix):
                                from xml.etree import ElementTree

                                command = ['pdftotext', '-enc', 'UTF-8', '-bbox-layout', '-', '-']
                                xml = subprocess.run(command, input=data, capture_output=True, check=True).stdout
                                rows = []

                                def normalized_text(words):
                                    return ' '.join(unicodedata.normalize('NFKC', word.text) for word in words if word.text)

                                def inside(line, page):
                                    return (0 <= float(line.get('xMin')) < float(line.get('xMax')) <= float(page.get('width'))
                                            and 0 <= float(line.get('yMin')) < float(line.get('yMax')) <= float(page.get('height')))

                                for page_node in ElementTree.fromstring(xml).findall('.//{*}page'):
                                    for block in page_node.findall('.//{*}block'):
                                        block_lines = block.findall('./{*}line')
                                        for index, line in enumerate(block_lines):
                                            words = [word for word in line.findall('./{*}word') if word.text]
                                            for i, word in enumerate(words):
                                                if unicodedata.normalize('NFKC', word.text) != marker or not inside(line, page_node):
                                                    continue
                                                fragment = normalized_text(words[i+1:])
                                                wrapped = False
                                                if index + 1 < len(block_lines):
                                                    following = block_lines[index+1]
                                                    if (inside(following, page_node) and
                                                            0 < float(following.get('yMin')) - float(line.get('yMin')) <= 25):
                                                        adjacent = normalized_text(following.findall('./{*}word'))
                                                        # Adjacent visible line, same block + page, anchored by the fixture
                                                        # field itself, and both fragments consist only of the exact phone.
                                                        wrapped = bool(fragment.startswith('+') and adjacent and
                                                            re.fullmatch(r'[0-9\s\-\u2010-\u2014\u2212]+', adjacent) and
                                                            digits(suffix).fullmatch(fragment + ' ' + adjacent))
                                                rows.append({
                                                    'digits_after_marker': sum(c.isascii() and c.isdigit() for c in fragment),
                                                    'phone_on_line': bool(digits(suffix).fullmatch(fragment)),
                                                    'phone_wrapped_inside_same_block': wrapped,
                                                    'line_right_pt': round(float(line.get('xMax')), 1),
                                                })
                                return rows

                            geo = fixture_geometry(pdf, 'Venue', '0101')
                            team_geo = fixture_geometry(pdf, 'TeamContactFixture', '0199')
                            scoped_phone = lambda rows: any(row['phone_on_line'] or row['phone_wrapped_inside_same_block'] for row in rows)
                            venue_retained = any(row['timeline_marker'] and row['venue_marker'] for row in observables.values()) and scoped_phone(geo)
                            team_retained = any(row['exact_team'] or row['team'] for row in observables.values()) or scoped_phone(team_geo)
                            print('NEON_DAY_X_PDF_SCOPED ' + json.dumps({
                                'language': lang, 'phase': phase, 'venue': geo, 'team': team_geo,
                                'venue_retained': venue_retained, 'team_retained': team_retained,
                            }), flush=True)
                            if not venue_retained:
                                try:
                                    direct = page.evaluate("""async ({ venue, date }) => {
                                      const [{ dayXBriefPages }, {createTextPdf}, {appRoot, t, getI18nLang}] = await Promise.all([
                                        import('/src/lib/dayXBrief.ts'), import('/src/lib/localPdf.ts'), import('/src/lib/i18n.ts')
                                      ]);
                                      const body = dayXBriefPages({title:'QA', date, zone:'UTC', contexts:[], team:[],
                                        timeline:[{ name: 'Ceremony', location: venue }]},
                                        { timeline:true, contacts:false }, getI18nLang(), t);
                                      const fontResponse=await fetch(appRoot()+'fonts/pdf/ProjectSans.ttf',{credentials:'omit'});
                                      if(!fontResponse.ok) throw Error('font unavailable');
                                      const font=new Uint8Array(await fontResponse.arrayBuffer());
                                      const bytes=await createTextPdf('QA',body,font);
                                      return { projected:body.some(line=>line.includes(venue)), bytes:Array.from(bytes) };
                                    }""", {'venue': f'Venue {venue_num}', 'date': '2027-07-12'})
                                    print('NEON_DAY_X_PDF_GEOMETRY ' + json.dumps({
                                        'source_venue_rows': geo, 'direct_projection_includes_fixture': direct['projected'],
                                        'direct_pdf_venue_rows': fixture_geometry(bytes(direct['bytes']), 'Venue', '0101'),
                                    }), flush=True)
                                except Exception as error:
                                    print('NEON_DAY_X_PDF_GEOMETRY ' + json.dumps({'diagnostic_error_type': type(error).__name__}), flush=True)
                            assert info['pdf_signature'], 'download does not have a PDF signature'
                            layout = day_x_pdf_layout(pdf, tail_markers, expect_team=includes_team)
                            print('NEON_DAY_X_LONG_LAYOUT ' + json.dumps({
                                'sha': expected, 'language': lang, 'phase': phase, **layout,
                            }), flush=True)
                            assert layout['pages'] > 1, 'expected a multi-page PDF; see measured pages'
                            assert layout['page_shapes_a4'] and layout['out_of_bounds_word_boxes'] == 0, 'PDF page size or visible word bounds changed'
                            assert layout['every_page_nonempty'] and layout['pages_with_fixture_material'] == layout['pages'], 'PDF has a blank or heading-only page'
                            assert layout['ordered_markers_exactly_once'] and layout['first_marker_matches'] and layout['last_marker_matches'], 'PDF tail markers lost, duplicated or reordered'
                            assert venue_retained, 'generated PDF does not have the visible synthetic timeline venue and number'
                            assert team_retained == includes_team, 'generated PDF included the wrong team number selection'
                        download(False)
                        contacts.check()
                        download(True)
                        contacts.uncheck()
                        downloads.clear()
                        start('revoke')
                        button.click()
                        wait_until(lambda: ['wedding', 403] in events, 'final read did not get the forced refusal')
                        require_reads()
                        phase = 'recover'
                        expect(button).to_be_enabled(timeout=12000)
                        assert not downloads, 'revoked export produced a download'

                        start('hide')
                        button.click()
                        wait_until(lambda: len(held) == 1, 'no in-flight final authorization to retire')
                        require_reads()
                        phase = 'retire'
                        page.get_by_role('tab', name=labels[3], exact=True).click()
                        tab.click()
                        with page.expect_response(lambda res: urlparse(res.url).path == prefix and res.status == 200):
                            held[0].continue_()
                        expect(button).to_be_enabled()
                        page.wait_for_timeout(500)
                        assert not downloads, 'retired operation downloaded on return'
                        download(False)
                        assert len(downloads) == 1, 'fresh control did not produce exactly one download'
                        assert not errors, errors
                        passed.append(lang)
                    except Exception:
                        diagnostics()
                        raise
    (evidence / 'neon-day-x-pdf-result.json').write_text(json.dumps({
        'appSha': expected, 'languages': passed, 'bytes_checked': True, 'revocation_checked': True,
        'tab_retirement_checked': True, 'authorization_reads_per_successful_export': 4,
    }))
    print('NEON_DAY_X_LONG_LAYOUT: ' + ', '.join(passed))


if __name__ == '__main__':
    main()
    neon_day_x_pdf()
