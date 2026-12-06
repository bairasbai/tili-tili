import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { components } from '../src/contract/api.generated.js'
import { cateringSummary } from '../src/jobs/index.js'
import { rescheduleWedding } from '../src/wedding/reschedule.js'
import { issueWeddingReschedulePreview } from '../src/wedding/reschedule-preview.js'
import { AdditionalEventFixture, ok, YEAR, type Case } from './helpers/additionalEventFixture.js'

type Poll = components['schemas']['MenuPoll']
type Preview = components['schemas']['WeddingReschedulePreview']
type Performer = { dealId: string; scopeKey: string; revision: string | null; arrival: object | null; readiness: object | null }
const path = (w: Case, suffix = '') => `/weddings/${w.wedding}${suffix}`
const headers = (w: Case) => ({ authorization: `Bearer ${w.pair.token}` })
const code = (reply: { json<T>(): T }) => reply.json<{ error: { code: string } }>().error.code
const money = (amount: number) => ({ amount, currency: 'RUB' })

function transitionDates(month: number) {
  const transition = new Date(Date.UTC(YEAR, month, 0))
  transition.setUTCDate(transition.getUTCDate() - transition.getUTCDay())
  const next = transition.toISOString().slice(0, 10)
  transition.setUTCDate(transition.getUTCDate() - 1)
  return { old: transition.toISOString().slice(0, 10), next }
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('December audit: menu, Day X, rescheduling, budget', () => {
  const h = new AdditionalEventFixture()
  beforeAll(async () => { await h.start() })
  afterAll(async () => { await h.close() })

  function call(w: Case, method: 'GET' | 'PUT' | 'POST' | 'PATCH', suffix: string, payload?: object, extra = {}) {
    return h.app.inject({ method, url: path(w, suffix), payload, headers: { ...headers(w), ...extra } })
  }
  async function person(w: Case, name: string) {
    const { id } = ok<{ id: string }>(await call(w, 'POST', '/guests', { name }), 201)
    const { url } = ok<{ url: string }>(await call(w, 'POST', `/guests/${id}/invite-link`))
    const { guestToken } = ok<{ guestToken: string }>(await h.app.inject({ url: `/invite/${url.split('/').pop()}` }))
    return { id, guestToken }
  }
  async function rsvp(guestToken: string, status: 'yes' | 'no', notes = {}) {
    ok(await h.app.inject({ method: 'POST', url: `/rsvp/${guestToken}`, payload: { status, ...notes } }))
  }
  async function vote(guestToken: string, optionId: string) {
    ok(await h.app.inject({ method: 'POST', url: `/join/${guestToken}/menu-vote`, payload: { optionId } }))
  }

  it('A03 reuses saved dish IDs without a GET and arbitrates competing full replacements', async () => {
    const w = await h.fixture(), guest = await person(w, 'Гость с голосом')
    const save = (payload: object) => call(w, 'PUT', '/menu-poll', payload)
    const first = ok<Poll>(await save({ options: [{ name: 'Рыба' }] }))
    const fish = first.options[0]!
    await rsvp(guest.guestToken, 'yes')
    await vote(guest.guestToken, fish.id)
    // Deliberately no poll GET: use the canonical PUT response after a missed refresh.
    const second = ok<Poll>(await save({ revision: first.revision, options: [...first.options, { name: 'Овощи' }] }))
    expect(second).toMatchObject({ expectedPortions: 1, unselectedGuests: 0 })
    expect(second.options[0]).toMatchObject({ id: fish.id, votes: 1 })
    expect(second.revision).not.toBe(first.revision)

    const concurrent = await Promise.all(['Рис', 'Паста'].map(name =>
      save({ revision: second.revision, options: [...second.options, { name }] })))
    expect(concurrent.map(response => response.statusCode).sort()).toEqual([200, 409])
    const lost = concurrent.find(response => response.statusCode === 409)!
    expect(code(lost)).toBe('stale_menu_poll')
    const won = concurrent.find(response => response.statusCode === 200)!.json<Poll>()
    expect(won.options).toHaveLength(3)
    expect(won.options[0]).toMatchObject({ id: fish.id, votes: 1 })
    const blind = await save({ options: [{ name: 'Рыба' }] })
    expect(blind.statusCode).toBe(409)
    expect(code(blind)).toBe('stale_menu_poll')
    expect(ok<Poll>(await call(w, 'GET', '/menu-poll'))).toEqual(won)
    expect(ok<Poll>(await save({ revision: won.revision, options: won.options }))).toEqual(won)
    expect((await h.db.query('select option_id from menu_votes where guest_id=$1', [guest.id])).rows)
      .toEqual([{ option_id: fish.id }])
  })

  it('A08/A14 uses confirmed people and note-only diets in poll, planning, reminder and catering job', async () => {
    const w = await h.fixture()
    const { date } = (await h.db.query<{ date: string }>('select (current_date+14)::text as date')).rows[0]!
    ok(await call(w, 'PATCH', '', { date }))
    const attending = await person(w, 'Остаётся без выбора')
    const voted = await person(w, 'Подтвердил и выбрал')
    const declined = await person(w, 'Проголосовал и отказался')
    await rsvp(attending.guestToken, 'yes', { dietNote: 'Без орехов', transfer: 'need' })
    await rsvp(voted.guestToken, 'yes')
    await rsvp(declined.guestToken, 'yes')
    const saved = ok<Poll>(await call(w, 'PUT', '/menu-poll', { options: [{ name: 'Рыба' }] }))
    const fish = saved.options[0]!
    await vote(voted.guestToken, fish.id)
    await vote(declined.guestToken, fish.id)
    await rsvp(declined.guestToken, 'no')
    expect((await h.db.query('select option_id from menu_votes where guest_id=$1', [declined.id])).rows).toHaveLength(1)
    const poll = ok<Poll>(await call(w, 'GET', '/menu-poll'))
    expect(poll).toMatchObject({ revision: saved.revision, expectedPortions: 2, unselectedGuests: 1, options: [{ id: fish.id, votes: 1 }] })
    expect(ok(await call(w, 'GET', '/banquet-menu-summary'))).toEqual({
      confirmedGuests: 2, unselectedGuests: 1, guestsWithDietaryNotes: 1, dishes: [{ id: fish.id, name: 'Рыба', portions: 1 }],
    })
    const reminder = ok<{ recipients: number }>(await call(w, 'POST', '/menu-poll/remind', undefined,
      { 'idempotency-key': randomUUID() }), 202)
    expect(reminder.recipients).toBe(1)
    await cateringSummary(h.app)
    await cateringSummary(h.app)
    const notices = (await h.db.query<{ body: string }>(
      "select body from notifications where user_id=$1 and title='Сводка для кейтеринга'", [w.pair.id])).rows
    expect(notices).toEqual([{ body: 'Порций: 2 · по опросу: Рыба — 1 · особое питание: 1 · трансфер нужен: 1. Передайте кейтерингу с экрана меню' }])
  })

  it('A09 retains observations on no-op and editorial saves and starts a fresh context on every real change', async () => {
    const w = await h.fixture({ mainBooking: true })
    const coordination = async () => ok<{ performers: Performer[] }>(await call(w, 'GET', '/dayx/coordination'))
      .performers.find(p => p.dealId === w.mainDeal)!
    const modify = async (payload: object) => {
      const events = await call(w, 'GET', '/events')
      expect(events.statusCode, events.body).toBe(200)
      const etag = events.headers.etag as string
      const saved = await call(w, 'PATCH', `/events/${w.mainEvent.id}`, payload, { 'if-match': etag })
      expect(saved.statusCode, saved.body).toBe(200)
      return { previous: etag, current: saved.headers.etag }
    }
    const first = await coordination()
    const patchStatus = (value: object) => call(w, 'PATCH', `/dayx/coordination/${first.dealId}`, value)
    const observed = ok<Performer>(await patchStatus({ scopeKey: first.scopeKey, expectedRevision: null, arrived: true, ready: true }))
    expect(observed).toMatchObject({ arrival: expect.any(Object), readiness: expect.any(Object) })
    const unchanged = await modify({ name: w.mainEvent.name + ' ', date: w.mainEvent.date,
      timeZone: w.mainEvent.timeZone, location: w.mainEvent.location })
    expect(unchanged.current).toBe(unchanged.previous)
    expect(await coordination()).toMatchObject(observed)
    const renamed = await modify({ name: 'Новая редакция названия' })
    expect(renamed.current).not.toBe(renamed.previous)
    expect(await coordination()).toMatchObject({ scopeKey: observed.scopeKey, arrival: observed.arrival, readiness: observed.readiness })
    const seen = new Set([observed.scopeKey])
    for (const patch of [
      { date: `${YEAR}-06-15` }, { date: w.mainEvent.date },
      { timeZone: 'Europe/Berlin' }, { timeZone: w.mainEvent.timeZone },
      { location: 'Новая площадка' }, { location: w.mainEvent.location },
    ]) {
      await modify(patch)
      const current = await coordination()
      expect(seen.has(current.scopeKey)).toBe(false)
      expect(current).toMatchObject({ revision: null, arrival: null, readiness: null })
      seen.add(current.scopeKey)
    }
    const stale = await patchStatus({ scopeKey: observed.scopeKey, expectedRevision: observed.revision, arrived: true })
    expect(stale.statusCode).toBe(409)
    expect(code(stale)).toBe('dayx_coordination_changed')
    expect((await h.db.query('select scope_key from dayx_vendor_status where deal_id=$1', [first.dealId])).rows)
      .toEqual([{ scope_key: observed.scopeKey }])
  })

  async function block(w: Case, startsAt: string, { fixed = false, independent = false }: { fixed?: boolean; independent?: boolean } = {}) {
    const id = randomUUID()
    await h.db.query(`insert into timeline_events(id,wedding_id,program_event_id,name,starts_at,ends_at,duration_minutes,fixed)
      values($1,$2,$3,'Синтетический блок',$4::timestamptz,$4::timestamptz+interval '90 minutes',90,$5)`,
    [id, w.wedding, independent ? w.event.id : w.mainEvent.id, startsAt, fixed])
    return id
  }
  async function actualStart(id: string) {
    return (await h.db.query<{ starts_at: Date; minutes: number }>(
      'select starts_at,extract(epoch from ends_at-starts_at)::int/60 as minutes from timeline_events where id=$1', [id])).rows[0]!
  }

  it.each([
    { month: 3, early: '07:00', earlyAfter: '06:00', anomaly: '01:30', anomalyAfter: '01:30' },
    { month: 10, early: '06:00', earlyAfter: '07:00', anomaly: '00:30', anomalyAfter: '01:30' },
  ])('A10 preview and confirm preserve Berlin local time across month $month DST, with fixed and independent blocks', async scenario => {
    const w = await h.fixture(), { old, next } = transitionDates(scenario.month)
    ok(await call(w, 'PATCH', '', { date: old, tz: 'Europe/Berlin' }))
    const main = await block(w, `${old}T${scenario.early}:00Z`)
    // Berlin 02:30 advances by the gap in March and chooses the later occurrence in October.
    const anomaly = await block(w, `${old}T${scenario.anomaly}:00Z`)
    const fixed = await block(w, `${old}T12:00:00Z`, { fixed: true })
    const independent = await block(w, `${old}T16:00:00Z`, { independent: true })
    const preview = ok<Preview>(await call(w, 'POST', '/reschedule/preview', { date: next }))
    expect(preview).toMatchObject({ currentDate: old, newDate: next, canConfirm: true, timeZone: 'Europe/Berlin' })
    const expected = [[main, scenario.earlyAfter], [anomaly, scenario.anomalyAfter]] as const
    for (const [id, time] of expected) {
      const projected = preview.timeline.find(row => row.id === id)!
      expect(new Date(projected.afterStart!).toISOString()).toBe(`${next}T${time}:00.000Z`)
      expect(Date.parse(projected.afterEnd!) - Date.parse(projected.afterStart!)).toBe(90 * 60_000)
    }
    expect(preview.timeline.some(row => row.id === fixed || row.id === independent)).toBe(false)
    ok(await call(w, 'POST', '/reschedule', { date: next, previewToken: preview.previewToken }, { 'idempotency-key': randomUUID() }))
    for (const [id, time] of expected) {
      const actual = await actualStart(id)
      expect(actual.starts_at.toISOString()).toBe(`${next}T${time}:00.000Z`)
      expect(actual.minutes).toBe(90)
    }
    expect((await actualStart(fixed)).starts_at.toISOString()).toBe(`${old}T12:00:00.000Z`)
    expect((await actualStart(independent)).starts_at.toISOString()).toBe(`${old}T16:00:00.000Z`)
  })

  it('A10 simultaneous date and zone patch uses the new zone for the same wall-clock start', async () => {
    const w = await h.fixture(), { old, next } = transitionDates(3)
    ok(await call(w, 'PATCH', '', { date: old, tz: 'Europe/Berlin' }))
    const scheduled = await block(w, `${old}T07:00:00Z`)
    ok(await call(w, 'PATCH', '', { date: next, tz: 'Asia/Yekaterinburg' }))
    expect((await actualStart(scheduled)).starts_at.toISOString()).toBe(`${next}T03:00:00.000Z`)
  })

  it('A10 blocks preview and apply for an inherited orphan end checked by the historical NOT VALID constraint', async () => {
    const w = await h.fixture(), orphan = randomUUID(), oldEnd = `${YEAR}-06-14T08:15:00.000Z`
    const target = `${YEAR}-06-15`
    await h.db.tx(async client => {
      const currentWedding = async () => (await client.query('select date::text,timeline_version::text from weddings where id=$1',
        [w.wedding])).rows
      const before = await currentWedding()
      // The pre-176190 row can survive ADD CHECK NOT VALID. Rehearse the
      // exact check on a transaction-local historical relation.
      const { rows: [constraint] } = await client.query<{ definition: string }>(`
        select pg_get_constraintdef(oid) as definition from pg_constraint
        where conrelid='public.timeline_events'::regclass and conname='timeline_interval_valid'`)
      expect(constraint?.definition).toMatch(/^CHECK /)
      await client.query('create temporary table timeline_events (like public.timeline_events including defaults) on commit drop')
      await client.query(`insert into pg_temp.timeline_events(id,wedding_id,program_event_id,name,ends_at)
        values($1,$2,$3,'Блок из старой базы',$4)`, [orphan, w.wedding, w.mainEvent.id, oldEnd])
      await client.query(`alter table pg_temp.timeline_events add constraint timeline_interval_valid
        ${constraint!.definition.replace(/ NOT VALID$/, '')} not valid`)
      const { rows: [guard] } = await client.query<{ convalidated: boolean }>(`
        select convalidated from pg_constraint where conrelid='pg_temp.timeline_events'::regclass
        and conname='timeline_interval_valid'`)
      expect(guard?.convalidated).toBe(false)
      const preview = () => issueWeddingReschedulePreview(client,
        { weddingId: w.wedding, date: target, userId: w.pair.id, sessionId: w.pair.sid }, 'synthetic historical interval key')
      const refused = { statusCode: 409, code: 'reschedule_timeline_invalid_interval', fields: { blockId: orphan } }
      await expect(preview()).rejects.toMatchObject(refused)
      await expect(rescheduleWedding(client, w.wedding, target, w.pair.id)).rejects.toMatchObject(refused)
      expect(await currentWedding()).toEqual(before)
      const { rows } = await client.query<{ starts_at: Date | null; ends_at: Date }>(
        'select starts_at,ends_at from pg_temp.timeline_events where id=$1', [orphan],
      )
      expect(rows).toEqual([{ starts_at: null, ends_at: new Date(oldEnd) }])
      await client.query('delete from pg_temp.timeline_events where id=$1', [orphan])
      expect(await preview()).toMatchObject({ newDate: target, canConfirm: true })
    })
    expect((await h.db.query('select id from public.timeline_events where id=$1', [orphan])).rows).toEqual([])
  })

  it('A21 computes exact budget totals through the JSON integer boundary and reports explicit overflow', async () => {
    const w = await h.fixture(), max = Number.MAX_SAFE_INTEGER
    const item = async (amount: number, categoryId: string) => ok<{ id: string }>(await call(w, 'POST', '/budget/items',
      { title: 'Синтетическая статья', categoryId, amount: money(amount) }, { 'idempotency-key': randomUUID() }), 201)
    const first = await item(max - 2, 'b1')
    await item(2, 'b2')
    expect(ok(await call(w, 'GET', '/budget'))).toMatchObject({ spent: money(max),
      categories: expect.arrayContaining([expect.objectContaining({ id: 'b1', committed: money(max - 2) })]) })
    await item(2, 'b2')
    const overflow = await call(w, 'GET', '/budget')
    expect(overflow.statusCode).toBe(409)
    expect(code(overflow)).toBe('money_out_of_range')
    expect((await h.db.query<{ total: string }>('select sum(amount)::text as total from budget_items where wedding_id=$1',
      [w.wedding])).rows).toEqual([{ total: (BigInt(max) + 2n).toString() }])
    const removed = await h.app.inject({ method: 'DELETE', url: path(w, `/budget/items/${first.id}`), headers: headers(w) })
    expect(removed.statusCode).toBe(204)
    expect(ok(await call(w, 'GET', '/budget'))).toMatchObject({ spent: money(4) })
  })
})
