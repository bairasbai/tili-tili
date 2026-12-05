import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { signAccessToken } from '../src/auth/tokens.js'
import type { components } from '../src/contract/api.generated.js'
import { venueHallTables } from '../src/vendor/hall-plans.js'
import { disposablePgPort } from './disposablePgPort.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const policy = '2026-09-02'
const secret = 'h'.repeat(48)
const workspaceUrl = '/vendor/profile/hall-plans'
const publicUrl = (vendorId: string) => `/catalog/vendors/${vendorId}/hall-plans`
type Write = components['schemas']['VenueHallPlanWrite']
type Plan = components['schemas']['VenueHallPlan']

it('retains the archive capacities and fits all five presets on the wedding floor grid', () => {
  expect(Object.keys(venueHallTables).sort()).toEqual(['l_shape', 'lines', 'round', 'tent', 'u_shape'])
  expect(Object.values(venueHallTables).map(tables => tables.reduce((total, table) => total + table.seats, 0)))
    .toEqual([36, 54, 54, 54, 54])
  expect(venueHallTables.u_shape.map(table => table.rotation)).toEqual([0, 90, 90])
  expect(venueHallTables.l_shape.map(table => table.rotation)).toEqual([0, 90, 0])
  for (const tables of Object.values(venueHallTables)) {
    expect(tables.filter(table => table.head)).toHaveLength(1)
    const height = 120 + Math.max(2, Math.ceil(tables.length / 3)) * 120
    for (const { x, y } of tables) {
      expect(x % 20).toBe(0)
      expect(y % 20).toBe(0)
      expect(x).toBeGreaterThanOrEqual(80)
      expect(x).toBeLessThanOrEqual(640)
      expect(y).toBeGreaterThanOrEqual(100)
      expect(y).toBeLessThanOrEqual(height - 60)
    }
  }
})

