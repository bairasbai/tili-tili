import json
import os
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


UI = 'http://127.0.0.1:3000'
FIXTURE = json.loads(Path(os.environ['E2E_FIXTURE_FILE']).read_text(encoding='utf-8'))['wp04']
LABELS = {
    'ru': ('Открыть приглашение', 'Приду', 'Не приду', 'Сохранить', 'Ответ на мероприятие сохранён'),
    'en': ('Open the invitation', 'Attending', 'Not attending', 'Save', 'Event response saved'),
}
LATE_LABELS = {
    'ru': {
        'edit': 'Изменить срок ответа', 'date': 'Срок ответа', 'closed': 'Срок ответа прошёл',
        'ask': 'Попросить организатора изменить ответ', 'send': 'Отправить просьбу',
        'sent': 'Просьба отправлена организатору', 'note': 'Пояснение (необязательно)',
        'accept': 'Принять', 'accepted': 'Просьба принята', 'source': 'Внесено организатором',
    },
    'en': {
        'edit': 'Edit response deadline', 'date': 'Response deadline', 'closed': 'The response deadline has passed',
        'ask': 'Ask the organizer to change the answer', 'send': 'Send request',
        'sent': 'Request sent to the organizer', 'note': 'Note (optional)',
        'accept': 'Accept', 'accepted': 'Request accepted', 'source': 'Entered by the organizer',
    },
}


def tab_to(page, target):
    expect(target).to_be_visible()
    for _ in range(85):
        if target.evaluate('el => el === document.activeElement'):
            break
        page.keyboard.press('Tab')
    expect(target).to_be_focused()


def outline(target):
    expect(target).to_be_focused()
    assert target.evaluate("""el => el.matches(':focus-visible')
        && getComputedStyle(el).outlineStyle !== 'none'
        && parseFloat(getComputedStyle(el).outlineWidth) >= 2""")


def verify_lost_decision(browser, lang, guest_page, opener, card, api, fixture, event, errors):
    labels = LATE_LABELS[lang]
    _, yes, _, save, _ = LABELS[lang]
    wedding_id = fixture['weddingId']
    event_id = event['id']
    event_path = f'/api/weddings/{wedding_id}/events/{event_id}'
    roster_path = event_path + '/rsvp'
    report = 'WP04: decision committed before response loss'
    receipt = labels['accepted'] + ' — ' + report
    context = browser.new_context(viewport={'width': 390, 'height': 844}, service_workers='block')
    context.add_init_script(f"""
        if (!localStorage.getItem('tt_auth')) {{
          localStorage.setItem('tt_auth', JSON.stringify({json.dumps(fixture['owner'])}));
        }}
        localStorage.setItem('tt_onboarded', '1');
        localStorage.setItem('tt_wedding_id', JSON.stringify({json.dumps(wedding_id)}));
        localStorage.setItem('tt_lang', {json.dumps(lang)});
    """)
    try:
        owner_page = context.new_page()
        owner_page.on('pageerror', lambda error: errors.append(type(error).__name__))
        owner_page.goto(UI + f'/wedding/events/{event_id}/rsvp')
        owner_page.get_by_role('button', name=labels['edit'], exact=True).click()
        owner_page.get_by_label(labels['date'], exact=True).fill('2020-01-01')
        with owner_page.expect_response(lambda res: res.request.method == 'PATCH' and urlparse(res.url).path == event_path) as patched:
            owner_page.get_by_role('button', name=save, exact=True).click()
        assert patched.value.status == 200
        expect(owner_page.get_by_text(labels['closed'], exact=True)).to_be_visible()

        def reload_guest():
            guest_page.reload()
            expect(opener.or_(card).first).to_be_visible()
            if opener.is_visible():
                opener.click()

        reload_guest()
        expect(card.get_by_text(labels['closed'], exact=True)).to_be_visible()
        card.get_by_role('button', name=labels['ask'], exact=True).click()
        card.get_by_role('button', name=yes, exact=True).click()
        request_path = f'{api}/{event_id}/requests'
        with guest_page.expect_response(lambda res: res.request.method == 'POST' and urlparse(res.url).path == request_path) as created:
            card.get_by_role('button', name=labels['send'], exact=True).click()
        assert created.value.status == 201
        pending = created.value.json()
        assert pending['state'] == 'pending' and pending['requestedStatus'] == 'attending'
        assert pending['guestId'] == fixture['guestId']
        expect(card.get_by_role('status')).to_have_text(labels['sent'])

        owner_page.reload()
        note = owner_page.get_by_role('textbox', name=labels['note'], exact=True)
        accept = owner_page.get_by_role('button', name=labels['accept'], exact=True)
        note.fill(report)
        decision_path = f"{event_path}/rsvp-requests/{pending['id']}/decision"
        attempts = []
        commits = []
        held_roster_reads = []
        status = owner_page.get_by_role('status').filter(has_text=receipt)

        def drop_committed_response(route):
            attempts.append(route.request.method)
            response = route.fetch(max_retries=0)
            try:
                commits.append((response.status, response.json()))
            finally:
                response.dispose()
                route.abort('connectionreset')

        owner_page.bring_to_front()
        expect(accept).to_be_enabled()
        tab_to(owner_page, accept)
        outline(accept)
        owner_page.route(UI + decision_path, drop_committed_response)
        owner_page.route(UI + roster_path, lambda route: held_roster_reads.append(route))

        def is_roster_read(request):
            return request.method == 'GET' and urlparse(request.url).path == roster_path

        with owner_page.expect_response(lambda res: is_roster_read(res.request)) as refreshed:
            with owner_page.expect_request(is_roster_read):
                with owner_page.expect_event('requestfailed', predicate=lambda request: urlparse(request.url).path == decision_path):
                    owner_page.keyboard.press('Enter')
            expect(accept).to_be_disabled()
            expect(status).to_have_count(0)
            assert len(held_roster_reads) == 1
            held_roster_reads[0].continue_()
        assert refreshed.value.status == 200
        final = refreshed.value.json()
        assert len(commits) == 1 and commits[0][0] == 200
        committed = commits[0][1]['request']
        assert committed['state'] == 'accepted' and committed['decisionNote'] == report
        assert final['requests'] == [committed]
        assert final['people'][0]['status'] == 'attending'
        assert final['people'][0]['source'] == 'organizer_correction'
        expect(status).to_be_visible()
        expect(status).to_be_focused()
        expect(accept).to_have_count(0)

        with guest_page.expect_response(lambda res: res.request.method == 'GET' and urlparse(res.url).path == api) as guest_read:
            reload_guest()
        assert guest_read.value.status == 200
        guest_event = next(item for item in guest_read.value.json()['events'] if item['event']['id'] == event_id)
        guest_person = next(person for person in guest_event['people'] if person['guestId'] == fixture['guestId'])
        assert guest_person['status'] == 'attending' and guest_person['request'] == committed
        expect(card.get_by_role('status')).to_have_text(receipt)
        expect(card.get_by_text(labels['source'], exact=True)).to_be_visible()
        assert attempts == ['POST']
    finally:
        context.close()


