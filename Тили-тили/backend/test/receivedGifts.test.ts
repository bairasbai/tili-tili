import { randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { signAccessToken } from '../src/auth/tokens.js'
import type { components } from '../src/contract/api.generated.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const policyVersion = '2026-09-02'
const jwtAccessSecret = 'g'.repeat(48)
type GiftWrite = components['schemas']['ReceivedWeddingGiftWrite']

const gift = (overrides: Partial<GiftWrite> = {}): GiftWrite => ({
  version: 0, operationId: randomUUID(), giverName: 'Синтетический гость', giftName: 'Настольная игра',
  cash: null, thanked: false, archived: false, ...overrides,
})

describe.skipIf(!databaseUrl)('received gifts with real PostgreSQL', () => {
  let app: FastifyInstance
  const users: string[] = []
  const weddings: string[] = []

  beforeAll(async () => {
    app = await buildApp({ env: 'test', databaseUrl: databaseUrl!, redisUrl: null, corsOrigins: [],
      jwtAccessSecret, jwtRefreshSecret: 'r'.repeat(48), policyVersion })
    await app.ready()
  })

  afterAll(async () => {
    try {
      if (weddings.length) await app.db?.query('delete from weddings where id=any($1::uuid[])', [weddings])
      if (users.length) await app.db?.query('delete from users where id=any($1::uuid[])', [users])
    } finally {
      await app?.close()
    }
  })

  async function user() {
    const id = randomUUID(), sid = randomUUID()
    for (let attempt = 0; attempt < 20; attempt++) {
      const inserted = await app.db!.query('insert into users(id,phone,name) values($1,$2,$3) on conflict(phone) do nothing',
        [id, '+79' + randomInt(100_000_000, 1_000_000_000), 'Synthetic gift account'])
      if (!inserted.rowCount) continue
      users.push(id)
      await app.db!.query('insert into sessions(id,user_id,refresh_hash) values($1,$2,$3)', [sid,id,randomUUID()])
      await app.db!.query('insert into consents(id,user_id,policy_version,adult) values($1,$2,$3,true)', [randomUUID(),id,policyVersion])
      return { id, headers: { authorization: 'Bearer ' + await signAccessToken(jwtAccessSecret, { sub: id, sid }) } }
    }
    throw new Error('Unable to allocate a synthetic gift account')
  }

  async function fixture() {
    const [owner, partner, helper, coordinator, outsider] = await Promise.all([user(), user(), user(), user(), user()])
    const { rows: [clock] } = await app.db!.query<{ date: string }>("select ((now() at time zone 'Europe/Moscow')::date-2)::text as date")
    const creation = await app.inject({ method: 'POST', url: '/weddings', headers: owner.headers,
      payload: { partnerName: 'Synthetic partner', city: { name: 'Казань', region: 'Татарстан' }, date: clock!.date } })
    expect(creation.statusCode, creation.body).toBe(201)
    const id = creation.json().id as string
    weddings.push(id)
    await app.db!.query(`insert into wedding_members(wedding_id,user_id,role)
      values($1,$2,'couple'),($1,$3,'helper'),($1,$4,'coordinator')`, [id, partner.id, helper.id, coordinator.id])
    const root = '/weddings/' + id
    const url = root + '/received-gifts'
    const read = (actor = owner) => app.inject({ url, headers: actor.headers })
    const save = (giftId: string, payload: GiftWrite, actor = owner) =>
      app.inject({ method: 'PUT', url: url + '/' + giftId, headers: actor.headers, payload })
    const accountExport = (actor = owner) => app.inject({ url: '/users/me/export', headers: actor.headers })
    return { id, root, url, owner, partner, helper, coordinator, outsider, read, save, accountExport }
  }

  it('shares exact cash and noncash entries in the couple and records versions for the author', async () => {
    const w = await fixture()
    expect((await w.read()).json()).toEqual({ items: [], cash: null, knownCashCount: 0, activeCount: 0, thankedCount: 0 })
    const noncashId = randomUUID(), cashId = randomUUID()
    const first = await w.save(noncashId, gift({ giverName: '  Синтетический гость  ' }))
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json()).toMatchObject({ id: noncashId, version: 1, giverName: 'Синтетический гость', cash: null })
    const cash = gift({ giftName: null, cash: { currency: 'RUB', amount: 1 }, thanked: true })
    const second = await w.save(cashId, cash, w.partner)
    expect(second.statusCode, second.body).toBe(200)
    expect((await w.read(w.partner)).json()).toMatchObject({ activeCount: 2, knownCashCount: 1, thankedCount: 1, cash: cash.cash })
    const ownerExport = await w.accountExport()
    expect(ownerExport.statusCode, ownerExport.body).toBe(200)
    expect(ownerExport.json().receivedGifts).toMatchObject([{ id: noncashId, version: 1, cash_amount: null }])
    expect((await w.accountExport(w.partner)).json().receivedGifts).toMatchObject([{ id: cashId, version: 1, cash_amount: '1' }])
    expect((await w.accountExport(w.helper)).json().receivedGifts).toEqual([])
    const archived = await w.save(cashId, { ...cash, version: 1, operationId: randomUUID(), archived: true })
    expect(archived.statusCode, archived.body).toBe(200)
    expect((await w.read()).json()).toMatchObject({ activeCount: 1, knownCashCount: 0, thankedCount: 0, cash: null })
    const restored = await w.save(cashId, { ...cash, version: 2, operationId: randomUUID() })
    expect(restored.statusCode, restored.body).toBe(200)
    expect((await w.read()).json()).toMatchObject({ activeCount: 2, knownCashCount: 1, thankedCount: 1, cash: cash.cash })
    expect((await w.accountExport()).json().receivedGifts).toHaveLength(3)
  })

  it('validates input, makes retries idempotent and serializes concurrent edits', async () => {
    const w = await fixture(), id = randomUUID(), body = gift()
    for (const invalid of [
      { thanked: 'true' }, { version: '0' }, { cash: { amount: '103', currency: 'RUB' } },
      { cash: { amount: 0, currency: 'RUB' } }, { cash: { amount: 1.1, currency: 'RUB' } },
      { cash: { amount: 500, currency: 'USD' } }, { giverName: '   ' }, { giftName: null },
      { giftName: 'Первая\nВторая' }, { giverName: 'Текст\u202eздесь' },
    ]) {
      const response = await w.save(id, { ...body, ...invalid } as GiftWrite)
      expect(response.statusCode, response.body).toBe(422)
    }
    const concurrent = await Promise.all([w.save(id, body), w.save(id, { ...body, giverName: ' ' + body.giverName + ' ' })])
    for (const response of concurrent) expect(response.statusCode, response.body).toBe(200)
    expect(concurrent.map(response => response.json().version)).toEqual([1, 1])
    const mismatch = await w.save(id, { ...body, thanked: true })
    expect(mismatch.json().error.code).toBe('gift_operation_reused')
    const otherGift = await w.save(randomUUID(), body)
    expect(otherGift.json().error.code).toBe('gift_operation_reused')
    const edits = await Promise.all([w.save(id, gift({ version: 1, thanked: true })), w.save(id, gift({ version: 1, giftName: 'Книга' }), w.partner)])
    expect(edits.map(response => response.statusCode).sort()).toEqual([200, 409])
    expect(edits.find(response => response.statusCode === 409)?.json().error.code).toBe('stale_received_gift')
    const retry = await w.save(id, body)
    expect(retry.statusCode, retry.body).toBe(200)
    expect(retry.json().version).toBe(2)
  })

  it('retries the same gift regardless of UUID letter case', async () => {
    const w = await fixture()
    const upperCaseId = 'A11B222C-333D-444E-855F-666A777B888C'
    const payload = gift()
    const first = await w.save(upperCaseId, payload)
    expect(first.statusCode, first.body).toBe(200)
    for (const id of [upperCaseId, upperCaseId.toLowerCase()]) {
      const retry = await w.save(id, payload)
      expect(retry.statusCode, retry.body).toBe(200)
      expect(retry.json()).toEqual(first.json())
    }
  })

  it('rejects other roles and closes reads, writes and retries if the program or role changes', async () => {
    const w = await fixture(), id = randomUUID(), body = gift()
    expect((await app.inject({ url: w.url })).statusCode).toBe(401)
    for (const [actor, code] of [[w.helper, 403], [w.coordinator, 403], [w.outsider, 404]] as const) {
      expect((await w.read(actor)).statusCode).toBe(code)
      expect((await w.save(id, body, actor)).statusCode).toBe(code)
    }
    const first = await w.save(id, body, w.partner)
    expect(first.statusCode, first.body).toBe(200)
    await app.db!.query('update weddings set date=current_date+10 where id=$1', [w.id])
    expect((await w.read()).json().error.code).toBe('received_gifts_not_open')
    expect((await w.save(id, body, w.partner)).json().error.code).toBe('received_gifts_not_open')
    await app.db!.query("update weddings set date=(now() at time zone 'Europe/Moscow')::date-2 where id=$1", [w.id])
    await app.db!.query("update wedding_members set role='helper' where wedding_id=$1 and user_id=$2", [w.id, w.partner.id])
    expect((await w.save(id, body, w.partner)).statusCode).toBe(403)
    expect((await w.accountExport(w.partner)).json().receivedGifts).toEqual([])
  })

  it('rejects a total overflow atomically and drops records when their wedding is removed', async () => {
    const w = await fixture()
    const maximum = { currency: 'RUB' as const, amount: Number.MAX_SAFE_INTEGER }
    const maximumWrite = await w.save(randomUUID(), gift({ cash: maximum }))
    expect(maximumWrite.statusCode, maximumWrite.body).toBe(200)
    const overflow = await w.save(randomUUID(), gift({ cash: { currency: 'RUB', amount: 1 } }))
    expect(overflow.statusCode, overflow.body).toBe(409)
    expect(overflow.json().error.code).toBe('money_out_of_range')
    expect((await w.read()).json()).toMatchObject({ activeCount: 1, knownCashCount: 1, cash: maximum })
    await app.db!.query('delete from weddings where id=$1', [w.id])
    const rows = await app.db!.query('select count(*)::int as count from received_wedding_gift_versions where wedding_id=$1', [w.id])
    expect(rows.rows[0].count).toBe(0)
  })
})
