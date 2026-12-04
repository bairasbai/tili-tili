import { randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { signAccessToken } from '../src/auth/tokens.js'
import { createTelegramSender, secretHash, telegramPrivateCommand, telegramWebhookAuthorized, type TelegramDelivery } from '../src/telegram/bot.js'
import { sendDueTelegramGuestNotices } from '../src/telegram/guest-notices.js'
import { recordPickupNotices } from '../src/wedding/shuttle-notices.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const secret = 'a'.repeat(48)
const telegram = { username: 'TiliFixtureBot', botToken: '123:' + 'f'.repeat(30),
  webhookSecret: 'g'.repeat(48), linkSecret: 'h'.repeat(48) }
const webhookPath = '/integrations/telegram/webhook'
let nextUpdateId = randomInt(10_000, 1_000_000_000)
const sender = (text: string, type = 'private', updateId = nextUpdateId++) => ({
  update_id: updateId,
  message: { chat: { id: 123045, type }, from: { id: 123045, is_bot: false }, text },
})
const accepted = () => new Response(JSON.stringify({ ok: true }), { status: 200 })

it('validates the private channel, secret, and bounded provider retry reply', async () => {
  expect(telegramWebhookAuthorized(telegram.webhookSecret, telegram.webhookSecret)).toBe(true)
  expect(telegramWebhookAuthorized([telegram.webhookSecret], telegram.webhookSecret)).toBe(false)
  expect(telegramPrivateCommand(sender('/start', 'group'))).toBeNull()
  expect(telegramPrivateCommand(sender(' /help ', 'private', 7))).toEqual({ updateId: 7, chatId: '123045', text: '/help' })
  const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({
    ok: false, parameters: { retry_after: 7 },
  }), { status: 429 })).mockRejectedValueOnce(new Error('Synthetic transport failure')).mockResolvedValueOnce(accepted())
  const send = createTelegramSender(telegram, transport)
  expect(await send('123045', 'Fixture')).toEqual({ outcome: 'rate_limited', retryAfterSeconds: 7 })
  expect(await send('123045', 'Fixture')).toEqual({ outcome: 'unknown' })
  expect(await send('123045', 'Fixture')).toEqual({ outcome: 'accepted' })
  expect(transport.mock.calls[0]?.[1]?.redirect).toBe('error')
  expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body))).toMatchObject({ chat_id: '123045', text: 'Fixture' })
})

