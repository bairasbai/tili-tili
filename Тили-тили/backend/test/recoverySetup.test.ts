import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { SmsDeliveryError } from '../src/auth/sms.js'
import type { Config } from '../src/config.js'
import { signAccessToken } from '../src/auth/tokens.js'
import { sendDueRecoveryMail, type RecoveryMessage } from '../src/jobs/recovery-mail.js'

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
    app = await buildApp(settings, [], { recoverySetupSecret: SETUP_SECRET })
    await app.ready()
    vi.spyOn(app.sms, 'send').mockImplementation(async (phone, message) => {
      if (deliveryFailure) throw deliveryFailure
      const code = message.match(/\b(?:[0-9]{6}|[0-9]{4})\b/)?.[0]
      if (!code) throw new Error('No code in synthetic SMS')
      deliveries.push({ phone, code })
    })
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
    await app.db!.query('update sessions set revoked_at = statement_timestamp() where user_id = $1', [revoked.userId])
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
    const proofRows = async () => (await app.db!.query<{ id: string; email_token_hash: string }>(
      `select id, email_token_hash from account_recovery_challenges
        where user_id = $1 and purpose = 'recover' and closed_at is null order by id`, [userId],
    )).rows
    const [old] = await proofRows()
    expect(old).toBeDefined()
    const parallel = await Promise.all(Array.from({ length: 5 }, (_, i) => request(address, `${source}${i + 2}`)))
    expect(parallel.map(shape)).toEqual(parallel.map(() => shape(unknown)))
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
    expect((await attempts()).rowCount).toBe(1)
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
      expect((await post(`${SETUP_PATH}/${first.json().attemptId}/verify-phone`, headers,
        { code: wrong(firstCode) })).statusCode).toBe(401)
    }
    await app.db!.query("update otp_codes set created_at=now()-interval '2 minutes' where phone=$1", [phone])
    const second = await post(SETUP_PATH, headers, { email })
    expect(second.statusCode, second.body).toBe(201)
    const secondCode = deliveries.at(-1)!.code
    const path = `${SETUP_PATH}/${second.json().attemptId}/verify-phone`
    expect((await post(path, headers, { code: wrong(secondCode) })).statusCode).toBe(401)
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

  it('leaves setup unavailable without an explicitly injected local secret', async () => {
    const { userId, headers } = await owner()
    const disabled = await buildApp(settings)
    try {
      const response = await disabled.inject({
        method: 'POST', url: SETUP_PATH, headers, payload: { email: `${userId}@example.invalid` },
      })
      expect(response.statusCode, response.body).toBe(503)
      expect(response.json().error.code).toBe('not_configured')
      expect(await state(userId)).toBeUndefined()
    } finally {
      await disabled.close()
    }
  })
})
