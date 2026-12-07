"""B01 Chromium witness: exact product tree; localhost Fastify and disposable PostgreSQL only."""
import json
import os
import subprocess
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

UI = 'http://127.0.0.1:3000'
API = 'http://127.0.0.1:3001'
PRODUCT = '664cf39e734f96952173a0e87271b17f13977bb4'
FIXTURES = json.loads(Path(os.environ['E2E_FIXTURE_FILE']).read_text(encoding='utf-8'))['hallImport']
LABELS = {
    'ru': ('Открыть в рассадке', 'Перенести столы', 'Столы перенесены в рассадку',
           'Импорт доступен только в рассадку без столов', 'Схема зала недоступна',
           'В рассадке появились столы. Схема не перенесена.'),
    'en': ('Open in seating', 'Import tables', 'Tables imported into the seating plan',
           'A layout can only be imported into an empty seating plan', 'Hall layout unavailable',
           'Tables were added while you were viewing the layout. The layout was not imported.'),
}


def api(context, actor, method, path, status, data=None, key=None):
    headers = {'Authorization': 'Bearer ' + actor['accessToken']}
    if key:
        headers['Idempotency-Key'] = key
    options = {} if data is None else {'data': data}
    response = context.request.fetch(API + path, method=method, headers=headers, **options)
    assert response.status == status, (method, status, response.status)
    return response.json() if response.status != 204 else None


def tab_to(page, locator):
    expect(locator).to_be_visible()
    for _ in range(120):
        if locator.evaluate('el => el === document.activeElement'):
            break
        page.keyboard.press('Tab')
    expect(locator).to_be_focused()
    assert locator.evaluate('el => el.matches(":focus-visible")')


def open_context(browser, actor, wedding, lang, errors):
    context = browser.new_context(viewport={'width': 390, 'height': 844}, service_workers='block')
    context.add_init_script(f"""localStorage.setItem('tt_auth', JSON.stringify({json.dumps(actor)}));
      localStorage.setItem('tt_onboarded', '1');
      localStorage.setItem('tt_wedding_id', JSON.stringify({json.dumps(wedding)}));
      localStorage.setItem('tt_lang', {json.dumps(lang)});""")
    page = context.new_page()
    page.on('pageerror', lambda error: errors.append(type(error).__name__))
    return context, page


def verify(browser, lang, scenario, errors):
    setup = FIXTURES[lang]
    case = setup['cases'][scenario]
    vendor = setup['vendorId']
    wedding = case['weddingId']
    hall = case['hallId']
    hall_name = case['hallName']
    tables = f'/weddings/{wedding}/tables'
    guests = f'/weddings/{wedding}/guests'
    import_path = tables + '/import-hall-plan'
    browser_import_path = '/api' + import_path
    open_name, import_name, success, nonempty, unavailable, occupied_error = LABELS[lang]
    context, page = open_context(browser, case['owner'], wedding, lang, errors)
    try:
        page.goto(UI + '/vendor/' + vendor)
        toggle = page.get_by_role('button', name=hall_name, exact=True)
        # Open the published preview, then activate the application links by keyboard.
        tab_to(page, toggle)
        page.keyboard.press('Enter')
        link = page.get_by_role('link', name=open_name, exact=True)
        tab_to(page, link)
        target = link.get_attribute('href')
        assert parse_qs(urlparse(target).query) == {'venue': [vendor], 'hall': [hall], 'wedding': [wedding]}
        page.keyboard.press('Enter')
        apply = page.get_by_role('button', name=import_name, exact=True)
        expect(apply).to_be_enabled()
        plans = api(context, case['owner'], 'GET', f'/catalog/vendors/{vendor}/hall-plans', 200)
        plan = next(plan for plan in plans if plan['id'] == hall)
        assert plan['version'] == 1 and len(plan['tables']) == 3
        assert api(context, case['owner'], 'GET', tables, 200) == []
        interception, failures = [], []
        preserved = {}

        def before_commit(route):
            request = route.request
            if request.method != 'POST':
                route.fallback()
                return
            try:
                body = request.post_data_json
                assert body == {'vendorId': vendor, 'hallId': hall, 'version': 1}
                assert request.headers.get('idempotency-key')
                if scenario == 'occupied':
                    table = api(context, case['editor'], 'POST', tables, 201, {'name': 'QA Manual Table'})
                    guest = api(context, case['editor'], 'POST', guests, 201, {'name': 'QA Manual Guest'})
                    assigned = api(context, case['editor'], 'PATCH', guests + '/' + guest['id'], 200,
                                   {'tableId': table['id'], 'expectedTableId': None})
                    assert assigned['tableId'] == table['id']
                    preserved['tables'] = api(context, case['editor'], 'GET', tables, 200)
                    preserved['guests'] = api(context, case['editor'], 'GET', guests, 200)
                    assert len(preserved['tables']) == 1 and preserved['tables'][0]['guestIds'] == [guest['id']]
                if scenario in ('stale', 'withdrawn'):
                    result = api(context, setup['publisher'], 'PUT', '/vendor/profile/hall-plans/' + hall, 200,
                                 {'name': hall_name + ' second', 'preset': 'u_shape',
                                  'version': 1, 'published': scenario == 'stale'})
                    assert result['version'] == 2
                interception.append(True)
            except Exception as fault:
                failures.append(type(fault).__name__)
            finally:
                route.continue_()

        page.route('**' + browser_import_path, before_commit)
        tab_to(page, apply)
        with page.expect_response(lambda res: res.request.method == 'POST' and
                                  urlparse(res.url).path == browser_import_path) as result:
            page.keyboard.press('Enter')
        assert interception == [True] and not failures, (scenario, failures)
        outcome = result.value
        if scenario == 'clean':
            assert outcome.status == 201 and outcome.json() == {'tableCount': 3}
            expect(page.get_by_text(success, exact=True)).to_be_visible()
            assert not parse_qs(urlparse(page.url).query)
            persisted = api(context, case['owner'], 'GET', tables, 200)
            for stored, source in zip(persisted, plan['tables'], strict=True):
                assert stored['capacity'] == source['seats'] and stored['guestIds'] == []
                assert stored['initialPlacement'] == {k: source[k] for k in ('x', 'y', 'rotation', 'shape')}
            assert [x['initialPlacement']['rotation'] for x in persisted] == [0, 90, 90]
            page.reload()
            expect(page.get_by_text(persisted[0]['name'], exact=True).first).to_be_visible()
            expect(apply).to_have_count(0)
            assert api(context, case['owner'], 'GET', tables, 200) == persisted
        else:
            expected_code = {'occupied': 'seating_not_empty', 'stale': 'stale_hall_plan',
                             'withdrawn': 'hall_plan_unavailable'}[scenario]
            assert outcome.status == 409 and outcome.json()['error']['code'] == expected_code
            if scenario == 'occupied':
                expect(page.get_by_text(occupied_error, exact=True)).to_be_visible()
                expect(page.get_by_text(nonempty, exact=True)).to_be_visible()
                expect(apply).to_have_count(0)
                page.reload()
                expect(page.get_by_text(nonempty, exact=True)).to_be_visible()
                expect(apply).to_have_count(0)
                expect(page.get_by_text('QA Manual Table', exact=True).first).to_be_visible()
                expect(page.get_by_text('QA Manual Guest', exact=True).first).to_be_visible()
                assert api(context, case['owner'], 'GET', tables, 200) == preserved['tables']
                assert api(context, case['owner'], 'GET', guests, 200) == preserved['guests']
            else:
                if scenario == 'stale':
                    expect(page.get_by_text(hall_name + ' second', exact=True)).to_be_visible()
                    expect(apply).to_be_enabled()
                else:
                    expect(page.get_by_text(unavailable, exact=True).first).to_be_visible()
                    expect(apply).to_have_count(0)
                assert api(context, case['owner'], 'GET', tables, 200) == []
    finally:
        context.close()


