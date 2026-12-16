import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { hashCode } from '../src/auth/otp.js'
import { plural } from '../src/text/plural.js'
import { readCalendarImport } from '../src/catalog/calendar-import.js'

/**
 * Кабинет подрядчика: что он видит о своей занятости и что читает у пары.
 *
 * Перепроверка этапа 9 нашла две вещи. День, закрытый сделкой, кабинет
 * предлагал открыть: сервер отвечал 204 и ничего не менял, а тап выглядел
 * потерянным — теперь у дня есть `source`, и такой день на экране заблокирован.
 * И обновление о рассадке приходило со строкой «за столами 1 гостей»: подрядчик
 * читает её как поломку данных, а не как оговорку.
 */
const DB = process.env.TEST_DATABASE_URL
const live = Boolean(DB)

const SECRET_A = 'a'.repeat(48)
const SECRET_R = 'b'.repeat(48)

describe('склонение в строках сервера', () => {
  it('число и слово согласованы', () => {
    expect(`1 ${plural(1, 'гость', 'гостя', 'гостей')}`).toBe('1 гость')
    expect(`2 ${plural(2, 'гость', 'гостя', 'гостей')}`).toBe('2 гостя')
    expect(`5 ${plural(5, 'гость', 'гостя', 'гостей')}`).toBe('5 гостей')
    // Одиннадцать — не «один»: правило ловит именно этот случай.
    expect(`11 ${plural(11, 'гость', 'гостя', 'гостей')}`).toBe('11 гостей')
    expect(`21 ${plural(21, 'гость', 'гостя', 'гостей')}`).toBe('21 гость')
    expect(`22 ${plural(22, 'гость', 'гостя', 'гостей')}`).toBe('22 гостя')
  })
})

