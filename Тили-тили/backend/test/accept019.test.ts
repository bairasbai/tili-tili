import { expectCurrentPublicTableFrame } from './helpers/currentPublicTableFrame.js'
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { withTerminalDayFixture } from './helpers/dayFixture.js'
import { hashCode } from '../src/auth/otp.js'
import type { Queryable } from '../src/plugins/db.js'
import { cleanup, eraseUser } from '../src/jobs/index.js'
import { prepareLegacyCalendarScope } from '../src/resources/legacy-calendar-scope.js'
import { runNativeCalendarHttpPrefixRace, type NativeCalendarWaitRow } from './helpers/nativeCalendarPrefixRace.js'

// Keep wedding fixtures inside the API's rolling five-year limit.
const TEST_YEAR = new Date().getUTCFullYear() + 1
const DB = process.env.TEST_DATABASE_URL
const SECRET_R = 'b'.repeat(48)
type User = { id: string; token: string; phone: string }
type Wedding = User & { weddingId: string }
type Vendor = User & { vendorId: string; packageId: string }
type ReadyOffer = { wedding: Wedding; vendor: Vendor; slotId: string; requestId: string; offerId: string }

/** US3: real HTTP writes and PostgreSQL transactions, not mocked booking calls. */
describe.skipIf(!DB)('019 / US3: accept an offer into a booking', () => {
  let app: FastifyInstance
  const run = String(randomInt(100_000, 1_000_000))
  const createdUsers: string[] = []
  const createdOtpCodes: string[] = []
  let cleanedUsers = 0
  let sequence = 0
  const auth = (token: string) => ({ authorization: `Bearer ${token}` })
  const idem = (token: string, key = randomUUID()) => ({ ...auth(token), 'idempotency-key': key })
  const stage = (name: string, started: number, details: Record<string, unknown> = {}) => {
    process.stdout.write(`ACCEPT019_ERASURE_STAGE ${JSON.stringify({ name, elapsedMs: Math.round(performance.now() - started), ...details })}\n`)
  }
  beforeAll(async () => {
    app = await buildApp({ env: 'test', databaseUrl: DB ?? null, redisUrl: null, corsOrigins: [],
      jwtAccessSecret: 'a'.repeat(48), jwtRefreshSecret: SECRET_R, policyVersion: '2026-09-02',
      otpMaxPerHourTotal: 1_000_000, otpMaxPerIpHour: 1_000_000 })
    await app.ready()
  })
  async function cleanupOwnedFixtures(phase: 'case' | 'final') {
    if (!app) return
    const started = performance.now()
    const from = cleanedUsers
    while (cleanedUsers < createdUsers.length) {
      await app.db!.tx(client => eraseUser(client, createdUsers[cleanedUsers]!))
      cleanedUsers++
    }
    await app.db!.query('delete from otp_codes where id=any($1::uuid[])', [createdOtpCodes])
    stage('owned-erasure', started, { phase, users: cleanedUsers - from })
  }
  afterEach(async () => { await cleanupOwnedFixtures('case') })
  afterAll(async () => {
    if (!app) return
    process.stdout.write(`ACCEPT019_OWNED_USERS ${JSON.stringify(createdUsers)}\n`)
    try {
      await cleanupOwnedFixtures('final')
      for (const [table, column] of [['users', 'id'], ['vendors', 'user_id'], ['weddings', 'owner_id']] as const) {
        expect((await app.db!.query<{ remaining: number }>(
          `select count(*)::int remaining from ${table} where ${column}=any($1::uuid[])`, [createdUsers],
        )).rows[0]!.remaining, table).toBe(0)
      }
      expect((await app.db!.query<{ remaining: number }>(
        'select count(*)::int remaining from otp_codes where id=any($1::uuid[])', [createdOtpCodes],
      )).rows[0]!.remaining, 'otp_codes').toBe(0)
    } finally { const closing = performance.now(); await app.close(); stage('afterAll-app-close', closing) }
  })
  const nextPhone = () => `+79${run}${String(++sequence).padStart(3, '0')}`
  async function reserveUserPhone(phoneForAttempt: (attempt: number) => string): Promise<{ id: string; phone: string }> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const id = randomUUID(), phone = phoneForAttempt(attempt)
      const inserted = await app.db!.tx(async client => {
        const result = await client.query<{ id: string }>(
          `insert into users (id, phone)
           select $1::uuid, $2::text
            where not exists (select 1 from otp_codes where phone=$2)
           on conflict (phone) do nothing returning id`,
          [id, phone],
        )
        // Register only the UUID actually inserted, before commit or any OTP write.
        if (result.rows[0]?.id === id) createdUsers.push(id)
        return result.rows[0]?.id
      })
      if (inserted === id) return { id, phone }
    }
    throw new Error('Could not allocate a fresh 019 fixture phone after 8 attempts')
  }
  async function newUser(phoneForAttempt: (attempt: number) => string = nextPhone): Promise<User> {
    const { id, phone } = await reserveUserPhone(phoneForAttempt)
    const otp = await app.inject({ method: 'POST', url: '/auth/otp', payload: { phone } })
    const { rows } = await app.db!.query<{ id: string; code_hash: string }>(
      'select id, code_hash from otp_codes where phone=$1 order by id', [phone])
    createdOtpCodes.push(...rows.map(row => row.id))
    expect(otp.statusCode, otp.body).toBe(200)
    expect(rows, 'one code created for the freshly reserved phone').toHaveLength(1)
    let code = ''
    for (let n = 0; n < 10000; n++) {
      const candidate = String(n).padStart(4, '0')
      if (hashCode(SECRET_R, phone, candidate) === rows[0]!.code_hash) { code = candidate; break }
    }
    const verified = await app.inject({ method: 'POST', url: '/auth/otp/verify', payload: { phone, code } })
    expect(verified.statusCode, verified.body).toBe(200)
    const body = verified.json() as { accessToken: string; user: { id: string } }
    expect(body.user.id, 'OTP login must return our reserved UUID, never adopt another account').toBe(id)
    const consent = await app.inject({ method: 'POST', url: '/users/me/consent', headers: auth(body.accessToken),
      payload: { policyVersion: '2026-09-02' } })
    expect(consent.statusCode, consent.body).toBe(201)
    return { id, token: body.accessToken, phone }
  }
  async function newWedding(date: string | null = `${TEST_YEAR}-06-14`): Promise<Wedding> {
    const user = await newUser()
    const result = await app.inject({ method: 'POST', url: '/weddings', headers: auth(user.token),
      payload: { partnerName: 'Тимур', ...(date ? { date } : {}), city: { name: 'Уфа', region: 'Башкортостан' }, guestsPlanned: 88 } })
    expect(result.statusCode, result.body).toBe(201)
    return { ...user, weddingId: result.json().id as string }
  }
  async function newVendor(): Promise<Vendor> {
    const user = await newUser()
    const result = await app.inject({ method: 'PUT', url: '/vendor/profile', headers: auth(user.token), payload: {
      name: `Accept ${user.id}`, categoryId: 'photo', city: { name: 'Уфа', region: 'Башкортостан' },
      portfolioUrls: ['https://example.com/portfolio.jpg'], priceFrom: { amount: 8000000, currency: 'RUB' },
      packages: [{ name: 'Съёмка 8 часов', includes: ['Ретушь', '500 фотографий'], price: { amount: 10000000, currency: 'RUB' } }],
    } })
    expect(result.statusCode, result.body).toBe(200)
    const publish = await app.inject({ method: 'POST', url: '/vendor/profile/publish', headers: auth(user.token) })
    expect(publish.statusCode, publish.body).toBe(200)
    const profile = result.json() as { id: string; packages: { id: string }[] }
    return { ...user, vendorId: profile.id, packageId: profile.packages[0]!.id }
  }
  it('keeps explicit comparison rates separate from booking price and preserves them for older clients', async () => {
    const vendor = await newVendor()
    const wedding = await newWedding()
    const rate = { amount: 350000, currency: 'RUB', unit: 'hour' }
    const price = { amount: 10000000, currency: 'RUB' }
    const existing = { id: vendor.packageId, name: 'Съёмка 8 часов', price, includes: ['Ретушь'] }
    const save = (packages: object[]) => app.inject({
      method: 'PUT', url: '/vendor/profile', headers: auth(vendor.token),
      payload: { name: `Accept ${vendor.id}`, categoryId: 'photo', city: { name: 'Уфа', region: 'Башкортостан' }, packages },
    })
    const persisted = await save([{ ...existing, comparisonRate: rate }])
    expect(persisted.statusCode, persisted.body).toBe(200)
    expect(persisted.json().packages).toMatchObject([{ id: vendor.packageId, price, comparisonRate: rate }])
    const olderClient = await save([existing])
    expect(olderClient.statusCode, olderClient.body).toBe(200)
    expect(olderClient.json().packages[0].comparisonRate).toEqual(rate)
    const invalid = await save([{ ...existing, comparisonRate: { ...rate, unit: 'unspecified' } }])
    expect(invalid.statusCode, invalid.body).toBe(422)

    const publicDetail = await app.inject({ method: 'GET', url: `/catalog/vendors/${vendor.vendorId}`, headers: auth(wedding.token) })
    expect(publicDetail.statusCode, publicDetail.body).toBe(200)
    expect(publicDetail.json().packages[0]).toMatchObject({ price, comparisonRate: rate })
    const added = await app.inject({ method: 'PUT', url: `/weddings/${wedding.weddingId}/shortlist/${vendor.vendorId}`, headers: auth(wedding.token) })
    expect(added.statusCode, added.body).toBe(200)
    const shortlist = await app.inject({ method: 'GET', url: `/weddings/${wedding.weddingId}/slots/${added.json().slotId}/shortlist`, headers: auth(wedding.token) })
    expect(shortlist.statusCode, shortlist.body).toBe(200)
    expect(shortlist.json()[0].vendor.packages[0]).toMatchObject({ price, comparisonRate: rate })

    const cleared = await save([{ ...existing, comparisonRate: null }])
    expect(cleared.statusCode, cleared.body).toBe(200)
    expect(cleared.json().packages[0]).toMatchObject({ price })
    expect(cleared.json().packages[0]).not.toHaveProperty('comparisonRate')
  })
  async function member(wedding: Wedding, role: 'couple' | 'helper' | 'coordinator') {
    const user = await newUser()
    const invite = await app.inject({ method: 'POST', url: `/weddings/${wedding.weddingId}/invites`,
      headers: auth(wedding.token), payload: { role, label: `accept-${role}` } })
    expect(invite.statusCode, invite.body).toBe(201)
    const joined = await app.inject({ method: 'POST', url: `/invites/${invite.json().code as string}/accept`, headers: auth(user.token) })
    expect(joined.statusCode, joined.body).toBe(200)
    return user
  }
  const offerBody = { kind: 'offer', title: 'Индивидуальная съёмка', includes: ['9 часов', 'Ретушь'],
    price: { amount: 7654321, currency: 'RUB' }, message: 'Договорённость', validUntil: `${TEST_YEAR}-06-01` }
  const answer = (f: ReadyOffer, payload: Record<string, unknown> = offerBody) => app.inject({ method: 'POST',
    url: `/vendor/offer-requests/${f.requestId}/offers`, headers: idem(f.vendor.token), payload })
  async function ready(wedding?: Wedding, withPackage = false, targetSlotId?: string): Promise<ReadyOffer> {
    const w = wedding ?? await newWedding()
    const vendor = await newVendor()
    const added = await app.inject({ method: 'PUT', url: `/weddings/${w.weddingId}/shortlist/${vendor.vendorId}`, headers: auth(w.token),
      ...(targetSlotId === undefined ? {} : { payload: { slotId: targetSlotId } }) })
    expect(added.statusCode, added.body).toBe(200)
    const { id: entryId, slotId } = added.json() as { id: string; slotId: string }
    if (targetSlotId !== undefined) expect(slotId).toBe(targetSlotId)
    const requested = await app.inject({ method: 'POST', url: `/weddings/${w.weddingId}/slots/${slotId}/offer-requests`,
      headers: idem(w.token), payload: { entryIds: [entryId] } })
    expect(requested.statusCode, requested.body).toBe(201)
    const requestId = requested.json().results[0].requestId as string
    const f = { wedding: w, vendor, slotId, requestId, offerId: '' }
    const offered = await answer(f, withPackage ? { kind: 'offer', packageId: vendor.packageId,
      price: offerBody.price, validUntil: offerBody.validUntil } : offerBody)
    expect(offered.statusCode, offered.body).toBe(201)
    return { ...f, offerId: offered.json().id as string }
  }
  const accept = (f: ReadyOffer, key = randomUUID(), token = f.wedding.token) => app.inject({ method: 'POST',
    url: `/weddings/${f.wedding.weddingId}/offers/${f.offerId}/accept`, headers: idem(token, key) })
  const rows = async (sql: string, values: unknown[]) => (await app.db!.query(sql, values)).rows
  const assertError = (response: { statusCode: number; body: string; json: () => { error: { code: string } } }, code: string, status = 409) => {
    expect(response.statusCode, response.body).toBe(status)
    expect(response.json().error.code).toBe(code)
  }

  async function findPersonalValueEverywhere(value: string): Promise<string[]> {
    const started = performance.now()
    const { rows: columns } = await app.db!.query<{ table_name: string; column_name: string; data_type: string }>(
      `select table_name, column_name, data_type
         from information_schema.columns
        where table_schema = 'public'
          and data_type in ('uuid', 'text', 'character varying', 'json', 'jsonb')
        order by table_name, column_name`,
    )
    const searchable = columns.filter(c => c.table_name !== 'audit_log' && c.table_name !== 'pgmigrations')
    const identifier = (name: string) => `"${name.replaceAll('"', '""')}"`
    const found: string[] = []
    // Keep every original COUNT and predicate; batch only SQL round trips.
    for (let offset = 0; offset < searchable.length; offset += 32) {
      const batch = searchable.slice(offset, offset + 32)
      const counts = batch.map(c => {
        const column = identifier(c.column_name)
        const json = c.data_type === 'json' || c.data_type === 'jsonb'
        const cast = c.data_type === 'uuid' ? '::text' : ''
        const where = json ? `position($1 in ${column}::text) > 0` : `${column}${cast} = $1`
        const label = `${c.table_name}.${c.column_name}`.replaceAll("'", "''")
        return `select '${label}'::text as label, count(*)::text as n from ${identifier(c.table_name)} where ${where}`
      })
      const { rows } = await app.db!.query<{ label: string; n: string }>(counts.join(' union all '), [value])
      // Do not depend on UNION branch order for the original sorted result.
      const byLabel = new Map(rows.map(row => [row.label, Number(row.n)]))
      for (const c of batch) {
        const label = `${c.table_name}.${c.column_name}`
        expect(byLabel.has(label), label).toBe(true)
        if (byLabel.get(label)! > 0) found.push(label)
      }
    }
    stage('privacy-all-columns', started, { columns: columns.length, valueLength: value.length, found: found.length })
    return found
  }

  async function hardErase(user: User, relatedValues: string[] = []): Promise<void> {
    const deleting = performance.now()
    const deleted = await app.inject({ method: 'DELETE', url: '/users/me', headers: auth(user.token) })
    expect(deleted.statusCode, deleted.body).toBe(204)
    stage('DELETE-current-user', deleting)
    // The test advances this account by 31 days. Advance only transient
    // idempotency rows belonging to or serializing this fixture as well;
    // production removes them after one day naturally.
    await app.db!.query(
      "update idempotency_keys set created_at = now() - interval '31 days' where user_id = $1",
      [user.id],
    )
    for (const value of relatedValues) {
      await app.db!.query(
        `update idempotency_keys set created_at = now() - interval '31 days'
          where position($1 in coalesce(body::text, '')) > 0`,
        [value],
      )
    }
    await app.db!.query("update users set deleted_at = now() - interval '31 days' where id = $1", [user.id])
    const sweeping = performance.now()
    await cleanup(app)
    stage('actual-cleanup-job', sweeping)
    expect(await rows('select id from users where id = $1', [user.id])).toEqual([])
    // All three actual T039 phases reach this helper: pending vendor, accepted
    // done vendor, and couple-with-heir. A fresh server-job retry must not
    // recreate the old person key or write any public history/cache/audit row.
    const names = (await app.db!.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname='public' order by tablename")).rows.map(r => r.tablename)
    expectCurrentPublicTableFrame(names)
    const exactSnapshot = async (): Promise<Record<string, string[]>> => {
      const result: Record<string, string[]> = {}
      for (const name of names) {
        expect(/^[a-z_][a-z0-9_]*$/.test(name)).toBe(true)
        result[name] = (await app.db!.query<{ raw: string }>(
          `select row_to_json(t)::text raw from ${name} t order by row_to_json(t)::text`)).rows.map(r => r.raw)
      }
      return result
    }
    const beforeRepeat = await exactSnapshot(), repeatStarted = performance.now()
    await app.db!.tx(client => eraseUser(client, user.id))
    const afterRepeat = await exactSnapshot()
    // BOOL assertions do not print raw JWT/read-token cache bodies on failure.
    for (const name of names) expect(JSON.stringify(afterRepeat[name]) === JSON.stringify(beforeRepeat[name]), `fresh erasure repeat ${name}`).toBe(true)
    stage('fresh-repeat-erasure', repeatStarted, { tables: names.length })
  }

  async function raceLiteralFrame(): Promise<Record<string, string[]>> {
    const names = (await app.db!.query<{ tablename: string }>("select tablename from pg_tables where schemaname='public' order by tablename")).rows
    expectCurrentPublicTableFrame(names.map(row => row.tablename))
    const frame: Record<string, string[]> = {}
    for (const { tablename } of names) {
      expect(/^[a-z_][a-z0-9_]*$/.test(tablename)).toBe(true)
      frame[tablename] = (await app.db!.query<{ raw: string }>(`select row_to_json(t)::text raw from ${tablename} t order by row_to_json(t)::text`)).rows.map(r => r.raw)
    }
    return frame
  }
  function sameRaceFrame(after: Record<string, string[]>, before: Record<string, string[]>): void {
    expect(Object.keys(after)).toEqual(Object.keys(before))
    for (const table of Object.keys(before)) expect(JSON.stringify(after[table]) === JSON.stringify(before[table]), `race/retry literal ${table}`).toBe(true)
  }
  async function waitForBlocked(client: Queryable, holder: number, expected: number): Promise<void> {
    const deadline = Date.now() + 5000
    for (;;) {
      await client.query('select pg_stat_clear_snapshot()')
      const blocked = await client.query<{ n: number }>(
        `with recursive waiting(pid) as (
           select $1::int union
           select a.pid from pg_stat_activity a join waiting w on w.pid = any(pg_blocking_pids(a.pid))
         ) select count(*)::int as n from waiting where pid <> $1`, [holder])
      if (blocked.rows[0]!.n >= expected) return
      if (Date.now() >= deadline) throw new Error(`Expected ${expected} blocked transactions`)
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }

  async function accountFootprint(user: User) {
    return {
      users: await rows('select * from users where id=$1', [user.id]),
      sessions: await rows('select * from sessions where user_id=$1 order by id', [user.id]),
      consents: await rows('select * from consents where user_id=$1 order by id', [user.id]),
      preferences: await rows('select * from notification_prefs where user_id=$1', [user.id]),
      otp: await rows('select * from otp_codes where phone=$1 order by id', [user.phone]),
      weddings: await rows('select * from weddings where owner_id=$1 order by id', [user.id]),
      memberships: await rows('select * from wedding_members where user_id=$1 order by wedding_id', [user.id]),
      audit: await rows('select * from audit_log where actor_id=$1 order by id', [user.id]),
    }
  }

  it('allocates a fresh OTP fixture after an occupied phone without changing the occupied account', async () => {
    const occupied = await newWedding()
    const before = await accountFootprint(occupied)
    const ownedBefore = [...createdUsers], codesBefore = [...createdOtpCodes]
    let attempts = 0
    const fresh = await newUser(attempt => {
      attempts++
      return attempt === 0 ? occupied.phone : nextPhone()
    })
    expect(attempts).toBe(2)
    expect(fresh.id).not.toBe(occupied.id)
    expect(fresh.phone).not.toBe(occupied.phone)
    expect(createdUsers).toEqual([...ownedBefore, fresh.id])
    expect(createdOtpCodes.slice(0, codesBefore.length)).toEqual(codesBefore)
    expect(createdOtpCodes.length).toBe(codesBefore.length + 1)
    expect(await rows('select id, phone from users where id=$1', [fresh.id])).toEqual([{ id: fresh.id, phone: fresh.phone }])
    expect(await accountFootprint(occupied)).toEqual(before)
  })

  it('exhausts occupied OTP fixture candidates without login, adoption or changing the occupied account', async () => {
    const occupied = await newWedding()
    const before = await accountFootprint(occupied)
    const ownedBefore = [...createdUsers], codesBefore = [...createdOtpCodes]
    let attempts = 0
    await expect(newUser(() => { attempts++; return occupied.phone }))
      .rejects.toThrow('Could not allocate a fresh 019 fixture phone after 8 attempts')
    expect(attempts).toBe(8)
    expect(createdUsers).toEqual(ownedBefore)
    expect(createdOtpCodes).toEqual(codesBefore)
    expect(await accountFootprint(occupied)).toEqual(before)
  })

  it('allocates a fresh OTP fixture after a user-only phone without changing the occupied account', async () => {
    const occupied = await newWedding()
    const ownCodes = await rows('select id from otp_codes where phone=$1 order by id', [occupied.phone])
    expect(ownCodes).toHaveLength(1)
    expect(ownCodes.every(row => createdOtpCodes.includes(row.id as string))).toBe(true)
    await app.db!.query('delete from otp_codes where id=any($1::uuid[])', [ownCodes.map(row => row.id)])
    const before = await accountFootprint(occupied)
    expect(before.users).toHaveLength(1)
    expect(before.otp).toEqual([])
    const ownedBefore = [...createdUsers], codesBefore = [...createdOtpCodes]
    let attempts = 0
    const fresh = await newUser(attempt => {
      attempts++
      return attempt === 0 ? occupied.phone : nextPhone()
    })
    expect(attempts).toBe(2)
    expect(fresh.id).not.toBe(occupied.id)
    expect(fresh.phone).not.toBe(occupied.phone)
    expect(createdUsers).toEqual([...ownedBefore, fresh.id])
    expect(createdOtpCodes.slice(0, codesBefore.length)).toEqual(codesBefore)
    expect(createdOtpCodes.length).toBe(codesBefore.length + 1)
    expect(await rows('select id, phone from users where id=$1', [fresh.id])).toEqual([{ id: fresh.id, phone: fresh.phone }])
    expect(await accountFootprint(occupied)).toEqual(before)
  })

  it('allocates a fresh OTP fixture after an OTP-only phone without changing its code or creating its account', async () => {
    let phone: string | null = null
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = nextPhone()
      const existing = await rows(
        'select 1 from users where phone=$1 union all select 1 from otp_codes where phone=$1',
        [candidate],
      )
      if (existing.length === 0) { phone = candidate; break }
    }
    if (!phone) throw new Error('Could not allocate an OTP-only 019 fixture phone after 8 attempts')
    const occupiedPhone = phone
    const otp = await app.inject({ method: 'POST', url: '/auth/otp', payload: { phone } })
    const beforeCodes = await rows('select * from otp_codes where phone=$1 order by id', [phone])
    createdOtpCodes.push(...beforeCodes.map(row => row.id as string))
    expect(otp.statusCode, otp.body).toBe(200)
    expect(beforeCodes).toHaveLength(1)
    expect(await rows('select * from users where phone=$1', [phone])).toEqual([])
    const ownedBefore = [...createdUsers], codesBefore = [...createdOtpCodes]
    let attempts = 0
    const fresh = await newUser(attempt => {
      attempts++
      return attempt === 0 ? occupiedPhone : nextPhone()
    })
    expect(attempts).toBe(2)
    expect(fresh.phone).not.toBe(phone)
    expect(createdUsers).toEqual([...ownedBefore, fresh.id])
    expect(createdOtpCodes.slice(0, codesBefore.length)).toEqual(codesBefore)
    expect(createdOtpCodes.length).toBe(codesBefore.length + 1)
    expect(await rows('select id, phone from users where id=$1', [fresh.id])).toEqual([{ id: fresh.id, phone: fresh.phone }])
    expect(await rows('select * from otp_codes where phone=$1 order by id', [phone])).toEqual(beforeCodes)
    expect(await rows('select * from users where phone=$1', [phone])).toEqual([])
  })

  it('books the exact immutable offer, closes all requests anonymously and replays without duplicates', async () => {
    const f = await ready(undefined, true)
    const other = await ready(f.wedding)
    await app.db!.query("update vendor_packages set name = 'NEW', items = '[\"NEW\"]', price = 1 where id = $1", [f.vendor.packageId])
    const noticesBefore = await rows('select id from notifications where user_id = $1', [other.vendor.id])
    const key = randomUUID()
    const result = await accept(f, key)
    expect(result.statusCode, result.body).toBe(200)
    expect(result.json()).toMatchObject({ id: f.slotId, deal: { state: 'booked', price: offerBody.price } })
    const deals = await rows('select * from deals where slot_id = $1', [f.slotId])
    expect(deals).toHaveLength(1)
    expect(deals[0]).toMatchObject({ price: '7654321', package_title_snapshot: 'Съёмка 8 часов',
      package_includes_snapshot: ['Ретушь', '500 фотографий'], vendor_id: f.vendor.vendorId })
    const offers = await rows('select accepted_at, deal_id from offers where id = $1', [f.offerId])
    expect(offers[0]).toEqual({ accepted_at: expect.any(Date), deal_id: deals[0]!.id })
    expect(await rows('select status, close_reason from offer_requests where id = $1', [f.requestId]))
      .toEqual([{ status: 'closed', close_reason: 'booked' }])
    expect(await rows('select status, close_reason from offer_requests where id = $1', [other.requestId]))
      .toEqual([{ status: 'closed', close_reason: 'booked_other' }])
    const notices = await rows('select id, title, body from notifications where user_id = $1 order by created_at', [other.vendor.id])
    expect(notices).toHaveLength(noticesBefore.length + 1)
    expect(notices.at(-1)).toMatchObject({ title: 'Пара выбрала другого исполнителя',
      body: 'Запрос предложения закрыт: пара выбрала другого исполнителя.' })
    const replay = await accept(f, key)
    expect(replay.statusCode, replay.body).toBe(200)
    expect(replay.json()).toEqual(result.json())
    expect(await rows('select id from deals where slot_id = $1', [f.slotId])).toHaveLength(1)
    expect(await rows('select id from notifications where user_id = $1', [other.vendor.id])).toHaveLength(notices.length)
  })

  it('rolls back request closures and notifications when the selected vendor becomes unavailable inside booking', async () => {
    const f = await ready()
    const other = await ready(f.wedding)
    const noticesBefore = await rows('select id from notifications where user_id = $1', [other.vendor.id])

    // Acceptance reads the offer first, then bookVendor re-checks the live vendor.
    // Force that second check to fail: no request may remain closed from the
    // earlier closeSlotRequests() call because the whole booking is atomic.
    await app.db!.query('update vendors set blocked_at = now() where id = $1', [f.vendor.vendorId])
    assertError(await accept(f), 'vendor_unavailable')

    expect(await rows('select status, close_reason from offer_requests where id = any($1::uuid[]) order by id',
      [[f.requestId, other.requestId]])).toEqual([
        { status: 'open', close_reason: null },
        { status: 'open', close_reason: null },
      ])
    expect(await rows('select id from deals where slot_id = $1', [f.slotId])).toHaveLength(0)
    expect(await rows('select accepted_at, deal_id from offers where id = $1', [f.offerId]))
      .toEqual([{ accepted_at: null, deal_id: null }])
    expect(await rows('select id from notifications where user_id = $1', [other.vendor.id])).toHaveLength(noticesBefore.length)
  })

  it('accepts a package snapshot after the live package was deleted', async () => {
    const f = await ready(undefined, true)
    await app.db!.query('delete from vendor_packages where id = $1', [f.vendor.packageId])
    const result = await accept(f)
    expect(result.statusCode, result.body).toBe(200)
    expect(await rows('select package_id, package_title_snapshot, price from deals where slot_id = $1', [f.slotId]))
      .toEqual([{ package_id: null, package_title_snapshot: 'Съёмка 8 часов', price: '7654321' }])
  })

  it.each(['expired', 'stale', 'superseded', 'declined', 'closed', 'unavailable'] as const)('rejects %s offers without side effects', async kind => {
    let f = await ready()
    const codes = { expired: 'offer_expired', stale: 'offer_stale_date', superseded: 'offer_superseded',
      declined: 'offer_declined', closed: 'request_closed', unavailable: 'vendor_unavailable' }
    if (kind === 'expired') await app.db!.query("update offers set valid_until = '2000-01-01' where id = $1", [f.offerId])
    if (kind === 'stale') await app.db!.query('update weddings set date = $2 where id = $1', [f.wedding.weddingId, `${TEST_YEAR}-07-14`])
    if (kind === 'superseded') expect((await answer(f, { ...offerBody, baseOfferId: f.offerId })).statusCode).toBe(201)
    if (kind === 'declined') {
      const decline = await answer(f, { kind: 'decline', baseOfferId: f.offerId, message: 'Не смогу' })
      expect(decline.statusCode, decline.body).toBe(201)
      f = { ...f, offerId: decline.json().id as string }
    }
    if (kind === 'closed') await app.db!.query("update offer_requests set status='closed', close_reason='removed', closed_at=now() where id=$1", [f.requestId])
    if (kind === 'unavailable') await app.db!.query('update vendors set blocked_at=now() where id=$1', [f.vendor.vendorId])
    const before = await rows('select * from offer_requests where id=$1', [f.requestId])
    assertError(await accept(f), codes[kind])
    expect(await rows('select * from offer_requests where id=$1', [f.requestId])).toEqual(before)
    expect(await rows('select id from deals where slot_id=$1', [f.slotId])).toHaveLength(0)
    expect(await rows('select accepted_at,deal_id from offers where id=$1', [f.offerId]))
      .toEqual([{ accepted_at: null, deal_id: null }])
  })

  it('enforces couple-only access and hides another wedding offer', async () => {
    const f = await ready()
    for (const role of ['helper', 'coordinator'] as const) {
      const user = await member(f.wedding, role)
      expect((await accept(f, randomUUID(), user.token)).statusCode).toBe(403)
    }
    expect((await accept(f, randomUUID(), f.vendor.token)).statusCode).toBe(404)
    const other = await newWedding()
    expect((await accept({ ...f, wedding: other })).statusCode).toBe(404)
    expect((await accept({ ...f, offerId: randomUUID() })).statusCode).toBe(404)
    const noKey = await app.inject({ method: 'POST', url: `/weddings/${f.wedding.weddingId}/offers/${f.offerId}/accept`, headers: auth(f.wedding.token) })
    expect(noKey.statusCode, noKey.body).toBe(400)
  })

  it('two partners accepting different offers make exactly one booking', async () => {
    const first = await ready()
    const second = await ready(first.wedding)
    const partner = await member(first.wedding, 'couple')
    expect(second.slotId).toBe(first.slotId)
    const keys = [randomUUID(), randomUUID()]
    await Promise.all(Array.from({ length: 6 }, () => app.db!.query('select pg_sleep(0.02)')))
    let pending: Promise<Awaited<ReturnType<typeof accept>>>[] = []
    try {
      await app.db!.tx(async client => {
        await client.query('select id from weddings where id=$1 for update', [first.wedding.weddingId])
        const holder = await client.query<{ pid: number }>('select pg_backend_pid() as pid')
        pending = [accept(first, keys[0]!), accept(second, keys[1]!, partner.token)].map(response => Promise.resolve(response))
        await waitForBlocked(client, holder.rows[0]!.pid, 2)
      })
    } finally { await Promise.allSettled(pending) }
    const results = await Promise.all(pending)
    expect(results.map(r => r.statusCode).sort(), results.map(r => r.body).join('\n')).toEqual([200, 409])
    assertError(results.find(r => r.statusCode === 409)!, 'calendar_scope_changed')
    const winnerIndex = results.findIndex(r => r.statusCode === 200), winner = winnerIndex === 0 ? first : second
    const loser = winnerIndex === 0 ? second : first, loserToken = winnerIndex === 0 ? partner.token : first.wedding.token
    const selected = results[winnerIndex]!.json() as { deal: { id: string } }
    expect(await rows('select id,vendor_id,price,package_title_snapshot from deals where slot_id=$1', [first.slotId]))
      .toEqual([{ id: selected.deal.id, vendor_id: winner.vendor.vendorId, price: '7654321', package_title_snapshot: 'Индивидуальная съёмка' }])
    expect(await rows('select id from deals where slot_id=$1', [first.slotId])).toHaveLength(1)
    expect(await rows('select id from offers where request_id = any($1::uuid[]) and accepted_at is not null',
      [[first.requestId, second.requestId]])).toHaveLength(1)
    expect(await rows('select status,close_reason from offer_requests where id=$1', [winner.requestId])).toEqual([{ status: 'closed', close_reason: 'booked' }])
    expect(await rows('select status,close_reason from offer_requests where id=$1', [loser.requestId])).toEqual([{ status: 'closed', close_reason: 'booked_other' }])
    expect(await rows('select accepted_at,deal_id from offers where id=$1', [loser.offerId])).toEqual([{ accepted_at: null, deal_id: null }])
    expect(await rows(`select v.deal_id from deal_day_scope_heads h join deal_day_scope_versions v on v.id=h.current_version_id
      join vendor_busy_dates b on b.id=v.day_id where h.wedding_id=$1 and v.deal_id=$2 and v.vendor_id=$3 and v.binding_state='active'`,
    [first.wedding.weddingId, selected.deal.id, winner.vendor.vendorId])).toEqual([{ deal_id: selected.deal.id }])
    const beforeRetry = await raceLiteralFrame()
    // The common prefix refused an outside-parent wait. A separate fresh real
    // HTTP attempt must still reach the original, exact occupied-slot guard.
    assertError(await accept(loser, randomUUID(), loserToken), 'slot_taken')
    sameRaceFrame(await raceLiteralFrame(), beforeRetry)
  })

  it.each([false, true])('concurrent reply and acceptance never mix versions or deadlock (reply first=%s)', async replyFirst => {
    const f = await ready()
    const changed = { ...offerBody, baseOfferId: f.offerId, title: 'Другие условия', price: { amount: 999, currency: 'RUB' } }
    // Both genuine HTTP transactions must have located the OLD graph and reached
    // the real native prefix while the SAME full-scope holder is still open.
    // The queue order is observed, not inferred from Promise.all or a sleep.
    const result = await runNativeCalendarHttpPrefixRace(app.db!,
      { weddingId: f.wedding.weddingId, caseName: `offer reply/accept replyFirst=${replyFirst}` },
      async c => {
        await prepareLegacyCalendarScope(c, { weddingIds: [f.wedding.weddingId], vendorIds: [f.vendor.vendorId],
          personIds: [f.wedding.id, f.vendor.id] })
        const held = await c.query('select id from weddings where id=$1 for update', [f.wedding.weddingId])
        expect(held.rows).toEqual([{ id: f.wedding.weddingId }])
      }, null,
      replyFirst ? [{ label: 'revise-offer', start: () => answer(f, changed) }, { label: 'accept-old-offer', start: () => accept(f) }]
        : [{ label: 'accept-old-offer', start: () => accept(f) }, { label: 'revise-offer', start: () => answer(f, changed) }],
      async (c, holder, workers) => (await c.query<NativeCalendarWaitRow>(
        'select w.pid,w.backend_start::text backend_start,w.xact_start::text xact_start,w.datname,w.usename,w.state,'
        + 'w.wait_event_type,w.query,pg_blocking_pids(w.pid) blockers,b.pid holder_pid,'
        + 'b.backend_start::text holder_backend_start,b.xact_start::text holder_xact_start,'
        + 'b.datname holder_datname,b.usename holder_usename,b.state holder_state,clock_timestamp()::text observed_at '
        + 'from pg_stat_activity w join pg_stat_activity b on b.pid=$2 '
        + 'where w.datname=current_database() and w.pid=any($1::integer[]) order by w.pid',
        [workers.map(worker => worker.pid), holder.pid])).rows)
    expect(result.witnesses).toHaveLength(2); expect(result.witnesses[1]!.workers).toHaveLength(2)
    expect(result.mutationCommitted).toBe(false)
    const accepted = result.replies[replyFirst ? 1 : 0]!, revised = result.replies[replyFirst ? 0 : 1]!
    expect(accepted.statusCode, accepted.body).toBe(replyFirst ? 409 : 200)
    expect(revised.statusCode, revised.body).toBe(replyFirst ? 201 : 409)
    expect([200, 409]).toContain(accepted.statusCode)
    expect([201, 409]).toContain(revised.statusCode)
    if (accepted.statusCode === 200) {
      assertError(revised, 'calendar_scope_changed')
      expect(await rows('select price,package_title_snapshot from deals where slot_id=$1', [f.slotId]))
        .toEqual([{ price: '7654321', package_title_snapshot: 'Индивидуальная съёмка' }])
      expect(await rows('select status,close_reason from offer_requests where id=$1', [f.requestId])).toEqual([{ status: 'closed', close_reason: 'booked' }])
      expect(await rows('select deal_id from offers where id=$1 and accepted_at is not null', [f.offerId])).toHaveLength(1)
      const beforeRetry = await raceLiteralFrame()
      assertError(await answer(f, changed), 'request_closed') // fresh key/client transaction, same reply command
      sameRaceFrame(await raceLiteralFrame(), beforeRetry)
    } else {
      assertError(accepted, 'offer_superseded')
      expect(revised.statusCode).toBe(201)
      expect(await rows('select id from deals where slot_id=$1', [f.slotId])).toHaveLength(0)
      const beforeRetry = await raceLiteralFrame()
      assertError(await accept(f), 'offer_superseded')
      sameRaceFrame(await raceLiteralFrame(), beforeRetry)
    }
  })
  it('busy date rolls back closure, notifications and acceptance, allowing the same key to retry', async () => {
    const f = await ready()
    await app.db!.query("insert into vendor_busy_dates(vendor_id,date,source) values ($1,$2,'manual')", [f.vendor.vendorId, `${TEST_YEAR}-06-14`])
    const key = randomUUID()
    assertError(await accept(f, key), 'date_taken')
    expect(await rows('select status from offer_requests where id=$1', [f.requestId])).toEqual([{ status: 'open' }])
    expect(await rows('select id from deals where slot_id=$1', [f.slotId])).toHaveLength(0)
    await app.db!.query("delete from vendor_busy_dates where vendor_id=$1 and source='manual'", [f.vendor.vendorId])
    expect((await accept(f, key)).statusCode).toBe(200)
  })

  it('validUntil is inclusive in the wedding timezone, not the UTC day', async () => {
    const inTimeZone = async (tz: string) => {
      const wedding = await newWedding()
      const changed = await app.inject({ method: 'PATCH', url: `/weddings/${wedding.weddingId}`,
        headers: auth(wedding.token), payload: { tz } })
      expect(changed.statusCode, changed.body).toBe(200)
      expect(changed.json()).toMatchObject({ tz })
      return ready(wedding)
    }
    for (const tz of ['Pacific/Kiritimati', 'Etc/GMT+12']) {
      const f = await inTimeZone(tz)
      await app.db!.query('update offers set valid_until=(clock_timestamp() at time zone $2)::date where id=$1', [f.offerId, tz])
      expect((await accept(f)).statusCode).toBe(200)
      const old = await inTimeZone(tz)
      await app.db!.query('update offers set valid_until=(clock_timestamp() at time zone $2)::date - 1 where id=$1', [old.offerId, tz])
      assertError(await accept(old), 'offer_expired')
    }
  })

  it.each([true, false])('date assignment/change closes requests; unchanged date does not (first=%s)', async first => {
    const f = await ready(await newWedding(first ? null : `${TEST_YEAR}-06-14`))
    if (!first) {
      const same = await app.inject({ method: 'POST', url: `/weddings/${f.wedding.weddingId}/reschedule`,
        headers: idem(f.wedding.token), payload: { date: `${TEST_YEAR}-06-14` } })
      expect(same.statusCode, same.body).toBe(200)
      expect(await rows('select status from offer_requests where id=$1', [f.requestId])).toEqual([{ status: 'open' }])
    }
    const result = await app.inject({ method: 'PATCH', url: `/weddings/${f.wedding.weddingId}`,
      headers: auth(f.wedding.token), payload: { date: `${TEST_YEAR}-07-14` } })
    expect(result.statusCode, result.body).toBe(200)
    expect(await rows('select status,close_reason from offer_requests where id=$1', [f.requestId]))
      .toEqual([{ status: 'closed', close_reason: 'date_changed' }])
    assertError(await accept(f), 'offer_stale_date')
    expect(await rows("select id from notifications where user_id=$1 and title='Дата свадьбы изменилась'", [f.vendor.id])).toHaveLength(1)
  })

  it('a cancellation request leaves offers open until the second partner confirms', async () => {
    const f = await ready()
    const partner = await member(f.wedding, 'couple')
    const cancel = (token: string) => app.inject({ method: 'POST', url: `/weddings/${f.wedding.weddingId}/cancel`, headers: auth(token) })
    const pending = await cancel(f.wedding.token)
    expect(pending.json()).toMatchObject({ state: 'confirmation_required' })
    expect(await rows('select status from offer_requests where id=$1', [f.requestId])).toEqual([{ status: 'open' }])
    expect((await cancel(partner.token)).json()).toMatchObject({ state: 'cancelled' })
    expect(await rows('select status,close_reason from offer_requests where id=$1', [f.requestId]))
      .toEqual([{ status: 'closed', close_reason: 'wedding_cancelled' }])
    expect(await rows("select id from notifications where user_id=$1 and title='Свадьба отменена'", [f.vendor.id])).toHaveLength(1)
    expect((await accept(f)).statusCode).toBe(404)
  })

  it('package deletion holding the vendor lock cannot deadlock acceptance', async () => {
    const f = await ready(undefined, true)
    await Promise.all(Array.from({ length: 5 }, () => app.db!.query('select pg_sleep(0.02)')))
    let pending: Promise<Awaited<ReturnType<typeof accept>>> | undefined
    try {
      await app.db!.tx(async client => {
        await client.query('select id from vendors where id=$1 for update', [f.vendor.vendorId])
        const holder = await client.query<{ pid: number }>('select pg_backend_pid() as pid')
        pending = Promise.resolve(accept(f))
        await waitForBlocked(client, holder.rows[0]!.pid, 1)
        // FK SET NULL updates offers while accept owns request, not offer, locks.
        await client.query('delete from vendor_packages where id=$1', [f.vendor.packageId])
      })
    } finally { if (pending) await Promise.allSettled([pending]) }
    const result = await pending!
    expect(result.statusCode, result.body).toBe(200)
    expect(result.json()).toMatchObject({ deal: { packageName: 'Съёмка 8 часов',
      packageIncludes: ['Ретушь', '500 фотографий'], price: offerBody.price } })
  })

  it('deleting the offer, package and vendor never erases the booked terms; helpers see no negotiated text', async () => {
    const f = await ready(undefined, true)
    const helper = await member(f.wedding, 'helper')
    const coordinator = await member(f.wedding, 'coordinator')
    const accepted = await accept(f)
    expect(accepted.statusCode, accepted.body).toBe(200)
    const dealId = accepted.json().deal.id as string
    const terms = { id: dealId, packageName: 'Съёмка 8 часов', packageIncludes: ['Ретушь', '500 фотографий'], price: offerBody.price }
    await app.db!.query('delete from offers where id=$1', [f.offerId])
    await app.db!.query('delete from vendor_packages where id=$1', [f.vendor.packageId])
    const vendorView = await app.inject({ method: 'GET', url: '/vendor/deals', headers: auth(f.vendor.token) })
    expect(vendorView.statusCode, vendorView.body).toBe(200)
    expect(vendorView.json().items).toEqual(expect.arrayContaining([expect.objectContaining(terms)]))
    const read = (token: string) => app.inject({ method: 'GET', url: `/weddings/${f.wedding.weddingId}/slots`, headers: auth(token) })
    for (const user of [helper, coordinator]) {
      const view = await read(user.token)
      expect(view.statusCode, view.body).toBe(200)
      const slot = (view.json() as { id: string; deal: object }[]).find(item => item.id === f.slotId)!
      for (const field of ['price', 'paid', 'packageName', 'packageIncludes']) expect(slot.deal).not.toHaveProperty(field)
      expect(view.body).not.toContain('Съёмка 8 часов')
    }
    await app.db!.tx(client => eraseUser(client, f.vendor.id))
    const coupleView = await read(f.wedding.token)
    expect(coupleView.statusCode, coupleView.body).toBe(200)
    expect(coupleView.json()).toEqual(expect.arrayContaining([expect.objectContaining({ id: f.slotId, deal: expect.objectContaining(terms) })]))
  })

  it.each(['catalog', 'external'] as const)('%s booking also closes requests and notifies other vendors', async kind => {
    const f = await ready()
    const other = await ready(f.wedding)
    const before = await rows('select id from notifications where user_id=$1', [other.vendor.id])
    const result = await app.inject({ method: 'POST',
      url: `/weddings/${f.wedding.weddingId}/slots/${f.slotId}/${kind === 'catalog' ? 'book' : 'external'}`,
      headers: idem(f.wedding.token), payload: kind === 'catalog'
        ? { vendorId: f.vendor.vendorId, price: offerBody.price }
        : { vendorName: 'Свой фотограф', price: offerBody.price },
    })
    expect(result.statusCode, result.body).toBe(200)
    expect(await rows('select close_reason from offer_requests where id=$1', [f.requestId]))
      .toEqual([{ close_reason: kind === 'catalog' ? 'booked' : 'booked_other' }])
    expect(await rows('select close_reason from offer_requests where id=$1', [other.requestId]))
      .toEqual([{ close_reason: 'booked_other' }])
    expect(await rows('select id from notifications where user_id=$1', [other.vendor.id])).toHaveLength(before.length + 1)
    expect(await rows('select id from offers where request_id=any($1::uuid[]) and accepted_at is not null', [[f.requestId, other.requestId]])).toEqual([])
  })

  it('a refused reschedule rolls back request closure and its notifications', async () => {
    const f = await ready()
    const events = await app.inject({ method: 'GET', url: `/weddings/${f.wedding.weddingId}/events`, headers: auth(f.wedding.token) })
    expect(events.statusCode, events.body).toBe(200)
    const main = (events.json() as { id: string; isMain: boolean }[]).filter(event => event.isMain === true)
    expect(main).toHaveLength(1)
    const addedSlot = await app.inject({ method: 'POST', url: `/weddings/${f.wedding.weddingId}/slots/additional`,
      headers: idem(f.wedding.token), payload: { categoryId: 'photo', programEventId: main[0]!.id, label: 'Второй фотограф' } })
    expect(addedSlot.statusCode, addedSlot.body).toBe(201)
    const otherSlot = addedSlot.json() as { id: string; categoryId: string; programEventId: string }
    expect(otherSlot).toMatchObject({ categoryId: 'photo', programEventId: main[0]!.id })
    expect(otherSlot.id).not.toBe(f.slotId)
    const other = await ready(f.wedding, false, otherSlot.id)
    const accepted = await accept(f)
    expect(accepted.statusCode, accepted.body).toBe(200)
    // A different free photo slot has an outstanding request; the booked photo vendor is busy on the new date.
    expect(await rows('select status,close_reason from offer_requests where id=$1', [other.requestId]))
      .toEqual([{ status: 'open', close_reason: null }])
    expect(await rows('select id from deals where slot_id=$1', [other.slotId])).toEqual([])
    await app.db!.query("insert into vendor_busy_dates(vendor_id,date,source) values($1,$2,'manual')", [f.vendor.vendorId, `${TEST_YEAR}-07-14`])
    const before = await rows('select id from notifications where user_id=$1', [other.vendor.id])
    const moved = await app.inject({ method: 'POST', url: `/weddings/${f.wedding.weddingId}/reschedule`,
      headers: idem(f.wedding.token), payload: { date: `${TEST_YEAR}-07-14` } })
    assertError(moved, 'team_busy')
    expect(await rows('select status,close_reason from offer_requests where id=$1', [other.requestId]))
      .toEqual([{ status: 'open', close_reason: null }])
    expect(await rows('select id from notifications where user_id=$1', [other.vendor.id])).toHaveLength(before.length)
  })

  it('privacy scan detects live UUID, text and JSON values before erasure', async () => {
    const f = await ready()
    const secret = `PRIVACY-CONTROL-${randomUUID()}`
    const offered = await answer(f, { ...offerBody, baseOfferId: f.offerId, title: secret, includes: [secret], message: secret })
    expect(offered.statusCode, offered.body).toBe(201)
    expect(await findPersonalValueEverywhere(f.vendor.id)).toContain('users.id')
    expect(await findPersonalValueEverywhere(f.vendor.phone)).toContain('users.phone')
    const locations = await findPersonalValueEverywhere(secret)
    expect(locations).toContain('offers.title')
    expect(locations).toContain('offers.includes')
    expect(locations).toContain('offers.message')
  })

  it('T039 hard-erases vendor identity and unaccepted text, preserving accepted deal terms', async () => {
    const preparing = performance.now()
    const accepted = await ready(undefined, true)
    const pending = await ready()
    stage('T039-two-ready-fixtures', preparing)
    const secret = `ERASE-${pending.vendor.id}`
    const revised = await answer(pending, {
      ...offerBody, baseOfferId: pending.offerId, title: secret, includes: [secret], message: secret,
    })
    expect(revised.statusCode, revised.body).toBe(201)

    await hardErase(pending.vendor, [pending.vendor.id, pending.vendor.phone, `Accept ${pending.vendor.id}`, secret])
    expect(await rows('select vendor_id, status, close_reason from offer_requests where id = $1', [pending.requestId]))
      .toEqual([{ vendor_id: null, status: 'closed', close_reason: 'vendor_erased' }])
    expect(await rows('select id from offers where request_id = $1', [pending.requestId])).toEqual([])
    for (const erased of [pending.vendor.id, pending.vendor.phone, `Accept ${pending.vendor.id}`, secret]) {
      expect(await findPersonalValueEverywhere(String(erased)), String(erased)).toEqual([])
    }

    expect((await accept(accepted)).statusCode).toBe(200)
    const acceptedDealId = (await app.db!.query<{ id: string }>('select id from deals where slot_id=$1', [accepted.slotId])).rows[0]!.id
    await withTerminalDayFixture(app, acceptedDealId, 'done', client => client.query("update deals set state = 'done', done_at = now() where slot_id = $1", [accepted.slotId]))
    await hardErase(accepted.vendor, [accepted.vendor.id, accepted.vendor.phone, `Accept ${accepted.vendor.id}`])
    expect(await rows('select vendor_id, external_name, package_title_snapshot, package_includes_snapshot, price from deals where slot_id = $1', [accepted.slotId]))
      .toEqual([{ vendor_id: null, external_name: 'Удалённый подрядчик', package_title_snapshot: 'Съёмка 8 часов',
        package_includes_snapshot: ['Ретушь', '500 фотографий'], price: '7654321' }])
    for (const erased of [accepted.vendor.id, accepted.vendor.phone, `Accept ${accepted.vendor.id}`]) {
      expect(await findPersonalValueEverywhere(String(erased)), String(erased)).toEqual([])
    }
  })

  it('T039 hard-erases one couple member while the partner keeps anonymous 019 history', async () => {
    const f = await ready()
    const partner = await member(f.wedding, 'couple')
    await hardErase(f.wedding, [f.wedding.id, f.wedding.phone])
    expect(await rows('select owner_id from weddings where id = $1', [f.wedding.weddingId]))
      .toEqual([{ owner_id: partner.id }])
    expect(await rows('select created_by, status, vendor_id from offer_requests where id = $1', [f.requestId]))
      .toEqual([{ created_by: null, status: 'open', vendor_id: f.vendor.vendorId }])
    expect(await rows('select created_by from offers where id = $1', [f.offerId]))
      .toEqual([{ created_by: f.vendor.id }])
    for (const erased of [f.wedding.id, f.wedding.phone]) {
      expect(await findPersonalValueEverywhere(String(erased)), String(erased)).toEqual([])
    }
  })

  it('T039 does not deadlock account erasure against a concurrent vendor reply', async () => {
    const f = await ready()
    let reply: Promise<unknown> | null = null
    let cleanupRun: Promise<unknown> | null = null
    await app.db!.tx(async client => {
      await client.query('select id from vendors where id = $1 for update', [f.vendor.vendorId])
      const { rows: [holder] } = await client.query<{ pid: number }>('select pg_backend_pid() as pid')
      reply = Promise.resolve(answer(f, { ...offerBody, title: 'Race check' }))
      await waitForBlocked(client, holder!.pid, 1)
      cleanupRun = app.db!.tx(c => eraseUser(c, f.vendor.id))
      await waitForBlocked(client, holder!.pid, 2)
    })
    const settled = await Promise.allSettled([reply!, cleanupRun!])
    expect(settled.every(x => x.status === 'fulfilled')).toBe(true)
    expect(await rows('select id from offers where request_id = $1', [f.requestId])).toEqual([])
    expect(await rows('select vendor_id, status, close_reason from offer_requests where id = $1', [f.requestId]))
      .toEqual([{ vendor_id: null, status: 'closed', close_reason: 'vendor_erased' }])
  })

  it('T040 exports couple offer data and vendor own offer data', async () => {
    const f = await ready()
    const coupleDump = await app.inject({ method: 'GET', url: '/users/me/export', headers: auth(f.wedding.token) })
    expect(coupleDump.statusCode, coupleDump.body).toBe(200)
    expect(coupleDump.json()).toMatchObject({
      shortlist: [expect.objectContaining({ slot_id: f.slotId })],
      offerRequests: [expect.objectContaining({ id: f.requestId })],
      offers: [expect.objectContaining({ request_id: f.requestId, title: 'Индивидуальная съёмка', price: '7654321' })],
    })
    const vendorDump = await app.inject({ method: 'GET', url: '/users/me/export', headers: auth(f.vendor.token) })
    expect(vendorDump.statusCode, vendorDump.body).toBe(200)
    expect(vendorDump.json()).toMatchObject({
      vendorOfferRequests: [expect.objectContaining({ id: f.requestId })],
      vendorOffers: [expect.objectContaining({ request_id: f.requestId, title: 'Индивидуальная съёмка' })],
    })

    const helper = await member(f.wedding, 'helper')
    const helperDump = await app.inject({ method: 'GET', url: '/users/me/export', headers: auth(helper.token) })
    expect(helperDump.statusCode, helperDump.body).toBe(200)
    expect(helperDump.json()).toMatchObject({ shortlist: [], offerRequests: [], offers: [] })

    const outsider = await newVendor()
    const outsiderDump = await app.inject({ method: 'GET', url: '/users/me/export', headers: auth(outsider.token) })
    expect(outsiderDump.statusCode, outsiderDump.body).toBe(200)
    expect(outsiderDump.json()).toMatchObject({ vendorOfferRequests: [], vendorOffers: [] })
  })

})
