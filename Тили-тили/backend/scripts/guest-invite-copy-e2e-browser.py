"""Guest clipboard browser witness. Only synthetic localhost API/database."""
import json
import os
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

UI = 'http://127.0.0.1:3000'
API = 'http://127.0.0.1:3001'
PRODUCT = '0de01531b83d32edec2be67a6dea3ec7ee00ef72'
LABELS = {
    'ru': ('Выдать ссылку', 'Копировать', 'Скопировано', 'Не получилось скопировать ссылку',
           'Перевыпустить', 'Точно перевыпустить? Гость потеряет ссылку и резерв подарка'),
    'en': ('Issue a link', 'Copy', 'Copied', 'The link could not be copied',
           'Reissue', 'Reissue for sure? The guest loses the link and their gift reservation'),
}

def safe(check, stage):
    if not check:
        raise RuntimeError(stage)


def loopback(candidate):
    p = urlsplit(candidate)
    return (p.scheme, p.hostname, p.port) in {
        ('http', '127.0.0.1', 3000), ('http', '127.0.0.1', 3001)}


def exercise(browser, fixture, lang):
    issue, copy, copied, error, reissue, confirm = LABELS[lang]
    wedding = fixture['weddingId']
    actor = fixture['owner']['tokens']
    headers = {'Authorization': 'Bearer ' + actor['accessToken']}
    path = f'/weddings/{wedding}/guests'
    names = [f'Test clipboard {lang.upper()} {i}' for i in (1, 2)]
    context = browser.new_context(viewport={'width': 390, 'height': 844}, service_workers='block')
    context.route('**/*', lambda route: route.continue_() if loopback(route.request.url) else route.abort())
    context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=UI)
    context.add_init_script(f"""if (location.origin === {json.dumps(UI)}) {{
      localStorage.setItem('tt_auth', JSON.stringify({json.dumps(actor)}));
      localStorage.setItem('tt_onboarded', '1');
      localStorage.setItem('tt_wedding_id', JSON.stringify({json.dumps(wedding)}));
      localStorage.setItem('tt_lang', {json.dumps(lang)});
    }}""")
    page = context.new_page()
    page.bring_to_front()
    posts = []

    def watch(request):
        if request.method == 'POST' and urlsplit(request.url).path.endswith('/invite-link'):
            posts.append(urlsplit(request.url).path)

    page.on('request', watch)

    def request(method, endpoint, status, payload=None, anonymous=False):
        options = {'headers': {} if anonymous else headers, 'max_redirects': 0}
        if payload is not None:
            options['data'] = payload
        response = context.request.fetch(API + endpoint, method=method, **options)
        safe(response.status == status, f'{lang}: unexpected {method} status ({response.status})')
        return response.json() if status in (200, 201) else None

    def row(name):
        return page.get_by_text(name, exact=True).locator('..')

    def item(row_, name):
        return row_.get_by_role('button', name=name, exact=True)

    def guest_state(guest_id):
        return next(g for g in request('GET', path, 200) if g.get('id') == guest_id)

    def click_issue(guest_id, action):
        destination = f'/api{path}/{guest_id}/invite-link'
        with page.expect_response(lambda reply: urlsplit(reply.url).path == destination and reply.request.method == 'POST') as pending:
            action.click()
        response = pending.value
        safe(response.status == 200, f'{lang}: issue HTTP status ({response.status})')
        url = response.json().get('url')
        p = urlsplit(url or '')
        safe(p.scheme == 'https' and p.netloc == 'tili-tili.ru' and p.path.startswith('/i/') and not p.query and not p.fragment, f'{lang}: missing canonical invite')
        return url

    def copy_and_read(name, expected):
        btn = item(row(name), copy)
        expect(btn).to_be_enabled()
        before = len(posts)
        btn.click()
        expect(item(row(name), copied)).to_be_visible()
        actual = page.evaluate('navigator.clipboard.readText()')
        safe(actual == expected, f'{lang}: copied value differs from individual invite')
        safe(len(posts) == before, f'{lang}: copy issued or reissued an invite')

    try:
        ids = [request('POST', path, 201, {'name': name})['id'] for name in names]
        page.goto(UI + '/wedding/invites')
        urls = [click_issue(guest_id, item(row(name), issue)) for name, guest_id in zip(names, ids)]
        safe(urls[0] != urls[1] and len(posts) == 2, f'{lang}: issue did not create two distinct links')
        page.reload()
        for name, guest_id, url in zip(names, ids, urls):
            state = guest_state(guest_id)
            safe(state.get('inviteUrl') == url and not state.get('inviteUrlUsed'), f'{lang}: refreshed list differs from issued link')
            copy_and_read(name, url)
            state = guest_state(guest_id)
            safe(state.get('inviteUrl') == url and not state.get('inviteUrlUsed'), f'{lang}: copy changed server invite state')

        # A redeemed invite has to be explicitly confirmed before being reissued.
        old = '/invite/' + urlsplit(urls[0]).path.rsplit('/', 1)[-1]
        redeemed = request('GET', old, 200, anonymous=True)
        safe(redeemed.get('guestName') == names[0], f'{lang}: first invite redeemed for wrong guest')
        page.reload()
        item(row(names[0]), reissue).click()
        confirm_button = item(row(names[0]), confirm)
        expect(confirm_button).to_be_visible()
        safe(len(posts) == 2, f'{lang}: opened invitation reissued without confirmation')
        new_url = click_issue(ids[0], confirm_button)
        safe(new_url not in urls and len(posts) == 3, f'{lang}: confirmed reissue did not rotate only one link')
        request('GET', old, 410, anonymous=True)
        safe(guest_state(ids[1]).get('inviteUrl') == urls[1], f'{lang}: other invite changed')
        page.reload()
        copy_and_read(names[0], new_url)

        # Deny both browser copy paths on this synthetic page only.
        page.reload()
        btn = item(row(names[1]), copy)
        expect(btn).to_be_enabled()
        sentinel = 'synthetic-clipboard-sentinel'
        page.evaluate('(value) => navigator.clipboard.writeText(value)', sentinel)
        page.evaluate("""() => {
          window.copyDenied = { clipboard: 0, fallback: 0 };
          Object.defineProperty(navigator.clipboard, 'writeText', {configurable: true, value: () => {
            window.copyDenied.clipboard++;
            return Promise.reject(new DOMException('test denial', 'NotAllowedError'));
          }});
          document.execCommand = () => { window.copyDenied.fallback++; return false; };
        }""")
        btn.click()
        expect(row(names[1]).get_by_role('alert')).to_have_text(error)
        expect(item(row(names[1]), copied)).to_have_count(0)
        safe(page.evaluate('window.copyDenied') == {'clipboard': 1, 'fallback': 1}, f'{lang}: denial did not exercise both paths')
        safe(page.evaluate('navigator.clipboard.readText()') == sentinel, f'{lang}: denial changed clipboard')
        safe(len(posts) == 3 and guest_state(ids[1]).get('inviteUrl') == urls[1], f'{lang}: denial changed invite')
    finally:
        context.close()


head = subprocess.check_output(['git', 'cat-file', '-p', 'HEAD'], text=True)
safe(PRODUCT in [line[7:] for line in head.split('\n\n', 1)[0].splitlines() if line.startswith('parent ')],
     'QA head must descend directly from exact product commit')
fixture = json.loads(Path(os.environ['E2E_FIXTURE_FILE']).read_text(encoding='utf-8'))
with sync_playwright() as playwright:
    # Same browser invocation as the existing green hall-import witness.
    browser = playwright.chromium.launch(args=['--disable-dev-shm-usage'])
    try:
        for locale in ('ru', 'en'):
            exercise(browser, fixture, locale)
    finally:
        browser.close()
Path(os.environ['E2E_RESULT_DIR'], 'guest-invite-copy.json').write_text(json.dumps({
    'product': PRODUCT, 'locales': ['ru', 'en'],
    'assertions': ['real clipboard exact per guest', 'deny clipboard and fallback', 'no reissue on copy',
                   'explicit reissue invalidates old invitation only'],
}, ensure_ascii=False), encoding='utf-8')
print('GUEST_INVITE_COPY_QA: ru, en; local API and real Chromium clipboard')
