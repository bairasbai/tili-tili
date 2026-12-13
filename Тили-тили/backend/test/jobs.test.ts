import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { randomInt } from 'node:crypto'
import webpush from 'web-push'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { hashCode } from '../src/auth/otp.js'
import { uuidv7 } from '../src/ids.js'
import { sendDuePushes, pushConfiguration, pushConfigured } from '../src/notify/push.js'
import { loadConfig } from '../src/config.js'
import { cleanup, expireStaleHolds } from '../src/jobs/index.js'

/**
 * Фоновые задачи раздела 5 и отправка push.
 *
 * Сама очередь BullMQ в тестах не поднимается — она бы стучалась в Redis
 * между прогонами и оставляла в нём расписание. Проверяется то, что очередь
 * вызывает: выборка созревших push, уборка и страховка на истечение брони.
 */
const DB = process.env.TEST_DATABASE_URL
const live = Boolean(DB)

const SECRET_A = 'a'.repeat(48)
const SECRET_R = 'b'.repeat(48)
const KEYS = webpush.generateVAPIDKeys()

it('T006: distinguishes absent, incomplete, mismatched and ready Web Push configuration', () => {
  const defaults = loadConfig({ NODE_ENV: 'test' })
  const configured = { ...defaults, vapidPublicKey: KEYS.publicKey, vapidPrivateKey: KEYS.privateKey }
  expect(pushConfiguration(defaults)).toEqual({ state: 'unavailable', reason: 'not_configured' })
  expect(pushConfiguration({ ...configured, vapidPrivateKey: null })).toEqual({ state: 'unavailable', reason: 'invalid_configuration' })
  expect(pushConfigured({ ...configured, vapidPublicKey: webpush.generateVAPIDKeys().publicKey })).toBe(false)
  expect(pushConfigured({ ...configured, vapidSubject: 'http://example.invalid' })).toBe(false)
  expect(pushConfiguration(configured)).toMatchObject({ state: 'configured', vapid: { publicKey: KEYS.publicKey } })
})