describe.skipIf(!databaseUrl)('venue hall plans through the API on PostgreSQL', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  const users: string[] = []

  beforeAll(async () => {
    const target = new URL(databaseUrl!)
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(target.hostname)
    expect(target.port).toBe(disposablePgPort())
    expect(target.username).toBe('codex_test')
    app = await buildApp({ env: 'test', databaseUrl, redisUrl: null, policyVersion: policy, jwtAccessSecret: secret, jwtRefreshSecret: 'r'.repeat(48) })
  })

  afterAll(async () => {
    try {
      if (users.length) await app?.db?.query('delete from users where id=any($1::uuid[])', [users])
    } finally {
      await app?.close()
    }
  })

  async function actor(category?: 'venue' | 'photo', published = true, consent = true) {
    const userId = randomUUID(), session = randomUUID(), vendorId = randomUUID()
    for (let attempt = 0; attempt < 8; attempt++) {
      const result = await app.db!.query('insert into users(id,phone,name) values ($1,$2,$3) on conflict (phone) do nothing',
        [userId, '+79' + randomInt(100_000_000, 1_000_000_000), 'Venue hall fixture'])
      if (result.rowCount) { users.push(userId); break }
    }
    expect(users).toContain(userId)
    await app.db!.query('insert into sessions(id,user_id,refresh_hash) values ($1,$2,$3)', [session, userId, randomUUID()])
    if (consent) await app.db!.query('insert into consents(id,user_id,policy_version,adult) values($1,$2,$3,true)', [randomUUID(), userId, policy])
    if (category) {
      await app.db!.query(`insert into vendors(id,user_id,category_id,name,city_id,published_at)
        values($1,$2,$3,'Synthetic venue',(select id from cities order by id limit 1),case when $4 then now() else null end)`,
      [vendorId, userId, category, published])
    }
    return { vendorId, headers: { authorization: 'Bearer ' + await signAccessToken(secret, { sub: userId, sid: session }) } }
  }

  function write(owner: Awaited<ReturnType<typeof actor>>, id: string, payload: Write) {
    return app.inject({ method: 'PUT', url: `${workspaceUrl}/${id}`, headers: owner.headers, payload })
  }

  const draft: Write = { name: 'Первый зал', preset: 'round', version: 0, published: false }

  it('persists independent halls, publishes only the chosen plan and withdraws access', async () => {
    const owner = await actor('venue'), visitor = await actor(), id = randomUUID(), another = randomUUID()
    const noConsent = await actor(undefined, true, false)
    const publicList = () => app.inject({ url: publicUrl(owner.vendorId), headers: visitor.headers })
    const saved = await write(owner, id, draft)
    expect(saved.statusCode, saved.body).toBe(200)
    expect(saved.json<Plan>()).toMatchObject({ id, version: 1, published: false })
    expect((await publicList()).json()).toEqual([])
    expect((await write(owner, another, { ...draft, name: 'Другой зал', preset: 'tent' })).statusCode).toBe(200)
    const published = await write(owner, id, { ...draft, published: true, version: 1 })
    expect(published.statusCode, published.body).toBe(200)
    const ownerRead = await app.inject({ url: workspaceUrl, headers: owner.headers })
    expect(ownerRead.statusCode, ownerRead.body).toBe(200)
    expect(ownerRead.json().presets).toHaveLength(5)
    expect(ownerRead.json().plans).toHaveLength(2)
    expect((await publicList()).json()).toEqual([{ id, name: draft.name, preset: 'round', tables: venueHallTables.round }])
    expect((await app.inject({ url: publicUrl(owner.vendorId), headers: noConsent.headers })).statusCode).toBe(403)
    const second = await write(owner, another, { ...draft, name: 'Другой зал', preset: 'tent', published: true, version: 1 })
    expect(second.statusCode, second.body).toBe(200)
    const both = (await publicList()).json<Array<{ id: string }>>()
    expect(both.map(plan => plan.id).sort()).toEqual([id, another].sort())
    const exported = await app.inject({ url: '/users/me/export', headers: owner.headers })
    expect(exported.statusCode, exported.body).toBe(200)
    expect(exported.json().venueHallPlans).toHaveLength(2)
    await app.db!.query('update vendors set blocked_at=now() where id=$1', [owner.vendorId])
    expect((await publicList()).statusCode).toBe(404)
    await app.db!.query('update vendors set blocked_at=null,published_at=null where id=$1', [owner.vendorId])
    expect((await publicList()).statusCode).toBe(404)
    const hidden = await write(owner, id, { ...draft, version: 2 })
    expect(hidden.statusCode, hidden.body).toBe(200)
    await app.db!.query('update vendors set published_at=now() where id=$1', [owner.vendorId])
    expect((await publicList()).json()).toMatchObject([{ id: another }])
  })

  it('gates writes by role, profile visibility and revision and serializes concurrent edits', async () => {
    const owner = await actor('venue', false), other = await actor('venue'), photographer = await actor('photo')
    const id = randomUUID()
    expect((await write(photographer, id, draft)).statusCode).toBe(404)
    const premature = await write(owner, id, { ...draft, published: true })
    expect(premature.statusCode).toBe(409)
    expect(premature.json().error.code).toBe('hall_profile_unpublished')
    expect((await write(owner, id, { ...draft, name: '   ' })).statusCode).toBe(422)
    expect((await write(owner, id, draft)).statusCode).toBe(200)
    expect((await write(other, id, { ...draft, version: 1 })).statusCode).toBe(409)
    const writes = await Promise.all([
      write(owner, id, { ...draft, version: 1, name: 'Левый зал' }),
      write(owner, id, { ...draft, version: 1, name: 'Правый зал' }),
    ])
    expect(writes.map(result => result.statusCode).sort()).toEqual([200, 409])
    expect(writes.find(result => result.statusCode === 409)?.json().error.code).toBe('stale_hall_plan')
    const current = await app.inject({ url: workspaceUrl, headers: owner.headers })
    expect(current.json().plans).toMatchObject([{ id, version: 2, published: false }])
  })
})
