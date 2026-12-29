#!/usr/bin/env python3
"""Real browser acceptance for stage 020 against PostgreSQL + real Fastify API."""
from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright, expect

BASE = "http://127.0.0.1:3000"
API = "http://127.0.0.1:3001"
FIXTURE = Path(os.environ["E2E_FIXTURE_FILE"])
OUT = Path(os.environ["E2E_RESULT_DIR"])
OUT.mkdir(parents=True, exist_ok=True)
fixture = json.loads(FIXTURE.read_text(encoding='utf-8'))
PRIMARY = "Анна Семья E2E"
SECOND = "Борис Семья E2E"
IMPORT_NAMES = ("Вера Импорт E2E", "Глеб Импорт E2E")
INVALID_IMPORT = "Дина Импорт E2E, 12345"


def member_card(page, name: str):
    return page.get_by_role("group", name=name, exact=True)


def checked(response, status: int, label: str) -> Any:
    if response.status != status:
        raise AssertionError(f"{label}: expected {status}, got {response.status}: {response.text()}")
    return response.json() if response.body() else None


def verify_import_after_lost_response(page, api, wedding_id: str):
    guests_path = f"/weddings/{wedding_id}/guests"
    import_path = f"**/api{guests_path}/import"
    draft = "\n".join([IMPORT_NAMES[0], INVALID_IMPORT, IMPORT_NAMES[1]])

    def imported():
        guests = checked(api.get(guests_path), 200, "guest list after import")
        assert not any(g["name"] == "Дина Импорт E2E" for g in guests)
        return sorted((g["name"], g["id"]) for g in guests if g["name"] in IMPORT_NAMES)

    page.get_by_role("button", name="Добавить списком", exact=True).click()
    field = page.get_by_role("textbox", name="Список гостей", exact=True)
    field.fill(draft)
    expect(page.get_by_text("телефон не распознан", exact=True)).to_be_visible()
    submit = page.get_by_role("button", name="Добавить 2 гостей", exact=True)
    first_response = []

    def lose_response(route):
        if route.request.method != "POST":
            route.continue_()
            return
        response = route.fetch()
        first_response.append((response.status, response.json()))
        route.abort("connectionreset")

    page.route(import_path, lose_response)
    try:
        submit.click()
        expect(page.get_by_role("alert").get_by_text("Сервер недоступен. Попробуйте позже")).to_be_visible()
    finally:
        page.unroute(import_path, lose_response)
    expect(field).to_have_value(draft)
    assert len(first_response) == 1 and first_response[0][0] == 201, first_response
    first = first_response[0][1]
    assert sorted(row["name"] for row in first["created"]) == sorted(IMPORT_NAMES) and first["skipped"] == [], first
    committed = imported()
    assert [name for name, _ in committed] == sorted(IMPORT_NAMES), committed

    with page.expect_response(lambda response: response.url.endswith(f"{guests_path}/import")
                              and response.request.method == "POST") as replay:
        submit.click()
    second = checked(replay.value, 201, "retry import")
    assert second["created"] == [], second
    assert {(row["name"], row["reason"]) for row in second["skipped"]} == {
        (name, "duplicate") for name in IMPORT_NAMES
    }, second
    assert len(second["skipped"]) == len(IMPORT_NAMES), second
    expect(page.get_by_text("Добавлено 0 · пропущено 2", exact=True)).to_be_visible()
    expect(field).to_have_value(INVALID_IMPORT)
    expect(page.get_by_text("телефон не распознан", exact=True)).to_be_visible()
    for name in IMPORT_NAMES:
        expect(page.get_by_text(name, exact=True)).to_be_visible()
    assert imported() == committed