describe.skipIf(!databaseUrl)('Telegram guest consent and durable delivery on PostgreSQL', () => {
  let app: FastifyInstance
  const weddings: string[] = [], users: string[] = []
  const provider = vi.fn<typeof fetch>()

  beforeAll(async () => {
    vi.stubGlobal('fetch', provider)
    app = await buildApp({ env: 'test', databaseUrl: databaseUrl!, redisUrl: null, jwtAccessSecret: secret,
      jwtRefreshSecret: 'r'.repeat(48), policyVersion: '2026-09-02', telegramGuest: telegram })
    await app.ready()
  })
  beforeEach(() => provider.mockReset().mockImplementation(async () => accepted()))
  afterAll(async () => {
    try {
      if (weddings.length) await app.db?.query('delete from weddings where id=any($1::uuid[])', [weddings])
      if (users.length) await app.db?.query('delete from users where id=any($1::uuid[])', [users])
    } finally {
      await app?.close()
      vi.unstubAllGlobals()
    }
  })

  async function fixture() {
    const db = app.db!, userId = randomUUID(), session = randomUUID(), weddingId = randomUUID(), partyId = randomUUID(), token = randomUUID()
    const guests = [randomUUID(), randomUUID()]
    users.push(userId)
    weddings.push(weddingId)
    await db.query("insert into users(id,phone,name) values($1,$2,'Synthetic Telegram owner')",
      [userId, '+79' + randomInt(100_000_000, 1_000_000_000)])
    await db.query('insert into sessions(id,user_id,refresh_hash) values($1,$2,$3)', [session, userId, randomUUID()])
    await db.query("insert into consents(id,user_id,policy_version,adult) values($1,$2,'2026-09-02',true)", [randomUUID(), userId])
    await db.query("insert into weddings(id,owner_id,title,date,tz,invite_code) values($1,$2,'PRIVATE WEDDING FIXTURE','2027-05-01','Europe/Moscow',$3)",
      [weddingId, userId, randomUUID()])
    await db.query("insert into wedding_members(wedding_id,user_id,role) values($1,$2,'couple')", [weddingId, userId])
    await db.query('insert into guest_parties(id,wedding_id,invite_token) values($1,$2,$3)', [partyId, weddingId, token])
    await db.query(`insert into guests(id,wedding_id,name,rsvp,rsvp_token,party_id,party_position)
      values($1,$3,'PRIVATE GUEST FIXTURE','yes',$4,$5,1),($2,$3,'PRIVATE SECOND FIXTURE','yes',$6,$5,2)`,
    [...guests, weddingId, randomUUID(), partyId, randomUUID()])
    const authorization = 'Bearer ' + await signAccessToken(secret, { sub: userId, sid: session })
    const url = '/join/' + token + '/telegram'
    return { weddingId, partyId, token, url, guests, authorization }
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>

  const hook = (text: string, header = telegram.webhookSecret, type = 'private', updateId = nextUpdateId++) =>
    app.inject({ method: 'POST', url: webhookPath, headers: { 'x-telegram-bot-api-secret-token': header }, payload: sender(text, type, updateId) })
  const status = (w: Fixture) => app.inject({ url: w.url })
  const issue = (w: Fixture, consent: boolean | string = true) =>
    app.inject({ method: 'POST', url: w.url + '/link', payload: { consent } })
  const confirm = (w: Fixture, code: string) => app.inject({ method: 'POST', url: w.url + '/confirm', payload: { code } })
  const lastProvider = () => JSON.parse(String(provider.mock.calls.at(-1)?.[1]?.body)) as { chat_id: string; text: string }
  const startOf = (value: string) => new URL(value).searchParams.get('start')!

  async function connect(w: Fixture) {
    const issued = await issue(w)
    expect(issued.statusCode, issued.body).toBe(201)
    const start = startOf(issued.json().url)
    await hook('/start ' + start)
    const code = /[0-9]{6}/.exec(lastProvider().text)![0]
    expect((await confirm(w, code)).statusCode).toBe(204)
  }

  async function activate(w: Fixture, scenario: 'rain' | 'power' = 'rain') {
    const headers = { authorization: w.authorization }
    const preview = await app.inject({ method: 'POST', url: '/weddings/' + w.weddingId + '/planb/preview', headers, payload: { scenario } })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json().telegramGuestNotices).toBe(true)
    return app.inject({ method: 'POST', url: '/weddings/' + w.weddingId + '/planb/activate',
      headers: { ...headers, 'idempotency-key': randomUUID() }, payload: { scenario, previewToken: preview.json().previewToken } })
  }

  it('requires explicit consent and a short-lived code belonging to the private chat', async () => {
    const w = await fixture(), other = await fixture()
    expect((await issue(w, false)).statusCode).toBe(422)
    expect((await issue(w, 'true')).statusCode).toBe(422)
    const issued = await issue(w)
    expect(issued.statusCode, issued.body).toBe(201)
    expect(issued.headers['cache-control']).toBe('no-store')
    const start = startOf(issued.json().url)
    expect(start).toMatch(/^tt_[a-zA-Z0-9_-]{40}$/)
    expect(start).not.toContain(w.token)
    expect((await hook('/start ' + start, 'mistaken-secret')).statusCode).toBe(401)
    await hook('/start ' + start, telegram.webhookSecret, 'group')
    expect(provider).not.toHaveBeenCalled()
    expect((await confirm(w, '000000')).statusCode).toBe(409)
    expect((await hook('/start ' + start)).statusCode).toBe(200)
    expect((await hook('/start ' + start)).statusCode).toBe(200)
    expect(provider).toHaveBeenCalledTimes(1)
    const code = /[0-9]{6}/.exec(lastProvider().text)![0]
    const invalid = code === '000000' ? '000001' : '000000'
    expect((await status(w)).json()).toMatchObject({ connected: false, canConfirm: true })
    expect((await confirm(other, code)).statusCode).toBe(409)
    expect((await confirm(w, invalid)).statusCode).toBe(409)
    expect((await confirm(w, code)).statusCode).toBe(204)
    expect((await confirm(w, code)).statusCode).toBe(409)
    expect((await status(w)).json()).toEqual({ available: true, connected: true, pendingUntil: null, canConfirm: false })
    expect((await app.inject({ url: '/rsvp/' + w.token })).json().telegramGuestNotices).toBe(true)
    const stopUpdate = nextUpdateId++
    expect((await hook('/stop', telegram.webhookSecret, 'private', stopUpdate)).statusCode).toBe(200)
    expect((await hook('/stop', telegram.webhookSecret, 'private', stopUpdate)).statusCode).toBe(200)
    expect(provider).toHaveBeenCalledTimes(2)
    expect((await status(w)).json().connected).toBe(false)
    await connect(w)
    expect((await hook('/stop', telegram.webhookSecret, 'private', stopUpdate)).statusCode).toBe(200)
    expect((await status(w)).json().connected).toBe(true)
  })

  it('deduplicates a family and suppresses an obsolete activation, even across workers', async () => {
    const w = await fixture()
    await connect(w)
    const rain = await activate(w)
    expect(rain.statusCode, rain.body).toBe(200)
    expect(rain.json()).toMatchObject({ guestsAffected: 2, telegramQueued: 1 })
    const power = await activate(w, 'power')
    expect(power.statusCode, power.body).toBe(200)
    expect(power.json()).toMatchObject({ guestsAffected: 2, telegramQueued: 1 })
    const send = vi.fn(async (): Promise<TelegramDelivery> => ({ outcome: 'accepted' }))
    await Promise.all([sendDueTelegramGuestNotices(app.db!, send), sendDueTelegramGuestNotices(app.db!, send)])
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]).toEqual(['123045', 'На свадьбе активирован План Б. Откройте своё приглашение Тили-тили и проверьте программу.'])
    const results = await app.db!.query(`select n.outcome from telegram_guest_notifications n join telegram_guest_subscriptions s
      on s.id=n.subscription_id where s.party_id=$1 order by n.created_at`, [w.partyId])
    expect(results.rows.map(row => row.outcome)).toEqual(['stale', 'accepted'])
  })

  it('removes pending deliveries when the invitation is rotated or revoked', async () => {
    const w = await fixture(), next = await fixture()
    await connect(w)
    await activate(w)
    await app.db!.query('update guest_parties set invite_token=$1 where id=$2 and invite_token=$3',
      [randomUUID(), w.partyId, w.token])
    expect((await status(w)).statusCode).toBe(401)
    expect((await app.db!.query('select 1 from telegram_guest_subscriptions where party_id=$1', [w.partyId])).rowCount).toBe(0)
    await connect(next)
    await activate(next)
    expect((await app.inject({ method: 'DELETE', url: next.url })).statusCode).toBe(204)
    const send = vi.fn(async (): Promise<TelegramDelivery> => ({ outcome: 'accepted' }))
    await sendDueTelegramGuestNotices(app.db!, send)
    expect(send).not.toHaveBeenCalled()
  })

  it('persists an uncertain provider outcome without trying to send it again', async () => {
    const w = await fixture()
    await connect(w)
    await activate(w)
    const send = vi.fn(async (): Promise<TelegramDelivery> => ({ outcome: 'unknown' }))
    await sendDueTelegramGuestNotices(app.db!, send)
    await sendDueTelegramGuestNotices(app.db!, send)
    expect(send).toHaveBeenCalledTimes(1)
    const { rows } = await app.db!.query(`select n.outcome from telegram_guest_notifications n join telegram_guest_subscriptions s
      on s.id=n.subscription_id where s.party_id=$1`, [w.partyId])
    expect(rows).toEqual([{ outcome: 'unknown' }])
    const tokenHash = secretHash(w.token)
    expect((await app.db!.query('select invite_hash from telegram_guest_subscriptions where party_id=$1', [w.partyId])).rows)
      .toEqual([{ invite_hash: tokenHash }])
  })

  it('only sends current transport notices and waits for a concurrent booking removal', async () => {
    const w = await fixture(), db = app.db!, bus = randomUUID()
    await connect(w)
    await db.query(`insert into bus_routes(id,wedding_id,name,pickup,seats)
      values($1,$2,'PRIVATE ROUTE FIXTURE','PRIVATE PICKUP A',8)`, [bus, w.weddingId])
    await db.query('insert into bus_bookings(bus_id,guest_id) values($1,$2)', [bus, w.guests[0]])
    const changePickup = (previous: string, next: string) => db.tx(async client => {
      await client.query('select id from weddings where id=$1 for update', [w.weddingId])
      await client.query('update bus_routes set pickup=$1 where id=$2', [next, bus])
      expect(await recordPickupNotices(client, w.weddingId, bus, previous, true)).toBe(1)
    })
    await changePickup('PRIVATE PICKUP A', 'PRIVATE PICKUP B')
    const send = vi.fn(async (): Promise<TelegramDelivery> => ({ outcome: 'accepted' }))
    expect((await sendDueTelegramGuestNotices(db, send)).accepted).toBe(1)
    expect(send.mock.calls[0]).toEqual(['123045', 'Изменилась точка сбора трансфера. Проверьте её в своём приглашении Тили-тили.'])

    await changePickup('PRIVATE PICKUP B', 'PRIVATE PICKUP C')
    let beforeCommit!: (pid: number) => void
    let release!: () => void
    const removed = new Promise<number>(resolve => { beforeCommit = resolve })
    const held = new Promise<void>(resolve => { release = resolve })
    const removal = db.tx(async client => {
      const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() pid')
      await client.query('delete from bus_bookings where bus_id=$1 and guest_id=$2', [bus, w.guests[0]])
      beforeCommit(rows[0]!.pid)
      await held
    })
    const removalPid = await removed
    const delivery = sendDueTelegramGuestNotices(db, send)
    try {
      await vi.waitFor(async () => {
        const blocked = await db.query(`select 1 from pg_stat_activity where datname=current_database()
          and wait_event_type='Lock' and query like 'select 1 from shuttle_pickup_notices n%for share of b'
          and $1::int = any(pg_blocking_pids(pid))`, [removalPid])
        expect(blocked.rowCount).toBeGreaterThan(0)
      })
      expect(send).toHaveBeenCalledTimes(1)
    } finally {
      release()
      await removal
    }
    expect((await delivery).stale).toBe(1)
    expect(send).toHaveBeenCalledTimes(1)
  })
})
