/*
 * Хвосты четырёх планов (сверка планов 2026-09-18) — бэкенд.
 *
 * П1  согласие: `adult` пишется в `consents.adult` и в журнал; без поля — false.
 * П2  анкета: `mediaRights: true` ставит момент и виден владельцу; `false` и
 *     отсутствие поля прежнее подтверждение не снимают.
 * П3  `POST /notifications/read-all` — только непрочитанные, повтор — 0.
 * П4  `PATCH /weddings/{id}/album` — все кадры разом, повтор — 0, гость по токену — не пускается.
 * П5  `GET /catalog/categories?city` — `vendorsCount` считает живые опубликованные анкеты города.
 * П6  текст сторожа §18.2 не обещает эскроу (R-174).
 * П7  «после свадьбы»: отзывы на +1 при сделках, ключ шага держит один раз; итоги на +14.
 * П8  сводка кейтерингу за 14 дней: порции, блюда, диеты, трансфер; повтор — 0.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomInt, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { withMainDayFixture } from './helpers/dayFixture.js'
import { hashCode } from '../src/auth/otp.js'
import { PAYOUT_WARNING } from '../src/chats/guard.js'
import { afterWedding, cateringSummary } from '../src/jobs/index.js'

const DB = process.env.TEST_DATABASE_URL
const live = Boolean(DB)
const SECRET_A = 'a'.repeat(48)
const SECRET_R = 'b'.repeat(48)

describe('хвосты планов: тексты', () => {
  it('П6: сторож переписки не обещает эскроу, которого нет', () => {
    expect(PAYOUT_WARNING.toLowerCase()).not.toContain('эскроу')
    expect(PAYOUT_WARNING).toContain('Договор')
  })

  /* F6-c (FP-1): П5 считает точный счётчик города «Нефтекамск» — своя
     делянка, а не общий «Уфа», который двигают 77 других файлов теста и
     шум FP-2. Сторож не даёт этой делянке снова стать общей. */
  it('П5 сторож: делянку «Нефтекамск»/«Октябрьский» не трогает ни один другой файл', () => {
    const dir = path.dirname(fileURLToPath(import.meta.url))
    const offenders: string[] = []
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.test.ts') || name === 'audit46.test.ts') continue
      const text = fs.readFileSync(path.join(dir, name), 'utf8')
      if (text.includes('Нефтекамск') || text.includes('Октябрьский')) offenders.push(name)
    }
    expect(offenders, `делянку П5 трогают: ${offenders.join(', ')}`).toEqual([])
  })
})