describe.skipIf(!live)('фоновые задачи', () => {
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
  // Настройки собираются лениво: `app` появляется только в beforeAll.
  const withKeys = () => ({ ...app.appConfig, vapidPublicKey: KEYS.publicKey, vapidPrivateKey: KEYS.privateKey })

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

  async function newUser() {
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
    const { rows } = await app.db!.query<{ id: string }>('select id from users where phone = $1', [phone])
    return { token, userId: rows[0]!.id }
  }

  /** `hours` — насколько срок в прошлом (минус) или в будущем (плюс). */
  /*
   * Своё уведомление в общей очереди.
   *
   * Очередь берёт двести САМЫХ РАННИХ созревших строк на всю базу. В общей
   * базе их накапливаются сотни от прошлых прогонов и живых проверок, и
   * свежая строка теста в первую двести не попадала — тест краснел, ничего не
   * сломав (ERR-0158, R-166: изоляция теста не должна зависеть от того, что
   * лежит в базе рядом).
   *
   * Поэтому созревшее уводим глубоко в прошлое: так оно гарантированно
   * оказывается в начале очереди. Будущее остаётся будущим — его порядок
   * значения не имеет.
   */
  const OLD_ENOUGH_HOURS = -24 * 365 * 10

  async function addNotification(userId: string, hours: number) {
    const id = uuidv7()
    await app.db!.query(
      `insert into notifications (id, user_id, kind, title, body, deliver_after)
       values ($1,$2,'system','Заголовок','Текст', now() + make_interval(hours => $3))`,
      [id, userId, hours < 0 ? OLD_ENOUGH_HOURS + hours : hours],
    )
    return id
  }

  /* ── отправка push ────────────────────────────────────────────────── */
  it('без ключей VAPID очередь сохраняет свежий push и закрывает просроченный', async () => {
    const user = await newUser()
    const fresh = await addNotification(user.userId, 0)
    const expired = await addNotification(user.userId, -1)

    expect(pushConfigured(app.appConfig)).toBe(false)
    expect(await sendDuePushes(app.db!, app.appConfig)).toMatchObject({ sent: 0, dropped: 0 })

    const { rows } = await app.db!.query<{ id: string; pushed_at: Date | null; push_disposition: string }>(
      'select id, pushed_at, push_disposition from notifications where id = any($1)',
      [[fresh, expired]],
    )
    expect(rows.find(row => row.id === fresh)).toMatchObject({ pushed_at: null, push_disposition: 'planned' })
    expect(rows.find(row => row.id === expired)).toMatchObject({ pushed_at: expect.any(Date), push_disposition: 'processed' })
  })

  it('созревшие уходят, будущие ждут', async () => {
    const user = await newUser()
    const due = await addNotification(user.userId, -1)
    const later = await addNotification(user.userId, 5)

    const provider = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, body: '', headers: {} })
    try {
      await sendDuePushes(app.db!, withKeys())
    } finally { provider.mockRestore() }

    const { rows } = await app.db!.query<{ id: string; pushed_at: Date | null }>(
      'select id, pushed_at from notifications where id = any($1)',
      [[due, later]],
    )
    const state = Object.fromEntries(rows.map((r) => [r.id === due ? 'созрело' : 'ждёт', r.pushed_at !== null]))
    // Отметка ставится сразу и в той же выборке: иначе два прохода очереди
    // возьмут одну строку и человек получит уведомление дважды.
    expect(state).toEqual({ созрело: true, ждёт: false })
  })

  it('временный сбой доставки оставляет подписку и планирует повтор', async () => {
    const user = await newUser()
    const noticeId = await addNotification(user.userId, 0)
    const subscriptionId = uuidv7()
    const endpoint = `https://fcm.googleapis.com/wp/${subscriptionId}`
    const db = app.db!
    // Уведомление ближе к началу общей очереди, но внутри окна доставки.
    await db.query("update notifications set deliver_after=now()-interval '23 hours 55 minutes' where id=$1", [noticeId])
    const provider = vi.spyOn(webpush, 'sendNotification').mockRejectedValue(new Error('Synthetic transport failure'))
    try {
      // Ночное окно отдельного тестового получателя пустое: сценарий проверяет ответ провайдера.
      await db.query(`insert into notification_prefs(user_id,quiet_from,quiet_to) values($1,'00:00','00:00')
        on conflict(user_id) do update set quiet_from=excluded.quiet_from,quiet_to=excluded.quiet_to`, [user.userId])
      await db.query(
        'insert into push_subscriptions (id,user_id,endpoint,keys) values ($1,$2,$3,$4)',
        [subscriptionId, user.userId, endpoint, JSON.stringify({ p256dh: KEYS.publicKey, auth: 'AAAAAAAAAAAAAAAAAAAAAA' })],
      )
      await sendDuePushes(db, withKeys())
      expect(provider).toHaveBeenCalledWith(expect.objectContaining({ endpoint }), expect.any(String), expect.any(Object))
      expect((await db.query(
        'select status,attempts,last_error from notification_push_deliveries where notification_id=$1 and subscription_id=$2',
        [noticeId, subscriptionId],
      )).rows).toEqual([{ status: 'retry_wait', attempts: 1, last_error: 'transport_failure' }])
      expect((await db.query('select id from push_subscriptions where id=$1', [subscriptionId])).rows).toEqual([{ id: subscriptionId }])
    } finally {
      provider.mockRestore()
      await db.query('delete from notification_prefs where user_id=$1', [user.userId])
      await db.query('delete from notifications where id=$1', [noticeId])
      await db.query('delete from push_subscriptions where id=$1', [subscriptionId])
    }
  })

  it('подписка принимается, когда ключи есть', async () => {
    const app2 = await buildApp({
      env: 'test',
      databaseUrl: DB ?? null,
      redisUrl: null,
      corsOrigins: [],
      jwtAccessSecret: SECRET_A,
      jwtRefreshSecret: SECRET_R,
      policyVersion: '2026-09-02',
      otpMaxPerHourTotal: 1_000_000,
      otpMaxPerIpHour: 1_000_000,
      vapidPublicKey: KEYS.publicKey,
      vapidPrivateKey: KEYS.privateKey,
    })
    await app2.ready()
    try {
      const phone = nextPhone()
      await app2.inject({ method: 'POST', url: '/auth/otp', payload: { phone }, remoteAddress: IP })
      const { rows } = await app2.db!.query<{ code_hash: string }>(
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
      const v = await app2.inject({ method: 'POST', url: '/auth/otp/verify', payload: { phone, code } })
      const token = v.json().accessToken as string
      await app2.inject({
        method: 'POST',
        url: '/users/me/consent',
        headers: { authorization: `Bearer ${token}` },
        payload: { policyVersion: '2026-09-02' },
      })

      const endpoint = `https://fcm.googleapis.com/wp/${uuidv7()}`
      const res = await app2.inject({
        method: 'POST',
        url: '/users/me/push-subscriptions',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          endpoint,
          keys: { p256dh: 'k', auth: 'a' },
        },
      })
      expect(res.statusCode).toBe(201)

      // Тот же браузер переподписался — это не второй телефон.
      const again = await app2.inject({
        method: 'POST',
        url: '/users/me/push-subscriptions',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          endpoint,
          keys: { p256dh: 'k2', auth: 'a2' },
        },
      })
      expect(again.statusCode).toBe(201)
    } finally {
      await app2.close()
    }
  })

  /* ── уборка ───────────────────────────────────────────────────────── */
  it('уборка сносит просроченное и не трогает живое', async () => {
    const user = await newUser()
    const expiredOtpId = uuidv7()
    await app.db!.query(
      `insert into otp_codes (id, phone, code_hash, created_at, expires_at, attempts)
       values ($1, $2, 'x', now() - interval '25 hours', now() - interval '24 hours', 0)`,
      [expiredOtpId, nextPhone()],
    )
    const recentExpiredOtp = uuidv7()
    await app.db!.query(
      `insert into otp_codes (id, phone, code_hash, created_at, expires_at, attempts)
       values ($1, $2, 'x', now() - interval '10 minutes', now() - interval '5 minutes', 0)`,
      [recentExpiredOtp, nextPhone()],
    )
    const freshPhone = nextPhone()
    await app.db!.query(
      `insert into otp_codes (id, phone, code_hash, expires_at, attempts)
       values ($1, $2, 'x', now() + interval '1 hour', 0)`,
      [uuidv7(), freshPhone],
    )
    const oldKey = `old-${uuidv7()}`
    await app.db!.query(
      `insert into idempotency_keys (key, user_id, route, request_hash, created_at)
       values ($1, $2, 'test', 'h', now() - interval '3 days')`,
      [oldKey, user.userId],
    )

    /* Счётчики из ответа не утверждаем на «не меньше одного»: базу делит
     * `audit26`, чья уборка идёт в соседнем процессе и могла снести эти
     * строки первой — тогда здесь честно вернётся 0 (R-177). Доказательство —
     * состояние базы: просроченное исчезло, живое осталось. */
    const removed = await cleanup(app)
    expect(removed.otp_codes).toBeTypeOf('number')
    expect(removed.idempotency_keys).toBeTypeOf('number')

    const n = async (sql: string, params: unknown[]) => {
      const { rows } = await app.db!.query<{ n: string }>(sql, params)
      return Number(rows[0]!.n)
    }
    expect(await n('select count(*)::text as n from otp_codes where id = $1', [expiredOtpId])).toBe(0)
    expect(await n('select count(*)::text as n from otp_codes where id = $1', [recentExpiredOtp])).toBe(1)
    expect(await n('select count(*)::text as n from idempotency_keys where key = $1', [oldKey])).toBe(0)
    // Живой код удалять нельзя: человек как раз вводит его в форму.
    expect(await n('select count(*)::text as n from otp_codes where phone = $1', [freshPhone])).toBe(1)
  })

  it('expires idle sessions after the account lock is released', async () => {
    const { userId } = await newUser()
    const db = app.db!
    const read = async () => (await db.query<{ revoked_at: Date | null }>(
      'select revoked_at from sessions where user_id = $1', [userId],
    )).rows
    await db.tx(async (client) => {
      await client.query('select id from users where id = $1 for update', [userId])
      await db.query("update sessions set last_used_at = now() - interval '31 days' where user_id = $1", [userId])
      await cleanup(app)
      expect(await read()).toEqual([{ revoked_at: null }])
    })
    await cleanup(app)
    expect(await read()).toEqual([{ revoked_at: expect.any(Date) }])
  })

  it('expires recovery attempts, mail and rate limits while keeping live entries', async () => {
    const { userId } = await newUser()
    const db = app.db!
    const email = `${userId}@example.invalid`
    const seed = async (start: number, end: number, revision: number) => {
      const id = uuidv7()
      const link = uuidv7()
      const notice = uuidv7()
      const subject = String(revision).repeat(64)
      await db.query(`insert into account_recovery_challenges(id,user_id,revision,purpose,email,issued_at,expires_at)
        values ($1,$2,$3,'recover',$4,statement_timestamp()+make_interval(mins=>$5),statement_timestamp()+make_interval(mins=>$6))`,
      [id, userId, revision, email, start, end])
      await db.query(`insert into account_recovery_mail(id,user_id,revision,kind,recipient,challenge_id,available_at,expires_at)
        values ($1,$2,$3,'challenge_link',$4,$5,statement_timestamp()+make_interval(mins=>$6),statement_timestamp()+make_interval(mins=>$7)),
               ($8,$2,$3,'address_changed',$4,null,statement_timestamp()+make_interval(mins=>$6),statement_timestamp()+make_interval(mins=>$7))`,
      [link, userId, revision, email, id, start, end, notice])
      await db.query(`insert into account_recovery_limits(bucket,subject_hash,user_id,window_start,expires_at,attempts)
        values ($1,$2,$3,statement_timestamp()+make_interval(mins=>$4),statement_timestamp()+make_interval(mins=>$5),1)`,
      [`test-${userId.replaceAll('-', '')}`, subject, userId, start, end])
    }
    await db.query('insert into account_recovery_settings(user_id) values ($1)', [userId])
    await seed(-60, -30, 1)
    // Keep the live cleanup fixture outside the delivery worker's due window.
    await seed(24 * 60, 25 * 60, 2)
    await db.tx(async (holder) => {
      await holder.query('select id from account_recovery_challenges where user_id=$1 and revision=1 for update', [userId])
      await holder.query('select id from account_recovery_mail where user_id=$1 and revision=1 for update', [userId])
      await holder.query('select bucket from account_recovery_limits where user_id=$1 and expires_at <= now() for update', [userId])
      await cleanup(app)
      for (const [table, expected] of [
        ['account_recovery_challenges', 2], ['account_recovery_mail', 4], ['account_recovery_limits', 2],
      ] as const) {
        expect((await holder.query(`select count(*)::int as n from ${table} where user_id=$1`, [userId])).rows)
          .toEqual([{ n: expected }])
      }
    })
    await cleanup(app)
    expect((await db.query('select revision::int from account_recovery_challenges where user_id=$1', [userId])).rows)
      .toEqual([{ revision: 2 }])
    expect((await db.query('select revision::int from account_recovery_mail where user_id=$1 order by kind', [userId])).rows)
      .toEqual([{ revision: 2 }, { revision: 2 }])
    expect((await db.query('select subject_hash from account_recovery_limits where user_id=$1', [userId])).rows)
      .toEqual([{ subject_hash: '2'.repeat(64) }])
  })

  /* ── страховка на бронь ───────────────────────────────────────────── */
  it('просроченная бронь снимается, даже если в приложение никто не заходил', async () => {
    const user = await newUser()
    const w = await app.inject({
      method: 'POST',
      url: '/weddings',
      headers: auth(user.token),
      payload: {
        partnerName: 'Тимур',
        date: '2027-06-14',
        city: { name: 'Казань', region: 'Татарстан' },
      },
    })
    const weddingId = w.json().id as string
    const slots = (
      await app.inject({ method: 'GET', url: `/weddings/${weddingId}/slots`, headers: auth(user.token) })
    ).json() as { id: string }[]

    const dealId = uuidv7()
    await app.db!.query(
      `insert into deals (id, wedding_id, slot_id, state, price, currency, negotiating_until, external_name)
       values ($1,$2,$3,'negotiating',1000000,'RUB', now() - interval '1 hour', 'Кто-то')`,
      [dealId, weddingId, slots[0]!.id],
    )

    const freed = await expireStaleHolds(app)
    expect(freed).toBeGreaterThanOrEqual(1)

    const { rows } = await app.db!.query<{ state: string; events: string }>(
      `select d.state, (select count(*)::text from deal_events e where e.deal_id = d.id) as events
         from deals d where d.id = $1`,
      [dealId],
    )
    // Запись в журнал — та же, что и на ленивом пути: история не должна
    // зависеть от того, кто первым заметил истечение.
    expect(rows[0]).toMatchObject({ state: 'candidate' })
    expect(Number(rows[0]!.events)).toBeGreaterThanOrEqual(1)
  })
})