def verify_rsvp_from_two_contexts(browser, first_page, guest_api, guest_token: str, page_errors):
    rsvp_path = f"/rsvp/{guest_token}"
    rsvp_url = f"{BASE}/api{rsvp_path}"

    def members():
        rsvp = checked(guest_api.get(rsvp_path), 200, "family RSVP across devices")
        return {member["name"]: member for member in rsvp["members"]}

    def write_rsvp(page):
        with page.expect_response(
            lambda response: response.url == rsvp_url and response.request.method == "POST"
        ) as write:
            page.locator("#main-rsvp").get_by_role("button", name="Сохранить ответы семьи", exact=True).click()
        checked(write.value, 200, "save family RSVP across devices")
        return write.value.request.post_data_json

    def expect_initial_choices(card):
        expect(card.get_by_role("button", name="Без ограничений", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(card.get_by_role("button", name="Нужен трансфер", exact=True)).to_have_attribute("aria-pressed", "true")

    before = members()
    primary = before[PRIMARY]
    assert primary["status"] == "yes" and primary["diet"] is None and primary["transfer"] == "need"
    first_card = member_card(first_page, PRIMARY)
    expect_initial_choices(first_card)

    with browser.new_context(viewport={"width": 390, "height": 844}) as second_context:
        second_context.add_init_script(
            f"localStorage.setItem('tt_guest_token', {json.dumps(guest_token)});"
        )
        second_page = second_context.new_page()
        second_page.on("pageerror", lambda exc: page_errors.append(f"second RSVP context: {exc}"))
        with second_page.expect_response(
            lambda response: response.url == rsvp_url and response.request.method == "GET"
        ) as initial_read:
            second_page.goto(f"{BASE}/invite", wait_until="domcontentloaded")
        initial_rsvp = checked(initial_read.value, 200, "second context initial family RSVP")
        second_page.get_by_role("button", name="Открыть приглашение", exact=True).click()
        second_card = member_card(second_page, PRIMARY)
        expect_initial_choices(second_card)

        # Model the read started on the second device before the diet was saved.
        use_initial_read = True

        def read_old_rsvp(route):
            nonlocal use_initial_read
            if route.request.method == "GET" and use_initial_read:
                route.fulfill(status=200, json=initial_rsvp)
            else:
                if route.request.method == "POST":
                    use_initial_read = False
                route.continue_()

        second_page.route(rsvp_url, read_old_rsvp)
        first_card.get_by_role("button", name="Веганское", exact=True).click()
        first_body = write_rsvp(first_page)
        after_diet = members()
        assert after_diet[PRIMARY]["diet"] == "vegan", after_diet[PRIMARY]
        assert after_diet[PRIMARY]["transfer"] == "need", after_diet[PRIMARY]
        assert after_diet[SECOND] == before[SECOND], after_diet[SECOND]

        expect_initial_choices(second_card)
        second_card.get_by_role("button", name="Доберусь сам(а)", exact=True).click()
        second_body = write_rsvp(second_page)
        expect(second_card.get_by_role("button", name="Веганское", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(second_card.get_by_role("button", name="Доберусь сам(а)", exact=True)).to_have_attribute("aria-pressed", "true")

    after_transfer = members()
    assert after_transfer[PRIMARY]["diet"] == "vegan", ("stale transfer edit overwrote diet", after_transfer[PRIMARY])
    assert after_transfer[PRIMARY] == {**after_diet[PRIMARY], "transfer": "own"}, after_transfer[PRIMARY]
    assert after_transfer[SECOND] == before[SECOND], after_transfer[SECOND]
    assert first_body == {"members": [{"guestId": primary["guestId"], "diet": "vegan"}]}, first_body
    assert second_body == {"members": [{"guestId": primary["guestId"], "transfer": "own"}]}, second_body


result: dict[str, Any] = {"steps": [], "pageErrors": []}

with sync_playwright() as p:
    browser_options = {}
    if os.environ.get("E2E_CHROMIUM_CHANNEL"):
        browser_options["channel"] = os.environ["E2E_CHROMIUM_CHANNEL"]
    browser = p.chromium.launch(**browser_options)
    pair = browser.new_context(viewport={"width": 390, "height": 844})
    pair.add_init_script(
        f"""localStorage.setItem('tt_auth', {json.dumps(json.dumps(fixture['owner']))});
localStorage.setItem('tt_onboarded', '1');
localStorage.setItem('tt_wedding_id', JSON.stringify({json.dumps(fixture['weddingId'])}));
localStorage.setItem('tt_wedding_date', JSON.stringify({json.dumps(fixture['date'])}));"""
    )
    pair_page = pair.new_page()
    pair_page.on("pageerror", lambda exc: result["pageErrors"].append(f"pair: {exc}"))
    pair_page.goto(f"{BASE}/wedding/guests", wait_until="domcontentloaded")
    expect(pair_page.get_by_text("Гости", exact=True).first).to_be_visible(timeout=15_000)
    pair_page.get_by_role("button", name="Добавить гостя").click()

    primary_input = pair_page.get_by_placeholder("Имя гостя или семьи")
    primary_input.fill(PRIMARY)
    pair_page.get_by_role("textbox", name="Второй человек семьи").fill(SECOND)
    add_card = primary_input.locator("xpath=ancestor::div[contains(@class,'card')][1]")
    add_card.get_by_role("button", name="Добавить", exact=True).click()
    expect(pair_page.get_by_text(PRIMARY, exact=True).first).to_be_visible(timeout=15_000)
    expect(pair_page.get_by_text(SECOND, exact=True).first).to_be_visible(timeout=15_000)
    pair_page.screenshot(path=str(OUT / "01-family-created.png"), full_page=True)
    result["steps"].append("pair-created-two-person-family-through-ui")

    auth_headers = {"authorization": f"Bearer {fixture['owner']['accessToken']}"}
    api = p.request.new_context(base_url=API, extra_http_headers=auth_headers)
    guests = checked(api.get(f"/weddings/{fixture['weddingId']}/guests"), 200, "guest list")
    family = [g for g in guests if g.get("name") in {PRIMARY, SECOND}]
    assert len(family) == 2, family
    party_ids = {g["partyId"] for g in family}
    assert len(party_ids) == 1, family
    primary = next(g for g in family if g["name"] == PRIMARY)
    companion = next(g for g in family if g["name"] == SECOND)
    assert primary["isPrimary"] is True and companion["isPrimary"] is False

    link = checked(
        api.post(f"/weddings/{fixture['weddingId']}/guests/{primary['id']}/invite-link"),
        200,
        "family invite link",
    )
    invite_url = link["url"]
    assert invite_url.startswith(f"{BASE}/i/"), "Invite must use the browser fixture's configured loopback origin"
    guests_after_link = checked(api.get(f"/weddings/{fixture['weddingId']}/guests"), 200, "guest list after link")
    family_after_link = [g for g in guests_after_link if g.get("partyId") == primary["partyId"]]
    assert [g["inviteUrl"] for g in family_after_link if g.get("inviteUrl")] == [invite_url]
    pair_page.goto(f"{BASE}/wedding/invites", wait_until="domcontentloaded")
    pair_page.get_by_role("button", name=f"Показать QR: {PRIMARY}", exact=True).click(timeout=15_000)
    expect(pair_page.get_by_role("img", name="QR именного приглашения", exact=True)).to_be_visible(timeout=15_000)
    pair_page.goto(f"{BASE}/wedding/guests", wait_until="domcontentloaded")
    result["steps"].append("one-family-invite-link-issued")

    for lang, invite, attending, decline, other, dietary, child, access in (
        ("ru", "Открыть приглашение", "Приду", "Не смогу", "Другое", "Ограничения по еде", "Потребности ребёнка", "Условия доступности"),
        ("en", "Open the invitation", "Attending", "Can’t make it", "Other", "Dietary restrictions", "Child’s needs", "Accessibility needs"),
    ):
        with browser.new_context() as keyboard:
            keyboard.add_init_script(f"localStorage.setItem('tt_lang', {json.dumps(lang)});")
            keyboard_page = keyboard.new_page()
            keyboard_page.on("pageerror", lambda exc: result["pageErrors"].append(f"keyboard: {exc}"))
            keyboard_page.goto(invite_url, wait_until="domcontentloaded")
            opener = keyboard_page.get_by_role("button", name=invite, exact=True)
            expect(opener).to_be_visible(timeout=15_000)
            ax = keyboard.new_cdp_session(keyboard_page)

            def accessible_attending_buttons():
                return sum(
                    node.get("role", {}).get("value") == "button"
                    and node.get("name", {}).get("value") == attending
                    and not node["ignored"]
                    for node in ax.send("Accessibility.getFullAXTree")["nodes"]
                )

            assert accessible_attending_buttons() == 0, f"covered RSVP in the accessibility tree ({lang})"
            opener.focus()
            keyboard_page.keyboard.press("Tab")
            assert not keyboard_page.evaluate(
                """() => document.activeElement.closest('#invite-story') !== null"""
            ), f"focus entered the covered invitation story ({lang})"
            opener.press("Enter")
            expect(keyboard_page.get_by_role("heading", level=1)).to_be_focused()
            assert accessible_attending_buttons() == 2, f"RSVP still excluded after opening ({lang})"
            ax.detach()
            first = member_card(keyboard_page, PRIMARY)
            second = member_card(keyboard_page, SECOND)
            for width in (320, 390, 480):
                keyboard_page.set_viewport_size({"width": width, "height": 844})
                yes = first.get_by_role("button", name=attending, exact=True)
                no = first.get_by_role("button", name=decline, exact=True)
                no.press("Space")
                keyboard_page.keyboard.press("Shift+Tab")
                expect(yes).to_be_focused()
                assert yes.evaluate("e => e.matches(':focus-visible') && parseFloat(getComputedStyle(e).outlineWidth) >= 2")
                keyboard_page.keyboard.press("Space")
                expect(yes).to_have_attribute("aria-pressed", "true")
                expect(second.get_by_role("button", name=attending, exact=True)).to_have_attribute("aria-pressed", "false")
                first.get_by_role("button", name=other, exact=True).press("Space")
                note = first.get_by_role("textbox", name=dietary, exact=True)
                keyboard_page.keyboard.press("Tab")
                expect(note).to_be_focused()
                keyboard_page.keyboard.press("Tab")
                expect(first.get_by_role("textbox", name=child, exact=True)).to_be_focused()
                keyboard_page.keyboard.press("Tab")
                expect(first.get_by_role("textbox", name=access, exact=True)).to_be_focused()
                assert keyboard_page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), f"overflow at {width}px ({lang})"
            result["steps"].append(f"family-keyboard-{lang}")

    guest = browser.new_context(viewport={"width": 390, "height": 844})
    guest_page = guest.new_page()
    guest_page.on("pageerror", lambda exc: result["pageErrors"].append(f"guest: {exc}"))
    guest_page.goto(invite_url, wait_until="domcontentloaded")
    guest_page.wait_for_url("**/invite", timeout=15_000)
    expect(guest_page.get_by_role("button", name="Открыть приглашение")).to_be_visible(timeout=15_000)
    guest_page.get_by_role("button", name="Открыть приглашение").click()

    first = member_card(guest_page, PRIMARY)
    second = member_card(guest_page, SECOND)
    first.get_by_role("button", name="Приду", exact=True).click()
    first.get_by_role("button", name="Без ограничений", exact=True).click()
    first.get_by_role("button", name="Нужен трансфер", exact=True).click()
    first.get_by_role("textbox", name="Условия доступности", exact=True).fill("Вход без ступеней E2E")
    second.get_by_role("button", name="Приду", exact=True).click()
    second.get_by_role("button", name="Вегетарианское", exact=True).click()
    second.get_by_role("button", name="Нужен трансфер", exact=True).click()
    second.get_by_role("textbox", name="Ограничения по еде", exact=True).fill("Без орехов E2E")
    second.get_by_role("textbox", name="Потребности ребёнка", exact=True).fill("Детский стульчик E2E")
    with guest_page.expect_response(lambda response: "/rsvp/" in response.url
                                    and not response.url.endswith("/events") and response.request.method == "GET"):
        guest_page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(first.get_by_role("textbox", name="Условия доступности", exact=True)).to_have_value("Вход без ступеней E2E")
    expect(second.get_by_role("textbox", name="Потребности ребёнка", exact=True)).to_have_value("Детский стульчик E2E")
    guest_token = guest_page.evaluate("localStorage.getItem('tt_guest_token')")
    assert guest_token and len(guest_token) > 10
    rsvp_url = f"{BASE}/api/rsvp/{guest_token}"
    saved_status = guest_page.locator("#main-rsvp").get_by_role("status").filter(
        has_text=re.compile(r"^Ответы семьи сохранены$")
    )
    save = guest_page.locator("#main-rsvp").get_by_role(
        "button", name=re.compile(r"^(Сохранить ответы семьи|Отправляем…|Проверить результат|Проверяем результат…)$")
    )
    refreshing = guest_page.get_by_text("Обновляем приглашение…", exact=True)
    held_reads = []
    held_writes = []
    post_requests = []

    def hold_family_requests(route):
        if route.request.method == "GET":
            held_reads.append(route)
        else:
            post_requests.append(route.request)
            held_writes.append(route)

    expect(saved_status).to_have_count(0)
    expect(save).to_be_enabled()
    guest_page.route(rsvp_url, hold_family_requests)
    try:
        # A focus-triggered read can start before React refreshes the button's props.
        with guest_page.expect_request(lambda r: r.url == rsvp_url and r.method == "GET"):
            save.evaluate("(button) => { window.dispatchEvent(new Event('focus')); button.click(); }")
        expect(refreshing).to_be_visible()
        with guest_page.expect_response(lambda r: r.url == rsvp_url and r.request.method == "GET") as focus_read:
            held_reads.pop(0).continue_()
        checked(focus_read.value, 200, "refresh before saving family RSVP")
        expect(save).to_be_enabled()
        assert not post_requests, "Saving must wait for the focus-triggered access check"
        with guest_page.expect_request(lambda r: r.url == rsvp_url and r.method == "POST"):
            save.press("Enter")
        expect(save).to_be_focused()
        expect(save).to_be_disabled()
        guest_page.keyboard.press("Enter")
        with guest_page.expect_response(lambda r: r.url == rsvp_url and r.request.method == "POST") as unavailable:
            held_writes.pop(0).fulfill(status=503, json={"error": {"code": "service_unavailable"}})
        assert unavailable.value.status == 503
        expect(save).to_have_text("Проверить результат")
        expect(first.get_by_role("textbox", name="Условия доступности", exact=True)).to_have_value("Вход без ступеней E2E")
        expect(save).to_be_enabled()
        expect(save).to_be_focused()
        assert len(post_requests) == 1, "Repeated Enter while saving sent an extra request"
        with guest_page.expect_request(lambda r: r.url == rsvp_url and r.method == "GET"):
            save.press("Enter")
        expect(save).to_have_text("Проверяем результат…")
        expect(save).to_be_focused()
        expect(save).to_be_disabled()
        with guest_page.expect_response(lambda r: r.url == rsvp_url and r.request.method == "GET") as outcome_read:
            held_reads.pop(0).continue_()
        checked(outcome_read.value, 200, "check the uncertain family RSVP")
        expect(guest_page.locator("#main-rsvp").get_by_role("status")).to_have_text(
            "Ответ пока не подтверждён. Проверьте выбор перед повторной отправкой."
        )
        expect(saved_status).to_have_count(0)
        expect(first.get_by_role("textbox", name="Условия доступности", exact=True)).to_have_value("Вход без ступеней E2E")
        assert len(post_requests) == 1, "Checking the result must not send another RSVP"
        expect(save).to_be_enabled()
        with guest_page.expect_request(lambda r: r.url == rsvp_url and r.method == "POST"):
            guest_page.keyboard.down("Enter")
        expect(save).to_be_focused()
        expect(save).to_be_disabled()
        # A focus refresh can return the old answers while the write is still pending.
        with guest_page.expect_request(lambda r: r.url == rsvp_url and r.method == "GET"):
            guest_page.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(refreshing).to_be_visible()
        with guest_page.expect_response(lambda r: r.url == rsvp_url and r.request.method == "GET") as previous_read:
            held_reads.pop(0).continue_()
        checked(previous_read.value, 200, "read previous family RSVP")
        expect(refreshing).to_have_count(0)
        expect(saved_status).to_have_count(0)
        with guest_page.expect_request(lambda r: r.url == rsvp_url and r.method == "GET"), \
                guest_page.expect_response(lambda r: r.url == rsvp_url and r.request.method == "POST") as family_write:
            held_writes.pop(0).continue_()
        checked(family_write.value, 200, "save family RSVP")
        expect(saved_status).to_be_visible(timeout=15_000)
        expect(save).to_be_focused()
        expect(save).to_be_disabled()
        expect(first.get_by_role("button", name="Приду", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(first.get_by_role("textbox", name="Условия доступности", exact=True)).to_have_value("Вход без ступеней E2E")
        expect(second.get_by_role("textbox", name="Потребности ребёнка", exact=True)).to_have_value("Детский стульчик E2E")
        assert held_reads, "Saved confirmation must precede the refreshed read"
        guest_page.keyboard.down("Enter")
        guest_page.keyboard.down("Space")
        with guest_page.expect_response(lambda r: r.url == rsvp_url and r.request.method == "GET") as after_write:
            held_reads.pop(0).continue_()
        checked(after_write.value, 200, "read saved family RSVP")
        expect(refreshing).to_have_count(0)
        expect(save).to_be_disabled()
        expect(save).to_be_focused()
        guest_page.keyboard.down("Enter")
        guest_page.keyboard.up("Enter")
        guest_page.keyboard.up("Space")
        expect(save).to_be_disabled()
        assert len(post_requests) == 2, "A held or repeated key sent an extra request"
    finally:
        for route in held_reads:
            route.continue_()
        for route in held_writes:
            route.abort()
        guest_page.unroute(rsvp_url, hold_family_requests)

    expect(guest_page.get_by_text("Что будете есть E2E?", exact=True)).to_be_visible(timeout=15_000)
    guest_page.screenshot(path=str(OUT / "02-family-rsvp.png"), full_page=True)
    guest_api = p.request.new_context(base_url=API)
    rsvp = checked(guest_api.get(f"/rsvp/{guest_token}"), 200, "family RSVP")
    by_name = {m["name"]: m for m in rsvp["members"]}
    assert by_name[PRIMARY]["status"] == "yes"
    assert by_name[SECOND]["status"] == "yes"
    assert by_name[PRIMARY].get("diet") is None
    assert by_name[SECOND].get("diet") == "vegetarian"
    assert by_name[PRIMARY]["accessibilityNeeds"] == "Вход без ступеней E2E"
    assert by_name[PRIMARY]["childNeeds"] is None
    assert by_name[SECOND]["childNeeds"] == "Детский стульчик E2E"
    assert by_name[SECOND]["dietNote"] == "Без орехов E2E"
    assert by_name[SECOND]["accessibilityNeeds"] is None
    pair_page.reload(wait_until="domcontentloaded")
    organizer_access = pair_page.get_by_text("Условия доступности · Вход без ступеней E2E", exact=True)
    expect(organizer_access).to_be_visible(timeout=15_000)
    expect(pair_page.get_by_text("Потребности ребёнка · Детский стульчик E2E", exact=True)).to_be_visible()
    pair.set_offline(True)
    expect(organizer_access).to_have_count(0)
    pair.set_offline(False)
    expect(organizer_access).to_be_visible(timeout=15_000)
    result["steps"].append("per-person-rsvp-saved")

    verify_rsvp_from_two_contexts(browser, guest_page, guest_api, guest_token, result["pageErrors"])
    result["steps"].append("family-rsvp-stale-transfer-preserved-newer-diet")

    menu_block = guest_page.get_by_text("Что будете есть E2E?", exact=True).locator(
        "xpath=ancestor::div[contains(@class,'rounded-[24px]')][1]"
    )
    first_menu = menu_block.get_by_text(PRIMARY, exact=True).first.locator("..")
    first_menu.get_by_role("button", name="Стейк E2E", exact=True).click()
    expect(menu_block.get_by_text(PRIMARY, exact=True)).to_be_visible(timeout=10_000)
    second_menu = menu_block.get_by_text(SECOND, exact=True).first.locator("..")
    second_menu.get_by_role("button", name="Паста E2E", exact=True).click()

    shuttle_block = guest_page.get_by_role("region", name="Трансфер", exact=True)
    first_bus = shuttle_block.get_by_text(PRIMARY, exact=True).first.locator("..")
    first_bus.get_by_role("button", name=re.compile("Автобус семьи E2E")).click()
    expect(shuttle_block.get_by_text(PRIMARY, exact=True)).to_be_visible(timeout=10_000)
    second_bus = shuttle_block.get_by_text(SECOND, exact=True).first.locator("..")
    second_bus.get_by_role("button", name=re.compile("Автобус семьи E2E")).click()

    hotel_block = guest_page.get_by_role("region", name="Где остановиться", exact=True)
    hotel_block.get_by_role("button", name=re.compile("Отель семьи E2E")).click()
    expect(hotel_block.get_by_text("Вы здесь", exact=True)).to_be_visible(timeout=10_000)
    guest_page.screenshot(path=str(OUT / "03-family-resources.png"), full_page=True)
    result["steps"].append("two-menu-votes-two-bus-seats-one-family-room")

    menu_state = checked(guest_api.get(f"/join/{guest_token}/menu-vote"), 200, "menu state")
    options = {o["name"]: o["id"] for o in menu_state["options"]}
    menu_members = {m["name"]: m["chosenOptionId"] for m in menu_state["members"]}
    assert menu_members[PRIMARY] == options["Стейк E2E"]
    assert menu_members[SECOND] == options["Паста E2E"]

    shuttle = checked(guest_api.get(f"/join/{guest_token}/shuttle"), 200, "shuttle state")
    shuttle_members = {m["name"]: m["myBusId"] for m in shuttle["members"]}
    assert shuttle_members == {PRIMARY: fixture["busId"], SECOND: fixture["busId"]}
    route = next(r for r in shuttle["routes"] if r["id"] == fixture["busId"])
    assert route["taken"] == 2

    hotels = checked(guest_api.get(f"/join/{guest_token}/hotels"), 200, "hotel state")
    target_hotel = next(h for h in hotels if h["id"] == fixture["hotelId"])
    assert target_hotel["mine"] is True and target_hotel["booked"] == 1

    guest_page.get_by_role("button", name="Подарки и складчина", exact=True).click()
    guest_page.wait_for_url("**/gifts", timeout=10_000)
    gift_name = guest_page.get_by_text("Подарок семьи E2E", exact=True)
    expect(gift_name).to_be_visible(timeout=15_000)
    gift_card = gift_name.locator("xpath=ancestor::div[contains(@class,'card')][1]")
    gift_card.get_by_role("button", name="Выбрать подарок", exact=True).click()
    confirmation = gift_card.get_by_role("group", name="Зарезервировать «Подарок семьи E2E»?", exact=True)
    confirmation.get_by_role("button", name="Подтвердить", exact=True).click()
    expect(gift_card.get_by_text("Вы зарезервировали этот подарок", exact=True)).to_be_visible(timeout=10_000)
    guest_page.screenshot(path=str(OUT / "04-family-gift.png"), full_page=True)

    gifts = checked(guest_api.get(f"/gifts/{guest_token}"), 200, "guest gifts")
    target_gift = next(g for g in gifts["gifts"] if g["id"] == fixture["giftId"])
    assert target_gift["reserved"] is True and target_gift["mine"] is True
    pair_wishlist = checked(api.get(f"/weddings/{fixture['weddingId']}/wishlist"), 200, "pair wishlist")
    pair_gift = next(g for g in pair_wishlist["gifts"] if g["id"] == fixture["giftId"])
    assert pair_gift["reserved"] is True
    assert guest_token not in json.dumps(pair_wishlist, ensure_ascii=False)
    result["steps"].append("one-shared-family-gift-reservation")

    verify_import_after_lost_response(pair_page, api, fixture["weddingId"])
    result["steps"].append("sc007-committed-import-response-lost-and-retried")

    pair_page.goto(f"{BASE}/wedding/invites", wait_until="domcontentloaded")
    family_row = pair_page.get_by_text(PRIMARY, exact=True).locator("xpath=..")
    family_row.get_by_role("button", name="Перевыпустить", exact=True).click()
    issue_api = f"{BASE}/api/weddings/{fixture['weddingId']}/guests/{primary['id']}/invite-link"
    with pair_page.expect_response(
        lambda response: response.url == issue_api and response.request.method == "POST"
    ) as reissued:
        family_row.get_by_role(
            "button", name="Точно перевыпустить? Гость потеряет ссылку и резерв подарка", exact=True
        ).click()
    replacement_url = checked(reissued.value, 200, "reissued invitation")["url"]
    assert replacement_url.startswith(f"{BASE}/i/") and replacement_url != invite_url

    with guest_page.expect_response(
        lambda response: response.url == rsvp_url and response.request.method == "GET"
    ) as revoked:
        guest_page.goto(f"{BASE}/invite", wait_until="domcontentloaded")
    assert revoked.value.status == 401
    expect(guest_page.get_by_role("alert")).to_have_text("Ссылка больше не действует")

    with browser.new_context() as new_guest:
        new_page = new_guest.new_page()
        new_page.on("pageerror", lambda exc: result["pageErrors"].append(f"reissued guest: {exc}"))
        invite_api = f"{BASE}/api/invite/{invite_url.rsplit('/', 1)[-1]}"
        with new_page.expect_response(
            lambda response: response.url == invite_api and response.request.method == "GET"
        ) as invalid_link:
            new_page.goto(invite_url, wait_until="domcontentloaded")
        assert invalid_link.value.status == 410
        expect(new_page.get_by_role("alert")).to_have_text("Ссылка больше не действует")
        expect(new_page.get_by_text("Попросите пару прислать новую ссылку.", exact=True)).to_be_visible()
        new_page.goto(replacement_url, wait_until="domcontentloaded")
        new_page.wait_for_url("**/invite", timeout=15_000)
        new_page.get_by_role("button", name="Открыть приглашение", exact=True).click()
        expect(member_card(new_page, PRIMARY)).to_be_visible()
        expect(member_card(new_page, SECOND)).to_be_visible()
    result["steps"].append("reissue-revoked-old-invite-and-session")

    assert result["pageErrors"] == [], result["pageErrors"]
    result["verified"] = {
        "familyMembers": 2,
        "inviteLinks": 1,
        "menuVotes": 2,
        "busSeats": 2,
        "hotelRooms": 1,
        "familyGiftReservations": 1,
    }

    (OUT / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
    api.dispose()
    guest_api.dispose()
    pair.close()
    guest.close()
    browser.close()

print(json.dumps(result, ensure_ascii=False))
