import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import * as Sentry from '@sentry/node'
import { buildApp } from '../src/app.js'
import { withTerminalDayFixture } from './helpers/dayFixture.js'
import { hashCode, MAX_ATTEMPTS } from '../src/auth/otp.js'
import { createRefreshToken, hashRefreshToken, signAccessToken } from '../src/auth/tokens.js'
import { uuidv7 } from '../src/ids.js'
import { createDb, type Queryable } from '../src/plugins/db.js'
import * as ratelimit from '../src/plugins/ratelimit.js'
import { notify, notifyWedding } from '../src/notify/notify.js'
import { announceDealEvents, eraseDeletedUsers, rsvpDigest } from '../src/jobs/index.js'

/* Подменяется весь модуль: в ESM пространство имён неизменяемо, и шпионить
 * за отдельным экспортом нельзя. Нужен ради `reportJobFailure` (D4-12). */
vi.mock('@sentry/node', () => ({
  init: vi.fn(),
  flush: vi.fn(async () => true),
  captureException: vi.fn(() => 'id'),
  withScope: vi.fn((fn: (scope: { setTag: () => void }) => void) => fn({ setTag: () => undefined })),
}))

/**
 * Регрессии ревью старого кода 2026-09-11 — вход, профиль, команда, экспорт,
 * приглашения, уведомления, фоновые задачи, каркас (D1/D2/D3/D4/D5/D6).
 *
 * Каждый тест здесь был красным на коде до фикса — цитаты в отчёте
 * `FIX-BE-A.md`. База общая с соседними наборами (R-177/R-226/R-227): состояние
 * утверждается по своим строкам и своим ключам, а не по счётчикам.
 */
const DB = process.env.TEST_DATABASE_URL
const live = Boolean(DB)
const SECRET_A = 'a'.repeat(48)
const SECRET_R = 'b'.repeat(48)

describe('D6-02: ключ ограничителя по токену — только по токену с верной подписью', () => {
  const fake = (authorization?: string) =>
    ({
      headers: authorization ? { authorization } : {},
      ip: '198.18.7.7',
      params: {},
      query: {},
    }) as unknown as FastifyRequest

  it('мусорные Bearer делят ключ адреса, подписанные токены получают свой', async () => {
    const bare = await ratelimit.rateLimitKey(fake(), SECRET_A)
    expect(bare).toBe('ip:198.18.7.7')
    /* До фикса ключом был sha256 от СЫРОГО заголовка: каждый случайный
     * Bearer — новый ключ, и лимит на адрес не срабатывал никогда. */
    expect(await ratelimit.rateLimitKey(fake(`Bearer ${'x'.repeat(40)}`), SECRET_A)).toBe(bare)
    expect(await ratelimit.rateLimitKey(fake(`Bearer ${'y'.repeat(40)}-${randomInt(1, 1_000_000)}`), SECRET_A)).toBe(bare)

    const one = await signAccessToken(SECRET_A, { sub: randomUUID(), sid: randomUUID() })
    const two = await signAccessToken(SECRET_A, { sub: randomUUID(), sid: randomUUID() })
    const keyOne = await ratelimit.rateLimitKey(fake(`Bearer ${one}`), SECRET_A)
    const keyTwo = await ratelimit.rateLimitKey(fake(`Bearer ${two}`), SECRET_A)
    expect(keyOne.startsWith('u:')).toBe(true)
    expect(keyOne).not.toBe(keyTwo)
    expect(keyOne).not.toBe(bare)
    // Тот же токен — тот же ключ: счёт идёт по человеку, а не по запросу.
    expect(await ratelimit.rateLimitKey(fake(`Bearer ${one}`), SECRET_A)).toBe(keyOne)

    // Подпись чужим секретом — тот же мусор, что случайная строка.
    const forged = await signAccessToken('z'.repeat(48), { sub: randomUUID(), sid: randomUUID() })
    expect(await ratelimit.rateLimitKey(fake(`Bearer ${forged}`), SECRET_A)).toBe(bare)
  })
})

