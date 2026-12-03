import { randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { signAccessToken } from '../src/auth/tokens.js'

const DB = process.env.TEST_DATABASE_URL
const POLICY = '2026-09-02'
const SECRET = 'artist-profile-test-'.repeat(3)
const details = { artistGenre: 'cover_band', artistSetDuration: '2 × 30 мин', artistRider: 'Две стойки и сценические мониторы' }
const profile = { categoryId: 'show', name: 'Ансамбль приёмки', city: { name: 'Уфа' }, mediaRights: true }
type Actor = { userId: string; headers: { authorization: string } }

describe.skipIf(!DB)('artist profiles on PostgreSQL', () => {
  let app: FastifyInstance
  const users: string[] = []

  beforeAll(async () => {
    app = await buildApp({ env: 'test', databaseUrl: DB!, redisUrl: null, corsOrigins: [],
      jwtAccessSecret: SECRET, jwtRefreshSecret: 'r'.repeat(48), policyVersion: POLICY })
    await app.ready()
  })
  afterAll(async () => {
    try {
      if (users.length) await app.db?.query('delete from users where id=any($1::uuid[])', [users])
    } finally { await app?.close() }
  })

  async function actor(): Promise<Actor> {
    const userId = randomUUID(), sid = randomUUID()
    for (let attempt = 0; attempt < 20; attempt++) {
      const created = await app.db!.query('insert into users(id,phone,name) values($1,$2,$3) on conflict(phone) do nothing',
        [userId, '+79' + randomInt(100_000_000, 1_000_000_000), 'Performer profile fixture'])
      if (!created.rowCount) continue
      users.push(userId)
      await app.db!.query('insert into sessions(id,user_id,refresh_hash) values($1,$2,$3)', [sid, userId, randomUUID()])
      await app.db!.query('insert into consents(id,user_id,policy_version,adult) values($1,$2,$3,true)', [randomUUID(), userId, POLICY])
      return { userId, headers: { authorization: `Bearer ${await signAccessToken(SECRET, { sub: userId, sid })}` } }
    }
    throw new Error('Unable to allocate an artist profile fixture')
  }

  function save(owner: Actor, payload: Record<string, unknown>) {
    return app.inject({ method: 'PUT', url: '/vendor/profile', headers: owner.headers, payload })
  }
  function read(owner: Actor, url: string) {
    return app.inject({ url, headers: owner.headers })
  }
  async function publish(owner: Actor) {
    const published = await app.inject({ method: 'POST', url: '/vendor/profile/publish', headers: owner.headers, payload: {} })
    expect(published.statusCode, published.body).toBe(200)
  }

  it('keeps old drafts compatible and clears selected fields and category details atomically', async () => {
    const owner = await actor()
    const first = await save(owner, { ...profile, ...details, artistRider: `  ${details.artistRider}  ` })
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json()).toMatchObject(details)

    const oldClient = await save(owner, { ...profile, name: 'Новое сценическое имя' })
    expect(oldClient.statusCode, oldClient.body).toBe(200)
    expect(oldClient.json()).toMatchObject(details)
    const cleared = await save(owner, { ...profile, artistGenre: null, artistSetDuration: '  \t\n' })
    expect(cleared.statusCode, cleared.body).toBe(200)
    expect(cleared.json()).not.toHaveProperty('artistGenre')
    expect(cleared.json()).not.toHaveProperty('artistSetDuration')
    expect(cleared.json().artistRider).toBe(details.artistRider)

    const photo = await save(owner, { ...profile, categoryId: 'photo' })
    expect(photo.statusCode, photo.body).toBe(200)
    expect(photo.json()).not.toHaveProperty('artistRider')
    const show = await save(owner, profile)
    expect(show.statusCode, show.body).toBe(200)
    expect(show.json()).not.toHaveProperty('artistRider')
  })

  it('rejects invalid values and never persists artist metadata in a different category', async () => {
    const owner = await actor()
    for (const payload of [
      { ...profile, artistGenre: 'unsupported' },
      { ...profile, artistSetDuration: 42 },
      { ...profile, artistRider: ['линия'] },
      { ...profile, artistRider: 'a'.repeat(1201) },
      { ...profile, artistRider: 'not\0a requirement' },
      { ...profile, artistRider: String.fromCharCode(0xd800) },
      { ...profile, categoryId: 'photo', ...details },
    ]) {
      const result = await save(owner, payload)
      expect(result.statusCode, result.body).toBe(422)
    }
    expect((await read(owner, '/vendor/profile')).statusCode).toBe(404)
  })

  it('shows complete fields to the owner and consenting users of a live profile, with no technical text in lists', async () => {
    const owner = await actor(), viewer = await actor()
    const saved = await save(owner, { ...profile, ...details })
    expect(saved.statusCode, saved.body).toBe(200)
    const vendor = saved.json()
    const url = `/catalog/vendors/${vendor.id}`
    expect((await read(viewer, url)).statusCode).toBe(404)
    expect((await read(owner, '/vendor/profile')).json()).toMatchObject(details)
    await publish(owner)
    expect((await app.inject({ url })).statusCode).toBe(401)
    expect((await read(viewer, url)).json()).toMatchObject(details)

    const list = await read(viewer, '/catalog/vendors?categoryId=show&artistGenre=cover_band&city=%D0%A3%D1%84%D0%B0&radiusKm=0')
    expect(list.statusCode, list.body).toBe(200)
    const match = list.json().items.find((item: { id: string }) => item.id === vendor.id)
    expect(match).toMatchObject({ artistGenre: 'cover_band' })
    expect(match).not.toHaveProperty('artistSetDuration')
    expect(match).not.toHaveProperty('artistRider')
    await app.db!.query('update vendors set blocked_at=now() where id=$1', [vendor.id])
    expect((await read(viewer, url)).statusCode).toBe(404)
    expect((await read(owner, '/vendor/profile')).json()).toMatchObject(details)

    const exported = await read(owner, '/users/me/export')
    expect(exported.statusCode, exported.body).toBe(200)
    expect(exported.json().vendorProfile).toMatchObject({ artist_genre: 'cover_band', artist_set_duration: details.artistSetDuration, artist_rider: details.artistRider })
  })

  it('filters by genre and exact city before applying the cursor and preserves artists without a genre in the full list', async () => {
    const viewer = await actor()
    const prefix = 'Artist filter ' + randomUUID().slice(0, 8)
    const ids: string[] = []
    for (const [i, city, artistGenre] of [
      [0, 'Уфа', 'vocal'], [1, 'Уфа', 'cover_band'], [2, 'Уфа', 'cover_band'],
      [3, 'Казань', 'cover_band'], [4, 'Уфа', null],
    ] as const) {
      const owner = await actor()
      const saved = await save(owner, { ...profile, name: `${prefix} ${i}`, city: { name: city },
        priceFrom: { amount: 10000 + i, currency: 'RUB' }, artistGenre })
      expect(saved.statusCode, saved.body).toBe(200)
      ids.push(saved.json().id)
      await publish(owner)
    }
    const qs = new URLSearchParams({ categoryId: 'show', artistGenre: 'cover_band', city: 'Уфа', radiusKm: '0',
      limit: '1', sort: 'price_asc', q: prefix })
    const first = (await read(viewer, `/catalog/vendors?${qs}`)).json()
    expect(first.items.map((v: { id: string }) => v.id)).toEqual([ids[1]])
    expect(first.nextCursor).toBeTruthy()
    qs.set('cursor', first.nextCursor)
    const next = (await read(viewer, `/catalog/vendors?${qs}`)).json()
    expect(next.items.map((v: { id: string }) => v.id)).toEqual([ids[2]])
    expect(next.nextCursor).toBeNull()

    qs.set('categoryId', 'photo')
    expect((await read(viewer, `/catalog/vendors?${qs}`)).statusCode).toBe(422)
    qs.set('categoryId', 'show'); qs.set('limit', '10'); qs.delete('cursor'); qs.delete('artistGenre')
    const all = (await read(viewer, `/catalog/vendors?${qs}`)).json()
    expect(all.items.map((v: { id: string }) => v.id)).toEqual([ids[0], ids[1], ids[2], ids[4]])
  })
})
