import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomInt } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { hashCode } from '../src/auth/otp.js'
import { uuidv7 } from '../src/ids.js'
import { afterWedding, announceDealEvents, announceOpenedDayChats, cateringSummary, remindExpiringHolds, rsvpDigest, weeklyDigest } from '../src/jobs/index.js'
import { completeMainProgramFixture, withMainDayFixture } from './helpers/dayFixture.js'

/**
 * Регрессии аудита 2026-09-07, блок 4 (попутная находка на бэкенде).
 *
 * Сбой воспроизводится триггером в базе, а не подменой функции: задача
 * продолжает обработку остальных строк. При повторе сбойная операция
 * доставляет все свои уведомления благодаря откату ключа и вставок.
 */
const DB = process.env.TEST_DATABASE_URL
const live = Boolean(DB)
const SECRET_A = 'a'.repeat(48)
const SECRET_R = 'b'.repeat(48)

describe.skipIf(!live)('блок 4: сбой одной строки не глушит фоновую задачу', () => {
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
  const nextPhone = () => `+79${RUN}${String(counter++).padStart(3, '0')}`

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
    const v = await app.inject({ method: 'POST', url: '/auth/otp/verify', payload: { phone, code: await readCode(phone) } })
    const body = v.json() as { accessToken: string; user: { id: string } }
    await app.inject({ method: 'POST', url: '/users/me/consent', headers: auth(body.accessToken), payload: { policyVersion: '2026-09-02' } })
    return { token: body.accessToken, userId: body.user.id, phone }
  }
  async function newWedding(token: string) {
    const created = await app.inject({
      method: 'POST',
      url: '/weddings',
      headers: auth(token),
      payload: { partnerName: 'Тимур', date: '2027-11-06', city: { name: 'Казань', region: 'Татарстан' }, budgetTotal: { amount: 100_000_000, currency: 'RUB' } },
    })
    expect(created.statusCode).toBe(201)
    return created.json().id as string
  }
  async function firstSlot(token: string, weddingId: string) {
    const slots = (await app.inject({ method: 'GET', url: `/weddings/${weddingId}/slots`, headers: auth(token) })).json() as { id: string }[]
    return slots[0]!.id
  }
  async function countTitled(userId: string, title: string): Promise<number> {
    const { rows } = await app.db!.query<{ n: number }>(
      'select count(*)::int as n from notifications where user_id = $1 and title = $2',
      [userId, title],
    )
    return rows[0]!.n
  }

  /** Настоящая ошибка Postgres посреди задачи: триггер выполняет `body` перед строкой. */
  async function withTrigger(table: string, event: 'insert' | 'update' | 'delete', body: string, fn: () => Promise<void>) {
    const name = `audit17_fault_${RUN}_${++counter}`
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

  it('дайджест недели: аккаунт, стёртый между выборкой и записью, не роняет рассылку остальным', async () => {
    const gone = await newUser()
    const goneWedding = await newWedding(gone.token)
    const alive = await newUser()
    const aliveWedding = await newWedding(alive.token)
    await app.db!.query('update tasks set due = current_date + 2, done_at = null where wedding_id = any($1)', [
      [goneWedding, aliveWedding],
    ])

    /* Гонка с `eraseDeletedUsers` в один шаг: аккаунт исчезает ровно перед
       записью его ключа недели — вставка падает на внешнем ключе. */
    await withTrigger(
      'digest_sent',
      'insert',
      `if new.user_id = '${gone.userId}' then delete from users where id = '${gone.userId}'; end if;`,
      async () => {
        await expect(weeklyDigest(app)).resolves.toBeGreaterThanOrEqual(1)
      },
    )
    expect(await countTitled(alive.userId, 'Задачи недели')).toBe(1)
    /* Упавшая вставка откатывается целиком — вместе с удалением из триггера:
       у сбойного ни ключа недели, ни уведомления, и повтор задачи его
       возьмёт заново. */
    expect(await countTitled(gone.userId, 'Задачи недели')).toBe(0)
    const { rows } = await app.db!.query('select 1 from digest_sent where user_id = $1', [gone.userId])
    expect(rows).toHaveLength(0)
    await weeklyDigest(app)
    await weeklyDigest(app)
    expect(await countTitled(gone.userId, 'Задачи недели')).toBe(1)
  })

  it('события сделок: сбой на одном событии не оставляет следующие без уведомления', async () => {
    const a = await newUser()
    const aWedding = await newWedding(a.token)
    const b = await newUser()
    const bWedding = await newWedding(b.token)
    const eventIds: string[] = []
    /* Два события, наше первое по времени — старше всего, что могло остаться
       в окне двух суток от других тестов: порядок обхода известен. */
    for (const [user, weddingId, hoursAgo] of [[a, aWedding, 47], [b, bWedding, 46]] as const) {
      const dealId = uuidv7()
      await app.db!.query(
        `insert into deals (id, wedding_id, slot_id, state, price, currency, external_name)
         values ($1,$2,$3,'booked',1000000,'RUB','Свой подрядчик')`,
        [dealId, weddingId, await firstSlot(user.token, weddingId)],
      )
      const eventId = uuidv7()
      eventIds.push(eventId)
      await app.db!.query(
        `insert into deal_events (id, deal_id, from_state, to_state, note, at)
         values ($1,$2,'negotiating','booked','аудит', now() - make_interval(hours => $3))`,
        [eventId, dealId, hoursAgo],
      )
    }

    await withTrigger(
      'notifications',
      'insert',
      `if new.user_id = '${a.userId}' then raise exception 'fault injected by audit17'; end if;`,
      async () => {
        await expect(announceDealEvents(app, 200, true)).rejects.toThrow('deal-events:')
      },
    )
    expect(await countTitled(b.userId, 'Дата забронирована')).toBe(1)
    expect(await countTitled(a.userId, 'Дата забронирована')).toBe(0)
    expect((await app.db!.query('select notified_at from deal_events where id=$1', [eventIds[0]])).rows).toEqual([{ notified_at: null }])
    await announceDealEvents(app)
    await announceDealEvents(app)
    expect(await countTitled(a.userId, 'Дата забронирована')).toBe(1)
    expect(await countTitled(b.userId, 'Дата забронирована')).toBe(1)
  })

  it('напоминание об истечении брони: сбой на одной сделке не глушит остальные', async () => {
    const a = await newUser()
    const aWedding = await newWedding(a.token)
    const b = await newUser()
    const bWedding = await newWedding(b.token)
    const other = await newUser()
    const recipients = [a.userId, other.userId].sort()
    await app.db!.query(`insert into wedding_members(wedding_id,user_id,role) values($1,$2,'couple')`, [aWedding, other.userId])
    for (const [user, weddingId] of [[a, aWedding], [b, bWedding]] as const) {
      await app.db!.query(
        `insert into deals (id, wedding_id, slot_id, state, price, currency, negotiating_until, external_name)
         values ($1,$2,$3,'negotiating',1000000,'RUB', now() + interval '6 hours', 'Кто-то')`,
        [uuidv7(), weddingId, await firstSlot(user.token, weddingId)],
      )
    }

    await withTrigger(
      'notifications',
      'insert',
      `if new.user_id = '${recipients[1]}' and new.title='Бронь скоро истечёт' then
         raise exception 'fault injected by audit17'; end if;`,
      async () => {
        await expect(remindExpiringHolds(app, true)).rejects.toThrow('holds:')
      },
    )
    expect(await countTitled(b.userId, 'Бронь скоро истечёт')).toBe(1)
    for (const id of recipients) expect(await countTitled(id, 'Бронь скоро истечёт')).toBe(0)
    expect((await app.db!.query('select hold_reminded_at from deals where wedding_id=$1', [aWedding])).rows)
      .toEqual([{ hold_reminded_at: null }])
    await Promise.all([remindExpiringHolds(app), remindExpiringHolds(app)])
    for (const id of recipients) expect(await countTitled(id, 'Бронь скоро истечёт')).toBe(1)
    expect(await countTitled(b.userId, 'Бронь скоро истечёт')).toBe(1)
  })

  it('дайджест недели повторяет запись уведомления после отказа вставки', async () => {
    const user = await newUser()
    const weddingId = await newWedding(user.token)
    await app.db!.query('update tasks set due=current_date+2,done_at=null where wedding_id=$1', [weddingId])
    await withTrigger('notifications', 'insert', `if new.user_id='${user.userId}' and new.title='Задачи недели' then
        raise exception 'fault injected by audit17'; end if;`, async () => {
      await expect(weeklyDigest(app, true)).rejects.toThrow('digest:')
    })
    expect((await app.db!.query('select 1 from digest_sent where user_id=$1', [user.userId])).rows).toEqual([])
    expect(await countTitled(user.userId, 'Задачи недели')).toBe(0)
    await Promise.all([weeklyDigest(app), weeklyDigest(app)])
    expect(await countTitled(user.userId, 'Задачи недели')).toBe(1)
  })

  it.each([
    ['rsvp', 'Ответы гостей за сутки', rsvpDigest],
    ['catering', 'Сводка для кейтеринга', cateringSummary],
    ['dayx-open', 'Чат дня X открыт', announceOpenedDayChats],
  ] as const)('%s rolls back its marker and all recipients as a unit', async (job, title, run) => {
    const left = await newUser(), right = await newUser()
    const weddingId = await newWedding(left.token)
    const recipients = [left.userId, right.userId].sort()
    await app.db!.query(`insert into wedding_members(wedding_id,user_id,role) values($1,$2,'couple')`, [weddingId, right.userId])
    if (job === 'catering') await app.db!.query('update weddings set date=current_date+14 where id=$1', [weddingId])
    if (job === 'rsvp') {
      const guest = await app.inject({ method: 'POST', url: `/weddings/${weddingId}/guests`, headers: auth(left.token), payload: { name: 'Синтетический гость' } })
      expect(guest.statusCode, guest.body).toBe(201)
      await app.db!.query("update guests set rsvp='yes',rsvp_at=now() where id=$1", [guest.json().id])
    }
    if (job === 'dayx-open') await app.db!.query(`update chats set opens_at=now()-interval '1 minute'
      where wedding_id=$1 and kind='day'`, [weddingId])
    await withTrigger('notifications', 'insert', `if new.user_id='${recipients[1]}' and new.title='${title}' then
        raise exception 'fault injected by audit17'; end if;`, async () => {
      await expect(run(app, true)).rejects.toThrow(job === 'rsvp' ? 'rsvp-digest:' : job + ':')
    })
    const marked = () => job === 'dayx-open'
      ? app.db!.query("select 1 from chats where wedding_id=$1 and kind='day' and opened_notified_at is not null", [weddingId])
      : app.db!.query("select 1 from job_marks where key like $1", [`${job}:${weddingId}:%`])
    expect((await marked()).rows).toEqual([])
    for (const id of recipients) expect(await countTitled(id, title)).toBe(0)
    await Promise.all([run(app), run(app)])
    expect((await marked()).rows).toHaveLength(1)
    for (const id of recipients) expect(await countTitled(id, title)).toBe(1)
  })

  it('RSVP retry keeps the scheduled date and response window after the original reply ages out', async () => {
    const user = await newUser()
    const weddingId = await newWedding(user.token)
    const { rows: [scheduled] } = await app.db!.query<{ occurrence: Date }>(`select
      (date_trunc('day', now() at time zone 'UTC') - interval '14 hours') at time zone 'UTC' as occurrence`)
    const occurrence = scheduled!.occurrence
    const originalReply = new Date(occurrence.getTime() - 23 * 60 * 60 * 1000)
    const key = `rsvp:${weddingId}:${occurrence.toISOString().slice(0, 10)}`
    const title = 'Ответы гостей за сутки'
    const marks = () => app.db!.query('select key from job_marks where key like $1', [`rsvp:${weddingId}:%`])
    const addReply = async (name: string, rsvp: 'yes' | 'no', at: Date) => {
      const guest = await app.inject({ method: 'POST', url: `/weddings/${weddingId}/guests`, headers: auth(user.token), payload: { name } })
      expect(guest.statusCode, guest.body).toBe(201)
      await app.db!.query('update guests set rsvp=$2,rsvp_at=$3 where id=$1', [guest.json().id, rsvp, at])
    }

    await addReply('Ответ накануне запуска', 'yes', originalReply)
    await withTrigger('notifications', 'insert', `if new.user_id='${user.userId}' and new.title='${title}' then
        raise exception 'fault injected by audit17'; end if;`, async () => {
      await expect(rsvpDigest(app, true, occurrence)).rejects.toThrow('rsvp-digest:')
    })
    expect((await marks()).rows).toEqual([])
    expect(await countTitled(user.userId, title)).toBe(0)
    const { rows } = await app.db!.query('select $1::timestamptz > now() - interval \'24 hours\' as eligible', [originalReply])
    expect(rows).toEqual([{ eligible: false }])

    await addReply('Ответ после запуска', 'no', new Date(occurrence.getTime() + 60 * 1000))
    await Promise.all([rsvpDigest(app, true, occurrence), rsvpDigest(app, true, occurrence)])
    expect((await marks()).rows).toEqual([{ key }])
    const notices = await app.db!.query('select body from notifications where user_id=$1 and title=$2', [user.userId, title])
    expect(notices.rows).toEqual([{ body: 'Придут: 1. Не смогут: 0.' }])
  })

  it('RSVP catches up the skipped Tuesday window after a Monday job starts on Wednesday', async () => {
    const user = await newUser()
    const weddingId = await newWedding(user.token)
    const monday = new Date(2026, 10, 16, 10)
    const tuesday = new Date(2026, 10, 17, 10)
    const wednesdayEarly = new Date(2026, 10, 18, 8)
    const wednesday = new Date(2026, 10, 18, 10)
    const addReply = async (name: string, rsvp: 'yes' | 'no', at: Date) => {
      const guest = await app.inject({ method: 'POST', url: `/weddings/${weddingId}/guests`, headers: auth(user.token), payload: { name } })
      expect(guest.statusCode, guest.body).toBe(201)
      await app.db!.query('update guests set rsvp=$2,rsvp_at=$3 where id=$1', [guest.json().id, rsvp, at])
    }
    const marks = async () => (await app.db!.query('select key from job_marks where key like $1 order by key', [`rsvp:${weddingId}:%`])).rows
    const notices = async () => (await app.db!.query(`select body from notifications
      where user_id=$1 and title='Ответы гостей за сутки'`, [user.userId])).rows

    await addReply('Ответ в понедельник', 'yes', monday)
    await addReply('Ответ во вторник', 'no', new Date(2026, 10, 17, 9))
    await addReply('Ответ после вторничной сводки', 'yes', new Date(tuesday.getTime() + 1))

    await Promise.all([rsvpDigest(app, true, monday, wednesdayEarly), rsvpDigest(app, true, monday, wednesdayEarly)])
    const mark = (at: Date) => ({ key: `rsvp:${weddingId}:${at.toISOString().slice(0, 10)}` })
    expect(await marks()).toEqual([mark(monday), mark(tuesday)])
    expect(await notices()).toEqual(expect.arrayContaining([{ body: 'Придут: 1. Не смогут: 0.' }, { body: 'Придут: 0. Не смогут: 1.' }]))
    expect(await notices()).toHaveLength(2)

    await rsvpDigest(app, true, wednesday, wednesday)
    expect(await marks()).toEqual([mark(monday), mark(tuesday), mark(wednesday)])
    expect(await notices()).toHaveLength(3)
    expect((await notices()).filter(({ body }) => body === 'Придут: 0. Не смогут: 1.')).toHaveLength(1)
  })

  it('после свадьбы: сбой годовщины откатывает весь шаг и запускает повтор, итоги другой свадьбы доставляются один раз', async () => {
    const left = await newUser(), right = await newUser(), healthy = await newUser()
    const anniversaryWedding = await newWedding(left.token), healthyWedding = await newWedding(healthy.token)
    await app.db!.query(`insert into wedding_members(wedding_id,user_id,role) values($1,$2,'couple')`, [anniversaryWedding, right.userId])
    await withMainDayFixture(app, anniversaryWedding, async client => {
      await client.query('update timeline_events set starts_at=null,ends_at=null where wedding_id=$1', [anniversaryWedding])
      await client.query(`update weddings set tz='UTC',
        date=((statement_timestamp() at time zone 'UTC')::date-interval '4 years')::date where id=$1`, [anniversaryWedding])
    })
    await completeMainProgramFixture(app, healthyWedding, 14)
    const { rows: recipients } = await app.db!.query<{ id: string }>(
      'select id from users where id=any($1::uuid[]) order by hashtext(id::text),id', [[left.userId, right.userId]],
    )
    const anniversary = 'С годовщиной — 4 года!', results = 'Итоги свадьбы'
    const marks = (weddingId: string) => app.db!.query('select key from job_marks where key like $1', [`after:${weddingId}:%`])
    await withTrigger('notifications', 'insert', `if new.user_id='${recipients[1]!.id}' and new.title='${anniversary}' then
        raise exception 'fault injected by audit17'; end if;`, async () => {
      await expect(afterWedding(app, true)).rejects.toThrow('after:')
    })
    expect((await marks(anniversaryWedding)).rows).toEqual([])
    for (const { id } of recipients) expect(await countTitled(id, anniversary)).toBe(0)
    expect((await marks(healthyWedding)).rows).toEqual([{ key: `after:${healthyWedding}:results` }])
    expect(await countTitled(healthy.userId, results)).toBe(1)
    await Promise.all([afterWedding(app, true), afterWedding(app, true)])
    expect((await marks(anniversaryWedding)).rows).toEqual([{ key: `after:${anniversaryWedding}:anniversary:4` }])
    for (const { id } of recipients) expect(await countTitled(id, anniversary)).toBe(1)
    expect(await countTitled(healthy.userId, results)).toBe(1)
  })
})