describe.skipIf(!live)('ревью старого кода: вход, профиль, команда, уведомления, задачи, каркас', () => {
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
  const key = () => ({ 'idempotency-key': randomUUID() })
  const nextPhone = () => `+79${RUN}${String(++counter).padStart(3, '0')}`
  const KAZAN = { name: 'Казань', region: 'Татарстан' }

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
  /** Повторный код на тот же номер раньше минуты не выдаётся — отматываем прежний. */
  async function pretendMinutePassed(phone: string) {
    await app.db!.query("update otp_codes set created_at = created_at - interval '2 minutes' where phone = $1", [phone])
  }
  async function signIn(phone: string, device?: string) {
    const otp = await app.inject({ method: 'POST', url: '/auth/otp', payload: { phone }, remoteAddress: IP })
    expect(otp.statusCode).toBe(200)
    const v = await app.inject({
      method: 'POST',
      url: '/auth/otp/verify',
      payload: { phone, code: await readCode(phone), ...(device ? { device } : {}) },
    })
    expect(v.statusCode).toBe(200)
    return v.json() as { accessToken: string; refreshToken: string; user: { id: string } }
  }
  async function consent(token: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/users/me/consent',
      headers: auth(token),
      payload: { policyVersion: '2026-09-02' },
    })
    expect(res.statusCode).toBe(201)
  }
  async function newUser() {
    const phone = nextPhone()
    const s = await signIn(phone)
    await consent(s.accessToken)
    return { token: s.accessToken, refresh: s.refreshToken, userId: s.user.id, phone }
  }
  async function newWedding(token: string, date = '2027-11-06', city = KAZAN) {
    const created = await app.inject({
      method: 'POST',
      url: '/weddings',
      headers: auth(token),
      payload: { partnerName: 'Тимур', date, city, budgetTotal: { amount: 100_000_000, currency: 'RUB' } },
    })
    expect(created.statusCode).toBe(201)
    return created.json().id as string
  }
  async function invite(couple: { token: string }, weddingId: string, role: 'couple' | 'helper' | 'coordinator') {
    const res = await app.inject({
      method: 'POST',
      url: `/weddings/${weddingId}/invites`,
      headers: auth(couple.token),
      payload: { role },
    })
    expect(res.statusCode).toBe(201)
    return res.json().code as string
  }
  async function join(couple: { token: string }, weddingId: string, role: 'couple' | 'helper' | 'coordinator') {
    const member = await newUser()
    const code = await invite(couple, weddingId, role)
    const accepted = await app.inject({ method: 'POST', url: `/invites/${code}/accept`, headers: auth(member.token) })
    expect(accepted.statusCode).toBe(200)
    return member
  }
  async function newVendor(categoryId: string) {
    const owner = await newUser()
    const profile = await app.inject({
      method: 'PUT',
      url: '/vendor/profile',
      headers: auth(owner.token),
      payload: { name: `${categoryId} ${RUN}-${++counter}`, categoryId, city: KAZAN },
    })
    expect(profile.statusCode).toBe(200)
    await app.inject({ method: 'POST', url: '/vendor/profile/publish', headers: auth(owner.token) })
    return { owner, vendorId: profile.json().id as string, name: profile.json().name as string }
  }
  async function firstSlot(token: string, weddingId: string, categoryId: string) {
    const slots = (
      await app.inject({ method: 'GET', url: `/weddings/${weddingId}/slots`, headers: auth(token) })
    ).json() as { id: string; categoryId: string }[]
    return slots.find((s) => s.categoryId === categoryId)!.id
  }
  async function book(token: string, weddingId: string, categoryId: string, vendorId: string) {
    const slotId = await firstSlot(token, weddingId, categoryId)
    const booked = await app.inject({
      method: 'POST',
      url: `/weddings/${weddingId}/slots/${slotId}/book`,
      headers: { ...auth(token), ...key() },
      payload: { vendorId, price: { amount: 5_000_000, currency: 'RUB' } },
    })
    expect(booked.statusCode).toBe(200)
    return { slotId, dealId: booked.json().deal.id as string }
  }
  /** Настоящая ошибка Postgres посреди задачи: триггер выполняет `body` перед строкой. */
  async function withTrigger(table: string, event: 'insert' | 'update' | 'delete', body: string, fn: () => Promise<void>) {
    const name = `audit28_fault_${RUN}_${++counter}`
    await app.db!.query(
      `create function ${name}() returns trigger language plpgsql as $$
         begin ${body} return coalesce(new, old); end $$`,
    )
    await app.db!.query(`create trigger ${name} before ${event} on ${table} for each row execute function ${name}()`)
    try {
      await fn()
    } finally {
      await app.db!.query(`drop trigger if exists ${name} on ${table}`)
      await app.db!.query(`drop function if exists ${name}()`)
    }
  }
  /**
   * Разбирает журнал сделок до СВОЕЙ сделки: задача берёт старейшие события
   * пачкой, а в общей базе их накопилось от соседних наборов.
   */
  async function drainDealEvents(dealId: string) {
    for (let pass = 0; pass < 50; pass++) {
      await announceDealEvents(app)
      const { rows } = await app.db!.query('select 1 from deal_events where deal_id = $1 and notified_at is null', [dealId])
      if (rows.length === 0) return
    }
    throw new Error('события сделки не разобраны за 50 проходов')
  }
  const linked = async (userId: string, link: string) =>
    (
      await app.db!.query<{ title: string; body: string }>(
        'select title, body from notifications where user_id = $1 and link = $2 order by created_at',
        [userId, link],
      )
    ).rows
  /**
   * Гонка требует тёплого пула: на холодном соединения открываются по
   * очереди, и параллельные запросы выстраиваются друг за другом — тогда
   * второй читает уже записанное первым, и дефекта «оба прочитали одно» не
   * видно. Десять параллельных запросов открывают все соединения пула.
   */
  const warmPool = () => Promise.all(Array.from({ length: 10 }, () => app.db!.query('select pg_sleep(0.05)')))
  const memberRole = async (weddingId: string, userId: string) =>
    (
      await app.db!.query<{ role: string }>('select role from wedding_members where wedding_id = $1 and user_id = $2', [
        weddingId,
        userId,
      ])
    ).rows[0]?.role ?? null

  /* ── вход и сессии ────────────────────────────────────────────────── */

  it.each(['текущий', 'предыдущий внутри окна', 'предыдущий после окна'])('D1-01: завершённое устройство предъявляет %s refresh, остальные сессии живы', async (tokenKind) => {
    const phone = nextPhone()
    const kicked = await signIn(phone, 'Старый телефон')
    await consent(kicked.accessToken)
    if (tokenKind !== 'текущий') {
      const rotated = await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: kicked.refreshToken } })
      expect(rotated.statusCode).toBe(200)
    }
    if (tokenKind === 'предыдущий после окна') {
      await app.db!.query("update sessions set rotated_at = now() - interval '1 minute' where user_id = $1", [
        kicked.user.id,
      ])
    }
    await pretendMinutePassed(phone)
    const keeper = await signIn(phone, 'Новый телефон')

    // «Выйти везде» с нового устройства: старое погашено.
    expect(
      (await app.inject({ method: 'DELETE', url: '/users/me/sessions', headers: auth(keeper.accessToken) })).statusCode,
    ).toBe(204)

    // Старое устройство пытается обновить пару после завершения своей сессии.
    const res = await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: kicked.refreshToken } })
    expect(res.statusCode).toBe(401)
    expect(res.json().error.code).toBe('unauthorized')

    /* До фикса это считалось кражей и гасило ВСЕ сессии — включая ту,
     * с которой человек только что «выгнал постороннего». */
    expect((await app.inject({ method: 'GET', url: '/users/me', headers: auth(keeper.accessToken) })).statusCode).toBe(200)
    const kept = await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: keeper.refreshToken } })
    expect(kept.statusCode).toBe(200)
    const { rows } = await app.db!.query("select 1 from audit_log where actor_id = $1 and action = 'auth.refresh_reuse'", [
      kicked.user.id,
    ])
    expect(rows).toHaveLength(0)
  })

  it('keeps the replacement session when an earlier refresh resumes after account recovery', async () => {
    const old = await signIn(nextPhone())
    await consent(old.accessToken)
    const refresh = (token: string) => app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: token } })
    expect((await refresh(old.refreshToken)).statusCode).toBe(200)
    const db = app.db!
    await db.query("update sessions set rotated_at = now() - interval '1 minute' where user_id = $1", [old.user.id])
    const presented = hashRefreshToken(old.refreshToken)
    const replacement = createRefreshToken()
    const newPhone = nextPhone()
    const query = db.query
    const discovery = vi.spyOn(db, 'query').mockImplementation(async (sql, values) => {
      const result = await query(sql, values)
      if (sql.includes('prev_refresh_hash = $1') && values?.[0] === presented) {
        // Emulate the account transaction the recovery route will execute.
        await db.tx(async (client) => {
          await client.query('update users set phone = $2 where id = $1', [old.user.id, newPhone])
          await client.query('update sessions set revoked_at = clock_timestamp() where user_id = $1', [old.user.id])
          await client.query('insert into sessions (id, user_id, refresh_hash) values ($1, $2, $3)', [
            uuidv7(), old.user.id, hashRefreshToken(replacement),
          ])
        })
      }
      return result
    })
    try {
      const response = await refresh(old.refreshToken)
      expect(response.statusCode).toBe(401)
      expect(response.json().error.code).toBe('unauthorized')
    } finally {
      discovery.mockRestore()
    }
    const kept = await refresh(replacement)
    expect(kept.statusCode).toBe(200)
    expect(kept.json().user.phone).toBe(newPhone)
    const reuse = await db.query("select 1 from audit_log where actor_id = $1 and action = 'auth.refresh_reuse'", [old.user.id])
    expect(reuse.rowCount).toBe(0)
  })

  it('keeps the original account locked until the refresh response contains the original phone', async () => {
    const phone = nextPhone()
    const old = await signIn(phone)
    const db = app.db!
    const tx = db.tx
    const replacementPhone = nextPhone()
    let accountWasLocked = false
    const refreshProfile = (query: Queryable['query']): Queryable['query'] => async (sql, values) => {
      if (sql.startsWith('select id, name, phone from users') && values?.[0] === old.user.id) {
        try {
          await tx(async (client) => {
            await client.query('select id from users where id = $1 for update nowait', [old.user.id])
          })
        } catch (error) {
          if ((error as { code?: string }).code !== '55P03') throw error
          accountWasLocked = true
        }
      }
      return query(sql, values)
    }
    const query = db.query
    const pooled = vi.spyOn(db, 'query').mockImplementation(refreshProfile(query))
    const transactional = vi.spyOn(db, 'tx').mockImplementation((action) =>
      tx((client) => action({ query: refreshProfile(client.query) })),
    )
    const refresh = (token: string) => app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: token } })
    const response = await refresh(old.refreshToken).finally(() => {
      transactional.mockRestore()
      pooled.mockRestore()
    })
    expect(response.statusCode).toBe(200)
    expect(accountWasLocked).toBe(true)
    expect(response.json().user.phone).toBe(phone)

    await db.tx(async (client) => {
      await client.query('update users set phone = $2 where id = $1', [old.user.id, replacementPhone])
      await client.query('update sessions set revoked_at = clock_timestamp() where user_id = $1', [old.user.id])
    })
    expect((await refresh(response.json().refreshToken as string)).statusCode).toBe(401)
  })

  it('expires an idle previous refresh without closing another device', async () => {
    const phone = nextPhone()
    const stale = await signIn(phone, 'Неактивный телефон')
    await consent(stale.accessToken)
    const refresh = (token: string) => app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: token } })
    expect((await refresh(stale.refreshToken)).statusCode).toBe(200)
    await pretendMinutePassed(phone)
    const kept = await signIn(phone, 'Действующий телефон')
    await app.db!.query(
      `update sessions set last_used_at = now() - interval '31 days', rotated_at = now() - interval '31 days'
        where user_id = $1 and device = 'Неактивный телефон'`,
      [stale.user.id],
    )
    expect((await refresh(stale.refreshToken)).statusCode).toBe(401)
    expect((await refresh(kept.refreshToken)).statusCode).toBe(200)
  })

  it('rejects logout on the retired device after recovery has replaced its session', async () => {
    const old = await signIn(nextPhone())
    await consent(old.accessToken)
    const db = app.db!
    const replacement = createRefreshToken()
    const tx = db.tx
    const probe = vi.spyOn(db, 'tx').mockImplementationOnce(async (action) => {
      await tx(async (client) => {
        await client.query('update users set phone = $2 where id = $1', [old.user.id, nextPhone()])
        await client.query('update sessions set revoked_at = clock_timestamp() where user_id = $1', [old.user.id])
        await client.query('insert into sessions (id, user_id, refresh_hash) values ($1, $2, $3)', [
          uuidv7(), old.user.id, hashRefreshToken(replacement),
        ])
      })
      return tx(action)
    })
    const logout = await app.inject({
      method: 'DELETE', url: '/users/me/sessions', headers: auth(old.accessToken),
    }).finally(() => probe.mockRestore())
    expect(logout.statusCode).toBe(401)
    const kept = await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: replacement } })
    expect(kept.statusCode).toBe(200)
  })

  it('D1-06: три одновременных refresh одним токеном — одна пара выдана, остальным refresh_superseded, ничего не погашено', async () => {
    const user = await newUser()
    await warmPool()
    const burst = await Promise.all(
      Array.from({ length: 3 }, () =>
        app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: user.refresh } }),
      ),
    )
    const won = burst.filter((r) => r.statusCode === 200)
    // До фикса ротация шла `update … where id = $1` без условия на прежний хеш — обе вкладки получали по паре, и одна из них была не из базы.
    expect(won).toHaveLength(1)
    for (const lost of burst.filter((r) => r.statusCode !== 200)) {
      expect(lost.statusCode).toBe(401)
      expect(lost.json().error.code).toBe('refresh_superseded')
    }
    const { rows: alive } = await app.db!.query<{ n: string }>(
      'select count(*)::text as n from sessions where user_id = $1 and revoked_at is null',
      [user.userId],
    )
    expect(alive[0]!.n).toBe('1')
    // Выданная пара рабочая: следующий обмен проходит.
    const next = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken: won[0]!.json().refreshToken as string },
    })
    expect(next.statusCode).toBe(200)
  })

  it.each([false, true])('keeps a valid SMS usable after a session write fails (restoring=%s)', async (restoring) => {
    const phone = nextPhone()
    const previous = restoring ? await signIn(phone) : null
    if (previous) {
      await consent(previous.accessToken)
      const removed = await app.inject({ method: 'DELETE', url: '/users/me/consent', headers: auth(previous.accessToken) })
      expect(removed.statusCode).toBe(204)
      await pretendMinutePassed(phone)
    }
    const sent = await app.inject({ method: 'POST', url: '/auth/otp', payload: { phone }, remoteAddress: IP })
    expect(sent.statusCode).toBe(200)
    await app.db!.query('update otp_codes set attempts = $2 where phone = $1 and consumed_at is null', [phone, MAX_ATTEMPTS - 1])
    const device = `audit28-atomic-${RUN}`
    const payload = { phone, code: await readCode(phone), device }
    const verify = () => app.inject({ method: 'POST', url: '/auth/otp/verify', payload })

    await withTrigger('sessions', 'insert', `if new.device = '${device}' then raise exception 'fixture session write failed'; end if;`, async () => {
      expect((await verify()).statusCode).toBe(500)
    })

    const code = await app.db!.query('select attempts from otp_codes where phone = $1 and consumed_at is null', [phone])
    expect(code.rows).toEqual([{ attempts: MAX_ATTEMPTS - 1 }])
    const account = await app.db!.query<{ id: string; deleted_at: Date | null }>('select id, deleted_at from users where phone = $1', [phone])
    if (previous) {
      expect(account.rows).toEqual([{ id: previous.user.id, deleted_at: expect.any(Date) }])
      const audit = await app.db!.query(`select action from audit_log
        where actor_id = $1 and action in ('auth.login', 'user.restored')`, [previous.user.id])
      expect(audit.rows).toEqual([{ action: 'auth.login' }])
    } else {
      expect(account.rows).toEqual([])
    }

    const replies = await Promise.all([verify(), verify()])
    expect(replies.map(reply => reply.statusCode).sort()).toEqual([200, 401])
    const result = replies.find(reply => reply.statusCode === 200)!.json() as { user: { id: string }; consentRequired: boolean }
    expect(result.consentRequired).toBe(true)
    const userId = result.user.id
    if (previous) expect(userId).toBe(previous.user.id)
    const sessions = await app.db!.query('select id from sessions where user_id = $1 and revoked_at is null', [userId])
    const logins = await app.db!.query("select 1 from audit_log where actor_id = $1 and action = 'auth.login'", [userId])
    expect(sessions.rowCount).toBe(1)
    expect(logins.rowCount).toBe(previous ? 2 : 1)
  })

  it('keeps an account restored by SMS after cleanup has selected the old record', async () => {
    const phone = nextPhone()
    const original = await signIn(phone)
    await consent(original.accessToken)
    const removed = await app.inject({ method: 'DELETE', url: '/users/me/consent', headers: auth(original.accessToken) })
    expect(removed.statusCode).toBe(204)
    const db = app.db!
    await db.query("update users set deleted_at = now() - interval '31 days' where id = $1", [original.user.id])
    const query = db.query
    let restored: Awaited<ReturnType<typeof signIn>> | undefined

    const selected = vi.spyOn(db, 'query').mockImplementation(async (sql, values) => {
      const result = await query(sql, values)
      if (/select id, phone from users\b[\s\S]+order by deleted_at(?:, id)? limit 100/.test(sql)) {
        selected.mockRestore()
        expect(result.rows.some((row) => row.id === original.user.id)).toBe(true)
        // At selection the job saw the old row. Let a valid login complete before it acquires the lock.
        await db.query("update users set deleted_at = now() - interval '1 day' where id = $1", [original.user.id])
        await pretendMinutePassed(phone)
        restored = await signIn(phone)
      }
      return result
    })
    try {
      await eraseDeletedUsers(app)
    } finally {
      selected.mockRestore()
    }

    expect(restored?.user.id).toBe(original.user.id)
    const account = await db.query('select deleted_at from users where id = $1', [original.user.id])
    expect(account.rows).toEqual([{ deleted_at: null }])
    const sessions = await db.query('select id from sessions where user_id = $1 and revoked_at is null', [original.user.id])
    expect(sessions.rowCount).toBe(1)
  })

  it('D1-07: восемь параллельных неверных кодов — только 401 и 429, без 500; попыток ровно пять', async () => {
    const phone = nextPhone()
    expect((await app.inject({ method: 'POST', url: '/auth/otp', payload: { phone }, remoteAddress: IP })).statusCode).toBe(200)
    const right = await readCode(phone)
    const wrong = right === '0000' ? '0001' : '0000'
    await warmPool()
    const burst = await Promise.all(
      Array.from({ length: 8 }, () =>
        app.inject({ method: 'POST', url: '/auth/otp/verify', payload: { phone, code: wrong } }),
      ),
    )
    const codes = burst.map((r) => r.statusCode)
    // До фикса шестой инкремент упирался в CHECK attempts <= 5 → 500 и авария в логе.
    expect(codes).not.toContain(500)
    expect(codes.every((c) => c === 401 || c === 429)).toBe(true)
    const { rows } = await app.db!.query<{ attempts: number }>(
      'select attempts from otp_codes where phone = $1 order by created_at desc limit 1',
      [phone],
    )
    expect(rows[0]!.attempts).toBe(5)
  })

  it('D1-19: уже погашенную сессию не погасить второй раз — 404; свою — можно, так выходит приложение', async () => {
    const phone = nextPhone()
    const first = await signIn(phone, 'Телефон')
    await consent(first.accessToken)
    const mine = (
      (await app.inject({ method: 'GET', url: '/users/me/sessions', headers: auth(first.accessToken) })).json() as {
        id: string
        current: boolean
      }[]
    ).find((s) => s.current)!.id
    /* Своя сессия гасится этим же путём — последним шагом выхода из приложения
       (ERR-0233): после неё токен мёртв на сервере, а не только стёрт на устройстве. */
    const self = await app.inject({ method: 'DELETE', url: `/users/me/sessions/${mine}`, headers: auth(first.accessToken) })
    expect(self.statusCode).toBe(204)
    expect(
      (await app.inject({ method: 'GET', url: '/users/me', headers: auth(first.accessToken) })).statusCode,
      'токен погашенной сессии обязан умереть',
    ).toBe(401)

    await pretendMinutePassed(phone)
    const second = await signIn(phone, 'Ноутбук')
    const other = (
      (await app.inject({ method: 'GET', url: '/users/me/sessions', headers: auth(second.accessToken) })).json() as {
        id: string
        current: boolean
      }[]
    ).find((s) => s.current)!.id
    await pretendMinutePassed(phone)
    const third = await signIn(phone, 'Планшет')
    expect(
      (await app.inject({ method: 'DELETE', url: `/users/me/sessions/${other}`, headers: auth(third.accessToken) })).statusCode,
    ).toBe(204)
    // Повторное завершение уже погашенной — 404, а не 204 с перезаписью revoked_at.
    expect(
      (await app.inject({ method: 'DELETE', url: `/users/me/sessions/${other}`, headers: auth(third.accessToken) })).statusCode,
    ).toBe(404)
  })

  it('D6-05: refresh мягко удалённого аккаунта — 401', async () => {
    const phone = nextPhone()
    const s = await signIn(phone)
    await consent(s.accessToken)
    /* Фича 005 (В2): вход в 30-дневном окне ВОССТАНАВЛИВАЕТ аккаунт, и refresh
     * после него — 200 (`audit34`). Здесь строка помечена удалённой мимо
     * `DELETE /users/me` (сессии не погашены) — и обмен живого refresh всё
     * равно обязан отвечать 401: удалённый аккаунт токенов не получает.
     * Вход после окна с фичи 014 (A18) строку стирает и заводит новый аккаунт
     * — это проверяет `audit43`; сюда он больше не относится. */
    await app.db!.query("update users set deleted_at = now() - interval '31 days' where id = $1", [s.user.id])
    const res = await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: s.refreshToken } })
    expect(res.statusCode).toBe(401)
  })

  /* ── профиль ──────────────────────────────────────────────────────── */

  it.each(['/users/me', '/users/me/consent'])('rejects %s when the account session ends after the pre-handler', async (url) => {
    const phone = nextPhone()
    const old = await signIn(phone, 'Старый телефон')
    await consent(old.accessToken)
    await pretendMinutePassed(phone)
    const current = await signIn(phone, 'Новый телефон')
    const db = app.db!
    const tx = db.tx
    const probe = vi.spyOn(db, 'tx').mockImplementationOnce(async (action) => {
      const ended = await app.inject({ method: 'DELETE', url: '/users/me/sessions', headers: auth(current.accessToken) })
      expect(ended.statusCode).toBe(204)
      return tx(action)
    })

    try {
      const result = await app.inject({ method: 'DELETE', url, headers: auth(old.accessToken) })
      // Withdrawing and the intervening logout each open a transaction.
      expect(probe).toHaveBeenCalledTimes(2)
      expect(result.statusCode).toBe(401)
      expect(result.json().error.code).toBe('unauthorized')
    } finally {
      probe.mockRestore()
    }

    expect((await app.inject({ method: 'GET', url: '/users/me', headers: auth(current.accessToken) })).statusCode).toBe(200)
    const audit = await db.query(
      "select action from audit_log where actor_id = $1 and action in ('user.deleted', 'consent.withdrawn')",
      [current.user.id],
    )
    expect(audit.rows).toEqual([])
    if (url === '/users/me/consent') {
      await db.query('update consents set policy_version = $2 where user_id = $1', [current.user.id, '2026-09-01'])
      expect((await app.inject({ method: 'GET', url: '/users/me', headers: auth(current.accessToken) })).statusCode).toBe(403)
    }
    expect((await app.inject({ method: 'DELETE', url, headers: auth(current.accessToken) })).statusCode).toBe(204)
  })

  it.each(['/users/me', '/users/me/consent'])('clears recovery attempts and pending links on %s', async (url) => {
    const phone = nextPhone()
    const original = await signIn(phone)
    await consent(original.accessToken)
    const other = await signIn(nextPhone())
    const db = app.db!
    const seed = async (userId: string, currentPhone: string) => {
      const email = `${userId}@example.invalid`
      const challenge = uuidv7()
      await db.query(
        'insert into account_recovery_settings(user_id, verified_email, verified_at) values ($1,$2,statement_timestamp())',
        [userId, email],
      )
      await db.query(`insert into account_recovery_challenges(id,user_id,revision,purpose,origin_session_id,email,phone,expires_at)
        select $1,user_id,0,'configure',id,$3,$4,statement_timestamp()+interval '10 minutes'
          from sessions where user_id=$2`, [challenge, userId, email, currentPhone])
      await db.query(`insert into account_recovery_challenges(id,user_id,revision,purpose,email,expires_at)
        values ($1,$2,0,'recover',$3,statement_timestamp()+interval '10 minutes')`, [uuidv7(), userId, email])
      await db.query(`insert into account_recovery_mail(id,user_id,revision,kind,recipient,challenge_id,available_at,expires_at)
        values ($1,$2,0,'challenge_link',$3,$4,statement_timestamp()+interval '1 day',statement_timestamp()+interval '2 days')`,
      [uuidv7(), userId, email, challenge])
    }
    await seed(original.user.id, phone)
    await seed(other.user.id, other.user.phone)
    const counts = async (userId: string) => (await db.query<{ attempts: number; links: number }>(`select
      (select count(*)::int from account_recovery_challenges where user_id=$1) as attempts,
      (select count(*)::int from account_recovery_mail where user_id=$1) as links`, [userId])).rows[0]

    expect(await counts(original.user.id)).toEqual({ attempts: 2, links: 1 })
    expect((await app.inject({ method: 'DELETE', url, headers: auth(original.accessToken) })).statusCode).toBe(204)
    expect(await counts(original.user.id)).toEqual({ attempts: 0, links: 0 })
    expect(await counts(other.user.id)).toEqual({ attempts: 2, links: 1 })
    await pretendMinutePassed(phone)
    expect((await signIn(phone)).user.id).toBe(original.user.id)
    expect(await counts(original.user.id)).toEqual({ attempts: 0, links: 0 })
  })

  it('D1-24: тихие часы «25:00» — 422 от схемы, а не 500 от приведения к time', async () => {
    const user = await newUser()
    const res = await app.inject({
      method: 'PATCH',
      url: '/users/me',
      headers: auth(user.token),
      payload: { quietHours: { from: '25:00', to: '09:00' } },
    })
    expect(res.statusCode).toBe(422)
    expect(res.json().error.code).toBe('validation_failed')
  })

  /* ── команда свадьбы ──────────────────────────────────────────────── */

  it.each(['helper', 'coordinator'] as const)('%s can leave only their own membership and loses access to the wedding', async (role) => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const participant = await join(owner, weddingId, role)
    const other = await join(owner, weddingId, 'helper')
    const otherOwner = await newUser()
    const otherWeddingId = await newWedding(otherOwner.token)
    const code = await invite(otherOwner, otherWeddingId, 'helper')
    const accepted = await app.inject({ method: 'POST', url: `/invites/${code}/accept`, headers: auth(participant.token) })
    expect(accepted.statusCode).toBe(200)
    const url = `/weddings/${weddingId}/my-membership`

    expect((await app.inject({ method: 'DELETE', url, headers: auth(owner.token) })).statusCode).toBe(403)
    expect((await app.inject({ method: 'DELETE', url, headers: auth(otherOwner.token) })).statusCode).toBe(404)
    expect((await app.inject({ method: 'DELETE', url: `/weddings/${weddingId}/members/${other.userId}`, headers: auth(participant.token) })).statusCode).toBe(403)
    expect((await app.inject({ method: 'DELETE', url, headers: auth(participant.token) })).statusCode).toBe(204)
    expect((await app.inject({ method: 'DELETE', url, headers: auth(participant.token) })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `/weddings/${weddingId}/members`, headers: auth(participant.token) })).statusCode).toBe(404)
    const accessible = await app.inject({ method: 'GET', url: '/weddings', headers: auth(participant.token) })
    expect(accessible.statusCode).toBe(200)
    expect(accessible.json().map((wedding: { id: string }) => wedding.id)).toEqual([otherWeddingId])
    expect(await memberRole(weddingId, owner.userId)).toBe('couple')
    expect(await memberRole(weddingId, other.userId)).toBe('helper')
  })

  it('serializes self-removal with promotion and never removes a couple member', async () => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const helper = await join(owner, weddingId, 'helper')
    const [promotion, leaving] = await Promise.all([
      app.inject({ method: 'PATCH', url: `/weddings/${weddingId}/members/${helper.userId}`,
        headers: auth(owner.token), payload: { role: 'couple' } }),
      app.inject({ method: 'DELETE', url: `/weddings/${weddingId}/my-membership`, headers: auth(helper.token) }),
    ])
    if (promotion.statusCode === 200) {
      expect([403, 409]).toContain(leaving.statusCode)
      expect(await memberRole(weddingId, helper.userId)).toBe('couple')
    } else {
      expect([404, 409]).toContain(promotion.statusCode)
      expect(leaving.statusCode).toBe(204)
      expect(await memberRole(weddingId, helper.userId)).toBeNull()
    }
    expect(await memberRole(weddingId, owner.userId)).toBe('couple')
  })

  it('allows leaving a legacy cancelled wedding that remains in the membership list', async () => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const helper = await join(owner, weddingId, 'helper')
    await app.db!.query('update weddings set cancelled_at=now() where id=$1', [weddingId])
    const left = await app.inject({ method: 'DELETE', url: `/weddings/${weddingId}/my-membership`, headers: auth(helper.token) })
    expect(left.statusCode).toBe(204)
    expect(await memberRole(weddingId, helper.userId)).toBeNull()
    expect(await memberRole(weddingId, owner.userId)).toBe('couple')
  })

  it('COUPLE-01: другой партнёр не может изменить роль владельца или убрать его из команды', async () => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const partner = await join(owner, weddingId, 'couple')
    const headers = auth(partner.token)
    for (const memberId of [owner.userId, owner.userId.toUpperCase()]) {
      const url = `/weddings/${weddingId}/members/${memberId}`
      const demotion = await app.inject({ method: 'PATCH', url, headers, payload: { role: 'helper' } })
      const removal = await app.inject({ method: 'DELETE', url, headers })
      expect([demotion.statusCode, removal.statusCode]).toEqual([403, 403])
      expect([demotion.json().error.code, removal.json().error.code]).toEqual([
        'wedding_owner_protected', 'wedding_owner_protected',
      ])
    }
    expect(await memberRole(weddingId, owner.userId)).toBe('couple')
    const team = await app.inject({ method: 'GET', url: `/weddings/${weddingId}/members`, headers })
    expect(team.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user: expect.objectContaining({ id: owner.userId }), isOwner: true }),
      expect.objectContaining({ user: expect.objectContaining({ id: partner.userId }), isOwner: false }),
    ]))
    const trail = await app.db!.query(
      "select action from audit_log where entity_id=$1 and entity='wedding_member'", [owner.userId],
    )
    expect(trail.rows).toEqual([])
  })

  it('COUPLE-01: понижение и удаление сохраняют по одной записи с поясом свадьбы при повторе', async () => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const partner = await join(owner, weddingId, 'couple')
    const weddingTz = 'Asia/Vladivostok'
    const db = app.db!
    await db.query('update weddings set tz=$2 where id=$1', [weddingId, weddingTz])
    await db.query('update users set tz=null where id=any($1::uuid[])', [[owner.userId, partner.userId]])
    const headers = auth(owner.token)
    const url = `/weddings/${weddingId}/members/${partner.userId}`
    const change = () => app.inject({ method: 'PATCH', url, headers, payload: { role: 'helper' } })
    expect((await change()).statusCode).toBe(200)
    expect((await change()).statusCode).toBe(200)
    expect(await memberRole(weddingId, partner.userId)).toBe('helper')
    expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(204)
    expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(404)
    expect(await memberRole(weddingId, partner.userId)).toBeNull()

    const { rows: trail } = await db.query(
      `select actor_id, action, diff from audit_log
       where entity_id=$1 and entity='wedding_member' order by id`, [partner.userId],
    )
    expect(trail).toEqual([
      { actor_id: owner.userId, action: 'wedding.team_role_changed', diff: { weddingId, previousRole: 'couple', nextRole: 'helper' } },
      { actor_id: owner.userId, action: 'wedding.team_member_removed', diff: { weddingId, previousRole: 'helper', nextRole: null } },
    ])
    const partnerHeaders = auth(partner.token)
    expect((await app.inject({ method: 'GET', url: `/weddings/${weddingId}`, headers: partnerHeaders })).statusCode).toBe(404)
    const inbox = await app.inject({ method: 'GET', url: '/notifications', headers: partnerHeaders })
    expect(inbox.statusCode).toBe(200)
    const notices = (inbox.json() as { title: string; link: string | null }[])
      .filter(row => ['Роль в команде изменена', 'Доступ к свадьбе закрыт'].includes(row.title))
    expect(notices).toEqual([
      expect.objectContaining({ title: 'Доступ к свадьбе закрыт', link: null }),
      expect.objectContaining({ title: 'Роль в команде изменена', link: null }),
    ])
    const { rows: scheduled } = await db.query(
      'select title, delivery_time_zone from notifications where user_id=$1 and title=any($2::text[])',
      [partner.userId, ['Роль в команде изменена', 'Доступ к свадьбе закрыт']],
    )
    expect(scheduled).toHaveLength(2)
    expect(scheduled).toEqual(expect.arrayContaining([
      { title: 'Доступ к свадьбе закрыт', delivery_time_zone: weddingTz },
      { title: 'Роль в команде изменена', delivery_time_zone: weddingTz },
    ]))
  })

  it.each(['PATCH', 'DELETE'] as const)('COUPLE-01: %s откатывает членство и аудит при отказе записи уведомления', async (method) => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const partner = await join(owner, weddingId, 'couple')
    const db = app.db!
    const tx = db.tx.bind(db)
    const failNotice = vi.fn(() => { throw new Error('Controlled team notification failure') })
    const probe = vi.spyOn(db, 'tx').mockImplementation(action => tx(client => action({
      query: async (sql, values) => {
        if (sql.includes('insert into notifications') && values?.[1] === partner.userId) failNotice()
        return client.query(sql, values)
      },
    })))

    try {
      const result = await app.inject({
        method,
        url: `/weddings/${weddingId}/members/${partner.userId}`,
        headers: auth(owner.token),
        payload: method === 'PATCH' ? { role: 'helper' } : undefined,
      })
      expect(result.statusCode).toBe(500)
      expect(failNotice).toHaveBeenCalledTimes(1)
    } finally {
      probe.mockRestore()
    }

    expect(await memberRole(weddingId, partner.userId)).toBe('couple')
    const { rows: trail } = await db.query(
      "select action from audit_log where entity_id=$1 and entity='wedding_member'", [partner.userId],
    )
    expect(trail).toHaveLength(0)
  })

  it('D1-09: понижение себя до helper при мягко удалённом партнёре — 409 last_couple', async () => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const partner = await join(owner, weddingId, 'couple')
    await app.db!.query('update users set deleted_at = now() where id = $1', [partner.userId])

    const res = await app.inject({
      method: 'PATCH',
      url: `/weddings/${weddingId}/members/${owner.userId}`,
      headers: auth(owner.token),
      payload: { role: 'helper' },
    })
    // До фикса «другой couple» считался без users.deleted_at — мёртвый партнёр сходил за живого.
    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('last_couple')
    expect(await memberRole(weddingId, owner.userId)).toBe('couple')
  })

  it('D1-09: удаление себя из команды при мягко удалённом партнёре — 409 last_couple', async () => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const partner = await join(owner, weddingId, 'couple')
    await app.db!.query('update users set deleted_at = now() where id = $1', [partner.userId])

    const res = await app.inject({
      method: 'DELETE',
      url: `/weddings/${weddingId}/members/${owner.userId}`,
      headers: auth(owner.token),
    })
    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('last_couple')
    expect(await memberRole(weddingId, owner.userId)).toBe('couple')
  })

  it('D1-10: мягко удалённый участник не отдаётся ни списком команды, ни в карточке свадьбы', async () => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const helper = await join(owner, weddingId, 'helper')
    expect((await app.inject({ method: 'DELETE', url: '/users/me', headers: auth(helper.token) })).statusCode).toBe(204)

    const list = (
      await app.inject({ method: 'GET', url: `/weddings/${weddingId}/members`, headers: auth(owner.token) })
    ).json() as { user: { id: string } }[]
    expect(list.map((m) => m.user.id)).not.toContain(helper.userId)
    const card = (await app.inject({ method: 'GET', url: `/weddings/${weddingId}`, headers: auth(owner.token) })).json() as {
      members: { user: { id: string } }[]
    }
    expect(card.members.map((m) => m.user.id)).not.toContain(helper.userId)
    expect(card.members.map((m) => m.user.id)).toContain(owner.userId)
  })

  /* ── приглашения ──────────────────────────────────────────────────── */

  async function listInvites(token: string, weddingId: string) {
    const res = await app.inject({ method: 'GET', url: `/weddings/${weddingId}/invites`, headers: auth(token) })
    expect(res.statusCode).toBe(200)
    return res.json() as { code: string; used: boolean }[]
  }

  async function expectInviteGone(code: string, token: string) {
    const preview = await app.inject({ method: 'GET', url: `/invites/${code}` })
    expect(preview.statusCode).toBe(410)
    expect(preview.json().error.code).toBe('gone')
    const accept = await app.inject({ method: 'POST', url: `/invites/${code}/accept`, headers: auth(token) })
    expect(accept.statusCode).toBe(410)
    expect(accept.json().error.code).toBe('gone')
  }

  const readAcceptance = (code: string, token?: string) => app.inject({
    method: 'GET',
    url: `/invites/${code}/acceptance`,
    ...(token ? { headers: auth(token) } : {}),
  })

  it('восстанавливает подтверждение только принявшему нужное приглашение без второй записи', async () => {
    const couple = await newUser()
    const weddingId = await newWedding(couple.token)
    const anotherCouple = await newUser()
    const anotherWedding = await newWedding(anotherCouple.token)
    const coordinator = await newUser()
    const outsider = await newUser()
    const code = await invite(couple, weddingId, 'coordinator')
    const anotherCode = await invite(anotherCouple, anotherWedding, 'coordinator')
    expect((await readAcceptance(code, coordinator.token)).statusCode).toBe(410)

    const accept = (inviteCode: string) => app.inject({
      method: 'POST', url: `/invites/${inviteCode}/accept`, headers: auth(coordinator.token),
    })
    // Клиент не получил тело первой успешной записи.
    expect((await accept(code)).statusCode).toBe(200)
    expect((await accept(anotherCode)).statusCode).toBe(200)
    expect((await accept(code)).statusCode).toBe(410)
    expect((await app.inject({ method: 'GET', url: `/invites/${code}` })).statusCode).toBe(410)
    const denied = await readAcceptance(code, outsider.token)
    expect(denied.statusCode).toBe(410)
    expect(denied.headers['cache-control']).toBe('no-store')
    expect(denied.body).not.toContain(weddingId)
    expect((await readAcceptance(code)).statusCode).toBe(401)

    for (const [inviteCode, id] of [[code, weddingId], [anotherCode, anotherWedding]] as const) {
      const receipt = await readAcceptance(inviteCode, coordinator.token)
      expect(receipt.statusCode, receipt.body.slice(0, 180)).toBe(200)
      expect(receipt.headers['cache-control']).toBe('no-store')
      expect(receipt.json()).toEqual({ weddingId: id, role: 'coordinator' })
    }
    const audit = await app.db!.query(
      "select 1 from audit_log where actor_id=$1 and entity_id=$2 and action='invite.accepted'",
      [coordinator.userId, weddingId],
    )
    expect(audit.rowCount).toBe(1)
  })

  it('при проверке принятия использует текущую роль и закрывает подтверждение после удаления участника', async () => {
    const couple = await newUser()
    const weddingId = await newWedding(couple.token)
    const participant = await newUser()
    const code = await invite(couple, weddingId, 'coordinator')
    expect((await app.inject({
      method: 'POST', url: `/invites/${code}/accept`, headers: auth(participant.token),
    })).statusCode).toBe(200)

    const memberUrl = `/weddings/${weddingId}/members/${participant.userId}`
    expect((await app.inject({
      method: 'PATCH', url: memberUrl, headers: auth(couple.token), payload: { role: 'helper' },
    })).statusCode).toBe(200)
    const current = await readAcceptance(code, participant.token)
    expect(current.statusCode).toBe(200)
    expect(current.json()).toEqual({ weddingId, role: 'helper' })

    expect((await app.inject({ method: 'DELETE', url: memberUrl, headers: auth(couple.token) })).statusCode).toBe(204)
    expect((await readAcceptance(code, participant.token)).statusCode).toBe(410)
  })

  it.each(['overdue', 'revoked', 'issuer', 'session'] as const)(
    'не раскрывает результат принятия после потери основания %s',
    async (failure) => {
      const owner = await newUser()
      const weddingId = await newWedding(owner.token)
      const issuer = await join(owner, weddingId, 'couple')
      const participant = await newUser()
      const code = await invite(issuer, weddingId, 'coordinator')
      expect((await app.inject({
        method: 'POST', url: `/invites/${code}/accept`, headers: auth(participant.token),
      })).statusCode).toBe(200)
      expect((await readAcceptance(code, participant.token)).statusCode).toBe(200)

      if (failure === 'overdue') {
        await app.db!.query("update invites set accepted_at=now()-interval '1 day 1 minute' where code=$1", [code])
      } else if (failure === 'revoked') {
        expect((await app.inject({
          method: 'DELETE', url: `/invites/${code}`, headers: auth(issuer.token),
        })).statusCode).toBe(204)
      } else if (failure === 'issuer') {
        expect((await app.inject({
          method: 'PATCH', url: `/weddings/${weddingId}/members/${issuer.userId}`,
          headers: auth(owner.token), payload: { role: 'helper' },
        })).statusCode).toBe(200)
      } else {
        await app.db!.query('update sessions set revoked_at=now() where user_id=$1', [participant.userId])
      }

      const result = await readAcceptance(code, participant.token)
      expect(result.statusCode).toBe(failure === 'session' ? 401 : 410)
      expect(result.headers['cache-control']).toBe('no-store')
      expect(result.body).not.toContain(weddingId)
    },
  )

  it('повторно проверяет отзыв приглашения после ожидания блокировки', async () => {
    const couple = await newUser()
    const weddingId = await newWedding(couple.token)
    const participant = await newUser()
    const code = await invite(couple, weddingId, 'coordinator')
    expect((await app.inject({
      method: 'POST', url: `/invites/${code}/accept`, headers: auth(participant.token),
    })).statusCode).toBe(200)
    const db = app.db!
    let waiting: PromiseLike<{ statusCode: number }> | undefined
    try {
      await db.tx(async client => {
        const { rows: [blocker] } = await client.query<{ pid: number }>(
          'select pg_backend_pid() as pid from invites where code=$1 for update', [code],
        )
        expect(blocker).toBeDefined()
        await client.query('update invites set revoked_at=statement_timestamp() where code=$1', [code])
        waiting = readAcceptance(code, participant.token).then(res => res)
        await vi.waitFor(async () => {
          const { rows } = await db.query(
            `select 1 from pg_stat_activity where datname=current_database()
              and wait_event_type='Lock' and $1=any(pg_blocking_pids(pid))
              and query like 'select code from invites where code = $1%'`,
            [blocker!.pid],
          )
          expect(rows).toHaveLength(1)
        }, { timeout: 3000 })
      })
      expect((await waiting)?.statusCode).toBe(410)
    } finally {
      await waiting
    }
  })

  it('понижение участника пары отзывает его свободные приглашения даже после повышения', async () => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const partner = await join(owner, weddingId, 'couple')
    const existingMember = await newUser()
    const used = await invite(partner, weddingId, 'helper')
    const alreadyJoined = await app.inject({ method: 'POST', url: `/invites/${used}/accept`, headers: auth(existingMember.token) })
    expect(alreadyJoined.statusCode).toBe(200)
    const pending = [await invite(partner, weddingId, 'couple'), await invite(partner, weddingId, 'coordinator')]
    const active = await invite(owner, weddingId, 'helper')
    expect((await listInvites(owner.token, weddingId)).filter(link => !link.used).map(link => link.code).sort())
      .toEqual([...pending, active].sort())

    const setPartnerRole = (role: 'helper' | 'couple') => app.inject({
      method: 'PATCH', url: `/weddings/${weddingId}/members/${partner.userId}`, headers: auth(owner.token), payload: { role },
    })
    expect((await setPartnerRole('helper')).statusCode).toBe(200)
    expect(await memberRole(weddingId, partner.userId)).toBe('helper')
    const remaining = await listInvites(owner.token, weddingId)
    expect(remaining.filter(link => !link.used).map(link => link.code)).toEqual([active])
    expect(remaining).toContainEqual(expect.objectContaining({ code: used, used: true }))
    expect(await memberRole(weddingId, existingMember.userId)).toBe('helper')

    const recipient = await newUser()
    for (const code of pending) await expectInviteGone(code, recipient.token)
    expect((await setPartnerRole('couple')).statusCode).toBe(200)
    expect(await memberRole(weddingId, partner.userId)).toBe('couple')
    expect((await listInvites(owner.token, weddingId)).filter(link => !link.used).map(link => link.code)).toEqual([active])
    for (const code of pending) await expectInviteGone(code, recipient.token)

    expect(await memberRole(weddingId, recipient.userId)).toBeNull()
    expect((await app.inject({ method: 'GET', url: `/invites/${active}` })).statusCode).toBe(200)
    const accepted = await app.inject({ method: 'POST', url: `/invites/${active}/accept`, headers: auth(recipient.token) })
    expect(accepted.statusCode).toBe(200)
    expect(await memberRole(weddingId, recipient.userId)).toBe('helper')
  })

  it('удаление участника пары отзывает его приглашения даже после возвращения в команду', async () => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const partner = await join(owner, weddingId, 'couple')
    const pending = await invite(partner, weddingId, 'helper')
    const recipient = await newUser()

    const removed = await app.inject({
      method: 'DELETE', url: `/weddings/${weddingId}/members/${partner.userId}`, headers: auth(owner.token),
    })
    expect(removed.statusCode).toBe(204)
    await expectInviteGone(pending, recipient.token)

    const fresh = await invite(owner, weddingId, 'couple')
    const rejoined = await app.inject({ method: 'POST', url: `/invites/${fresh}/accept`, headers: auth(partner.token) })
    expect(rejoined.statusCode).toBe(200)
    expect(rejoined.json().role).toBe('couple')
    await expectInviteGone(pending, recipient.token)
  })

  it('понижение участника пары отзывает ссылку раньше ожидающего принятия', async () => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const partner = await join(owner, weddingId, 'couple')
    const code = await invite(partner, weddingId, 'helper')
    const recipient = await newUser()
    const db = app.db!
    const requests: ReturnType<typeof app.inject>[] = []
    const start = (request: ReturnType<typeof app.inject>) => {
      requests.push(request)
      void request.catch(() => undefined)
    }
    const waitForBlocked = (blocker: number, statement: string) => vi.waitFor(async () => {
      const { rows } = await db.query<{ pid: number }>(
        `select pid from pg_stat_activity
          where datname = current_database() and usename = current_user and wait_event_type = 'Lock'
            and query like $2 and $1 = any(pg_blocking_pids(pid))`,
        [blocker, statement],
      )
      expect(rows, `${statement} должен ждать транзакцию ${blocker}`).toHaveLength(1)
      return rows[0]!.pid
    }, { timeout: 3000 })

    try {
      await db.tx(async client => {
        const { rows: [locked] } = await client.query<{ pid: number }>(
          'select pg_backend_pid() as pid from invites where code = $1 for update', [code],
        )
        expect(locked).toBeDefined()
        start(app.inject({
          method: 'PATCH', url: `/weddings/${weddingId}/members/${partner.userId}`,
          headers: auth(owner.token), payload: { role: 'helper' },
        }))
        const demotion = await waitForBlocked(locked!.pid, 'update invites set revoked_at = now()%where created_by = $1%wedding_id = $2)%')
        start(app.inject({ method: 'POST', url: `/invites/${code}/accept`, headers: auth(recipient.token) }))
        // Принятие дошло до блокировки свадьбы, пока понижение ещё держит её и ждёт ссылку.
        await waitForBlocked(demotion, 'select legacy_calendar_bounds_prepare_scope%')
      })
      const [demoted, accepted] = await Promise.all(requests)
      expect(demoted?.statusCode).toBe(200)
      expect(accepted?.statusCode).toBe(410)
      expect(accepted?.json().error.code).toBe('gone')
    } finally {
      // db.tx уже сняла блокировку при COMMIT или ROLLBACK. Дожидаемся обработчиков.
      await Promise.allSettled(requests)
    }

    expect(await memberRole(weddingId, partner.userId)).toBe('helper')
    expect(await memberRole(weddingId, recipient.userId)).toBeNull()
    const { rows } = await db.query('select accepted_by, accepted_at, revoked_at from invites where code = $1', [code])
    expect(rows).toEqual([{ accepted_by: null, accepted_at: null, revoked_at: expect.any(Date) }])
  })

  it.each(['/users/me', '/users/me/consent'])('DELETE %s отзывает приглашения даже после восстановления аккаунта', async (url) => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const partner = await join(owner, weddingId, 'couple')
    const pending = await invite(partner, weddingId, 'helper')
    const recipient = await newUser()

    expect((await app.inject({ method: 'DELETE', url, headers: auth(partner.token) })).statusCode).toBe(204)
    await expectInviteGone(pending, recipient.token)

    await pretendMinutePassed(partner.phone)
    const restored = await signIn(partner.phone)
    expect(restored.user.id).toBe(partner.userId)
    await consent(restored.accessToken)
    expect((await app.inject({ method: 'GET', url: `/weddings/${weddingId}/invites`, headers: auth(restored.accessToken) })).statusCode).toBe(200)
    await expectInviteGone(pending, recipient.token)
  })

  it('старое приглашение без автора скрыто из списка и недействительно', async () => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const code = await invite(owner, weddingId, 'helper')
    await app.db!.query('update invites set created_by = null where code = $1', [code])

    expect(await listInvites(owner.token, weddingId)).toEqual([])
    const recipient = await newUser()
    await expectInviteGone(code, recipient.token)
  })

  it.each(['user.deleted', 'consent.withdrawn', 'member.role_changed'])(
    'историческое событие %s закрывает старую ссылку автора с действующей ролью',
    async action => {
      const owner = await newUser()
      const weddingId = await newWedding(owner.token)
      const code = await invite(owner, weddingId, 'helper')
      const promotion = action === 'member.role_changed'
      // Исторический отзыв уже завершился, но старая версия не обновила invites.
      await app.db!.query(`insert into audit_log(actor_id, action, entity, entity_id, diff, at)
        select $1, $2, $3, $4, $5, created_at + interval '1 microsecond' from invites where code = $6`,
      [owner.userId, action, promotion ? 'wedding' : 'user', promotion ? weddingId : owner.userId,
        promotion ? JSON.stringify({ role: 'couple' }) : null, code])

      expect(await listInvites(owner.token, weddingId)).toEqual([])
      const recipient = await newUser()
      await expectInviteGone(code, recipient.token)
      const fresh = await invite(owner, weddingId, 'helper')
      expect((await app.inject({
        method: 'POST', url: `/invites/${fresh}/accept`, headers: auth(recipient.token),
      })).statusCode).toBe(200)
    },
  )

  it('D1-13: помощник принимает ПАРА-ссылку — роль повышается, код гасится; пара по ссылке помощника — 409, код жив', async () => {
    const couple = await newUser()
    const weddingId = await newWedding(couple.token)
    const helper = await join(couple, weddingId, 'helper')

    const up = await invite(couple, weddingId, 'couple')
    const accepted = await app.inject({ method: 'POST', url: `/invites/${up}/accept`, headers: auth(helper.token) })
    expect(accepted.statusCode).toBe(200)
    // До фикса `on conflict do nothing`: код сгорал, роль оставалась helper.
    expect(accepted.json().role).toBe('couple')
    expect(await memberRole(weddingId, helper.userId)).toBe('couple')
    expect((await app.inject({ method: 'GET', url: `/invites/${up}` })).statusCode).toBe(410)

    const down = await invite(couple, weddingId, 'helper')
    const refused = await app.inject({ method: 'POST', url: `/invites/${down}/accept`, headers: auth(couple.token) })
    expect(refused.statusCode).toBe(409)
    expect(refused.json().error.code).toBe('already_member')
    expect(await memberRole(weddingId, couple.userId)).toBe('couple')
    // Код не погашен: ссылка ещё годится тому, кому её выдали.
    expect((await app.inject({ method: 'GET', url: `/invites/${down}` })).statusCode).toBe(200)
  })

  it('D1-26: приглашение отменённой свадьбы — 410 и на просмотр, и на приём', async () => {
    const couple = await newUser()
    const weddingId = await newWedding(couple.token)
    const code = await invite(couple, weddingId, 'helper')
    const cancelled = await app.inject({
      method: 'POST',
      url: `/weddings/${weddingId}/cancel`,
      headers: { ...auth(couple.token), ...key() },
    })
    expect(cancelled.statusCode).toBe(200)

    expect((await app.inject({ method: 'GET', url: `/invites/${code}` })).statusCode).toBe(410)
    const other = await newUser()
    expect((await app.inject({ method: 'POST', url: `/invites/${code}/accept`, headers: auth(other.token) })).statusCode).toBe(410)
    expect(await memberRole(weddingId, other.userId)).toBeNull()
  })

  /* ── свадьба ──────────────────────────────────────────────────────── */

  it('D2-11: срок шаблонной задачи при создании — календарём базы: 31 мая минус 3 месяца это 28 февраля', async () => {
    const user = await newUser()
    const weddingId = await newWedding(user.token, '2027-05-31')
    const { rows } = await app.db!.query<{ due: string | null }>(
      "select due::text as due from tasks where wedding_id = $1 and period = '3' limit 1",
      [weddingId],
    )
    // До фикса JS-арифметика `setUTCMonth` давала «31 февраля» → 3 марта; перенос той же свадьбы даёт 28 февраля.
    expect(rows[0]!.due).toBe('2027-02-28')
  })

  it('D3-11: дресс-код и пожелание снимаются null, пропущенное поле не трогается', async () => {
    const user = await newUser()
    const weddingId = await newWedding(user.token)
    const patch = (payload: Record<string, unknown>) =>
      app.inject({ method: 'PATCH', url: `/weddings/${weddingId}`, headers: auth(user.token), payload })

    const set = await patch({ dressCode: 'd2', dressNote: 'Дамы — без белого' })
    expect(set.statusCode).toBe(200)
    expect(set.json().dressCode).toBe('d2')

    const cleared = await patch({ dressNote: null })
    expect(cleared.statusCode).toBe(200)
    expect(cleared.json().dressNote).toBeNull()
    expect(cleared.json().dressCode).toBe('d2')

    const untouched = await patch({ venue: 'Усадьба' })
    expect(untouched.json().dressCode).toBe('d2')
    expect((await patch({ dressCode: null })).json().dressCode).toBeNull()
  })

  /* ── экспорт данных (152-ФЗ) ──────────────────────────────────────── */

  it('D1-02: экспорт помощника — без цен сделок, платежей, статей бюджета и сумм подарков', async () => {
    const couple = await newUser()
    const weddingId = await newWedding(couple.token)
    const helper = await join(couple, weddingId, 'helper')
    const vendor = await newVendor('photo')
    const { slotId } = await book(couple.token, weddingId, 'photo', vendor.vendorId)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/weddings/${weddingId}/slots/${slotId}/pay`,
          headers: { ...auth(couple.token), ...key() },
          payload: { amount: { amount: 1_000_000, currency: 'RUB' } },
        })
      ).statusCode,
    ).toBe(200)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/weddings/${weddingId}/budget/items`,
          headers: auth(couple.token),
          payload: { title: 'Фейерверк', categoryId: 'b5', amount: { amount: 5_000_000, currency: 'RUB' } },
        })
      ).statusCode,
    ).toBe(201)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/weddings/${weddingId}/wishlist`,
          headers: auth(couple.token),
          payload: { name: 'Тостер', price: { amount: 500_000, currency: 'RUB' } },
        })
      ).statusCode,
    ).toBe(201)

    type Export = {
      deals: Record<string, unknown>[]
      payments: unknown[]
      budget: unknown[]
      gifts: Record<string, unknown>[]
    }
    const asHelper = (await app.inject({ method: 'GET', url: '/users/me/export', headers: auth(helper.token) })).json() as Export
    const helperDeals = asHelper.deals.filter((d) => d['wedding_id'] === weddingId)
    expect(helperDeals.length).toBeGreaterThan(0)
    // До фикса помощник получал `price` каждой сделки, платежи, статьи и суммы подарков одним GET.
    expect(Object.keys(helperDeals[0]!)).not.toContain('price')
    expect(asHelper.payments).toEqual([])
    expect(asHelper.budget).toEqual([])
    for (const gift of asHelper.gifts) {
      expect(Object.keys(gift)).not.toContain('price')
      expect(Object.keys(gift)).not.toContain('funded')
    }

    const asCouple = (await app.inject({ method: 'GET', url: '/users/me/export', headers: auth(couple.token) })).json() as Export
    expect(asCouple.deals.find((d) => d['wedding_id'] === weddingId)?.['price']).toBe('5000000')
    expect(asCouple.payments.length).toBeGreaterThan(0)
    expect(asCouple.budget.length).toBeGreaterThan(0)
    expect(asCouple.gifts.find((g) => g['name'] === 'Тостер')?.['price']).toBe('500000')
  })

  it('D1-11: экспорт содержит анкету целиком, верификацию, избранное, отметки, подписки, рефералы, приглашения, журнал сделок и архивную свадьбу', async () => {
    const user = await newUser()
    const weddingId = await newWedding(user.token)
    const inviteCode = await invite(user, weddingId, 'helper')
    const other = await newVendor('photo')
    expect((await app.inject({ method: 'PUT', url: `/me/favorites/${other.vendorId}`, headers: auth(user.token) })).statusCode).toBe(204)
    const { dealId } = await book(user.token, weddingId, 'photo', other.vendorId)
    expect((await app.inject({ method: 'PUT', url: `/inspiration/likes/story-${RUN}`, headers: auth(user.token) })).statusCode).toBe(204)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/complaints',
          headers: auth(user.token),
          payload: { targetKind: 'vendor', targetId: other.vendorId, category: 'spam', text: 'рассылка' },
        })
      ).statusCode,
    ).toBe(201)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/catalog/concierge',
          headers: auth(user.token),
          payload: { categoryId: 'photo', comment: 'нужен фотограф' },
        })
      ).statusCode,
    ).toBe(201)
    const referral = await app.inject({ method: 'GET', url: '/users/me/referral', headers: auth(user.token) })
    expect(referral.statusCode).toBe(200)
    const own = await app.inject({
      method: 'PUT',
      url: '/vendor/profile',
      headers: auth(user.token),
      payload: {
        name: `Декор ${RUN}-${++counter}`,
        categoryId: 'decor',
        city: KAZAN,
        phone: '+79990000001',
        packages: [{ name: 'Базовый', price: { amount: 1_000_000, currency: 'RUB' } }],
      },
    })
    expect(own.statusCode).toBe(200)
    const ownVendorId = own.json().id as string
    await app.db!.query(
      `insert into vendor_verifications (id, vendor_id, kind, inn, file_url, status) values ($1, $2, 'ip', '123456789012', 'https://s3.example/secret', 'pending')`,
      [uuidv7(), ownVendorId],
    )
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/vendor/calendar/busy',
          headers: auth(user.token),
          payload: { dates: ['2027-12-24'], status: 'busy' },
        })
      ).statusCode,
    ).toBe(204)
    const endpoint = `https://push.example/${RUN}-${++counter}`
    await app.db!.query(
      `insert into push_subscriptions (id, user_id, endpoint, keys) values ($1, $2, $3, '{"p256dh":"secret","auth":"secret"}')`,
      [uuidv7(), user.userId, endpoint],
    )
    // Свадьба уходит в архив — данные человека от этого чужими не становятся.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/weddings/${weddingId}/cancel`,
          headers: { ...auth(user.token), ...key() },
        })
      ).statusCode,
    ).toBe(200)

    const out = (await app.inject({ method: 'GET', url: '/users/me/export', headers: auth(user.token) })).json() as Record<
      string,
      unknown
    >
    const rows = (name: string) => out[name] as Record<string, unknown>[]
    // До фикса ни одной из этих таблиц в выгрузке не было.
    expect(rows('vendorVerifications')).toHaveLength(1)
    expect(rows('vendorVerifications')[0]).toMatchObject({ kind: 'ip', status: 'pending', inn: '123456789012' })
    expect(Object.keys(rows('vendorVerifications')[0]!)).not.toContain('file_url')
    const profile = out['vendorProfile'] as Record<string, unknown>
    expect(profile['phone']).toBe('+79990000001')
    expect(profile['city']).toBe('Казань')
    expect(Object.keys(profile)).toContain('photo_url')
    expect(rows('vendorPackages').map((p) => p['name'])).toContain('Базовый')
    expect(Array.isArray(out['vendorMedia'])).toBe(true)
    expect(rows('vendorBusyDates')).toEqual([{ date: '2027-12-24' }])
    expect(rows('favorites').map((f) => f['vendor_id'])).toContain(other.vendorId)
    expect(rows('inspirationLikes').map((l) => l['story_id'])).toContain(`story-${RUN}`)
    expect(rows('pushSubscriptions')).toEqual([{ endpoint }])
    expect((out['referral'] as Record<string, unknown>)['code']).toBe(referral.json().code)
    expect(Array.isArray(out['referralUses'])).toBe(true)
    expect(rows('invites').map((i) => i['code'])).toContain(inviteCode)
    expect(rows('complaints').map((c) => c['text'])).toContain('рассылка')
    // Санкция на третье лицо и заметка модератора — не данные жалобщика (RF-BE-07).
    for (const c of rows('complaints')) {
      expect(c).not.toHaveProperty('resolution')
      expect(c).not.toHaveProperty('note')
    }
    expect(rows('conciergeRequests').map((c) => c['comment'])).toContain('нужен фотограф')
    expect(rows('dealEvents').some((e) => e['deal_id'] === dealId)).toBe(true)
    const archived = rows('weddings').find((w) => w['id'] === weddingId)
    expect(archived).toBeDefined()
    expect(archived!['archived_at']).not.toBeNull()
  })

  /* ── уведомления ──────────────────────────────────────────────────── */

  it('D1-05/D4-02: события сделки идут только паре и подрядчику — помощник и координатор не получают ничего', async () => {
    const couple = await newUser()
    const weddingId = await newWedding(couple.token)
    const partner = await join(couple, weddingId, 'couple')
    const helper = await join(couple, weddingId, 'helper')
    const coordinator = await join(couple, weddingId, 'coordinator')
    const vendor = await newVendor('photo')
    const { dealId } = await book(couple.token, weddingId, 'photo', vendor.vendorId)
    const changed = await app.inject({
      method: 'PATCH',
      url: `/deals/${dealId}`,
      headers: { ...auth(couple.token), ...key() },
      payload: { price: { amount: 8_000_000, currency: 'RUB' } },
    })
    expect(changed.statusCode).toBe(200)
    await drainDealEvents(dealId)

    const link = `/deal/${dealId}`
    // До фикса помощник получал «Изменилась сумма сделки: 50 000 ₽ → 80 000 ₽» — деньги, которых ему не положено нигде (§6).
    expect(await linked(helper.userId, link)).toEqual([])
    expect(await linked(coordinator.userId, link)).toEqual([])
    const partnerTitles = (await linked(partner.userId, link)).map((r) => r.title)
    expect(partnerTitles).toContain('Дата забронирована')
    expect(partnerTitles).toContain('Изменилась сумма сделки')
    expect((await linked(vendor.owner.userId, link)).map((r) => r.title)).toContain('Изменилась сумма сделки')
  })

  it('D4-04: тихие часы считаются по поясу свадьбы, если у человека пояс не задан', async () => {
    const user = await newUser()
    const weddingId = await newWedding(user.token, '2027-11-06', { name: 'Владивосток', region: 'Приморский край' })
    // 02:00 по Владивостоку (+10) = 16:00 UTC накануне. По Москве это 19:00 — не тихие часы.
    const at = new Date('2026-10-05T16:00:00Z')
    const title = `Пояс свадьбы ${RUN}-${++counter}`
    await notifyWedding(app.db!, weddingId, null, { kind: 'task', title, body: 'проверка пояса' }, at)
    const { rows } = await app.db!.query<{ deliver_after: Date }>(
      'select deliver_after from notifications where user_id = $1 and title = $2',
      [user.userId, title],
    )
    // До фикса `users.tz` пуст → Москва → push уходил немедленно, в два ночи по местному.
    expect(rows[0]!.deliver_after.toISOString()).toBe('2026-10-05T23:00:00.000Z')
  })

  it('D4-16: 43-е некритичное уведомление за две недели помечается доставленным без push, а не откладывается на 14 суток', async () => {
    const user = await newUser()
    // 12:30 по Москве — не тихие часы, пояс у человека не задан.
    const at = new Date('2026-10-01T09:30:00Z')
    for (let i = 1; i <= 43; i++) {
      await notify(app.db!, { userId: user.userId, kind: 'task', title: `Переполнение ${i}`, body: 'x' }, at)
    }
    const { rows } = await app.db!.query<{ title: string; deliver_after: Date; pushed_at: Date | null }>(
      'select title, deliver_after, pushed_at from notifications where user_id = $1',
      [user.userId],
    )
    const last = rows.find((r) => r.title === 'Переполнение 43')!
    // До фикса: `pushed_at` пуст, `deliver_after` = +14 суток — push о двухнедельной новости.
    expect(last.pushed_at).not.toBeNull()
    expect(last.deliver_after.getTime()).toBeLessThan(at.getTime() + 13 * 86_400_000)
    expect(rows.find((r) => r.title === 'Переполнение 42')!.pushed_at).toBeNull()
  })

  /* ── фоновые задачи ───────────────────────────────────────────────── */

  it('D4-25: событие сделки старше двух суток помечается без рассылки', async () => {
    const user = await newUser()
    const weddingId = await newWedding(user.token)
    const dealId = uuidv7()
    await app.db!.query(
      `insert into deals (id, wedding_id, slot_id, state, price, currency, external_name)
       values ($1, $2, $3, 'booked', 1000000, 'RUB', 'Свой подрядчик')`,
      [dealId, weddingId, await firstSlot(user.token, weddingId, 'photo')],
    )
    const eventId = uuidv7()
    await app.db!.query(
      `insert into deal_events (id, deal_id, from_state, to_state, note, at)
       values ($1, $2, 'negotiating', 'booked', 'аудит28', now() - interval '3 days')`,
      [eventId, dealId],
    )
    await announceDealEvents(app)
    const { rows } = await app.db!.query<{ notified_at: Date | null }>('select notified_at from deal_events where id = $1', [eventId])
    // До фикса задача брала только окно двух суток, и старое событие висело в очереди навсегда.
    expect(rows[0]!.notified_at).not.toBeNull()
    expect(await linked(user.userId, `/deal/${dealId}`)).toEqual([])
  })

  it('D4-12: сбои внутри прохода фоновой задачи доходят до Sentry числом', async () => {
    vi.mocked(Sentry.captureException).mockClear()
    const user = await newUser()
    const weddingId = await newWedding(user.token)
    const guest = await app.inject({
      method: 'POST',
      url: `/weddings/${weddingId}/guests`,
      headers: auth(user.token),
      payload: { name: 'Аня' },
    })
    const link = await app.inject({
      method: 'POST',
      url: `/weddings/${weddingId}/guests/${guest.json().id as string}/invite-link`,
      headers: auth(user.token),
    })
    const code = (link.json().url as string).split('/').pop()!
    const guestToken = (await app.inject({ method: 'GET', url: `/invite/${code}` })).json().guestToken as string
    expect((await app.inject({ method: 'POST', url: `/rsvp/${guestToken}`, payload: { status: 'yes' } })).statusCode).toBe(200)

    await withTrigger(
      'notifications',
      'insert',
      `if new.user_id = '${user.userId}' then raise exception 'fault injected by audit28'; end if;`,
      async () => {
        await rsvpDigest(app)
      },
    )
    const sent = vi.mocked(Sentry.captureException).mock.calls.map((c) => c[0] as Error)
    // До фикса `isolated()` писал ошибку в лог и молчал: систематический сбой рассылки не доходил никуда.
    expect(sent.length).toBeGreaterThan(0)
    expect(sent[sent.length - 1]!.message).toMatch(/rsvp-digest/)
    expect(sent[sent.length - 1]!.message).toMatch(/\b1\b/)
  })

  it('D5-01/D6-04: пара-одиночка с отзывом по завершённой сделке стирается через 30 дней — отзыв остаётся подрядчику, дата освобождается', async () => {
    const owner = await newUser()
    const weddingId = await newWedding(owner.token)
    const vendor = await newVendor('photo')
    const { dealId } = await book(owner.token, weddingId, 'photo', vendor.vendorId)
    await withTerminalDayFixture(app, dealId, 'done', client => client.query("update deals set state = 'done', done_at = now() where id = $1", [dealId]))
    const review = await app.inject({
      method: 'POST',
      url: `/catalog/vendors/${vendor.vendorId}/reviews`,
      headers: auth(owner.token),
      payload: { rating: 5, text: 'Отлично отработали' },
    })
    expect(review.statusCode).toBe(201)
    expect((await app.inject({ method: 'DELETE', url: '/users/me', headers: auth(owner.token) })).statusCode).toBe(204)
    await app.db!.query("update users set deleted_at = now() - interval '31 days' where id = $1", [owner.userId])

    for (let pass = 0; pass < 3; pass++) {
      await eraseDeletedUsers(app)
      const { rows } = await app.db!.query('select 1 from users where id = $1', [owner.userId])
      if (rows.length === 0) break
    }
    const { rows: users } = await app.db!.query('select 1 from users where id = $1', [owner.userId])
    /* До фикса: каскад `weddings → deals` обнулял `reviews.deal_id`, CHECK
     * `reviews_key_matches_source` откатывал транзакцию — аккаунт с телефоном
     * оставался в базе навсегда, каждый час с той же ошибкой в логе. */
    expect(users).toHaveLength(0)
    const { rows: busy } = await app.db!.query("select 1 from vendor_busy_dates where vendor_id = $1 and date = '2027-11-06'", [
      vendor.vendorId,
    ])
    expect(busy).toHaveLength(0)
    /* Фича 014 (B5, решение владельца): отзыв пары — история подрядчика, а не
     * свадьбы, и стирание аккаунта его не уносит: сделка у него — `null`
     * (миграция 1760500000000 ослабила CHECK), рейтинг стоит как был. */
    const { rows: kept } = await app.db!.query<{ deal_id: string | null }>(
      "select deal_id from reviews where vendor_id = $1 and source = 'couple' and text = 'Отлично отработали'",
      [vendor.vendorId],
    )
    expect(kept).toHaveLength(1)
    expect(kept[0]!.deal_id).toBeNull()
    const { rows: v } = await app.db!.query<{ reviews_count: number }>('select reviews_count from vendors where id = $1', [
      vendor.vendorId,
    ])
    expect(v[0]!.reviews_count).toBe(1)
  })

  /* ── каркас ───────────────────────────────────────────────────────── */

  it('D6-01: обрыв простаивающего соединения пула пишется в лог и не роняет процесс', async () => {
    const log = { error: vi.fn() }
    const db = createDb(DB!, log as never)
    const { rows } = await db.query<{ pid: number }>('select pg_backend_pid() as pid')
    const uncaught = vi.fn()
    const saved = process.rawListeners('uncaughtException')
    process.removeAllListeners('uncaughtException')
    process.on('uncaughtException', uncaught)
    try {
      await app.db!.query('select pg_terminate_backend($1)', [rows[0]!.pid])
      const until = Date.now() + 5000
      while (Date.now() < until && uncaught.mock.calls.length === 0 && log.error.mock.calls.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    } finally {
      process.removeListener('uncaughtException', uncaught)
      for (const listener of saved) process.on('uncaughtException', listener as (...args: unknown[]) => void)
      await db.close()
    }
    // До фикса у `pg.Pool` не было слушателя `error`: ошибка простаивающего клиента шла в uncaughtException.
    expect(uncaught).not.toHaveBeenCalled()
    expect(log.error).toHaveBeenCalled()
  })

  it('D6-15: слишком большое тело и чужой тип содержимого — свои коды и русский текст, не FST_ERR_*', async () => {
    const big = await app.inject({ method: 'POST', url: '/auth/otp', payload: { phone: 'x'.repeat(1_100_000) } })
    expect(big.statusCode).toBe(413)
    expect(big.json().error.code).toBe('payload_too_large')
    expect(big.json().error.message).toMatch(/[а-яё]/i)

    /* Форма вместо JSON — обычная ошибка чужого клиента. Тип именно
     * `x-www-form-urlencoded`: для `text/plain` у Fastify есть встроенный
     * разборщик, и такое тело доходит до схемы (422), а не до 415. */
    const form = await app.inject({
      method: 'POST',
      url: '/auth/otp',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'phone=1',
    })
    expect(form.statusCode).toBe(415)
    expect(form.json().error.code).toBe('unsupported_media_type')
    expect(form.json().error.message).toMatch(/[а-яё]/i)
  })
})