describe.skipIf(!live)('прод: календарь подрядчика и обновления от пар', () => {
  let app: FastifyInstance
  let counter = 0
  /* Префикс телефонов прогона перебирается до свободного (R-259): в общей
   * дев-базе сотня тысяч номеров `+79RRRRRRNNN` от прежних
   * прогонов, и случайный RUN иногда совпадает с занятым — тогда на
   * свежем номере прилетает 409 «wedding_exists». */
  let RUN = String(randomInt(100_000, 1_000_000))
  const IP = `198.18.${randomInt(0, 255)}.${randomInt(1, 254)}`

  beforeAll(async () => {
    app = await buildApp({
      env: 'test',
      databaseUrl: DB ?? null,
      redisUrl: null,
      corsOrigins: [],
      jwtAccessSecret: SECRET_A,
      jwtRefreshSecret: SECRET_R,
      policyVersion: '2026-09-02',
      otpMaxPerHourTotal: 1_000_000,
      otpMaxPerIpHour: 1_000_000,
    })
    await app.ready()
    for (let i = 0; i < 20; i++) {
      const { rows } = await app.db!.query('select 1 from users where phone like $1 limit 1', [`+79${RUN}%`])
      if (rows.length === 0) break
      RUN = String(randomInt(100_000, 1_000_000))
    }
  })

  afterAll(async () => {
    await app?.close()
  })

  const auth = (token: string) => ({ authorization: `Bearer ${token}` })
  const key = () => ({ 'idempotency-key': `k14-${RUN}-${++counter}` })

  async function newUser() {
    const phone = `+79${RUN}${String(counter++).padStart(3, '0')}`
    await app.inject({ method: 'POST', url: '/auth/otp', payload: { phone }, remoteAddress: IP })
    const { rows } = await app.db!.query<{ code_hash: string }>(
      'select code_hash from otp_codes where phone = $1 order by created_at desc limit 1',
      [phone],
    )
    let code = ''
    for (let i = 0; i < 10000; i++) {
      const c = String(i).padStart(4, '0')
      if (hashCode(SECRET_R, phone, c) === rows[0]!.code_hash) {
        code = c
        break
      }
    }
    const v = await app.inject({ method: 'POST', url: '/auth/otp/verify', payload: { phone, code } })
    const token = v.json().accessToken as string
    await app.inject({
      method: 'POST',
      url: '/users/me/consent',
      headers: auth(token),
      payload: { policyVersion: '2026-09-02' },
    })
    return { token }
  }

  async function newWedding() {
    const user = await newUser()
    const res = await app.inject({
      method: 'POST',
      url: '/weddings',
      headers: auth(user.token),
      payload: { partnerName: 'Тимур', date: '2027-06-14', city: { name: 'Уфа', region: 'Башкортостан' } },
    })
    expect(res.statusCode).toBe(201)
    return { ...user, weddingId: res.json().id as string }
  }

  async function newVendor() {
    const user = await newUser()
    const res = await app.inject({
      method: 'PUT',
      url: '/vendor/profile',
      headers: auth(user.token),
      payload: {
        name: `Студия ${RUN}-${counter}`,
        categoryId: 'florist',
        city: { name: 'Уфа', region: 'Башкортостан' },
      },
    })
    expect(res.statusCode).toBe(200)
    await app.inject({ method: 'POST', url: '/vendor/profile/publish', headers: auth(user.token) })
    return { ...user, vendorId: res.json().id as string }
  }

  async function book(w: { token: string; weddingId: string }, vendorId: string, status = 200) {
    const slots = (
      await app.inject({ method: 'GET', url: `/weddings/${w.weddingId}/slots`, headers: auth(w.token) })
    ).json() as { id: string; categoryId: string }[]
    const slot = slots.find((s) => s.categoryId === 'florist') ?? slots[0]!
    const res = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/slots/${slot.id}/book`,
      headers: { ...auth(w.token), ...key() },
      payload: { vendorId, price: { amount: 3_500_000, currency: 'RUB' } },
    })
    expect(res.statusCode, res.body).toBe(status)
    if (status === 409) expect(res.json().error.code).toBe('date_taken')
    return slot.id
  }

  const calendar = async (token: string, month: string) =>
    (await app.inject({ method: 'GET', url: `/vendor/calendar?month=${month}`, headers: auth(token) })).json() as {
      date: string
      status: string
      source?: string | null
      markedAt?: string
    }[]

  /* ── занятость: своя и от сделки ──────────────────────────────────── */
  it('ICS и внешние заказы сохраняют бронь, блокируют новую и не раскрывают данные события', async () => {
    const vendor = await newVendor()
    const blocked = await newVendor()
    const couple = await newWedding()
    const existing = await newWedding()
    await book(existing, vendor.vendorId)
    const ics = (event: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...event, 'END:VCALENDAR'].join('\r\n')
    const input = ics(['BEGIN:VTIMEZONE', 'TZID:Custom/Venue', 'BEGIN:STANDARD', 'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0300', 'TZOFFSETTO:+0300', 'END:STANDARD', 'END:VTIMEZONE',
      'BEGIN:VEVENT', 'DTSTART;TZID=Custom/Venue:20270614T000000', 'DTEND;TZID=Custom/Venue:20270615T000000',
      'SUMMARY:Hidden title', 'DESCRIPTION:Hidden note', 'ATTENDEE:mailto:private@example.test', 'END:VEVENT'])
    const importIcs = (token: string, calendar: string, timeZone = 'Europe/Moscow') => app.inject({
      method: 'PUT', url: '/vendor/calendar/import', headers: auth(token), payload: { calendar, timeZone },
    })
    expect((await importIcs(couple.token, input)).statusCode).toBe(403)
    expect((await importIcs(vendor.token, input)).json()).toEqual({ count: 1 })
    expect((await importIcs(blocked.token, input)).json()).toEqual({ count: 1 })
    expect((await importIcs(blocked.token, input, 'Wrong/Zone')).statusCode).toBe(422)
    expect((await importIcs(blocked.token, 'not a calendar')).statusCode).toBe(422)
    expect((await calendar(blocked.token, '2027-06')).map(d => [d.date, d.source])).toEqual([['2027-06-14', 'ics']])
    await book(couple, blocked.vendorId, 409)
    const publicCalendar = await app.inject({
      url: `/catalog/vendors/${blocked.vendorId}/availability?month=2027-06`, headers: auth(couple.token),
    })
    expect(publicCalendar.statusCode).toBe(200)
    expect(publicCalendar.json().busyDates).toEqual(['2027-06-14'])
    expect(publicCalendar.body).not.toMatch(/Hidden|private@example|ics/)
    const occupancy = await app.inject({
      url: `/catalog/vendors/${blocked.vendorId}/occupancy?from=2027-06-13T00:00:00Z&to=2027-06-16T00:00:00Z`,
      headers: auth(couple.token),
    })
    expect(occupancy.statusCode).toBe(200)
    expect(occupancy.json()).toMatchObject({
      state: 'busy',
      occupiedPeriods: [{ startsAt: '2027-06-13T21:00:00.000Z', endsAt: '2027-06-14T21:00:00.000Z', timeZone: null }],
    })
    expect(occupancy.body).not.toMatch(/Hidden|private@example|ics/)
    const exportMonth = (token: string) => app.inject({ url: '/vendor/calendar/export?month=2027-06', headers: auth(token) })
    expect((await exportMonth(couple.token)).statusCode).toBe(403)
    const exported = await exportMonth(vendor.token)
    expect(exported.statusCode, exported.body).toBe(200)
    expect(exported.headers['content-type']).toContain('text/calendar')
    expect(exported.headers['cache-control']).toContain('no-store')
    expect(exported.body).toContain('DTSTART;VALUE=DATE:20270614\r\nDTEND;VALUE=DATE:20270615')
    expect(exported.body).toContain('DTSTART:20270613T210000Z\r\nDTEND:20270614T210000Z')
    expect(readCalendarImport(exported.body)).toEqual([
      { kind: 'utc', start: '2027-06-13T21:00:00Z', end: '2027-06-14T21:00:00Z' },
      { kind: 'day', start: '2027-06-14', end: '2027-06-15' },
    ])
    for (const privateValue of [vendor.vendorId, existing.weddingId, 'Hidden', 'private@example', 'Тимур']) {
      expect(exported.body).not.toContain(privateValue)
    }

    const ext = '/vendor/calendar/external'
    const period = { start: '2027-06-17', end: '2027-06-19' }
    const manual = await app.inject({ method: 'POST', url: ext, headers: auth(vendor.token), payload: { periods: [period], timeZone: 'Europe/Moscow' } })
    expect(manual.json()).toEqual({ count: 1 })
    expect((await importIcs(vendor.token, ics([]))).json()).toEqual({ count: 0 })
    const updatedExport = await exportMonth(vendor.token)
    expect(updatedExport.body).toContain('DTSTART;VALUE=DATE:20270614')
    expect(updatedExport.body).not.toContain('DTSTART:20270613T210000Z')
    expect(updatedExport.body).toContain('DTSTART:20270616T210000Z')
    expect((await calendar(vendor.token, '2027-06')).map(d => [d.date, d.source])).toEqual([
      ['2027-06-14', 'deal'], ['2027-06-17', 'external'], ['2027-06-18', 'external'],
    ])
    expect((await app.inject({ url: ext, headers: auth(vendor.token) })).json()).toEqual([period])
    expect((await app.inject({ method: 'DELETE', url: ext + '?start=2027-06-17&end=2027-06-19', headers: auth(vendor.token) })).statusCode).toBe(204)
    expect((await calendar(vendor.token, '2027-06')).map(d => [d.date, d.source])).toEqual([['2027-06-14', 'deal']])
    expect((await importIcs(blocked.token, ics([]))).json()).toEqual({ count: 0 })
    await book(couple, blocked.vendorId)
  })

  it('серия ICS учитывает перенос и исключение, а ошибочный повторный импорт сохраняет прежние отметки', async () => {
    const vendor = await newVendor()
    const replace = (count: number) => app.inject({
      method: 'PUT', url: '/vendor/calendar/import', headers: auth(vendor.token), payload: {
        timeZone: 'UTC',
        calendar: ['BEGIN:VCALENDAR', 'VERSION:2.0',
          'BEGIN:VEVENT', 'UID:synthetic-series', 'DTSTART;VALUE=DATE:20270611',
          `RRULE:FREQ=WEEKLY;COUNT=${count}`, 'EXDATE;VALUE=DATE:20270618', 'END:VEVENT',
          'BEGIN:VEVENT', 'UID:synthetic-series', 'RECURRENCE-ID;VALUE=DATE:20270625',
          'DTSTART;VALUE=DATE:20270626', 'SUMMARY:Private notes', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'),
      },
    })
    const accepted = await replace(3)
    expect(accepted.statusCode, accepted.body).toBe(200)
    expect(accepted.json()).toEqual({ count: 2 })
    expect((await replace(501)).statusCode).toBe(422)
    expect((await calendar(vendor.token, '2027-06')).map(d => [d.date, d.source])).toEqual([
      ['2027-06-11', 'ics'], ['2027-06-26', 'ics'],
    ])
  })

  it('выдаёт и отзывает подписку, маскирует секрет и защищает от запоздалых действий', async () => {
    const vendor = await newVendor()
    const outsider = await newUser()
    const route = '/vendor/calendar/feed'
    const status = () => app.inject({ url: route, headers: auth(vendor.token) })
    const issue = (expectedRevision: string | null) => app.inject({ method: 'PUT', url: route,
      payload: { expectedRevision }, headers: auth(vendor.token) })
    const read = (token: string) => app.inject({ url: `/calendar-feed/${token}/availability.ics` })
    expect((await app.inject({ url: route, headers: auth(outsider.token) })).statusCode).toBe(403)
    for (const expectedRevision of ['', false, 0]) {
      const invalid = await app.inject({ method: 'PUT', url: route, payload: { expectedRevision }, headers: auth(vendor.token) })
      expect(invalid.statusCode).toBe(422)
    }
    expect((await status()).json()).toEqual({ enabled: false, revision: null })
    const race = await Promise.all([issue(null), issue(null)])
    expect(race.map(result => result.statusCode).sort()).toEqual([200, 409])
    const created = race.find(result => result.statusCode === 200)!
    const { token, revision } = created.json() as { token: string; revision: string }
    expect(created.headers['cache-control']).toContain('no-store')
    expect((await status()).json()).toEqual({ enabled: true, revision })
    const day = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
    const busy = await app.inject({ method: 'POST', url: '/vendor/calendar/busy', headers: auth(vendor.token),
      payload: { dates: [day], status: 'busy' } })
    expect(busy.statusCode, busy.body).toBe(204)
    const feed = await read(token)
    expect(feed.statusCode, feed.body).toBe(200)
    expect(feed.headers['content-type']).toContain('text/calendar')
    expect(feed.headers['cache-control']).toContain('no-store')
    expect(feed.body).toContain(`DTSTART;VALUE=DATE:${day.replaceAll('-', '')}`)
    expect(feed.body).not.toContain(vendor.vendorId)
    expect(feed.body.match(/^UID:.+$/gm)).toEqual((await read(token)).body.match(/^UID:.+$/gm))
    expect((await app.inject({ url: `/calendar-feed/${token}/wrong.ics` })).body).not.toContain(token)
    const rotated = (await issue(revision)).json() as { token: string; revision: string }
    expect(rotated.token).not.toBe(token)
    expect((await read(token)).statusCode).toBe(404)
    const removed = await app.inject({ method: 'DELETE', url: `${route}/${rotated.revision}`, headers: auth(vendor.token) })
    expect(removed.statusCode).toBe(204)
    expect((await read(rotated.token)).statusCode).toBe(404)
    expect((await issue(null)).statusCode).toBe(409)
    const disabled = (await status()).json() as { enabled: boolean; revision: string }
    expect(disabled.enabled).toBe(false)
    const beforeRace = (await issue(disabled.revision)).json() as { token: string }
    let pendingRead: ReturnType<typeof read> | undefined
    await app.db!.tx(async client => {
      const lock = await client.query<{ pid: number }>('select pg_backend_pid() pid from vendors where id=$1 for update', [vendor.vendorId])
      pendingRead = read(beforeRace.token)
      await vi.waitFor(async () => {
        const { rows } = await app.db!.query(
          "select 1 from pg_stat_activity where $1=any(pg_blocking_pids(pid)) and query like 'select id from vendors where id=%for share'",
          [lock.rows[0]!.pid],
        )
        expect(rows).toHaveLength(1)
      }, { timeout: 3000 })
      await client.query('update vendor_calendar_feeds set token_digest=null,revision=gen_random_uuid() where vendor_id=$1', [vendor.vendorId])
    })
    expect((await pendingRead!).statusCode).toBe(404)
    const afterRace = (await status()).json() as { revision: string }
    const reopened = (await issue(afterRace.revision)).json() as { token: string }
    expect((await read(reopened.token)).statusCode).toBe(200)
    await app.db!.query('update vendors set blocked_at=now() where id=$1', [vendor.vendorId])
    expect((await read(reopened.token)).statusCode).toBe(404)
    await app.db!.query('update vendors set blocked_at=null where id=$1', [vendor.vendorId])
    expect((await read(reopened.token)).statusCode).toBe(404)

    const afterBlock = (await status()).json() as { revision: string }
    const afterConsent = (await issue(afterBlock.revision)).json() as { token: string }
    const owner = (await app.db!.query<{ user_id: string }>('select user_id from vendors where id=$1', [vendor.vendorId])).rows[0]!
    await app.db!.query("update consents set policy_version='2026-09-01' where user_id=$1", [owner.user_id])
    expect((await read(afterConsent.token)).statusCode).toBe(404)
    const renewed = await app.inject({ method: 'POST', url: '/users/me/consent',
      headers: auth(vendor.token), payload: { policyVersion: '2026-09-02' } })
    expect(renewed.statusCode).toBe(201)
    expect((await read(afterConsent.token)).statusCode).toBe(200)
    const withdrawn = await app.inject({ method: 'DELETE', url: '/users/me/consent', headers: auth(vendor.token) })
    expect(withdrawn.statusCode).toBe(204)
    expect((await read(afterConsent.token)).statusCode).toBe(404)
    await app.db!.query('update users set deleted_at=null where id=$1', [owner.user_id])
    await app.db!.query("update consents set withdrawn_at=null where user_id=$1 and policy_version='2026-09-02'", [owner.user_id])
    expect((await read(afterConsent.token)).statusCode).toBe(404)
  })

  it('свободная дата появляется только после явного подтверждения владельца, истекает и уступает брони', async () => {
    const vendor = await newVendor()
    const other = await newVendor()
    const couple = await newWedding()
    const bookingDate = '2027-06-14'
    const expiringDate = '2027-06-20'
    const manualDate = '2027-06-21'
    const confirm = (token: string, dates: string[]) => app.inject({
      method: 'PUT', url: '/vendor/calendar/availability', headers: auth(token), payload: { dates },
    })

    expect(await calendar(vendor.token, '2027-06')).toEqual([])
    expect((await confirm(couple.token, [bookingDate])).statusCode).toBe(403)
    expect((await confirm(vendor.token, ['2027-06-31'])).statusCode).toBe(422)
    expect((await confirm(vendor.token, [bookingDate, expiringDate, manualDate, manualDate])).statusCode).toBe(204)
    expect(await calendar(vendor.token, '2027-06')).toEqual([bookingDate, expiringDate, manualDate].map(date => ({
      date, status: 'free', source: 'manual', markedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    })))
    expect(await calendar(other.token, '2027-06')).toEqual([])

    await app.db!.query(`update vendor_free_date_confirmations
      set confirmed_at=clock_timestamp()-interval '25 hours' where vendor_id=$1 and date=$2`, [vendor.vendorId, expiringDate])
    await book(couple, vendor.vendorId)
    expect((await confirm(vendor.token, [expiringDate, bookingDate])).statusCode).toBe(409)
    for (const status of ['busy', 'free']) {
      const changed = await app.inject({
        method: 'POST', url: '/vendor/calendar/busy', headers: auth(vendor.token), payload: { dates: [manualDate], status },
      })
      expect(changed.statusCode).toBe(204)
    }
    expect(await calendar(vendor.token, '2027-06')).toEqual([
      { date: bookingDate, status: 'busy', source: 'deal', markedAt: expect.any(String) },
    ])
  })

  it('каталог различает подтверждение даты, переговоры, занятость и неизвестность', async () => {
    const vendor = await newVendor()
    const couple = await newWedding()
    const heldWedding = await newWedding()
    const bookingDate = '2027-06-14'
    const expiredDate = '2027-06-20'
    const importedDate = '2027-06-21'
    const outsideMonth = '2027-07-01'
    const url = `/catalog/vendors/${vendor.vendorId}/availability`
    const read = async (month?: string) => {
      const response = await app.inject({ url: month ? `${url}?month=${month}` : url, headers: auth(couple.token) })
      expect(response.statusCode, response.body).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      return response.json<{ busyDates: string[]; holdDates: string[]; confirmedFreeDates: { date: string; expiresAt: string }[] }>()
    }
    expect((await app.inject({ url })).statusCode).toBe(401)
    expect(await read('2027-06')).toEqual({ busyDates: [], holdDates: [], confirmedFreeDates: [] })

    const confirmation = await app.inject({ method: 'PUT', url: '/vendor/calendar/availability', headers: auth(vendor.token),
      payload: { dates: [bookingDate, expiredDate, importedDate, outsideMonth] } })
    expect(confirmation.statusCode, confirmation.body).toBe(204)
    const ownerCalendar = await calendar(vendor.token, '2027-06')
    expect(ownerCalendar.map(({ date }) => date)).toEqual([bookingDate, expiredDate, importedDate])
    expect((await read('2027-06')).confirmedFreeDates).toEqual(ownerCalendar.map(({ date, markedAt }) => ({
      date, expiresAt: new Date(Date.parse(markedAt!) + 24 * 60 * 60 * 1000).toISOString(),
    })))
    expect((await read('2027-07')).confirmedFreeDates.map(({ date }) => date)).toEqual([outsideMonth])
    expect((await read()).confirmedFreeDates.map(({ date }) => date)).toEqual([bookingDate, expiredDate, importedDate, outsideMonth])
    await app.db!.query(`update vendor_free_date_confirmations set confirmed_at=now()-interval '24 hours'
      where vendor_id=$1 and date=$2`, [vendor.vendorId, expiredDate])

    const slots = await app.inject({ url: `/weddings/${heldWedding.weddingId}/slots`, headers: auth(heldWedding.token) })
    expect(slots.statusCode, slots.body).toBe(200)
    const heldSlot = slots.json<{ id: string; categoryId: string }[]>().find(slot => slot.categoryId === 'florist')!
    const holdingDealId = randomUUID()
    await app.db!.tx(async client => {
      await client.query(`insert into deals(id,wedding_id,slot_id,vendor_id,state,price,currency,negotiating_until)
        values($1,$2,$3,$4,'negotiating',100,'RUB',now()+interval '48 hours')`,
      [holdingDealId, heldWedding.weddingId, heldSlot.id, vendor.vendorId])
      await client.query('update slots set deal_id=$2 where id=$1', [heldSlot.id, holdingDealId])
    })
    const held = await read('2027-06')
    expect(held.holdDates).toEqual([bookingDate])
    expect(held.confirmedFreeDates.map(({ date }) => date)).toEqual([importedDate])

    await book(couple, vendor.vendorId)
    const imported = await app.inject({ method: 'POST', url: '/vendor/calendar/external', headers: auth(vendor.token),
      payload: { periods: [{ start: importedDate, end: '2027-06-22' }], timeZone: 'Europe/Moscow' } })
    expect(imported.statusCode, imported.body).toBe(200)
    expect(await read('2027-06')).toEqual({ busyDates: [bookingDate, importedDate], holdDates: [], confirmedFreeDates: [] })

    const resource = await app.inject({ method: 'POST', url: `/vendors/${vendor.vendorId}/resources`,
      headers: { ...auth(vendor.token), ...key() }, payload: { kind: 'equipment', label: 'Тестовая арка' } })
    expect(resource.statusCode, resource.body).toBe(200)
    const policy = await app.inject({ method: 'PATCH', url: `/vendors/${vendor.vendorId}/availability-policy`,
      headers: { ...auth(vendor.token), ...key() }, payload: { mode: 'resources', expectedRevision: '0' } })
    expect(policy.statusCode, policy.body).toBe(200)
    expect((await read('2027-07')).confirmedFreeDates).toEqual([])
  })

  it('день сделки помечен источником и не снимается, свой — снимается', async () => {
    const vendor = await newVendor()
    const w = await newWedding()
    await book(w, vendor.vendorId)

    await app.inject({
      method: 'POST',
      url: '/vendor/calendar/busy',
      headers: auth(vendor.token),
      payload: { dates: ['2027-06-20'], status: 'busy' },
    })

    const before = await calendar(vendor.token, '2027-06')
    expect(before).toEqual(
      expect.arrayContaining([
        { date: '2027-06-14', status: 'busy', source: 'deal', markedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) },
        { date: '2027-06-20', status: 'busy', source: 'manual', markedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) },
      ]),
    )

    // Снимаем оба дня одним запросом: свой уходит, день сделки остаётся.
    const freed = await app.inject({
      method: 'POST',
      url: '/vendor/calendar/busy',
      headers: auth(vendor.token),
      payload: { dates: ['2027-06-14', '2027-06-20'], status: 'free' },
    })
    expect(freed.statusCode).toBe(204)

    const after = await calendar(vendor.token, '2027-06')
    expect(after.map((d) => d.date)).toEqual(['2027-06-14'])
    expect(after).toEqual(before.filter(d => d.source === 'deal'))
  })

  it('закрытый день убирает подрядчика из выдачи на эту дату', async () => {
    const vendor = await newVendor()
    const reader = await newUser()
    /* Ищем по имени, а не листаем выдачу: в общей базе сотня опубликованных
       флористов от прошлых прогонов, и место в списке зависит от рейтинга. */
    const name = encodeURIComponent(`Студия ${RUN}`)
    await app.inject({
      method: 'POST',
      url: '/vendor/calendar/busy',
      headers: auth(vendor.token),
      payload: { dates: ['2027-08-08'], status: 'busy' },
    })

    const free = await app.inject({
      method: 'GET',
      url: `/catalog/vendors?q=${name}&date=2027-08-09&limit=100`,
      headers: auth(reader.token),
    })
    const busy = await app.inject({
      method: 'GET',
      url: `/catalog/vendors?q=${name}&date=2027-08-08&limit=100`,
      headers: auth(reader.token),
    })
    const ids = (r: typeof free) => (r.json().items as { id: string }[]).map((v) => v.id)
    expect(ids(free)).toContain(vendor.vendorId)
    expect(ids(busy)).not.toContain(vendor.vendorId)
  })

  /* ── правка анкеты не должна стирать то, чем она не занимается ────── */
  it('сохранение анкеты без портфолио оставляет портфолио на месте', async () => {
    const vendor = await newVendor()
    // Заводим портфолио и пакет так, как это сделает экран загрузки после S3.
    const withMedia = await app.inject({
      method: 'PUT',
      url: '/vendor/profile',
      headers: auth(vendor.token),
      payload: {
        name: `Студия ${RUN}-media`,
        categoryId: 'florist',
        city: { name: 'Уфа', region: 'Башкортостан' },
        portfolioUrls: ['https://cdn.example/1.jpg', 'https://cdn.example/2.jpg'],
        packages: [{ name: 'Букет невесты', price: { amount: 1_500_000, currency: 'RUB' } }],
      },
    })
    expect(withMedia.statusCode).toBe(200)
    expect(withMedia.json().gallery).toHaveLength(2)

    /* Мастер анкеты портфолио не редактирует и полей о нём не шлёт. Раньше это
       означало «стереть»: одно сохранение имени уносило все работы. */
    const renamed = await app.inject({
      method: 'PUT',
      url: '/vendor/profile',
      headers: auth(vendor.token),
      payload: {
        name: `Студия ${RUN}-переименована`,
        categoryId: 'florist',
        city: { name: 'Уфа', region: 'Башкортостан' },
        packages: [{ name: 'Букет невесты', price: { amount: 1_500_000, currency: 'RUB' } }],
      },
    })
    expect(renamed.statusCode).toBe(200)
    expect(renamed.json().name).toContain('переименована')
    expect(renamed.json().gallery).toHaveLength(2)
    expect(renamed.json().packages).toHaveLength(1)

    // Пустой список — это «очисти»: удалённый последний пакет должен уйти.
    const cleared = await app.inject({
      method: 'PUT',
      url: '/vendor/profile',
      headers: auth(vendor.token),
      payload: {
        name: `Студия ${RUN}-переименована`,
        categoryId: 'florist',
        city: { name: 'Уфа', region: 'Башкортостан' },
        packages: [],
      },
    })
    expect(cleared.json().packages).toEqual([])
    expect(cleared.json().gallery).toHaveLength(2)
  })

  /* ── обновления от пар ────────────────────────────────────────────── */
  it('обновление о рассадке приходит подрядчику и согласовано по числу', async () => {
    const vendor = await newVendor()
    const w = await newWedding()
    await book(w, vendor.vendorId)

    const guest = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/guests`,
      headers: auth(w.token),
      payload: { name: 'Ирина' },
    })
    const table = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/tables`,
      headers: auth(w.token),
      payload: { name: 'Стол 1', capacity: 10 },
    })
    await app.inject({
      method: 'PATCH',
      url: `/weddings/${w.weddingId}/guests/${guest.json().id}`,
      headers: auth(w.token),
      payload: { tableId: table.json().id },
    })

    const updates = await app.inject({ method: 'GET', url: '/vendor/updates', headers: auth(vendor.token) })
    expect(updates.statusCode).toBe(200)
    const seating = (updates.json() as { kind: string; text: string; id: string; ackAt: string | null }[]).find(
      (u) => u.kind === 'seating',
    )
    expect(seating).toBeDefined()
    // «за столами 1 гостей» читается как поломка данных.
    expect(seating!.text).toContain('1 гость')
    expect(seating!.ackAt).toBeNull()

    const ack = await app.inject({
      method: 'POST',
      url: `/vendor/updates/${seating!.id}/ack`,
      headers: auth(vendor.token),
    })
    expect(ack.statusCode).toBe(204)
    const after = (await app.inject({ method: 'GET', url: '/vendor/updates', headers: auth(vendor.token) })).json() as {
      id: string
      ackAt: string | null
    }[]
    expect(after.find((u) => u.id === seating!.id)!.ackAt).not.toBeNull()
  })
})
