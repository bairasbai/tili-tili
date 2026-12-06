import { randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import webpush from 'web-push'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { signAccessToken } from '../src/auth/tokens.js'
import { notify } from '../src/notify/notify.js'
import { sendDuePushes } from '../src/notify/push.js'

const DB = process.env.TEST_DATABASE_URL
const SECRET = 'synthetic-push-boundary'.repeat(3)
const KEYS = webpush.generateVAPIDKeys()

describe.skipIf(!DB)('push endpoint registration and legacy delivery boundary', () => {
  let app: FastifyInstance
  const users: string[] = []
  beforeAll(async () => {
    app = await buildApp({ env: 'test', databaseUrl: DB!, redisUrl: null, corsOrigins: [], sentryDsn: null,
      jwtAccessSecret: SECRET, jwtRefreshSecret: 'synthetic-refresh-key'.repeat(3), policyVersion: '2026-09-02',
      vapidPublicKey: KEYS.publicKey, vapidPrivateKey: KEYS.privateKey })
    await app.ready()
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await app.db!.query('delete from users where id=any($1::uuid[])', [users.splice(0)])
  })
  afterAll(async () => { await app?.close() })
  async function actor() {
    const id = randomUUID(), sid = randomUUID()
    users.push(id)
    await app.db!.query("insert into users(id,phone,name,tz) values($1,$2,'Synthetic push actor','UTC')",
      [id, '+79' + randomInt(100_000_000, 1_000_000_000)])
    await app.db!.query('insert into sessions(id,user_id,refresh_hash) values($1,$2,$3)', [sid, id, randomUUID()])
    await app.db!.query("insert into consents(id,user_id,policy_version,adult) values($1,$2,'2026-09-02',true)", [randomUUID(), id])
    await app.db!.query("insert into notification_prefs(user_id,quiet_from,quiet_to) values($1,'00:00','00:00')", [id])
    return { id, headers: { authorization: 'Bearer ' + await signAccessToken(SECRET, { sub: id, sid }) } }
  }
  it.each(['https://127.0.0.1/internal', 'https://169.254.169.254/latest/meta-data/',
    'https://push.example.invalid/token', 'https://fcm.googleapis.com.attacker.invalid/token'])(
    'rejects %s before storing a subscription', async endpoint => {
    const user = await actor()
    const response = await app.inject({ method: 'POST', url: '/users/me/push-subscriptions', headers: user.headers,
      payload: { endpoint, keys: { p256dh: 'synthetic', auth: 'synthetic' }, applicationServerKey: KEYS.publicKey } })
    expect(response.statusCode, response.body).toBe(422)
    expect(response.json().error.code).toBe('validation_failed')
    expect((await app.db!.query('select id from push_subscriptions where user_id=$1', [user.id])).rows).toHaveLength(0)
    })
  it('retains supported opaque endpoints and makes re-registration idempotent', async () => {
    const user = await actor()
    const endpoint = 'https://fcm.googleapis.com/fcm/send/' + randomUUID() + '?opaque=keep%2Fthis'
    const request = { method: 'POST' as const, url: '/users/me/push-subscriptions', headers: user.headers,
      payload: { endpoint, keys: { p256dh: 'synthetic', auth: 'synthetic' }, applicationServerKey: KEYS.publicKey } }
    for (let i = 0; i < 2; i++) {
      const response = await app.inject(request)
      expect(response.statusCode, response.body).toBe(201)
    }
    expect((await app.db!.query('select endpoint from push_subscriptions where user_id=$1', [user.id])).rows).toEqual([{ endpoint }])
  })
  it('never submits legacy private endpoints, keeps the inbox and sends the supported sibling once', async () => {
    const user = await actor()
    const bad = randomUUID(), good = randomUUID()
    const endpoint = 'https://fcm.googleapis.com/fcm/send/' + randomUUID()
    await app.db!.query(`insert into push_subscriptions(id,user_id,endpoint,keys) values
      ($1,$3,'https://127.0.0.1/private', $5::jsonb),($2,$3,$4,$5::jsonb)`,
    [bad, good, user.id, endpoint, JSON.stringify({ p256dh: 'synthetic', auth: 'synthetic' })])
    const id = await notify(app.db!, { userId: user.id, kind: 'system', title: 'Synthetic boundary notice', body: 'Private inbox content' })
    expect(id).toBeTypeOf('string')
    const transport = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, body: '', headers: {} })
    // Process the shared queue to this notice, without sending any real network request.
    const pending = Number((await app.db!.query<{ n: string }>(`select count(*)::text n from notifications
      where cancelled_at is null and pushed_at is null and push_disposition='planned' and deliver_after<=now()`)).rows[0]!.n)
    expect(pending).toBeLessThanOrEqual(10_000)
    for (let i = 0; i < Math.ceil(pending / 200) + 2; i++) {
      await sendDuePushes(app.db!, app.appConfig)
      if ((await app.db!.query('select id from notifications where id=$1 and pushed_at is not null', [id])).rowCount) break
    }
    const ownCalls = transport.mock.calls.filter(([, payload]) => typeof payload === 'string'
      && (JSON.parse(payload) as { data?: { notificationId?: string } }).data?.notificationId === id)
    expect(ownCalls).toHaveLength(1)
    expect(ownCalls[0]![0].endpoint).toBe(endpoint)
    expect(transport.mock.calls.every(([subscription]) => !subscription.endpoint.includes('127.0.0.1'))).toBe(true)
    const rows = (await app.db!.query(`select subscription_id,status,attempts,last_error,provider_accepted_at
      from notification_push_deliveries where notification_id=$1`, [id])).rows
    expect(rows.find(row => row.subscription_id === bad)).toMatchObject({ status: 'permanent_failure',
      attempts: 0, last_error: 'unsupported_endpoint', provider_accepted_at: null })
    expect(rows.find(row => row.subscription_id === good)).toMatchObject({ status: 'provider_accepted', attempts: 1 })
    const inbox = await app.inject({ method: 'GET', url: '/notifications', headers: user.headers })
    expect(inbox.statusCode, inbox.body).toBe(200)
    expect(inbox.json()).toEqual(expect.arrayContaining([expect.objectContaining({ id, body: 'Private inbox content' })]))
    await sendDuePushes(app.db!, app.appConfig)
    expect(transport.mock.calls.filter(([, payload]) => typeof payload === 'string'
      && (JSON.parse(payload) as { data?: { notificationId?: string } }).data?.notificationId === id)).toHaveLength(1)
  })
})
