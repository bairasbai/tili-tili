import { randomInt, randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { disposablePgPort } from './disposablePgPort.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const webOrigin = 'https://web.example.test'
const previewPath = (id: string) => `/catalog/vendors/${id}/link-preview`

it('leaves profile previews and their images off by default', async () => {
  const app = await buildApp({ env: 'test', databaseUrl: null, redisUrl: null })
  try {
    const path = previewPath(randomUUID())
    expect(app.appConfig.vendorLinkPreviewEnabled).toBe(false)
    for (const url of [path, `${path}/image`]) {
      expect((await app.inject({ url })).statusCode).toBe(404)
    }
  } finally {
    await app.close()
  }
})

describe.skipIf(!databaseUrl)('optional vendor previews with PostgreSQL', () => {
  let app: Awaited<ReturnType<typeof buildApp>>
  const users: string[] = []
  beforeAll(async () => {
    const target = new URL(databaseUrl!)
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(target.hostname)
    expect(target.port).toBe(disposablePgPort())
    expect(target.username).toBe('codex_test')
    app = await buildApp({ env: 'test', databaseUrl, redisUrl: null, publicWebOrigin: webOrigin, vendorLinkPreviewEnabled: true })
  })

  afterAll(async () => {
    try {
      if (users.length) await app?.db?.query('delete from users where id=any($1::uuid[])', [users])
    } finally {
      await app?.close()
    }
  })

  async function vendor(published = true, name = 'Студия & «Свет»') {
    const userId = randomUUID(), id = randomUUID()
    for (let attempt = 0; attempt < 8; attempt++) {
      const { rowCount } = await app.db!.query(
        'insert into users (id,phone,name) values ($1,$2,$3) on conflict (phone) do nothing',
        [userId, '+79' + randomInt(100_000_000, 1_000_000_000), 'Синтетический владелец'],
      )
      if (rowCount) {
        users.push(userId)
        break
      }
    }
    expect(users).toContain(userId)
    const { rows: [city] } = await app.db!.query<{ id: number }>("select id from cities where name = 'Казань' order by id limit 1")
    expect(city).toBeDefined()
    await app.db!.query('insert into vendors (id,user_id,category_id,name,about,published_at,city_id) values ($1,$2,$3,$4,$5,$6,$7)',
      [id, userId, 'photo', name, 'Остальные поля анкеты исключены', published ? new Date() : null, city!.id])
    return { userId, id }
  }

  it('serves minimal metadata from the configured origin and a real 1200 × 630 PNG', async () => {
    const { id } = await vendor()
    const path = previewPath(id)
    const html = await app.inject({ url: `${path}?privateContext=fixture-only`, headers: { host: 'other.example.test' } })
    expect(html.statusCode, html.body).toBe(200)
    expect(html.headers['content-type']).toContain('text/html')
    expect(html.headers['cache-control']).toBe('no-store')
    expect(html.body).toContain('Студия &amp; «Свет»')
    expect(html.body).toContain('Казань · Анкета')
    expect(html.body).toContain(`${webOrigin}/vendor/${id}`)
    expect(html.body).toContain(`${webOrigin}/api${path}/image`)
    for (const ignored of ['Остальные поля анкеты', 'other.example.test', 'fixture-only', 'Синтетический владелец']) {
      expect(html.body).not.toContain(ignored)
    }
    const image = await app.inject({ url: `${path}/image` })
    expect(image.statusCode).toBe(200)
    expect(image.headers['content-type']).toBe('image/png')
    expect(image.headers['cache-control']).toBe('no-store')
    expect(await sharp(image.rawPayload).metadata()).toMatchObject({ format: 'png', width: 1200, height: 630 })
    const pixel = (left: number, top: number) =>
      sharp(image.rawPayload).extract({ left, top, width: 1, height: 1 }).removeAlpha().raw().toBuffer()
    expect(await pixel(18, 18)).toEqual(Buffer.from([245, 242, 236]))
    expect(await pixel(70, 70)).toEqual(Buffer.from([250, 248, 244]))
  })

  it('renders markup and Unicode characters from an existing public name safely', async () => {
    const { id } = await vendor(true, 'Студия & <Свет> "А" \uFFFF + \uFFFE')
    const path = previewPath(id)
    const image = await app.inject({ url: `${path}/image` })
    expect(image.statusCode, image.statusCode === 200 ? undefined : image.body).toBe(200)
    expect(await sharp(image.rawPayload).metadata()).toMatchObject({ format: 'png', width: 1200, height: 630 })
    const html = await app.inject({ url: path })
    expect(html.statusCode).toBe(200)
    expect(html.body).toContain('Студия &amp; &lt;Свет&gt; &quot;А&quot; +')
    expect(html.body).not.toMatch(/[\uFFFE\uFFFF]/u)
  })

  it('fits both lines of a wide public name inside the title area', async () => {
    const { id } = await vendor(true, 'Щ'.repeat(49))
    const image = await app.inject({ url: `${previewPath(id)}/image` })
    expect(image.statusCode).toBe(200)
    const hasInk = async (left: number, top: number, width: number, height: number) => {
      const pixels = await sharp(image.rawPayload).extract({ left, top, width, height }).greyscale().raw().toBuffer()
      return pixels.some(pixel => pixel < 120)
    }
    expect(await hasInk(116, 241, 720, 55)).toBe(true)
    expect(await hasInk(116, 300, 720, 55)).toBe(true)
    expect(await hasInk(1060, 241, 24, 114)).toBe(false)
  })

  it('denies drafts and invalidates both endpoints when a published profile becomes unavailable', async () => {
    const draft = await vendor(false)
    const unavailable = async (id: string) => {
      for (const url of [previewPath(id), `${previewPath(id)}/image`]) {
        expect((await app.inject({ url })).statusCode).toBe(404)
      }
    }
    await unavailable(draft.id)
    const { id, userId } = await vendor()
    expect((await app.inject({ url: previewPath(id) })).statusCode).toBe(200)
    await app.db!.query('update vendors set published_at = null where id = $1', [id])
    await unavailable(id)
    await app.db!.query('update vendors set published_at = now(), blocked_at = now() where id = $1', [id])
    await unavailable(id)
    await app.db!.query('update vendors set blocked_at = null where id = $1', [id])
    await app.db!.query('update users set deleted_at = now() where id = $1', [userId])
    await unavailable(id)
  })
})
