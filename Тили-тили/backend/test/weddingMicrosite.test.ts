import { createHash, randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { signAccessToken } from '../src/auth/tokens.js'
import { maskUrl } from '../src/redact.js'
import { weddingMicrositeHtml } from '../src/wedding/micrositeHtml.js'

const DB = process.env.TEST_DATABASE_URL
const POLICY = '2026-09-02'
const SECRET = 'm'.repeat(48)
const ORIGIN = 'https://wedding-preview.example'
const fields = { title: 'Весенний день', city: 'Казань', date: null, story: 'Будем рады встрече <b>на празднике</b>', confirmPublic: true }

it('renders the new heading with only the date and city selected for publication', () => {
  const url = ORIGIN + '/w/' + 'a'.repeat(43)
  const withDetails = weddingMicrositeHtml(ORIGIN, { url, fields: { ...fields, date: '2027-06-20' } })
  const [head, content] = withDetails.split('</head>')
  expect(head).not.toMatch(/Весенний день|Казань|2027-06-20/)
  expect(content).toContain('<main class="publication">')
  expect(content).toContain('<time datetime="2027-06-20">20.06.2027</time>')
  expect(content).toContain('<span>Казань</span>')

  const minimal = weddingMicrositeHtml(ORIGIN, { url, fields: { ...fields, city: null, story: null } })
  expect(minimal).not.toContain('<p class="details">')
  expect(minimal).not.toContain('<p class="story">')
  expect(weddingMicrositeHtml(ORIGIN)).not.toContain('<main class="publication">')
})

it('renders invitation guidance without a guest action or private address, only for a published page', () => {
  const url = ORIGIN + '/w/' + 'a'.repeat(43)
  const story = 'Наша история. '.repeat(80).trim()
  const html = weddingMicrositeHtml(ORIGIN, { url, fields: { ...fields, story } })
  expect(html).toContain(`<p class="story">${story}</p>`)
  expect(html).toContain('Если личного приглашения пока нет, попросите пару прислать его вам.')
  expect(html).not.toMatch(/<(time|a|form|button)\b|\/invite\b|\/i\//)
  const unavailable = weddingMicrositeHtml(ORIGIN)
  expect(unavailable).toContain('Страница недоступна')
  expect(unavailable).not.toMatch(/Весенний день|Казань|Наша история|Если личного приглашения/)
})

it.each(['', '/api', '/v1', 'https://preview.example/api'])('removes microsite credentials and query in %s logs', prefix => {
  const raw = `${prefix}/w/${'a'.repeat(43)}?city=Synthetic&other=example`
  expect(maskUrl(raw)).toBe(`${prefix}/w/***`)
  expect(maskUrl(`${prefix}/vendor/example?city=Synthetic`)).toBe(`${prefix}/vendor/example?city=Synthetic`)
})

describe.skipIf(!DB)('public wedding microsite on PostgreSQL', () => {
  let app: FastifyInstance
  const users: string[] = []
  const weddings: string[] = []

  beforeAll(async () => {
    app = await buildApp({ env: 'test', databaseUrl: DB!, redisUrl: null, corsOrigins: [], publicWebOrigin: ORIGIN,
      jwtAccessSecret: SECRET, jwtRefreshSecret: 'r'.repeat(48), policyVersion: POLICY })
    await app.ready()
  })

  afterAll(async () => {
    try {
      if (weddings.length) await app.db?.query('delete from weddings where id=any($1::uuid[])', [weddings])
      if (users.length) await app.db?.query('delete from users where id=any($1::uuid[])', [users])
    } finally { await app?.close() }
  })

  async function user() {
    const id = randomUUID(), sid = randomUUID()
    for (let attempt = 0; attempt < 20; attempt++) {
      const result = await app.db!.query('insert into users(id,phone,name) values($1,$2,$3) on conflict(phone) do nothing',
        [id, '+79' + randomInt(100_000_000, 1_000_000_000), 'Microsite fixture'])
      if (result.rowCount) {
        users.push(id)
        await app.db!.query('insert into sessions(id,user_id,refresh_hash) values($1,$2,$3)', [sid,id,randomUUID()])
        await app.db!.query('insert into consents(id,user_id,policy_version,adult) values($1,$2,$3,true)', [randomUUID(),id,POLICY])
        return { id, headers: { authorization: `Bearer ${await signAccessToken(SECRET, { sub: id, sid })}` } }
      }
    }
    throw new Error('Unable to allocate a synthetic microsite account')
  }

  async function wedding() {
    const [owner, partner, helper, coordinator, outsider] = await Promise.all([user(), user(), user(), user(), user()])
    const id = randomUUID()
    await app.db!.query('insert into weddings(id,owner_id,title,invite_text,invite_code) values($1,$2,$3,$4,$5)',
      [id, owner.id, 'PRIVATE WEDDING TITLE', 'PRIVATE GUEST TEXT', randomUUID()])
    weddings.push(id)
    await app.db!.query(`insert into wedding_members(wedding_id,user_id,role)
      values($1,$2,'couple'),($1,$3,'couple'),($1,$4,'helper'),($1,$5,'coordinator')`,
    [id, owner.id, partner.id, helper.id, coordinator.id])
    const path = `/weddings/${id}/microsite`
    return { id, path, owner, partner, helper, coordinator, outsider }
  }

  const pathOf = (body: string) => new URL(JSON.parse(body).publication.url).pathname

  it('publishes only confirmed fields and neutral metadata with a configured URL', async () => {
    const w = await wedding()
    const initial = await app.inject({ url: w.path, headers: w.owner.headers })
    expect(initial.json()).toEqual({ revision: 'none', publication: null })
    expect(initial.headers.etag).toBe('"none"')
    expect((await app.inject({ method:'PUT', url:w.path, headers:w.owner.headers, payload:fields })).statusCode).toBe(428)
    for (const confirmPublic of [false, 1, 'true']) {
      const invalid = await app.inject({ method:'PUT', url:w.path,
        headers:{ ...w.owner.headers, 'if-match':'"none"' }, payload:{ ...fields, confirmPublic } })
      expect(invalid.statusCode).toBe(422)
    }
    const publish = await app.inject({ method:'PUT', url:w.path,
      headers:{ ...w.owner.headers, 'if-match':'"none"', host:'other.invalid' }, payload:{ ...fields, title:'  Весенний день  ' } })
    expect(publish.statusCode, publish.body).toBe(200)
    const url = publish.json().publication.url as string
    expect(url).toMatch(/^https:\/\/wedding-preview\.example\/w\/[A-Za-z0-9_-]{43}$/)
    const result = await app.inject({ url: pathOf(publish.body), headers: { host:'other.invalid' } })
    expect(result.statusCode).toBe(200)
    expect(result.headers).toMatchObject({ 'cache-control':'no-store', 'referrer-policy':'no-referrer', 'x-robots-tag':'noindex, nofollow' })
    const stylesheet = /<style>([\s\S]+?)<\/style>/.exec(result.body)![1]!
    const styleHash = createHash('sha256').update(stylesheet).digest('base64')
    expect(result.headers['content-security-policy']).toContain(`style-src 'sha256-${styleHash}'`)
    expect(result.headers['content-security-policy']).not.toContain('unsafe-inline')
    const [head, body] = result.body.split('</head>')
    expect(head).toContain(`content="${url}"`)
    expect(head).not.toMatch(/Весенний день|Казань|Будем рады|other\.invalid/)
    expect(body).toContain('<h1>Весенний день</h1>')
    expect(body).toContain('Будем рады встрече &lt;b&gt;на празднике&lt;/b&gt;')
    expect(result.body).not.toMatch(/PRIVATE WEDDING TITLE|PRIVATE GUEST TEXT|<b>на празднике<\/b>/)
    const headRequest = await app.inject({ method:'HEAD', url:pathOf(publish.body) })
    expect(headRequest.statusCode).toBe(200)
    expect(headRequest.body).toBe('')
    expect(headRequest.headers['cache-control']).toBe('no-store')
  })

  it('rejects non-couple accounts and accepts one of two writes at the same revision', async () => {
    const w = await wedding()
    for (const [actor, code] of [[w.helper, 403], [w.coordinator, 403], [w.outsider, 404]] as const) {
      const read = await app.inject({ url:w.path, headers:actor.headers })
      const write = await app.inject({ method:'PUT', url:w.path, headers:{ ...actor.headers,'if-match':'"none"' }, payload:fields })
      expect([read.statusCode,write.statusCode]).toEqual([code, code])
    }
    const results = await Promise.all([w.owner, w.partner].map(actor => app.inject({ method:'PUT', url:w.path,
      headers:{ ...actor.headers,'if-match':'"none"' }, payload:fields })))
    expect(results.map(result => result.statusCode).sort()).toEqual([200,409])
    expect((await app.db!.query('select 1 from wedding_microsites where wedding_id=$1', [w.id])).rowCount).toBe(1)
  })

  it('preserves the active address on edit and never restores a revoked address', async () => {
    const w = await wedding()
    const write = (etag: string, title = fields.title) => app.inject({ method:'PUT',url:w.path,
      headers:{ ...w.owner.headers,'if-match':etag },payload:{ ...fields,title } })
    const first = await write('"none"')
    const second = await write(String(first.headers.etag), 'Новое название')
    expect(pathOf(second.body)).toBe(pathOf(first.body))
    expect((await app.inject({url:pathOf(first.body)})).body).toContain('Новое название')
    const deleted = await app.inject({ method:'DELETE',url:w.path,headers:{ ...w.partner.headers,'if-match':String(second.headers.etag) } })
    expect(deleted.json().publication).toBeNull()
    expect(deleted.headers.etag).not.toBe(second.headers.etag)
    const revoked = await app.inject({ url:pathOf(first.body) })
    expect(revoked.statusCode).toBe(404)
    expect(revoked.headers['cache-control']).toBe('no-store')
    expect(revoked.body).not.toMatch(/Новое название|Казань|Будем рады/)
    const newSite = await write(String(deleted.headers.etag))
    expect(pathOf(newSite.body)).not.toBe(pathOf(first.body))
    expect((await app.inject({ url:pathOf(first.body) })).statusCode).toBe(404)
  })

  it('can edit text on a published page whose wedding date is in an earlier year', async () => {
    const w = await wedding()
    const payload = { ...fields, date:'2019-06-15' }
    const first = await app.inject({ method:'PUT',url:w.path,headers:{ ...w.owner.headers,'if-match':'"none"' },payload })
    expect(first.statusCode, first.body).toBe(200)
    const changed = await app.inject({ method:'PUT',url:w.path,headers:{ ...w.owner.headers,'if-match':String(first.headers.etag) },
      payload:{ ...payload, story:'Новый текст' } })
    expect(changed.statusCode, changed.body).toBe(200)
    expect(changed.json().publication).toMatchObject({ date:'2019-06-15', story:'Новый текст' })
  })

  it.each(['author', 'role', 'cancel', 'archive'] as const)('invalidates the old address after %s', async change => {
    const w = await wedding()
    const published = await app.inject({ method:'PUT',url:w.path,headers:{ ...w.owner.headers,'if-match':'"none"' },payload:fields })
    expect(published.statusCode,published.body).toBe(200)
    const path = pathOf(published.body)
    if (change === 'author') {
      await app.db!.query('update users set deleted_at=now() where id=$1', [w.owner.id])
      await app.db!.query('update users set deleted_at=null where id=$1', [w.owner.id])
    } else if (change === 'role') {
      await app.db!.query("update wedding_members set role='helper' where wedding_id=$1 and user_id=$2", [w.id,w.owner.id])
      await app.db!.query("update wedding_members set role='couple' where wedding_id=$1 and user_id=$2", [w.id,w.owner.id])
    } else if (change === 'cancel') {
      await app.db!.query('update weddings set cancel_requested_at=now(), cancel_requested_by=$2 where id=$1', [w.id,w.owner.id])
      expect((await app.inject({url:path})).statusCode).toBe(200)
      await app.db!.query('update weddings set cancelled_at=now() where id=$1', [w.id])
    } else await app.db!.query('update weddings set archived_at=now() where id=$1', [w.id])
    expect((await app.inject({url:path})).statusCode).toBe(404)
    expect((await app.db!.query('select page_token,title,city,story,published_by from wedding_microsites where wedding_id=$1', [w.id])).rows[0])
      .toEqual({page_token:null,title:null,city:null,story:null,published_by:null})
  })
})