describe.skipIf(!live)('хвосты планов: бэкенд', () => {
  let app: FastifyInstance
  let counter = 0
  let RUN = String(randomInt(100_000, 1_000_000))
  const IP = `198.18.${randomInt(0, 255)}.${randomInt(1, 254)}`

  beforeAll(async () => {
    app = await buildApp(
      {
        env: 'test',
        databaseUrl: DB ?? null,
        redisUrl: null,
        corsOrigins: [],
        jwtAccessSecret: SECRET_A,
        jwtRefreshSecret: SECRET_R,
        policyVersion: '2026-09-02',
        otpMaxPerHourTotal: 1_000_000,
        otpMaxPerIpHour: 1_000_000,
      },
      [],
    )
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
  const key = (k = randomUUID()) => ({ 'idempotency-key': k })

  async function readCode(phone: string): Promise<string> {
    const { rows } = await app.db!.query<{ code_hash: string }>(
      'select code_hash from otp_codes where phone = $1 and consumed_at is null order by created_at desc limit 1',
      [phone],
    )
    for (let i = 0; i < 10000; i++) {
      const c = String(i).padStart(4, '0')
      if (hashCode(SECRET_R, phone, c) === rows[0]!.code_hash) return c
    }
    throw new Error('код не подобрался')
  }

  async function login(phone: string) {
    await app.inject({ method: 'POST', url: '/auth/otp', payload: { phone }, remoteAddress: IP })
    const v = await app.inject({ method: 'POST', url: '/auth/otp/verify', payload: { phone, code: await readCode(phone) } })
    expect(v.statusCode, v.body.slice(0, 200)).toBe(200)
    return v.json() as { accessToken: string; user: { id: string } }
  }

  async function newUser(consent: Record<string, unknown> = { policyVersion: '2026-09-02', adult: true }) {
    const phone = nextPhone()
    const body = await login(phone)
    const c = await app.inject({ method: 'POST', url: '/users/me/consent', headers: auth(body.accessToken), payload: consent })
    expect(c.statusCode, c.body.slice(0, 200)).toBe(201)
    return { token: body.accessToken, userId: body.user.id, phone }
  }

  /* Дата — от `current_date` базы, как считает задача: UTC-полночь в JS и
     полночь сервера базы расходятся на часы, и «+14 дней» у полуночи
     попадали бы в разные сутки. */
  const dbDate = async (shiftDays: number) =>
    (await app.db!.query<{ d: string }>(`select to_char(current_date + $1::int, 'YYYY-MM-DD') as d`, [shiftDays])).rows[0]!.d

  async function newWedding(date = '2027-06-14') {
    const user = await newUser()
    const w = await app.inject({
      method: 'POST',
      url: '/weddings',
      headers: auth(user.token),
      payload: { partnerName: 'Тимур', date, city: { name: 'Уфа', region: 'Башкортостан' }, budgetTotal: { amount: 100_000_000, currency: 'RUB' } },
    })
    expect(w.statusCode, w.body.slice(0, 200)).toBe(201)
    return { ...user, weddingId: w.json().id as string }
  }
  const notes = async (w: { token: string }) =>
    (await app.inject({ method: 'GET', url: '/notifications', headers: auth(w.token) })).json() as { id: string; title: string; body: string; link: string | null; read: boolean }[]

  async function vendorOf(owner: { token: string }, categoryId: string, extra: Record<string, unknown> = {}, city = 'Уфа', region = 'Башкортостан') {
    const put = await app.inject({
      method: 'PUT',
      url: '/vendor/profile',
      headers: auth(owner.token),
      payload: { name: `Студия ${RUN}-${++counter}`, categoryId, city: { name: city, region }, priceFrom: { amount: 4_000_000, currency: 'RUB' }, ...extra },
    })
    expect(put.statusCode, put.body.slice(0, 200)).toBe(200)
    return put.json() as { id: string; mediaRights: boolean; name: string }
  }
  const publish = (owner: { token: string }) => app.inject({ method: 'POST', url: '/vendor/profile/publish', headers: auth(owner.token) })
  const myProfile = async (owner: { token: string }) =>
    (await app.inject({ method: 'GET', url: '/vendor/profile', headers: auth(owner.token) })).json() as { mediaRights: boolean }

  it('П1: «мне есть 18» пишется в согласие и в журнал; без поля — false', async () => {
    const adult = await newUser({ policyVersion: '2026-09-02', adult: true })
    const silent = await newUser({ policyVersion: '2026-09-02' })
    const { rows: a } = await app.db!.query<{ adult: boolean }>('select adult from consents where user_id = $1', [adult.userId])
    const { rows: s } = await app.db!.query<{ adult: boolean }>('select adult from consents where user_id = $1', [silent.userId])
    expect(a[0]!.adult).toBe(true)
    expect(s[0]!.adult).toBe(false)
    const { rows: log } = await app.db!.query<{ diff: { adult?: boolean } }>(
      `select diff from audit_log where actor_id = $1 and action = 'consent.given'`,
      [adult.userId],
    )
    expect(log[0]!.diff.adult).toBe(true)
  })

  it('П2: права на портфолио ставятся один раз и не снимаются сохранением', async () => {
    const owner = await newUser()
    const first = await vendorOf(owner, 'photo')
    expect(first.mediaRights).toBe(false)
    const confirmed = await vendorOf(owner, 'photo', { mediaRights: true })
    expect(confirmed.mediaRights).toBe(true)
    // Сохранение имени без поля и даже с `false` подтверждение не трогает.
    await vendorOf(owner, 'photo')
    expect((await myProfile(owner)).mediaRights).toBe(true)
    await vendorOf(owner, 'photo', { mediaRights: false })
    expect((await myProfile(owner)).mediaRights).toBe(true)
    const { rows } = await app.db!.query<{ media_rights_at: Date | null }>('select media_rights_at from vendors where id = $1', [confirmed.id])
    expect(rows[0]!.media_rights_at).not.toBeNull()
  })

  it('П3: «прочитать все» — только непрочитанные, повтор пустой', async () => {
    const w = await newWedding()
    for (const title of ['Первое', 'Второе', 'Третье']) {
      await app.db!.query(
        `insert into notifications (id, user_id, kind, title, body) values ($1, $2, 'system', $3, 'тест')`,
        [randomUUID(), w.userId, title],
      )
    }
    const one = (await notes(w))[0]!
    await app.inject({ method: 'POST', url: `/notifications/${one.id}/read`, headers: auth(w.token) })
    const all = await app.inject({ method: 'POST', url: '/notifications/read-all', headers: auth(w.token) })
    expect(all.statusCode, all.body).toBe(200)
    expect(all.json().marked).toBe(2)
    expect((await notes(w)).every((n) => n.read)).toBe(true)
    expect((await app.inject({ method: 'POST', url: '/notifications/read-all', headers: auth(w.token) })).json().marked).toBe(0)
    expect((await app.inject({ method: 'POST', url: '/notifications/read-all' })).statusCode).toBe(401)
  })

  it('П4: альбом одобряется одним запросом; повтор — 0; гость по токену не пускается', async () => {
    const w = await newWedding()
    for (let i = 0; i < 3; i++) {
      await app.db!.query('insert into album_photos (id, wedding_id, url, approved) values ($1, $2, $3, $4)', [
        randomUUID(),
        w.weddingId,
        `https://example.com/${RUN}-${i}.jpg`,
        i === 0,
      ])
    }
    const res = await app.inject({ method: 'PATCH', url: `/weddings/${w.weddingId}/album`, headers: auth(w.token), payload: { approved: true } })
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json().updated).toBe(2)
    const again = await app.inject({ method: 'PATCH', url: `/weddings/${w.weddingId}/album`, headers: auth(w.token), payload: { approved: true } })
    expect(again.json().updated).toBe(0)
    const { rows } = await app.db!.query<{ n: string }>('select count(*)::text as n from album_photos where wedding_id = $1 and approved', [w.weddingId])
    expect(Number(rows[0]!.n)).toBe(3)
    // Гость видит альбом по токену, но одобрять кадры — не его дело.
    const created = await app.inject({ method: 'POST', url: `/weddings/${w.weddingId}/guests`, headers: auth(w.token), payload: { name: 'Ольга' } })
    const link = await app.inject({ method: 'POST', url: `/weddings/${w.weddingId}/guests/${created.json().id as string}/invite-link`, headers: auth(w.token) })
    const code = (link.json().url as string).split('/').pop()!
    const token = (await app.inject({ method: 'GET', url: `/invite/${code}` })).json().guestToken as string
    const asGuest = await app.inject({ method: 'PATCH', url: `/weddings/${w.weddingId}/album?guestToken=${token}`, payload: { approved: false } })
    expect(asGuest.statusCode).toBe(401)
  })

  it('T005: пара удаляет кадр, и одобренный кадр исчезает у гостя', async () => {
    const w = await newWedding()
    const photoId = randomUUID()
    await app.db!.query('insert into album_photos (id, wedding_id, url, approved) values ($1,$2,$3,true)', [
      photoId, w.weddingId, 'https://example.com/album-photo.jpg',
    ])
    const guest = await app.inject({ method: 'POST', url: `/weddings/${w.weddingId}/guests`, headers: auth(w.token), payload: { name: 'Гость' } })
    expect(guest.statusCode, guest.body).toBe(201)
    const link = await app.inject({ method: 'POST', url: `/weddings/${w.weddingId}/guests/${guest.json().id as string}/invite-link`, headers: auth(w.token) })
    expect(link.statusCode, link.body).toBe(200)
    const code = (link.json().url as string).split('/').pop()!
    const invite = await app.inject({ method: 'GET', url: `/invite/${code}` })
    expect(invite.statusCode, invite.body).toBe(200)
    const guestAlbum = `/weddings/${w.weddingId}/album?guestToken=${invite.json().guestToken as string}`
    const photo = `/weddings/${w.weddingId}/album/${photoId}`
    const before = await app.inject({ method: 'GET', url: guestAlbum })
    expect(before.json()).toMatchObject([{ id: photoId }])

    const helper = await newUser()
    await app.db!.query("insert into wedding_members (wedding_id,user_id,role) values ($1,$2,'helper')", [w.weddingId, helper.userId])
    const denied = await app.inject({ method: 'DELETE', url: photo, headers: auth(helper.token) })
    expect(denied.statusCode, denied.body).toBe(403)

    const remove = () => app.inject({ method: 'DELETE', url: photo, headers: auth(w.token) })
    const [deleted, moderation] = await Promise.all([
      remove(),
      app.inject({ method: 'PATCH', url: photo, headers: auth(w.token), payload: { approved: true } }),
    ])
    expect(deleted.statusCode, deleted.body).toBe(204)
    expect([200, 404], moderation.body).toContain(moderation.statusCode)
    if (moderation.statusCode === 200) expect(moderation.json()).toMatchObject({ id: photoId, approved: true })
    expect((await remove()).statusCode).toBe(404)
    const after = await app.inject({ method: 'GET', url: guestAlbum })
    expect(after.statusCode, after.body).toBe(200)
    expect(after.json()).toEqual([])
  })

  it('П5: счётчик анкет по городу растёт на одну после публикации и не видит чужой город', async () => {
    /* Своя делянка (FP-1, F6-c): «Нефтекамск» + florist не встречается ни в
       одном другом файле backend/test (сторож выше) — шум FP-2 к нему не
       подбирается (он берёт анкеты старше часа, F6-G5r6-07). Чужая, настоящая
       анкета в этом городе всё же возможна (см. правку ниже) — точное `toBe`
       не ломает её: счёт идёт дельтой `before`/`before + 1`, а не абсолютом.
       «Уфа» тут больше нет: её трогают 77 мест теста, и абсолютный счётчик по
       ней был не делянкой, а общим полем. */
    const CITY = 'Нефтекамск'
    const ELSEWHERE = 'Октябрьский'
    // F6-G5r5-01: предочистку города убрали. Город доступен настоящим
    // подрядчикам — CityPicker показывает его как популярный (app/src/lib/
    // cities.ts:39) → PUT /vendor/profile (src/routes/vendor.ts:260-266);
    // delete по городу цеплял бы чужую анкету, ронял её каскадом в 9 таблиц
    // или падал 23503 при активной сделке (deals_vendor_id_fkey, NO ACTION).
    // Тест не требует пустого города: `before`/`before + 1` остаются верными
    // при любом числе чужих анкет. Свою анкету находим по уникальному имени
    // (`q=`, inCatalog ниже) и убираем в `finally` — только свою строку.
    const cats = async (city?: string) =>
      (await app.inject({ method: 'GET', url: `/catalog/categories${city ? `?city=${encodeURIComponent(city)}` : ''}`, headers: auth(owner.token) })).json() as {
        id: string
        vendorsCount: number
      }[]
    const owner = await newUser()
    const before = (await cats(CITY)).find((c) => c.id === 'florist')!.vendorsCount
    const beforeElsewhere = (await cats(ELSEWHERE)).find((c) => c.id === 'florist')!.vendorsCount
    const vendor = await vendorOf(owner, 'florist', { mediaRights: true }, CITY)
    try {
      // До публикации счётчик стоит: анкеты в каталоге ещё нет.
      expect((await cats(CITY)).find((c) => c.id === 'florist')!.vendorsCount).toBe(before)
      expect((await publish(owner)).statusCode).toBe(200)
      expect((await cats(CITY)).find((c) => c.id === 'florist')!.vendorsCount).toBe(before + 1)
      expect((await cats(ELSEWHERE)).find((c) => c.id === 'florist')!.vendorsCount).toBe(beforeElsewhere)

      // Сама анкета — в выдаче своего города и категории, и её нет в чужом.
      // Ищем по своему уникальному имени (`q=`), а не по позиции на первой
      // странице (F6-G5-01/F6-G6-01, ROADMAP «Ремонт»): страница каталога
      // сортирует анкеты без отзывов по `id` (UUIDv7, растёт со временем) —
      // новая всегда последняя среди равных по рейтингу, и лимит по
      // умолчанию её не гарантирует, сколько бы анкет делянки ни осталось.
      const inCatalog = async (city: string) => {
        const res = await app.inject({
          method: 'GET',
          url: `/catalog/vendors?city=${encodeURIComponent(city)}&categoryId=florist&q=${encodeURIComponent(vendor.name)}`,
          headers: auth(owner.token),
        })
        expect(res.statusCode, res.body.slice(0, 200)).toBe(200)
        return (res.json() as { items: { id: string }[] }).items.some((v) => v.id === vendor.id)
      }
      expect(await inCatalog(CITY), 'своя анкета — в выдаче своего города').toBe(true)
      expect(await inCatalog(ELSEWHERE), 'своя анкета не должна быть в выдаче чужого города').toBe(false)
    } finally {
      // Не оставлять свою анкету следующему прогону — убираем только свою
      // строку по её id (F6-G5r6-07): чужие анкеты, если город их успел
      // получить, не трогаем и делянку пустой не считаем.
      await app.db!.query('delete from vendors where id = $1', [vendor.id])
    }
  })

  it('П7: «после свадьбы» — отзывы на следующий день при сделках, ключ шага держит один раз; итоги на +14', async () => {
    const w = await newWedding()
    const owner = await newUser()
    const v = await vendorOf(owner, 'florist', { mediaRights: true })
    await publish(owner)
    const slots = (await app.inject({ method: 'GET', url: `/weddings/${w.weddingId}/slots`, headers: auth(w.token) })).json() as { id: string; categoryId: string }[]
    const florist = slots.find((s) => s.categoryId === 'florist')!
    const booked = await app.inject({
      method: 'POST',
      url: `/weddings/${w.weddingId}/slots/${florist.id}/book`,
      headers: { ...auth(w.token), ...key() },
      payload: { vendorId: v.id, price: { amount: 5_000_000, currency: 'RUB' } },
    })
    expect(booked.statusCode, booked.body.slice(0, 200)).toBe(200)
    // Move both the synthetic event date and its seeded times into the past.
    await withMainDayFixture(app, w.weddingId, async client => {
      await client.query("update timeline_events set starts_at=null,ends_at=null where wedding_id=$1", [w.weddingId])
      await client.query("update weddings set tz='UTC',date=(statement_timestamp() at time zone 'UTC')::date-1 where id=$1", [w.weddingId])
    })
    await afterWedding(app)
    const first = await notes(w)
    expect(first.filter((n) => n.title === 'Свадьба прошла — оцените команду')).toHaveLength(1)
    expect(first.find((n) => n.title === 'Свадьба прошла — оцените команду')!.link).toBe('/after')
    // Альбом пуст — напоминать не о чем; итоги ещё рано.
    expect(first.some((n) => n.title === 'Гости прислали кадры')).toBe(false)
    expect(first.some((n) => n.title === 'Итоги свадьбы')).toBe(false)
    await afterWedding(app)
    expect((await notes(w)).filter((n) => n.title === 'Свадьба прошла — оцените команду')).toHaveLength(1)
    await withMainDayFixture(app, w.weddingId, client => client.query(
      "update weddings set date=(statement_timestamp() at time zone 'UTC')::date-14 where id=$1", [w.weddingId]))
    await afterWedding(app)
    const later = await notes(w)
    expect(later.filter((n) => n.title === 'Итоги свадьбы')).toHaveLength(1)
    // Помощник отзывов не пишет — шаги идут только паре.
    const { rows: marks } = await app.db!.query<{ key: string }>('select key from job_marks where key like $1 order by key', [`after:${w.weddingId}:%`])
    expect(marks.map((m) => m.key)).toEqual([`after:${w.weddingId}:results`, `after:${w.weddingId}:reviews`])
  })

  it('FR-066: the final local event and its later blocks gate the same screen and worker', async () => {
    const w = await newWedding(), coordinator = await newUser(), outsider = await newUser()
    const db = app.db!, event = randomUUID(), block = randomUUID()
    const url = `/weddings/${w.weddingId}/completion`
    const load = (token = w.token) => app.inject({ url, headers: auth(token) })
    const marks = async () => (await db.query<{ key: string }>('select key from job_marks where key like $1 order by key', [`after:${w.weddingId}:%`])).rows
    await db.query("insert into wedding_members(wedding_id,user_id,role) values($1,$2,'coordinator')", [w.weddingId, coordinator.userId])
    const slots = (await app.inject({ url: `/weddings/${w.weddingId}/slots`, headers: auth(w.token) })).json() as { id: string; categoryId: string }[]
    const booking = await app.inject({ method: 'POST', url: `/weddings/${w.weddingId}/slots/${slots[0]!.id}/external`,
      headers: { ...auth(w.token), ...key() },
      payload: { vendorName: 'Synthetic final-event vendor', price: { amount: 500000, currency: 'RUB' } } })
    expect(booking.statusCode, booking.body).toBe(200)
    await withMainDayFixture(app, w.weddingId, async client => {
      await client.query('update timeline_events set starts_at=null,ends_at=null where wedding_id=$1', [w.weddingId])
      await client.query("update weddings set tz='UTC',date=(statement_timestamp() at time zone 'UTC')::date-5 where id=$1", [w.weddingId])
    })
    const { rows: [last] } = await db.query<{ date: string; midnight: Date }>(`
      insert into wedding_events(id,wedding_id,name,kind,date,time_zone)
      values($1,$2,'Synthetic final programme','second_day',(statement_timestamp() at time zone 'Pacific/Kiritimati')::date,'Pacific/Kiritimati')
      returning date::text,(date+1)::timestamp at time zone time_zone as midnight`, [event, w.weddingId])
    const waiting = await load()
    expect(waiting.statusCode, waiting.body).toBe(200)
    expect(waiting.headers['cache-control']).toBe('no-store')
    expect(waiting.json()).toEqual({ title: expect.any(String), state: 'waiting', lastEventDate: last!.date,
      timeZone: 'Pacific/Kiritimati', completionAt: last!.midnight.toISOString(), canManage: false })
    expect((await load(outsider.token)).statusCode).toBe(404)
    await afterWedding(app)
    expect(await marks()).toEqual([])

    await db.query("update wedding_events set date=null where id=$1", [event])
    expect((await load()).json()).toMatchObject({ state: 'schedule_incomplete', completionAt: null, canManage: false })
    await afterWedding(app)
    expect(await marks()).toEqual([])

    await db.query("update wedding_events set date=(statement_timestamp() at time zone time_zone)::date-1 where id=$1", [event])
    const { rows: [late] } = await db.query<{ ends_at: Date }>(`
      insert into timeline_events(id,wedding_id,program_event_id,name,starts_at,ends_at)
      values($1,$2,$3,'Synthetic late block',statement_timestamp()+interval '1 minute',statement_timestamp()+interval '1 hour')
      returning ends_at`, [block, w.weddingId, event])
    expect((await load()).json()).toMatchObject({ state: 'waiting', completionAt: late!.ends_at.toISOString(), canManage: false })
    await afterWedding(app)
    expect(await marks()).toEqual([])

    await db.query('update timeline_events set ends_at=null where id=$1', [block])
    expect((await load()).json()).toMatchObject({ state: 'schedule_incomplete', completionAt: null })
    await db.query(`update timeline_events t set starts_at=(e.date+time '10:00') at time zone e.time_zone,
      ends_at=(e.date+time '11:00') at time zone e.time_zone from wedding_events e where t.id=$1 and e.id=t.program_event_id`, [block])
    expect((await load()).json()).toMatchObject({ state: 'ready', canManage: true })
    expect((await load(coordinator.token)).json()).toMatchObject({ state: 'ready', canManage: false })

    const readyToMove = Promise.withResolvers<void>(), selectedBeforeMove = Promise.withResolvers<void>()
    const move = db.tx(async client => {
      await client.query('select id from weddings where id=$1 for update', [w.weddingId])
      readyToMove.resolve()
      await selectedBeforeMove.promise
      await client.query("update wedding_events set date=(statement_timestamp() at time zone time_zone)::date where id=$1", [event])
    })
    const timeout = setTimeout(() => selectedBeforeMove.reject(new Error('Worker did not select the fixture')), 5000)
    app.db = { ...db, tx: action => db.tx(client => action({
      query: (sql, values) => {
        if (sql === 'select id from weddings where id=$1 for update' && values?.[0] === w.weddingId) selectedBeforeMove.resolve()
        return client.query(sql, values)
      },
    })) }
    try {
      await Promise.race([readyToMove.promise, move])
      await Promise.all([move, afterWedding(app)])
    } finally { clearTimeout(timeout); app.db = db }
    expect((await load()).json()).toMatchObject({ state: 'waiting', canManage: false })
    expect(await marks()).toEqual([])

    await db.query("update wedding_events set date=(statement_timestamp() at time zone time_zone)::date-1 where id=$1", [event])
    await Promise.all([afterWedding(app), afterWedding(app)])
    expect(await marks()).toEqual([{ key: `after:${w.weddingId}:reviews` }])
    expect((await notes(w)).filter(note => note.title === 'Свадьба прошла — оцените команду')).toHaveLength(1)
    const coordinatorNotes = (await app.inject({ url: '/notifications', headers: auth(coordinator.token) })).json() as { title: string }[]
    expect(coordinatorNotes.some(note => note.title === 'Свадьба прошла — оцените команду')).toBe(false)
  })

  it('П8: сводки за 14 и 7 дней отражают состав подтвердивших гостей и не дублируются', async () => {
    const w = await newWedding(await dbDate(14))
    const coordinator = await newUser(), helper = await newUser()
    const db = app.db!
    await db.query("insert into wedding_members(wedding_id,user_id,role) values ($1,$2,'coordinator'),($1,$3,'helper')",
      [w.weddingId, coordinator.userId, helper.userId])
    const g1 = (await app.inject({ method: 'POST', url: `/weddings/${w.weddingId}/guests`, headers: auth(w.token), payload: { name: 'Ольга', plusOne: true } })).json() as { id: string }
    const g2 = (await app.inject({ method: 'POST', url: `/weddings/${w.weddingId}/guests`, headers: auth(w.token), payload: { name: 'Марк' } })).json() as { id: string }
    await db.query("update guests set rsvp='yes', rsvp_at=now(), diet_note='Личная заметка', transfer='need' where id=$1", [g1.id])
    await db.query("update guests set rsvp='yes', rsvp_at=now() where id=$1", [g2.id])
    const poll = await app.inject({
      method: 'PUT',
      url: `/weddings/${w.weddingId}/menu-poll`,
      headers: auth(w.token),
      payload: { options: [{ name: 'Рыба' }, { name: 'Мясо' }] },
    })
    expect(poll.statusCode, poll.body.slice(0, 200)).toBe(200)
    const { rows: options } = await db.query<{ id: string }>('select id from menu_options where wedding_id=$1 order by sort', [w.weddingId])
    await db.query('insert into menu_votes (guest_id,option_id) values ($1,$2),($3,$4)', [g1.id, options[0]!.id, g2.id, options[1]!.id])
    const summaries = async (member: { token: string }) => (await notes(member)).filter(n => n.title.startsWith('Сводка для кейтеринга'))
    await Promise.all([cateringSummary(app), cateringSummary(app)])
    expect(await summaries(w)).toEqual([expect.objectContaining({
      link: `/wedding/catering?wedding=${w.weddingId}`, title: 'Сводка для кейтеринга',
      body: expect.stringContaining('Порций: 2 · по опросу: Рыба — 1, Мясо — 1 · особое питание: 1 · трансфер нужен: 1'),
    })])
    expect(await summaries(coordinator)).toHaveLength(1)
    expect(await summaries(helper)).toHaveLength(0)

    await withMainDayFixture(app, w.weddingId, async client => {
      await client.query('update weddings set date=current_date+7 where id=$1', [w.weddingId])
    })
    await db.query("update guests set rsvp='no' where id=$1", [g2.id])
    await Promise.all([cateringSummary(app), cateringSummary(app)])
    const latest = (await summaries(w)).find(n => n.title === 'Сводка для кейтеринга — свежая версия')
    expect(latest?.body).toContain('Порций: 1 · по опросу: Рыба — 1 · особое питание: 1 · трансфер нужен: 1')
    expect(latest?.body).not.toContain('Личная заметка')
    expect(await summaries(w)).toHaveLength(2)
    expect(await summaries(coordinator)).toHaveLength(2)
    expect(await summaries(helper)).toHaveLength(0)
  })

  it('П8: сбой записи одной сводки откатывает всю отправку и сохраняет возможность повтора', async () => {
    const w = await newWedding(await dbDate(14))
    const neighbor = await newWedding(await dbDate(14))
    const coordinator = await newUser()
    const db = app.db!
    await db.query("insert into wedding_members(wedding_id,user_id,role) values ($1,$2,'coordinator')", [w.weddingId, coordinator.userId])
    const audience = [w.userId, coordinator.userId]
    const title = 'Сводка для кейтеринга'
    let attempts = 0
    app.db = { ...db, tx: action => db.tx(client => action({
      query: (sql, values) => {
        if (sql.includes('insert into notifications') && values?.[3] === title && audience.includes(String(values[1]))) {
          if (++attempts === 2) throw new Error('Synthetic catering summary write failure')
        }
        return client.query(sql, values)
      },
    })) }
    const markers = async (weddingId: string) =>
      (await db.query('select key from job_marks where key like $1', [`catering:${weddingId}:%`])).rows
    try {
      await expect(cateringSummary(app)).rejects.toThrow('сводка кейтеринга')
    } finally {
      app.db = db
    }
    expect(attempts).toBe(2)
    expect(await markers(w.weddingId)).toEqual([])
    expect((await notes(w)).some(n => n.title === title)).toBe(false)
    expect((await notes(coordinator)).some(n => n.title === title)).toBe(false)
    expect(await markers(neighbor.weddingId)).toHaveLength(1)
    expect((await notes(neighbor)).filter(n => n.title === title)).toHaveLength(1)
    await Promise.all([cateringSummary(app), cateringSummary(app)])
    expect(await markers(w.weddingId)).toHaveLength(1)
    expect((await notes(w)).filter(n => n.title === title)).toHaveLength(1)
    expect((await notes(coordinator)).filter(n => n.title === title)).toHaveLength(1)
    expect((await notes(neighbor)).filter(n => n.title === title)).toHaveLength(1)
  })

  it('П8: плановая задача пропускает свадьбу, отменённую между выбором и записью сводки', async () => {
    const w = await newWedding(await dbDate(14))
    const db = app.db!
    const locked = Promise.withResolvers<void>(), checked = Promise.withResolvers<void>()
    const cancel = db.tx(async client => {
      await client.query('select id from weddings where id=$1 for update', [w.weddingId])
      locked.resolve()
      await checked.promise
      await client.query('update weddings set cancelled_at=now() where id=$1', [w.weddingId])
    })
    const timeout = setTimeout(() => checked.reject(new Error('Catering worker did not recheck the wedding')), 5000)
    app.db = { ...db, tx: action => db.tx(client => action({
      query: (sql, values) => {
        if (sql.includes("to_char(date,'YYYY-MM-DD')") && values?.[0] === w.weddingId) checked.resolve()
        return client.query(sql, values)
      },
    })) }
    try {
      await Promise.race([locked.promise, cancel])
      await Promise.all([cateringSummary(app), cancel])
    } finally {
      clearTimeout(timeout)
      app.db = db
    }
    const { rows } = await db.query('select key from job_marks where key like $1', [`catering:${w.weddingId}:%`])
    expect(rows).toEqual([])
    expect((await notes(w)).some(n => n.title.startsWith('Сводка для кейтеринга'))).toBe(false)
  })
})
