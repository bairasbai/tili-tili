import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { SmsDeliveryError } from '../src/auth/sms.js'
import type { Config } from '../src/config.js'
import { createRefreshToken, signAccessToken } from '../src/auth/tokens.js'
import { sendDueRecoveryMail, type RecoveryMessage } from '../src/jobs/recovery-mail.js'
import { processRecoveryRequests } from '../src/jobs/recovery-requests.js'

const DATABASE = process.env.TEST_DATABASE_URL
const ACCESS_SECRET = 'synthetic-recovery-access'.repeat(3)
const SETUP_SECRET = 'synthetic-recovery-setup'.repeat(3)
const SETUP_PATH = '/users/me/recovery/setup'
const POLICY = '2026-09-02'
const PUBLIC_ORIGIN = 'https://tili.example.invalid'
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const settings: Partial<Config> = {
  env: 'test', databaseUrl: DATABASE ?? null, redisUrl: null, sentryDsn: null, policyVersion: POLICY,
  jwtAccessSecret: ACCESS_SECRET, jwtRefreshSecret: 'synthetic-otp'.repeat(4),
  otpMaxPerHourTotal: 1_000_000, otpMaxPerIpHour: 1_000_000,
}

describe.skipIf(!DATABASE)('account recovery setup on PostgreSQL', () => {
  let app: FastifyInstance
  const deliveries: { phone: string; code: string }[] = []
  const owners: string[] = []
  let deliveryFailure: SmsDeliveryError | undefined

  beforeAll(async () => {
    const send = async (phone: string, message: string) => {
      if (deliveryFailure) throw deliveryFailure
      const code = message.match(/\b(?:[0-9]{6}|[0-9]{4})\b/)?.[0]
      if (!code) throw new Error('No code in synthetic SMS')
      deliveries.push({ phone, code })
    }
    app = await buildApp(settings, [], { recoverySetupSecret: SETUP_SECRET, recoverySms: { send } })
    await app.ready()
    vi.spyOn(app.sms, 'send').mockImplementation(send)
  })
  afterAll(async () => {
    vi.restoreAllMocks()
    try {
      if (app?.db) await app.db.query('delete from account_recovery_settings where user_id = any($1::uuid[])', [owners])
    } finally {
      await app?.close()
    }
  })

  async function session(userId: string) {
    const sid = randomUUID()
    await app.db!.query('insert into sessions (id,user_id,refresh_hash) values ($1,$2,$3)', [sid, userId, sha256(sid)])
    return { authorization: 'Bearer ' + await signAccessToken(ACCESS_SECRET, { sub: userId, sid }) }
  }

  async function owner() {
    const userId = randomUUID()
    owners.push(userId)
    const phone = `+79${randomInt(100_000_000, 1_000_000_000)}`
    await app.db!.query('insert into users (id,phone) values ($1,$2)', [userId, phone])
    const headers = await session(userId)
    const response = await app.inject({
      method: 'POST', url: '/users/me/consent', headers, payload: { policyVersion: POLICY },
    })
    expect(response.statusCode, response.body).toBe(201)
    return { userId, phone, headers }
  }

  const post = (url: string, headers: { authorization: string }, payload: object) =>
    app.inject({ method: 'POST', url, headers, payload })
  const state = async (userId: string) => (await app.db!.query<{
    revision: number; verified_email: string | null; recovery_key_hash: string | null
  }>('select revision::int,verified_email,recovery_key_hash from account_recovery_settings where user_id=$1', [userId])).rows[0]

  it('keeps the existing address until confirmation and activates only the last issued key in the origin session', async () => {
    const { userId, phone, headers } = await owner()
    const oldEmail = `old-${userId}@example.invalid`
    const nextEmail = `new-${userId}@example.invalid`
    const oldHash = sha256('synthetic existing saved key')
    await app.db!.query(`insert into account_recovery_settings
      (user_id,revision,verified_email,verified_at,recovery_key_hash)
      values ($1,2,$2,statement_timestamp(),$3)`, [userId, oldEmail, oldHash])
    const existing = { revision: 2, verified_email: oldEmail, recovery_key_hash: oldHash }

    const begun = await post(SETUP_PATH, headers, { email: `  ${nextEmail.toUpperCase()}  ` })
    expect(begun.statusCode, begun.body).toBe(201)
    const { attemptId } = begun.json() as { attemptId: string }
    const path = `${SETUP_PATH}/${attemptId}`
    const sms = deliveries.at(-1)!
    expect(sms.phone).toBe(phone)
    const otherSession = await session(userId)
    expect((await post(`${path}/verify-phone`, otherSession, { code: sms.code })).statusCode).toBe(401)
    const ordinary = await post('/auth/otp/verify', headers, { phone, code: sms.code })
    expect(ordinary.statusCode, ordinary.body).toBe(401)
    const resend = await post('/auth/otp', headers, { phone })
    expect(resend.statusCode, resend.body).toBe(429)
    expect(Number(resend.headers['retry-after'])).toBeGreaterThan(0)

    const verified = await post(`${path}/verify-phone`, headers, { code: sms.code })
    expect(verified.statusCode, verified.body).toBe(204)
    expect((await post(`${path}/verify-phone`, headers, { code: sms.code })).statusCode).toBe(401)
    const queued = await app.db!.query('select recipient, kind from account_recovery_mail where challenge_id=$1', [attemptId])
    expect(queued.rows).toEqual([{ recipient: nextEmail, kind: 'challenge_link' }])

    const messages: RecoveryMessage[] = []
    const mailConfig = {
      secret: SETUP_SECRET,
      publicWebOrigin: PUBLIC_ORIGIN,
      send: async (email: RecoveryMessage) => { messages.push(email) },
    }
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const firstTick = sendDueRecoveryMail(app.db!, { ...mailConfig, send: async (email) => {
      started.resolve()
      await release.promise
      await mailConfig.send(email)
    } })
    try {
      await Promise.race([started.promise, firstTick.then(() => { throw new Error('Dispatcher did not claim the test mail') })])
      expect(await sendDueRecoveryMail(app.db!, mailConfig)).toEqual({ sent: 0, retry: 0, discarded: 0 })
    } finally {
      release.resolve()
      await firstTick
    }
    expect((await firstTick).sent).toBe(1)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ to: nextEmail })
    const link = new URL(messages[0]!.text.split(' ').at(-1)!)
    expect({ origin: link.origin, path: link.pathname, query: link.search })
      .toEqual({ origin: PUBLIC_ORIGIN, path: '/', query: '' })
    const fragment = new URLSearchParams(link.hash.slice(1))
    expect(fragment.get('recoverySetup')).toBe(attemptId)
    const emailProof = fragment.get('proof')
    expect(emailProof).toBe(createHmac('sha256', SETUP_SECRET).update(`tili/recovery/setup/1/email-link\0${attemptId}`).digest('hex'))
    expect((await post(`${path}/prepare`, otherSession, { emailProof })).statusCode).toBe(401)
    expect((await post(`${path}/prepare`, headers, { emailProof: '0'.repeat(64) })).statusCode).toBe(401)
    const first = await post(`${path}/prepare`, headers, { emailProof })
    expect(first.statusCode, first.body).toBe(200)
    expect(first.headers['cache-control']).toBe('no-store')
    const latest = await post(`${path}/prepare`, headers, { emailProof })
    expect(latest.statusCode, latest.body).toBe(200)
    const { issueId, recoveryKey } = latest.json() as { issueId: string; recoveryKey: string }
    expect(recoveryKey).not.toBe(first.json().recoveryKey)
    expect((await post(`${path}/activate`, headers, { issueId: first.json().issueId })).statusCode).toBe(401)
    expect(await state(userId)).toEqual(existing)

    const activation = await Promise.all([
      post(`${path}/activate`, headers, { issueId }),
      post(`${path}/activate`, headers, { issueId }),
    ])
    expect(activation.map(response => response.statusCode).sort()).toEqual([204, 401])
    expect(await state(userId)).toEqual({ revision: 3, verified_email: nextEmail, recovery_key_hash: sha256(recoveryKey) })
    const bindingDetails = await app.inject({ method: 'GET', url: SETUP_PATH, headers })
    expect(bindingDetails.statusCode, bindingDetails.body).toBe(200)
    expect(bindingDetails.headers['cache-control']).toBe('no-store')
    expect(bindingDetails.json()).toEqual({ email: nextEmail, keyActive: true })
    expect((await post(`${path}/activate`, headers, { issueId })).statusCode).toBe(401)
    expect((await app.db!.query('select id from account_recovery_challenges where user_id=$1', [userId])).rowCount).toBe(0)
    expect((await app.db!.query('select recipient,kind from account_recovery_mail where user_id=$1', [userId])).rows)
      .toEqual([{ recipient: oldEmail, kind: 'address_changed' }])
    expect(await sendDueRecoveryMail(app.db!, mailConfig)).toEqual({ sent: 1, retry: 0, discarded: 0 })
    expect(messages[1]).toMatchObject({ to: oldEmail })
    expect(messages[1]!.text).not.toContain(nextEmail)
    expect(messages[1]!.text).not.toContain(recoveryKey)
    expect(await sendDueRecoveryMail(app.db!, mailConfig)).toEqual({ sent: 0, retry: 0, discarded: 0 })
  })

  it('retries an ambiguous mail outcome under the same delivery ID and skips a revoked setup', async () => {
    const { userId, headers } = await owner()
    const begun = await post(SETUP_PATH, headers, { email: `${userId}@example.invalid` })
    expect(begun.statusCode, begun.body).toBe(201)
    const { attemptId } = begun.json() as { attemptId: string }
    const verified = await post(`${SETUP_PATH}/${attemptId}/verify-phone`, headers, { code: deliveries.at(-1)!.code })
    expect(verified.statusCode, verified.body).toBe(204)

    const calls: string[] = []
    const mailbox = new Map<string, RecoveryMessage>()
    const mailConfig = { secret: SETUP_SECRET, publicWebOrigin: PUBLIC_ORIGIN, send: async (email: RecoveryMessage) => {
      calls.push(email.deliveryId)
      if (mailbox.has(email.deliveryId)) return
      mailbox.set(email.deliveryId, email)
      throw new Error('Synthetic loss of provider acknowledgment')
    } }
    expect(await sendDueRecoveryMail(app.db!, mailConfig)).toEqual({ sent: 0, retry: 1, discarded: 0 })
    expect(await sendDueRecoveryMail(app.db!, mailConfig)).toEqual({ sent: 0, retry: 0, discarded: 0 })
    await app.db!.query('update account_recovery_mail set available_at = statement_timestamp() where challenge_id = $1', [attemptId])
    expect(await sendDueRecoveryMail(app.db!, mailConfig)).toEqual({ sent: 1, retry: 0, discarded: 0 })
    expect(calls).toEqual([calls[0], calls[0]])
    expect(mailbox.size).toBe(1)

    const revoked = await owner()
    const another = await post(SETUP_PATH, revoked.headers, { email: `${revoked.userId}@example.invalid` })
    expect(another.statusCode, another.body).toBe(201)
    const revokedAttempt = another.json().attemptId as string
    expect((await post(`${SETUP_PATH}/${revokedAttempt}/verify-phone`, revoked.headers, {
      code: deliveries.at(-1)!.code,
    })).statusCode).toBe(204)
    await app.db!.tx(async (revoking) => {
      await revoking.query('select id from users where id=$1 for update', [revoked.userId])
      await revoking.query('update sessions set revoked_at = statement_timestamp() where user_id = $1', [revoked.userId])
      expect(await sendDueRecoveryMail(app.db!, mailConfig)).toEqual({ sent: 0, retry: 0, discarded: 0 })
      expect(calls).toHaveLength(2)
    })
    expect(await sendDueRecoveryMail(app.db!, mailConfig)).toEqual({ sent: 0, retry: 0, discarded: 1 })
    expect(calls).toHaveLength(2)
  })

  it('accepts public recovery requests uniformly and preserves previously issued links', async () => {
    const { userId } = await owner()
    const address = `restore-${userId}@example.invalid`
    await app.db!.query(`insert into account_recovery_settings (user_id, verified_email, verified_at, recovery_key_hash)
      values ($1,$2,statement_timestamp(),$3)`, [userId, address, sha256('synthetic saved recovery key')])
    const request = (email: string, remoteAddress: string) => app.inject({
      method: 'POST', url: '/auth/recovery/request', remoteAddress, payload: { email },
    })
    const shape = (response: Awaited<ReturnType<typeof request>>) => ({
      status: response.statusCode, body: response.body, cache: response.headers['cache-control'],
      length: response.headers['content-length'], type: response.headers['content-type'],
    })
    const source = `2001:db8:${userId.slice(0, 4)}:${userId.slice(4, 8)}:1::`
    const unknown = await request(`unknown-${userId}@example.invalid`, `${source}1`)
    expect(shape(unknown)).toMatchObject({ status: 202, body: '', cache: 'no-store' })
    const first = await request(address.toUpperCase(), `${source}1`)
    expect(shape(first)).toEqual(shape(unknown))
    expect(await processRecoveryRequests(app.db!, SETUP_SECRET)).toEqual({ issued: 1, deferred: 0, discarded: 1 })
    const proofRows = async () => (await app.db!.query<{ id: string; email_token_hash: string }>(
      `select id, email_token_hash from account_recovery_challenges
        where user_id = $1 and purpose = 'recover' and closed_at is null order by id`, [userId],
    )).rows
    const [old] = await proofRows()
    expect(old).toBeDefined()
    const parallel = await Promise.all(Array.from({ length: 5 }, (_, i) => request(address, `${source}${i + 2}`)))
    expect(parallel.map(shape)).toEqual(parallel.map(() => shape(unknown)))
    expect(await processRecoveryRequests(app.db!, SETUP_SECRET)).toEqual({ issued: 2, deferred: 0, discarded: 0 })
    const all = await proofRows()
    expect(all).toHaveLength(3)
    expect(all).toContainEqual(old)
    const messages: RecoveryMessage[] = []
    expect(await sendDueRecoveryMail(app.db!, {
      secret: SETUP_SECRET, publicWebOrigin: PUBLIC_ORIGIN, send: async (email) => { messages.push(email) },
    })).toEqual({ sent: 3, discarded: 0, retry: 0 })
    expect(messages.map((mail) => mail.to)).toEqual([address, address, address])
    for (const mail of messages) {
      const link = new URL(mail.text.split(' ').at(-1)!)
      const fragment = new URLSearchParams(link.hash.slice(1))
      const challenge = all.find((row) => row.id === fragment.get('recovery'))
      expect(challenge?.email_token_hash).toBe(sha256(fragment.get('proof')!))
      expect(link.search).toBe('')
      expect(link.hash).not.toContain(address)
      expect(fragment.has('recoverySetup')).toBe(false)
    }
  })

  it('shares a recovery request quota by source across different addresses', async () => {
    const { userId } = await owner()
    const address = `limited-${userId}@example.invalid`
    await app.db!.query(`insert into account_recovery_settings (user_id, verified_email, verified_at, recovery_key_hash)
      values ($1,$2,statement_timestamp(),$3)`, [userId, address, sha256('synthetic saved recovery key')])
    const request = (email: string, remoteAddress: string) => app.inject({
      method: 'POST', url: '/auth/recovery/request', remoteAddress, payload: { email },
    })
    const source = `${userId.slice(0, 4)}:${userId.slice(4, 8)}:2`
    const completed = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      request(`unknown-${i}-${userId}@example.invalid`, `2001:db8:${source}::240`),
    ))
    expect(completed.every((response) => response.statusCode === 202)).toBe(true)
    const blocked = await request(address, `2001:0DB8:${source.toUpperCase()}:0000:0000:0240`)
    expect(blocked.statusCode).toBe(202)
    const attempts = () => app.db!.query('select id from account_recovery_challenges where user_id = $1', [userId])
    expect((await attempts()).rowCount).toBe(0)
    const allowed = await request(address, `2001:db8:${source}::241`)
    expect(allowed.statusCode).toBe(blocked.statusCode)
    expect(allowed.body).toBe(blocked.body)
    expect(await processRecoveryRequests(app.db!, SETUP_SECRET)).toEqual({ issued: 1, deferred: 0, discarded: 20 })
    expect((await attempts()).rowCount).toBe(1)
  })

  it('accepts the request during an account lock and defers only background processing', async () => {
    const { userId } = await owner()
    const { email } = await savedBinding(userId)
    const db = app.db!
    const countIssued = () => db.query('select id from account_recovery_challenges where user_id=$1', [userId])
    const source = `2001:db8:${userId.slice(0, 4)}:${userId.slice(4, 8)}:4::1`
    const queuedId = await db.tx(async (holder) => {
      await holder.query('select id from users where id=$1 for update', [userId])
      const response = await app.inject({
        method: 'POST', url: '/auth/recovery/request', remoteAddress: source, payload: { email },
      })
      expect(response.statusCode).toBe(202)
      expect(response.body).toBe('')
      expect((await countIssued()).rowCount).toBe(0)
      expect(await processRecoveryRequests(db, SETUP_SECRET)).toEqual({ issued: 0, deferred: 1, discarded: 0 })
      const { rows: [queued] } = await db.query<{ id: string; sealed_email: Buffer }>(
        'select id, sealed_email from account_recovery_requests',
      )
      expect(queued?.sealed_email.includes(Buffer.from(email))).toBe(false)
      return queued!.id
    })
    await db.query('update account_recovery_requests set available_at = statement_timestamp() where id=$1', [queuedId])
    expect(await processRecoveryRequests(db, SETUP_SECRET)).toEqual({ issued: 1, deferred: 0, discarded: 0 })
    expect((await countIssued()).rowCount).toBe(1)
    expect(await processRecoveryRequests(db, SETUP_SECRET)).toEqual({ issued: 0, deferred: 0, discarded: 0 })
    expect(await deliverLinks(email, 'recovery')).toHaveLength(1)
  }, 5000)

  it('drops expired requests, damaged ciphertext and requests from before the binding changed', async () => {
    const { userId } = await owner()
    const { email } = await savedBinding(userId)
    const db = app.db!
    const source = `2001:db8:${userId.slice(0, 4)}:${userId.slice(4, 8)}:5::1`
    const request = () => app.inject({
      method: 'POST', url: '/auth/recovery/request', remoteAddress: source, payload: { email },
    })
    expect((await request()).statusCode).toBe(202)
    const { rows: [expired] } = await db.query<{ id: string }>('select id from account_recovery_requests')
    await db.query(`update account_recovery_requests
      set created_at=statement_timestamp()-interval '20 minutes',
          available_at=statement_timestamp()-interval '20 minutes',
          expires_at=statement_timestamp()-interval '5 minutes' where id=$1`, [expired!.id])
    expect((await request()).statusCode).toBe(202)
    const { rows: [damaged] } = await db.query<{ id: string }>(
      'select id from account_recovery_requests where expires_at > statement_timestamp()',
    )
    await db.query(`update account_recovery_requests
      set sealed_email=set_byte(sealed_email, 0, get_byte(sealed_email, 0) # 1)
      where id=$1`, [damaged!.id])
    await db.tx(async (changing) => {
      await changing.query('select id from users where id=$1 for update', [userId])
      await changing.query('update account_recovery_settings set binding_xid=pg_current_xact_id() where user_id=$1', [userId])
      expect((await request()).statusCode).toBe(202)
    })
    expect(await processRecoveryRequests(db, SETUP_SECRET)).toEqual({ issued: 0, deferred: 0, discarded: 2 })
    expect((await db.query('select id from account_recovery_requests')).rowCount).toBe(0)
    expect(await deliverLinks(email, 'recovery')).toEqual([])
  })

  it('does not reopen queued recovery requests after removing and restoring an account', async () => {
    const { userId, phone, headers } = await owner()
    const { email } = await savedBinding(userId)
    const request = () => app.inject({
      method: 'POST', url: '/auth/recovery/request',
      remoteAddress: `2001:db8:${userId.slice(0, 4)}:${userId.slice(4, 8)}:6::1`,
      payload: { email },
    })
    expect((await request()).statusCode).toBe(202)
    const removed = await app.inject({ method: 'DELETE', url: '/users/me', headers })
    expect(removed.statusCode, removed.body).toBe(204)
    expect((await request()).statusCode).toBe(202)
    const login = await publicPost('/auth/otp/verify', { phone, code: await issueOtp(phone) })
    expect(login.statusCode, login.body).toBe(200)
    expect(await processRecoveryRequests(app.db!, SETUP_SECRET)).toEqual({ issued: 0, deferred: 0, discarded: 2 })
    expect(await deliverLinks(email, 'recovery')).toHaveLength(0)
    expect((await request()).statusCode).toBe(202)
    expect(await processRecoveryRequests(app.db!, SETUP_SECRET)).toEqual({ issued: 1, deferred: 0, discarded: 0 })
    expect(await deliverLinks(email, 'recovery')).toHaveLength(1)
  })

  it('counts wrong SMS codes across attempts and clears its reservation when delivery fails', async () => {
    const { userId, phone, headers } = await owner()
    const email = `${userId}@example.invalid`
    deliveryFailure = new SmsDeliveryError('provider_rejected')
    try {
      const failed = await post(SETUP_PATH, headers, { email })
      expect(failed.statusCode, failed.body).toBe(502)
    } finally {
      deliveryFailure = undefined
    }
    expect((await app.db!.query('select id from otp_codes where phone=$1', [phone])).rowCount).toBe(0)
    expect((await app.db!.query('select id from account_recovery_challenges where user_id=$1', [userId])).rowCount).toBe(0)

    const first = await post(SETUP_PATH, headers, { email })
    expect(first.statusCode, first.body).toBe(201)
    const firstCode = deliveries.at(-1)!.code
    const wrong = (code: string) => code === '000000' ? '000001' : '000000'
    for (let tries = 0; tries < 4; tries++) {
      const invalid = await post(`${SETUP_PATH}/${first.json().attemptId}/verify-phone`, headers, { code: wrong(firstCode) })
      expect(invalid.statusCode, invalid.body).toBe(422)
      expect(invalid.json().error.code).toBe('recovery_sms_invalid')
    }
    await app.db!.query("update otp_codes set created_at=now()-interval '2 minutes' where phone=$1", [phone])
    const second = await post(SETUP_PATH, headers, { email })
    expect(second.statusCode, second.body).toBe(201)
    const secondCode = deliveries.at(-1)!.code
    const path = `${SETUP_PATH}/${second.json().attemptId}/verify-phone`
    expect((await post(path, headers, { code: wrong(secondCode) })).statusCode).toBe(422)
    const limited = await post(path, headers, { code: secondCode })
    expect(limited.statusCode, limited.body).toBe(429)
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0)
    expect((await state(userId))?.verified_email).toBeNull()
    expect((await app.db!.query('select id from account_recovery_mail where user_id=$1', [userId])).rowCount).toBe(0)
  })

  it('counts a timeout reservation until the regular cooldown elapses', async () => {
    const { userId, phone, headers } = await owner()
    deliveryFailure = new SmsDeliveryError('timeout')
    try {
      const response = await post(SETUP_PATH, headers, { email: `${userId}@example.invalid` })
      expect(response.statusCode, response.body).toBe(502)
    } finally {
      deliveryFailure = undefined
    }
    expect((await app.db!.query('select id from account_recovery_challenges where user_id=$1', [userId])).rowCount).toBe(0)
    expect((await app.db!.query('select id from otp_codes where phone=$1 and consumed_at is not null', [phone])).rowCount)
      .toBe(1)
    expect((await post('/auth/otp', headers, { phone })).statusCode).toBe(429)
  })

  it('rejects an address that exceeds the storage limit after normalization', async () => {
    const { userId, headers } = await owner()
    const email = 'İ'.repeat(250) + '@x.y'
    const response = await post(SETUP_PATH, headers, { email })
    expect(response.statusCode, response.body).toBe(422)
    expect(await state(userId)).toBeUndefined()
  })

  it('shares the last address budget slot between concurrent login and setup on different numbers', async () => {
    const first = await owner()
    const second = await owner()
    const limit = app.appConfig.otpMaxPerIpHour
    const remoteAddress = `198.19.${randomInt(1, 255)}.${randomInt(1, 255)}`
    app.appConfig.otpMaxPerIpHour = 1
    try {
      const responses = await Promise.all([
        app.inject({ method: 'POST', url: '/auth/otp', remoteAddress, payload: { phone: first.phone } }),
        app.inject({
          method: 'POST', url: SETUP_PATH, headers: second.headers, remoteAddress,
          payload: { email: `${second.userId}@example.invalid` },
        }),
      ])
      expect(responses.filter(response => response.statusCode === 429)).toHaveLength(1)
      expect(responses.filter(response => response.statusCode < 300)).toHaveLength(1)
      expect((await app.db!.query('select id from otp_codes where ip=$1 and phone in ($2,$3)',
        [remoteAddress, first.phone, second.phone])).rowCount).toBe(1)
    } finally {
      app.appConfig.otpMaxPerIpHour = limit
    }
  })

  it('keeps the former binding when activation finds an address already in use', async () => {
    const previousOwner = await owner()
    const activeOwner = await owner()
    const used = `shared-${previousOwner.userId}@example.invalid`
    const old = `old-${activeOwner.userId}@example.invalid`
    const oldHash = sha256('synthetic previous saved key')
    await app.db!.query(`insert into account_recovery_settings
      (user_id,revision,verified_email,verified_at,recovery_key_hash)
      values ($1,1,$2,statement_timestamp(),null),($3,2,$4,statement_timestamp(),$5)`,
    [previousOwner.userId, used, activeOwner.userId, old, oldHash])
    const started = await post(SETUP_PATH, activeOwner.headers, { email: used })
    expect(started.statusCode, started.body).toBe(201)
    const { attemptId } = started.json() as { attemptId: string }
    const path = `${SETUP_PATH}/${attemptId}`
    expect((await post(`${path}/verify-phone`, activeOwner.headers, { code: deliveries.at(-1)!.code })).statusCode).toBe(204)
    const emailProof = createHmac('sha256', SETUP_SECRET).update(`tili/recovery/setup/1/email-link\0${attemptId}`).digest('hex')
    const prepared = await post(`${path}/prepare`, activeOwner.headers, { emailProof })
    expect(prepared.statusCode, prepared.body).toBe(200)
    const response = await post(`${path}/activate`, activeOwner.headers, { issueId: prepared.json().issueId })
    expect(response.statusCode, response.body).toBe(409)
    expect(response.json().error.code).toBe('recovery_email_in_use')
    expect(await state(activeOwner.userId)).toEqual({ revision: 2, verified_email: old, recovery_key_hash: oldHash })
    expect((await state(previousOwner.userId))?.verified_email).toBe(used)
  })

  it('disables an existing binding only after SMS in the originating session', async () => {
    const { userId, headers } = await owner()
    const email = `old-${userId}@example.invalid`
    const previousKey = sha256('synthetic disabling setup')
    const missing = await post(SETUP_PATH, headers, { disable: true })
    expect(missing.statusCode, missing.body).toBe(409)
    expect(missing.json().error.code).toBe('recovery_not_set')

    await app.db!.query(`insert into account_recovery_settings
      (user_id,revision,verified_email,verified_at,recovery_key_hash)
      values ($1,1,$2,statement_timestamp(),$3)`, [userId, email, previousKey])
    await app.db!.query(`insert into account_recovery_challenges (id,user_id,revision,purpose,email,expires_at)
      values ($1,$2,1,'recover',$3,statement_timestamp()+interval '10 minutes')`, [randomUUID(), userId, email])

    const started = await post(SETUP_PATH, headers, { disable: true })
    expect(started.statusCode, started.body).toBe(201)
    expect(await state(userId)).toEqual({ revision: 1, verified_email: email, recovery_key_hash: previousKey })
    const path = `${SETUP_PATH}/${started.json().attemptId}/verify-phone`
    const code = deliveries.at(-1)!.code
    expect((await post(path, await session(userId), { code })).statusCode).toBe(401)
    expect((await post(path, headers, { code })).statusCode).toBe(204)
    expect(await state(userId)).toEqual({ revision: 2, verified_email: null, recovery_key_hash: null })
    expect((await app.db!.query('select id from account_recovery_challenges where user_id=$1', [userId])).rowCount).toBe(0)
    expect((await app.db!.query('select recipient,kind from account_recovery_mail where user_id=$1', [userId])).rows)
      .toEqual([{ recipient: email, kind: 'recovery_disabled' }])
  })

  const testPhone = () => `+79${randomInt(100_000_000, 1_000_000_000)}`
  const publicPost = (url: string, payload: object) => app.inject({ method: 'POST', url, payload })
  async function ageSms(phone: string) {
    await app.db!.query("update otp_codes set created_at = statement_timestamp() - interval '70 seconds' where phone = $1", [phone])
  }
  async function issueOtp(phone: string) {
    const result = await publicPost('/auth/otp', { phone })
    expect(result.statusCode, result.body).toBe(200)
    return deliveries.at(-1)!.code
  }
  async function deliverLinks(email: string, field: 'recoverySetup' | 'recovery') {
    const proofs: { path: string; emailProof: string }[] = []
    await sendDueRecoveryMail(app.db!, {
      secret: SETUP_SECRET, publicWebOrigin: PUBLIC_ORIGIN, send: async (mail) => {
        if (mail.to !== email || !mail.text.includes(PUBLIC_ORIGIN)) return
        const link = new URL(mail.text.split(' ').at(-1)!)
        const fragment = new URLSearchParams(link.hash.slice(1))
        const id = fragment.get(field)
        if (id) proofs.push({
          path: field === 'recovery' ? `/auth/recovery/${id}` : `${SETUP_PATH}/${id}`,
          emailProof: fragment.get('proof')!,
        })
      },
    })
    return proofs
  }
  async function requestRecovery(email: string, userId: string) {
    const response = await app.inject({
      method: 'POST', url: '/auth/recovery/request', payload: { email },
      remoteAddress: `2001:db8:${userId.slice(0, 4)}:${userId.slice(4,8)}:3::1`,
    })
    expect(response.statusCode, response.body).toBe(202)
    await processRecoveryRequests(app.db!, SETUP_SECRET)
    const [link] = await deliverLinks(email, 'recovery')
    expect(link).toBeDefined()
    return link!
  }
  async function savedBinding(userId: string) {
    const email = `restore-${userId}@example.invalid`
    const recoveryKey = createRefreshToken()
    await app.db!.query(`insert into account_recovery_settings (user_id,verified_email,verified_at,recovery_key_hash)
       values ($1,$2,statement_timestamp(),$3)`, [userId, email, sha256(recoveryKey)])
    return { email, recoveryKey }
  }

  it('recovers the same account through all three factors and closes old sessions and codes', async () => {
    const { userId, phone: original, headers } = await owner()
    const email = `restore-ui-${userId}@example.invalid`
    await app.db!.query('update users set name=$2 where id=$1', [userId, 'Синтетическая пара'])
    const begin = await post(SETUP_PATH, headers, { email })
    expect(begin.statusCode, begin.body).toBe(201)
    const setup = `${SETUP_PATH}/${begin.json().attemptId}`
    expect((await post(`${setup}/verify-phone`, headers, { code: deliveries.at(-1)!.code })).statusCode).toBe(204)
    const [confirmation] = await deliverLinks(email, 'recoverySetup')
    expect(confirmation?.path).toBe(setup)
    const prepared = await post(`${setup}/prepare`, headers, { emailProof: confirmation!.emailProof })
    expect(prepared.statusCode, prepared.body).toBe(200)
    const { issueId, recoveryKey } = prepared.json()
    expect((await post(`${setup}/activate`, headers, { issueId })).statusCode).toBe(204)

    const previousRefresh = createRefreshToken()
    await app.db!.query('insert into sessions (id,user_id,refresh_hash) values ($1,$2,$3)',
      [randomUUID(), userId, sha256(previousRefresh)])
    await ageSms(original)
    const oldLogin = await issueOtp(original)
    const phone = testPhone()
    const earlierLogin = await issueOtp(phone)
    await ageSms(phone)
    const { path, emailProof } = await requestRecovery(email, userId)
    const payload = { phone, emailProof, recoveryKey }
    const delivered = await publicPost(`${path}/send-sms`, payload)
    expect(delivered.statusCode, delivered.body).toBe(200)
    expect(delivered.headers['cache-control']).toBe('no-store')
    const code = deliveries.at(-1)!.code
    expect((await publicPost('/auth/otp/verify', { phone, code })).statusCode).toBe(401)
    expect((await publicPost(`${path}/verify-sms`, { ...payload, phone: testPhone(), code })).statusCode).toBe(401)
    const replies = await Promise.all([
      publicPost(`${path}/verify-sms`, { ...payload, code }),
      publicPost(`${path}/verify-sms`, { ...payload, code }),
    ])
    expect(replies.map((r) => r.statusCode).sort()).toEqual([204, 401])
    expect((await publicPost('/auth/otp/verify', { phone: original, code: oldLogin })).statusCode).toBe(401)
    expect((await publicPost('/auth/otp/verify', { phone, code: earlierLogin })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/users/me', headers })).statusCode).toBe(401)
    expect((await publicPost('/auth/refresh', { refreshToken: previousRefresh })).statusCode).toBe(401)
    expect((await state(userId))?.recovery_key_hash).toBeNull()
    expect((await state(userId))?.verified_email).toBe(email)
    const oldBinding = await app.inject({ method: 'GET', url: SETUP_PATH, headers })
    expect(oldBinding.statusCode, oldBinding.body).toBe(401)
    expect((await app.db!.query('select id from account_recovery_challenges where user_id=$1', [userId])).rowCount).toBe(0)
    const events = await app.db!.query("select action,diff from audit_log where actor_id=$1 and action='auth.phone_recovered'", [userId])
    expect(events.rows).toEqual([{ action: 'auth.phone_recovered', diff: null }])
    const notices: RecoveryMessage[] = []
    await sendDueRecoveryMail(app.db!, {
      secret: SETUP_SECRET, publicWebOrigin: PUBLIC_ORIGIN, send: async (notice) => { notices.push(notice) },
    })
    expect(notices.filter((notice) => notice.to === email).map((notice) => notice.text))
      .toEqual(['Номер для входа в ваш аккаунт изменился.'])

    const cooldown = await publicPost('/auth/otp', { phone })
    expect(cooldown.statusCode, cooldown.body).toBe(429)
    expect(Number(cooldown.headers['retry-after'])).toBeGreaterThan(0)
    await ageSms(phone)
    const login = await publicPost('/auth/otp/verify', { phone, code: await issueOtp(phone) })
    expect(login.statusCode, login.body).toBe(200)
    expect(login.json().consentRequired).toBe(false)
    const nextHeaders = { authorization: `Bearer ${login.json().accessToken}` }
    expect((await publicPost('/auth/refresh', { refreshToken: previousRefresh })).statusCode).toBe(401)
    const me = await app.inject({ method: 'GET', url: '/users/me', headers: nextHeaders })
    expect(me.statusCode, me.body).toBe(200)
    expect(me.json()).toMatchObject({ id: userId, phone, name: 'Синтетическая пара' })
    const exported = await app.inject({ method: 'GET', url: '/users/me/export', headers: nextHeaders })
    expect(exported.statusCode, exported.body).toBe(200)
    expect(exported.body).not.toContain(recoveryKey)
    expect(exported.body).not.toContain(emailProof)
  })

  it('keeps a valid email link but invalidates other recovery SMS for a reassigned number', async () => {
    const first = await owner()
    const second = await owner()
    const occupier = await owner()
    const firstBinding = await savedBinding(first.userId)
    const secondBinding = await savedBinding(second.userId)
    const phone = testPhone()
    await app.db!.query('update users set deleted_at = now() where id = $1', [occupier.userId])
    const a = await requestRecovery(firstBinding.email, first.userId)
    const b = await requestRecovery(secondBinding.email, second.userId)
    const credentialsA = { phone, emailProof: a.emailProof, recoveryKey: firstBinding.recoveryKey }
    const credentialsB = { phone, emailProof: b.emailProof, recoveryKey: secondBinding.recoveryKey }
    expect((await publicPost(`${a.path}/send-sms`, { ...credentialsA, phone: occupier.phone })).statusCode).toBe(409)
    expect((await publicPost(`${b.path}/send-sms`, credentialsB)).statusCode).toBe(200)
    const codeB = deliveries.at(-1)!.code
    await ageSms(phone)
    expect((await publicPost(`${a.path}/send-sms`, credentialsA)).statusCode).toBe(200)
    const codeA = deliveries.at(-1)!.code
    expect((await publicPost(`${a.path}/verify-sms`, { ...credentialsA, code: codeA })).statusCode).toBe(204)
    expect((await publicPost(`${b.path}/verify-sms`, { ...credentialsB, code: codeB })).statusCode).toBe(401)
    const other = await app.db!.query('select email_token_hash, sms_code_hash from account_recovery_challenges where user_id=$1', [second.userId])
    expect(other.rows).toEqual([{ email_token_hash: sha256(b.emailProof), sms_code_hash: null }])
  })

  it('shares invalid recovery key attempts across links and keeps the number on rejection', async () => {
    const { userId, phone: original } = await owner()
    const binding = await savedBinding(userId)
    const a = await requestRecovery(binding.email, userId)
    const b = await requestRecovery(binding.email, userId)
    const wrongKey = createRefreshToken()
    const phone = testPhone()
    for (const link of [a, b, a, b, a]) {
      const wrong = await publicPost(`${link.path}/send-sms`, { phone, emailProof: link.emailProof, recoveryKey: wrongKey })
      expect(wrong.statusCode, wrong.body).toBe(401)
    }
    const limited = await publicPost(`${b.path}/send-sms`, { phone, emailProof: b.emailProof, recoveryKey: binding.recoveryKey })
    expect(limited.statusCode, limited.body).toBe(429)
    expect((await app.db!.query('select phone from users where id=$1', [userId])).rows).toEqual([{ phone: original }])
  })

  it('leaves recovery unavailable without an explicitly injected private SMS adapter', async () => {
    const { userId, headers } = await owner()
    const disabled = await buildApp(settings, [], { recoverySetupSecret: SETUP_SECRET })
    try {
      const availability = await disabled.inject('/auth/recovery/availability')
      expect(availability.json()).toEqual({ enabled: false })
      expect((await app.inject('/auth/recovery/availability')).json()).toEqual({ enabled: true })
      const response = await disabled.inject({
        method: 'POST', url: SETUP_PATH, headers, payload: { email: `${userId}@example.invalid` },
      })
      expect(response.statusCode, response.body).toBe(503)
      expect(response.json().error.code).toBe('not_configured')
      const restore = await disabled.inject({
        method: 'POST', url: `/auth/recovery/${randomUUID()}/send-sms`,
        payload: { phone: testPhone(), emailProof: '1'.repeat(64), recoveryKey: createRefreshToken() },
      })
      expect(restore.statusCode).toBe(503)
      expect(await state(userId)).toBeUndefined()
    } finally {
      await disabled.close()
    }
  })
})