def verify(browser, lang, errors):
    invitation, yes, no, save, saved = LABELS[lang]
    fixture = FIXTURE[lang]
    context = browser.new_context(viewport={'width': 390, 'height': 844})
    context.add_init_script(f"localStorage.setItem('tt_lang', {json.dumps(lang)});")
    try:
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(type(error).__name__))
        page.bring_to_front()
        page.goto(UI + '/i/' + fixture['code'])
        opener = page.get_by_role('button', name=invitation, exact=True)
        tab_to(page, opener)
        page.keyboard.press('Enter')
        token = page.evaluate("localStorage.getItem('tt_guest_token')")
        api = '/api/rsvp/' + token + '/events'
        events = fixture['events']
        guest = fixture['guestName']
        cards = [page.get_by_role('region', name=event['name'], exact=True) for event in events]
        attending = cards[0].get_by_role('button', name=f'{guest} — {yes}', exact=True)
        declining = cards[1].get_by_role('button', name=f'{guest} — {no}', exact=True)
        for i, (control, status) in enumerate(((attending, 'attending'), (declining, 'declined'))):
            tab_to(page, control)
            outline(control)
            page.keyboard.press('Space')
            expect(control).to_have_attribute('aria-pressed', 'true')
            if i == 0:
                expect(declining).to_have_attribute('aria-pressed', 'false')
            for width in (320, 390, 480):
                page.set_viewport_size({'width': width, 'height': 844})
                assert cards[i].evaluate('el => el.getBoundingClientRect().right <= innerWidth')
            button = cards[i].get_by_role('button', name=save, exact=True)
            tab_to(page, button)
            path = api + '/' + events[i]['id'] + '/answers'
            with page.expect_response(lambda res: res.request.method == 'PUT' and urlparse(res.url).path == path) as pending:
                page.keyboard.press('Enter')
            assert pending.value.status == 200
            assert pending.value.request.post_data_json['answers'][0]['status'] == status
            assert pending.value.json()['people'][0]['guestId'] == fixture['guestId']
            expect(cards[i].get_by_role('status')).to_have_text(saved)
            outline(button)
            expect(button).to_be_disabled()
        recorded = context.request.get(UI + api)
        assert recorded.status == 200
        by_event = {item['event']['id']: item['people'][0]['status'] for item in recorded.json()['events']}
        assert by_event == {events[0]['id']: 'attending', events[1]['id']: 'declined'}
        page.reload()
        if opener.is_visible():
            tab_to(page, opener)
            page.keyboard.press('Enter')
        expect(attending).to_have_attribute('aria-pressed', 'true')
        expect(declining).to_have_attribute('aria-pressed', 'true')
        verify_lost_decision(browser, lang, page, opener, cards[1], api, fixture, events[1], errors)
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
                passed.append('separate-event-rsvp-' + lang)
                passed.append('lost-couple-decision-response-' + lang)
            assert not errors, errors
        finally:
            browser.close()
    result = Path(os.environ['E2E_RESULT_DIR']) / 'wp04-event-rsvp-result.json'
    result.parent.mkdir(parents=True, exist_ok=True)
    result.write_text(json.dumps({'passed': passed, 'page_errors': errors}), encoding='utf-8')
    print('WP04 passed: ' + ', '.join(passed))


if __name__ == '__main__':
    main()