def verify_outsider(browser, lang, errors):
    setup = FIXTURES[lang]
    case = setup['cases']['clean']
    wedding, hall, vendor = case['weddingId'], case['hallId'], setup['vendorId']
    tables = f'/weddings/{wedding}/tables'
    context, page = open_context(browser, setup['outsider'], wedding, lang, errors)
    try:
        assert api(context, setup['outsider'], 'GET', f'/weddings/{wedding}', 404)['error']
        assert api(context, setup['outsider'], 'POST', tables + '/import-hall-plan', 404,
                   {'vendorId': vendor, 'hallId': hall, 'version': 1}, str(uuid4()))['error']
        header, not_found, no_wedding = {
            'ru': ('Рассадка', 'Свадьба не найдена', 'Свадьбы пока нет — заведите её, и здесь появятся данные'),
            'en': ('Seating', 'Wedding not found', 'No wedding yet — create one and the data will appear here'),
        }[lang]
        writes = []
        page.on('request', lambda req: writes.append(True) if req.method == 'POST' and
                urlparse(req.url).path.endswith('/import-hall-plan') else None)
        page.goto(f'{UI}/wedding/seating?wedding={wedding}&venue={vendor}&hall={hall}')
        expect(page.get_by_role('heading', name=header, exact=True)).to_be_visible()
        # The genuine access refusal may render before account reconciliation
        # clears the unavailable wedding id. Neither state is an editor.
        blocked = page.get_by_text(not_found, exact=True).or_(page.get_by_text(no_wedding, exact=True))
        expect(blocked.first).to_be_visible()
        expect(page.get_by_role('button', name=LABELS[lang][1], exact=True)).to_have_count(0)
        expect(page.get_by_text('Стол пары', exact=True)).to_have_count(0)
        assert not writes
    finally:
        context.close()


# The checkout is shallow; the embedded parent header is available without fetching it.
headers = subprocess.check_output(['git', 'cat-file', '-p', 'HEAD'], text=True).split('\n\n', 1)[0].splitlines()
assert [line.removeprefix('parent ') for line in headers if line.startswith('parent ')] == [PRODUCT]
errors = []
passed = []
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(args=['--disable-dev-shm-usage'])
    for lang in ('ru', 'en'):
        for scenario in ('clean', 'occupied', 'stale', 'withdrawn'):
            print(f'HALL_IMPORT_QA phase: {lang}/{scenario}', flush=True)
            verify(browser, lang, scenario, errors)
            passed.append(f'{lang}/{scenario}')
        verify_outsider(browser, lang, errors)
        passed.append(f'{lang}/outsider')
    browser.close()
assert not errors, errors
(Path(os.environ['E2E_RESULT_DIR']) / 'hall-import.json').write_text(
    json.dumps({'product': PRODUCT, 'passed': passed, 'page_errors': errors}, indent=2), encoding='utf-8')
print('HALL_IMPORT_QA: 10 RU/EN Chromium journeys on disposable PostgreSQL', flush=True)
