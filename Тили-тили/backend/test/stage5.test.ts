import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { hashCode } from '../src/auth/otp.js'
import { personCount } from '../src/routes/guests.js'
import { TASK_TEMPLATE } from '../src/wedding/templates.js'
import type { components } from '../src/contract/api.generated.js'

const DB = process.env.TEST_DATABASE_URL
const live = Boolean(DB)

const SECRET_A = 'a'.repeat(48)
const SECRET_R = 'b'.repeat(48)
type MenuPoll = components['schemas']['MenuPoll']

describe.skipIf(!live)('этап 5: гости, RSVP, рассадка, логистика, меню, альбом', () => {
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

  const nextPhone = () => `+79${RUN}${String(++counter).padStart(3, '0')}`
  const auth = (token: string) => ({ authorization: `Bearer ${token}` })
  const idem = (token: string) => ({ ...auth(token), 'idempotency-key': randomUUID() })

  async function readCode(phone: string): Promise<string> {
    const { rows } = await app.db!.query<{ code_hash: string }>(
      'select code_hash from otp_codes where phone = $1 order by created_at desc limit 1',
      [phone],
    )
    for (let i = 0; i < 10000; i++) {
      const c = String(i).padStart(4, '0')
      if (hashCode(SECRET_R, phone, c) === rows[0]!.code_hash) return c
    }
    throw new Error('код не подобрался')
  }

  async function newWedding() {
    const phone = nextPhone()
    await app.inject({ method: 'POST', url: '/auth/otp', payload: { phone }, remoteAddress: IP })
    const v = await app.inject({
      method: 'POST',
      url: '/auth/otp/verify',
      payload: { phone, code: await readCode(phone) },
    })
    const token = v.json().accessToken as string
    await app.inject({
      method: 'POST',
      url: '/users/me/consent',
      headers: auth(token),
      payload: { policyVersion: '2026-09-02' },
    })
    const w = await app.inject({
      method: 'POST',
      url: '/weddings',
      headers: auth(token),
      payload: {
        partnerName: 'Тимур',
        date: '2027-06-14',
        city: { name: 'Уфа', region: 'Башкортостан' },
        budgetTotal: { amount: 150_000_000, currency: 'RUB' },
      },
    })
    return { token, weddingId: w.json().id as string }
  }

  /** Гость с персональным токеном — так, как его получает живой человек. */
  async function newGuest(w: { token: string; weddingId: string }, name = 'Ольга', plusOne = false) {
    const created = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/guests`,
      headers: auth(w.token),
      payload: { name, plusOne },
    })
    expect(created.statusCode).toBe(201)
    const guestId = created.json().id as string

    const link = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/guests/${guestId}/invite-link`,
      headers: auth(w.token),
    })
    expect(link.statusCode).toBe(200)
    const code = (link.json().url as string).split('/').pop()!
    const exchanged = await app.inject({ method: 'GET', url: `/invite/${code}` })
    expect(exchanged.statusCode).toBe(200)
    return { guestId, token: exchanged.json().guestToken as string, code }
  }

  /* ── гости и токен ────────────────────────────────────────────────── */
  it('сырой токен гостя паре не отдаётся', async () => {
    const w = await newWedding()
    const guest = await newGuest(w)
    const list = await app.inject({
      method: 'GET',
      url: `/weddings/${w.weddingId}/guests`,
      headers: auth(w.token),
    })
    expect(list.statusCode).toBe(200)
    // Пара увидела бы резерв подарка гостя, открыв его страницу (ERR-0019).
    expect(list.body).not.toContain(guest.token)
    expect(list.body).not.toContain('rsvpToken')
    expect(list.json()[0].inviteUrlUsed).toBe(true)
  })

  it('одноразовая ссылка гаснет после обмена — за окном повтора', async () => {
    const w = await newWedding()
    const guest = await newGuest(w)
    /* Внутри десяти минут тот же код отдаёт тот же токен: медленная сеть
       гасила ссылку впустую (ERR-0220, D3-07). За окном — 410. */
    const soon = await app.inject({ method: 'GET', url: `/invite/${guest.code}` })
    expect(soon.statusCode).toBe(200)
    expect(soon.json().guestToken).toBe(guest.token)
    await app.db!.query("update guest_invite_codes set used_at = now() - interval '11 minutes' where code = $1", [guest.code])
    const again = await app.inject({ method: 'GET', url: `/invite/${guest.code}` })
    expect(again.statusCode).toBe(410)
  })

  it('перевыпуск ссылки гасит прежнюю', async () => {
    const w = await newWedding()
    const created = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/guests`,
      headers: auth(w.token),
      payload: { name: 'Катя' },
    })
    const guestId = created.json().id as string
    const first = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/guests/${guestId}/invite-link`,
      headers: auth(w.token),
    })
    const firstCode = (first.json().url as string).split('/').pop()!
    await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/guests/${guestId}/invite-link`,
      headers: auth(w.token),
    })
    // Старая ссылка могла уйти не туда — она обязана перестать работать.
    expect((await app.inject({ method: 'GET', url: `/invite/${firstCode}` })).statusCode).toBe(410)
  })

  it('показывает новую действующую ссылку после открытия прежней и скрывает просроченный код', async () => {
    const w = await newWedding()
    const guest = await newGuest(w)
    const guestList = `/weddings/${w.weddingId}/guests`
    const read = async () => {
      const reply = await app.inject({ url: guestList, headers: auth(w.token) })
      expect(reply.statusCode).toBe(200)
      return reply.json<{ id: string; inviteUrl: string | null; inviteUrlUsed: boolean }[]>().find(row => row.id === guest.guestId)
    }
    expect(await read()).toMatchObject({ inviteUrl: null, inviteUrlUsed: true })
    const issued = await app.inject({ method: 'POST', url: `${guestList}/${guest.guestId}/invite-link`, headers: auth(w.token) })
    expect(issued.statusCode).toBe(200)
    const url = issued.json<{ url: string }>().url
    expect(url).not.toContain(guest.code)
    expect(await read()).toMatchObject({ inviteUrl: url, inviteUrlUsed: true })
    await app.db!.query(`update guest_invite_codes set issued_at=now()-interval '2 hours', expires_at=now()-interval '1 hour'
      where code=$1`, [url.split('/').pop()])
    expect(await read()).toMatchObject({ inviteUrl: null, inviteUrlUsed: true })
  })

  it('гость отвечает на приглашение без аккаунта', async () => {
    const w = await newWedding()
    const guest = await newGuest(w, 'Ольга', true)

    const page = await app.inject({ method: 'GET', url: `/rsvp/${guest.token}` })
    expect(page.statusCode).toBe(200)
    expect(page.json()).toMatchObject({ guestName: 'Ольга', status: 'pending' })
    // Гость видит свою свадьбу, но не список остальных гостей и не бюджет.
    expect(page.body).not.toContain('budget')
    expect(page.body).not.toContain('guests')

    const answer = await app.inject({
      method: 'POST',
      url: `/rsvp/${guest.token}`,
      payload: { status: 'yes', plusOne: true, diet: 'vegetarian', transfer: 'need' },
    })
    expect(answer.statusCode).toBe(200)

    const list = await app.inject({
      method: 'GET',
      url: `/weddings/${w.weddingId}/guests`,
      headers: auth(w.token),
    })
    const people = list.json() as { name: string; status: string; plusOne: boolean; diet: string | null; transfer: string | null }[]
    expect(people).toHaveLength(2)
    expect(people.find((p) => p.name === 'Ольга')).toMatchObject({ status: 'yes', plusOne: true, diet: 'vegetarian', transfer: 'need' })
    expect(people.find((p) => p.name !== 'Ольга')).toMatchObject({ status: 'pending' })
  })

  it('чужой токен не открывает страницу', async () => {
    const res = await app.inject({ method: 'GET', url: '/rsvp/выдуманный-токен' })
    expect(res.statusCode).toBe(401)
  })

  /* ── рассадка ─────────────────────────────────────────────────────── */
  it('состав стола вычисляется из назначений, а не хранится', async () => {
    const w = await newWedding()
    const a = await newGuest(w, 'Ольга')
    const b = await newGuest(w, 'Денис')
    const table = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/tables`,
      headers: auth(w.token),
      payload: { name: 'Стол 1', capacity: 6 },
    })
    expect(table.statusCode).toBe(201)
    const tableId = table.json().id as string

    await app.inject({
      method: 'PATCH',
      url: `/weddings/${w.weddingId}/guests/${a.guestId}`,
      headers: auth(w.token),
      payload: { tableId },
    })

    const seating = await app.inject({
      method: 'GET',
      url: `/weddings/${w.weddingId}/tables`,
      headers: auth(w.token),
    })
    expect(seating.json()[0].guestIds).toEqual([a.guestId])

    // Пересадка не оставляет человека за двумя столами (ERR-0016).
    const second = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/tables`,
      headers: auth(w.token),
      payload: { name: 'Стол 2' },
    })
    await app.inject({
      method: 'PATCH',
      url: `/weddings/${w.weddingId}/guests/${a.guestId}`,
      headers: auth(w.token),
      payload: { tableId: second.json().id },
    })
    const after = await app.inject({
      method: 'GET',
      url: `/weddings/${w.weddingId}/tables`,
      headers: auth(w.token),
    })
    const seats = (after.json() as { guestIds: string[] }[]).flatMap((t) => t.guestIds)
    expect(seats.filter((id) => id === a.guestId)).toHaveLength(1)
    expect(seats).not.toContain(b.guestId)
  })

  it('стол чужой свадьбы гостю не назначить', async () => {
    const mine = await newWedding()
    const other = await newWedding()
    const guest = await newGuest(mine)
    const table = await app.inject({
      method: 'POST',
      url: `/weddings/${other.weddingId}/tables`,
      headers: auth(other.token),
      payload: { name: 'Чужой' },
    })
    const res = await app.inject({
      method: 'PATCH',
      url: `/weddings/${mine.weddingId}/guests/${guest.guestId}`,
      headers: auth(mine.token),
      payload: { tableId: table.json().id },
    })
    expect(res.statusCode).toBe(404)
  })

  /* ── главный критерий: места в автобусе ───────────────────────────── */
  it('21 параллельная запись в автобус на 20 мест — ровно 20 успешных', async () => {
    const w = await newWedding()
    const bus = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/logistics/buses`,
      headers: auth(w.token),
      payload: { name: 'Автобус №1', from: 'Гостиный двор', time: '14:30', seats: 20 },
    })
    expect(bus.statusCode).toBe(201)
    const busId = bus.json().id as string

    const guests = []
    for (let i = 0; i < 21; i++) guests.push(await newGuest(w, `Гость ${i}`))

    const results = await Promise.all(
      guests.map((g) =>
        app.inject({
          method: 'POST',
          url: `/join/${g.token}/shuttle`,
          headers: { 'idempotency-key': randomUUID() },
          payload: { busId },
        }),
      ),
    )
    const ok = results.filter((r) => r.statusCode === 200)
    const full = results.filter((r) => r.statusCode === 409)
    expect(ok).toHaveLength(20)
    expect(full).toHaveLength(1)
    expect(full[0]!.json().error.code).toBe('bus_full')

    const { rows } = await app.db!.query<{ taken: number; booked: string }>(
      `select b.taken, (select count(*)::text from bus_bookings k where k.bus_id = b.id) as booked
         from bus_routes b where b.id = $1`,
      [busId],
    )
    // Счётчик и число записей обязаны совпадать: расхождение означает,
    // что кто-то едет без места или место пропало.
    expect(rows[0]!.taken).toBe(20)
    expect(Number(rows[0]!.booked)).toBe(20)
  })

  it('повторная запись в тот же автобус не занимает второе место', async () => {
    const w = await newWedding()
    const bus = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/logistics/buses`,
      headers: auth(w.token),
      payload: { name: 'Автобус', seats: 5 },
    })
    const busId = bus.json().id as string
    const guest = await newGuest(w)

    for (let i = 0; i < 3; i++) {
      const res = await app.inject({
        method: 'POST',
        url: `/join/${guest.token}/shuttle`,
        headers: { 'idempotency-key': randomUUID() },
        payload: { busId },
      })
      expect(res.statusCode).toBe(200)
    }
    const { rows } = await app.db!.query<{ taken: number }>('select taken from bus_routes where id = $1', [busId])
    expect(rows[0]!.taken).toBe(1)
  })

  /* ── главный критерий: голос за блюдо ─────────────────────────────── */
  it('повтор menu-vote меняет голос, а сумма не растёт', async () => {
    const w = await newWedding()
    const poll = await app.inject({
      method: 'PUT',
      url: `/weddings/${w.weddingId}/menu-poll`,
      headers: auth(w.token),
      payload: {
        question: 'Что будете на горячее?',
        options: [{ name: 'Рыба', icon: '🐟' }, { name: 'Мясо', icon: '🥩' }],
      },
    })
    expect(poll.statusCode).toBe(200)
    const [fish, meat] = poll.json().options as { id: string }[]
    const guest = await newGuest(w)

    for (const optionId of [fish!.id, meat!.id, fish!.id]) {
      const res = await app.inject({
        method: 'POST',
        url: `/join/${guest.token}/menu-vote`,
        payload: { optionId },
      })
      expect(res.statusCode).toBe(200)
    }

    const result = await app.inject({
      method: 'GET',
      url: `/weddings/${w.weddingId}/menu-poll`,
      headers: auth(w.token),
    })
    const options = result.json().options as { id: string; votes: number }[]
    expect(options.reduce((a, o) => a + o.votes, 0)).toBe(1)
    expect(options.find((o) => o.id === fish!.id)!.votes).toBe(1)
    expect(options.find((o) => o.id === meat!.id)!.votes).toBe(0)
  })

  it('блюда чужого опроса выбрать нельзя', async () => {
    const mine = await newWedding()
    const other = await newWedding()
    const poll = await app.inject({
      method: 'PUT',
      url: `/weddings/${other.weddingId}/menu-poll`,
      headers: auth(other.token),
      payload: { options: [{ name: 'Чужое' }] },
    })
    const guest = await newGuest(mine)
    const res = await app.inject({
      method: 'POST',
      url: `/join/${guest.token}/menu-vote`,
      payload: { optionId: poll.json().options[0].id },
    })
    expect(res.statusCode).toBe(404)
  })

  it('конкурирующий PUT сохраняет один список, выданные id и уже принятые голоса', async () => {
    const wedding = await newWedding()
    const url = `/weddings/${wedding.weddingId}/menu-poll`
    const headers = auth(wedding.token)
    const started = await app.inject({
      method: 'PUT', url, headers, payload: { options: [{ name: 'Рыба', icon: '🐟' }] },
    })
    expect(started.statusCode).toBe(200)
    const { revision, options: [fish] } = started.json<MenuPoll>()
    expect(fish).toBeDefined()
    expect(revision).toMatch(/^[0-9a-f]{64}$/)
    const guest = await newGuest(wedding)
    const vote = await app.inject({
      method: 'POST', url: `/join/${guest.token}/menu-vote`, payload: { optionId: fish!.id },
    })
    expect(vote.statusCode).toBe(200)

    const update = (name: string) => app.inject({
      method: 'PUT', url, headers, payload: { revision, options: [fish, { name }] },
    })
    const results = await Promise.all([update('Суп'), update('Утка')])
    expect(results.map(result => result.statusCode).sort()).toEqual([200, 409])
    expect(results.find(result => result.statusCode === 409)!.json().error.code).toBe('stale_menu_poll')
    const accepted = results.find(result => result.statusCode === 200)!.json<MenuPoll>()
    expect(accepted).toMatchObject({ options: [{ ...fish, votes: 1 }, { id: expect.any(String), votes: 0 }] })
    expect(accepted.revision).not.toBe(revision)

    const blind = await app.inject({
      method: 'PUT', url, headers, payload: { options: [{ name: 'Каша' }] },
    })
    expect(blind.statusCode).toBe(409)
    const duplicate = await app.inject({
      method: 'PUT', url, headers, payload: { revision: accepted.revision, options: [fish, fish] },
    })
    expect(duplicate.statusCode).toBe(422)
    expect(duplicate.json().error.fields).toHaveProperty('options')
    const repeated = await app.inject({
      method: 'PUT', url, headers, payload: {
        revision: accepted.revision,
        options: accepted.options.map(option => ({ ...option, confirmedVotes: 999 })),
      },
    })
    expect(repeated.statusCode).toBe(200)
    expect(repeated.json()).toEqual(accepted)

    const last = await app.inject({ method: 'GET', url, headers })
    expect(last.headers['cache-control']).toBe('no-store')
    expect(last.json()).toEqual(accepted)
  })

  it('ревизия опроса не зависит от регистра UUID свадьбы', async () => {
    const { weddingId, token } = await newWedding()
    const lower = `/weddings/${weddingId.toLowerCase()}/menu-poll`
    const upper = `/weddings/${weddingId.toUpperCase()}/menu-poll`
    const headers = auth(token)
    expect(upper).not.toBe(lower)
    const initial = await app.inject({ method: 'PUT', url: lower, headers, payload: { options: [{ name: 'Рыба' }] } })
    expect(initial.statusCode, initial.body).toBe(200)

    const loaded = await app.inject({ method: 'GET', url: upper, headers })
    expect(loaded.statusCode, loaded.body).toBe(200)
    const { revision, options } = loaded.json()
    const saved = await app.inject({ method: 'PUT', url: lower, headers, payload: { revision, options: [...options, { name: 'Суп' }] } })
    expect(saved.statusCode, saved.body).toBe(200)
    expect(saved.json().options.map((option: { name: string }) => option.name)).toEqual(['Рыба', 'Суп'])

    const reread = await app.inject({ method: 'GET', url: upper, headers })
    expect(reread.statusCode, reread.body).toBe(200)
    expect(reread.json()).toEqual(saved.json())
  })

  it('первое сохранение опроса и напоминание могут пройти одновременно', async () => {
    const wedding = await newWedding()
    const url = `/weddings/${wedding.weddingId}/menu-poll`
    const headers = auth(wedding.token)
    const [saved, reminded] = await Promise.all([
      app.inject({ method: 'PUT', url, headers, payload: { options: [{ name: 'Рыба' }] } }),
      app.inject({ method: 'POST', url: `${url}/remind`, headers: { ...headers, 'idempotency-key': randomUUID() } }),
    ])
    expect(saved.statusCode, saved.body).toBe(200)
    expect(reminded.statusCode, reminded.body).toBe(202)
    const last = await app.inject({ method: 'GET', url, headers })
    expect(last.json()).toMatchObject({ revision: saved.json().revision, options: saved.json().options, sentAt: expect.any(String) })
  })

  it('опрос и напоминание одинаково считают подтвердивших гостей, даже когда голосовавший отказался', async () => {
    const wedding = await newWedding()
    const url = `/weddings/${wedding.weddingId}/menu-poll`
    const headers = auth(wedding.token)
    const poll = await app.inject({
      method: 'PUT', url, headers, payload: { options: [{ name: 'Рыба' }] },
    })
    expect(poll.statusCode).toBe(200)
    const [{ id: dishId }] = poll.json().options
    const attending = await newGuest(wedding, 'Ольга')
    const declined = await newGuest(wedding, 'Анна')
    const rsvp = async (token: string, status: 'yes' | 'no') => {
      const result = await app.inject({ method: 'POST', url: `/rsvp/${token}`, payload: { status } })
      expect(result.statusCode, result.body).toBe(200)
    }
    await rsvp(attending.token, 'yes')
    await rsvp(declined.token, 'yes')
    const vote = await app.inject({
      method: 'POST', url: `/join/${declined.token}/menu-vote`, payload: { optionId: dishId },
    })
    expect(vote.statusCode).toBe(200)
    const before = await app.inject({ method: 'GET', url, headers })
    expect(before.json()).toMatchObject({
      revision: poll.json().revision, expectedPortions: 2, unselectedGuests: 1, options: [{ votes: 1, confirmedVotes: 1 }],
    })

    await rsvp(declined.token, 'no')
    const after = await app.inject({ method: 'GET', url, headers })
    expect(after.json()).toMatchObject({
      revision: poll.json().revision, expectedPortions: 1, unselectedGuests: 1, options: [{ votes: 1, confirmedVotes: 0 }],
    })
    const reminder = await app.inject({
      method: 'POST', url: `${url}/remind`, headers: { ...headers, 'idempotency-key': randomUUID() },
    })
    expect(reminder.statusCode, reminder.body).toBe(202)
    expect(reminder.json().recipients).toBe(after.json().unselectedGuests)
  })

  it('параллельное удаление блюда завершает голосование без ошибки сервера и без висячего голоса', async () => {
    const wedding = await newWedding()
    const guest = await newGuest(wedding)
    const url = `/weddings/${wedding.weddingId}/menu-poll`
    const headers = auth(wedding.token)
    const initial = await app.inject({
      method: 'PUT', url, headers, payload: { options: [{ name: 'Рыба' }, { name: 'Мясо' }] },
    })
    expect(initial.statusCode, initial.body).toBe(200)
    const { revision, options: [fish, meat] } = initial.json<MenuPoll>()
    const [vote, edit] = await Promise.all([
      app.inject({ method: 'POST', url: `/join/${guest.token}/menu-vote`, payload: { optionId: fish!.id } }),
      app.inject({ method: 'PUT', url, headers, payload: { revision, options: [meat] } }),
    ])
    expect([200, 404], vote.body).toContain(vote.statusCode)
    expect(edit.statusCode, edit.body).toBe(200)
    const last = await app.inject({ method: 'GET', url, headers })
    expect(last.json().options).toEqual([meat])
    const { rows: [choice] } = await app.db!.query(
      'select menu_option_id, exists(select 1 from menu_votes where guest_id=g.id) as voted from guests g where id=$1',
      [guest.guestId],
    )
    expect(choice).toEqual({ menu_option_id: null, voted: false })
  })

  /* ── главный критерий: дебаунс рассылки ───────────────────────────── */
  it('notify-pickup дважды за 30 секунд — одна рассылка', async () => {
    const w = await newWedding()
    const first = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/logistics/notify-pickup`,
      headers: idem(w.token),
    })
    // Второе нажатие приходит со СВОИМ ключом — идемпотентность его
    // не поймает, ловит дебаунс.
    const second = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/logistics/notify-pickup`,
      headers: idem(w.token),
    })
    expect(first.statusCode).toBe(202)
    expect(second.statusCode).toBe(202)
    expect(first.json().debounced).toBe(false)
    expect(second.json().debounced).toBe(true)

    const { rows } = await app.db!.query<{ n: number }>(
      "select count(*)::int as n from broadcasts where wedding_id = $1 and action = 'notify-pickup'",
      [w.weddingId],
    )
    expect(rows[0]!.n).toBe(1)
  })

  it('через полминуты рассылка снова возможна', async () => {
    const w = await newWedding()
    await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/menu-poll/remind`,
      headers: idem(w.token),
    })
    await app.db!.query("update broadcasts set created_at = now() - interval '2 minutes' where wedding_id = $1", [
      w.weddingId,
    ])
    const again = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/menu-poll/remind`,
      headers: idem(w.token),
    })
    expect(again.json().debounced).toBe(false)
  })

  /* ── чек-лист ─────────────────────────────────────────────────────── */
  it('задачи шаблона отмечаются, но не удаляются', async () => {
    const w = await newWedding()
    const tasks = await app.inject({
      method: 'GET',
      url: `/weddings/${w.weddingId}/tasks`,
      headers: auth(w.token),
    })
    expect(tasks.statusCode, tasks.body).toBe(200)
    const list = tasks.json() as { id: string; title: string; period: string | null; custom: boolean; done: boolean }[]
    expect(list.map(({ title, period }) => ({ title, period }))).toEqual(
      TASK_TEMPLATE.map(({ title, period }) => ({ title, period })),
    )
    expect(list.every((task) => !task.custom)).toBe(true)
    expect(list.filter((task) => task.done).map((task) => task.title)).toEqual(['Выбрать дату свадьбы'])
    const openTask = list.find((task) => !task.done)!

    const marked = await app.inject({
      method: 'PATCH',
      url: `/weddings/${w.weddingId}/tasks/${openTask.id}`,
      headers: auth(w.token),
      payload: { done: true },
    })
    expect(marked.json().done).toBe(true)

    const removed = await app.inject({
      method: 'DELETE',
      url: `/weddings/${w.weddingId}/tasks/${openTask.id}`,
      headers: auth(w.token),
    })
    expect(removed.statusCode).toBe(409)
    expect(removed.json().error.code).toBe('system_task')

    const own = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/tasks`,
      headers: auth(w.token),
      payload: { title: 'Забрать кольца', period: '1' },
    })
    expect(own.json().custom).toBe(true)
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/weddings/${w.weddingId}/tasks/${own.json().id}`,
          headers: auth(w.token),
        })
      ).statusCode,
    ).toBe(204)
  })

  /* ── тайминг ──────────────────────────────────────────────────────── */
  it('тайминг заменяется целиком, автоплан только предлагает', async () => {
    const w = await newWedding()
    const before = await app.inject({
      method: 'GET',
      url: `/weddings/${w.weddingId}/timeline`,
      headers: auth(w.token),
    })
    expect((before.json() as unknown[]).length).toBe(6)

    const replaced = await app.inject({
      method: 'PUT',
      url: `/weddings/${w.weddingId}/timeline`,
      headers: { ...auth(w.token), 'if-match': before.headers.etag! },
      payload: [
        { name: 'Сборы', startsAt: '2027-06-14T05:00:00Z', endsAt: '2027-06-14T09:00:00Z' },
        { name: 'Церемония', startsAt: '2027-06-14T08:00:00Z', endsAt: '2027-06-14T09:00:00Z', outdoor: true },
      ],
    })
    expect(replaced.statusCode).toBe(200)
    expect((replaced.json() as unknown[]).length).toBe(2)

    const auto = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/timeline/autogen`,
      headers: auth(w.token),
    })
    // Пересечение времени обязано попасть в отчёт.
    expect(auto.json().conflicts.join(' ')).toContain('Церемония')

    // И автоплан ничего не переписал: контракт обещает предпросмотр.
    const still = await app.inject({
      method: 'GET',
      url: `/weddings/${w.weddingId}/timeline`,
      headers: auth(w.token),
    })
    expect((still.json() as { name: string }[]).map((e) => e.name)).toEqual(['Сборы', 'Церемония'])
  })

  /* ── альбом ───────────────────────────────────────────────────────── */
  it('ранее сохранённый кадр виден паре, гостям — после одобрения', async () => {
    const w = await newWedding()
    const guest = await newGuest(w)

    const photoId = randomUUID()
    await app.db!.query('insert into album_photos (id,wedding_id,url,approved) values ($1,$2,$3,false)',
      [photoId, w.weddingId, 'https://storage.test/photo.jpg'])

    const forCouple = await app.inject({
      method: 'GET',
      url: `/weddings/${w.weddingId}/album`,
      headers: auth(w.token),
    })
    expect((forCouple.json() as unknown[]).length).toBe(1)

    const forGuest = await app.inject({
      method: 'GET',
      url: `/weddings/${w.weddingId}/album?guestToken=${encodeURIComponent(guest.token)}`,
    })
    expect(forGuest.json()).toEqual([])

    const approved = await app.inject({
      method: 'PATCH',
      url: `/weddings/${w.weddingId}/album/${photoId}`,
      headers: auth(w.token),
      payload: { approved: true },
    })
    expect(approved.json().approved).toBe(true)

    const now = await app.inject({
      method: 'GET',
      url: `/weddings/${w.weddingId}/album?guestToken=${encodeURIComponent(guest.token)}`,
    })
    expect((now.json() as unknown[]).length).toBe(1)
  })

  it('старое добавление по ссылке закрыто, чужой токен не пускает', async () => {
    const w = await newWedding()
    const other = await newWedding()
    const guest = await newGuest(w)
    const stranger = await newGuest(other)

    const retired = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/album?guestToken=${encodeURIComponent(guest.token)}`,
      payload: { fileUrl: 'https://storage.test/a.jpg', consent: true },
    })
    expect(retired.statusCode).toBe(410)

    const foreign = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/album?guestToken=${encodeURIComponent(stranger.token)}`,
      payload: { fileUrl: 'https://storage.test/a.jpg', consent: true },
    })
    expect(foreign.statusCode).toBe(404)

    const anonymous = await app.inject({
      method: 'GET',
      url: `/weddings/${w.weddingId}/album`,
    })
    expect(anonymous.statusCode).toBe(401)
  })

  /* ── отели ────────────────────────────────────────────────────────── */
  it('гость видит отельные блоки своей свадьбы', async () => {
    const w = await newWedding()
    await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/logistics/hotels`,
      headers: auth(w.token),
      payload: {
        name: 'Отель «Ривьера»',
        rooms: 10,
        price: { amount: 450_000, currency: 'RUB' },
        deadline: '2027-05-14',
        promo: 'TILI10',
      },
    })
    const guest = await newGuest(w)
    const res = await app.inject({ method: 'GET', url: `/join/${guest.token}/hotels` })
    expect(res.statusCode).toBe(200)
    expect(res.json()[0]).toMatchObject({ name: 'Отель «Ривьера»', rooms: 10, booked: 0, promo: 'TILI10' })
  })
})

/* ── чистая функция ───────────────────────────────────────────────── */
describe('счётчик персон', () => {
  it('020: считает реальные person rows ровно один раз и игнорирует deprecated plusOne', () => {
    expect(
      personCount([
        { status: 'yes', plusOne: true },
        { status: 'yes', plusOne: false },
        { status: 'no', plusOne: true },
        { status: 'pending', plusOne: false },
      ]),
    ).toBe(2)
  })

  it('пустой список — ноль персон', () => {
    expect(personCount([])).toBe(0)
  })
})
