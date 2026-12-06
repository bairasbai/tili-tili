import type { FastifyInstance, FastifyRequest } from 'fastify'
import { AppError, conflict, notFound } from '../errors.js'
import { UUID_ID, uuidv7 } from '../ids.js'
import { REFRESH_TTL_SECONDS } from '../auth/tokens.js'
import { knownTimeZone } from '../notify/quiet.js'
import { clientIp } from './auth.js'
import type { Queryable } from '../plugins/db.js'
import { lockAccountSession, lockProfileMutation } from '../auth/profile-access.js'
import { assertSeatingToken } from '../wedding/access.js'
import { LIVE_INVITER_SQL, revokeUnacceptedInvites } from '../wedding/invite-authority.js'
import { financialAmendmentExport } from '../payments/amendments.js'
import { eventMoveExport } from '../orders/event-moves.js'
import { lockOrderPrincipal } from '../orders/context.js'
import { prepareLegacyCalendarScope } from '../resources/legacy-calendar-scope.js'
import { readOwnedSupportExport } from './support.js'
import { exportOwnComplaints } from '../reviews/complaint-history.js'
import { exportComplaintAppeals } from './complaintAppeals.js'

async function prepareAccountWithdrawal(client: Queryable, userId: string): Promise<void> {
  const weddings = (await client.query<{ id: string }>(`select w.id from weddings w where w.owner_id=$1
    or exists(select 1 from wedding_members m where m.wedding_id=w.id and m.user_id=$1) order by w.id`, [userId])).rows
  // No consent gate here: withdrawing consent and deleting an account must stay
  // possible. This mode pins the strongest account union and changes no data.
  await prepareLegacyCalendarScope(client, { weddingIds: weddings.map(w => w.id), personIds: [userId],
    extraAccountIds: [userId], mode: 'erase' })
}

interface ProfileRow {
  id: string
  name: string | null
  phone: string
  email: string | null
  is_staff: boolean
  lang: string
  tz: string | null
  tasks: boolean
  chats: boolean
  deals: boolean
  tips: boolean
  urgent_incidents: boolean
  quiet_from: string
  quiet_to: string
}

/** `22:00:00` из PostgreSQL → `22:00`, как в контракте. */
const hhmm = (t: string) => t.slice(0, 5)

/**
 * Хост push-службы из адреса подписки. Адрес проверен схемой при записи
 * (`https://…`), но строка в базе могла появиться и мимо API — тогда хоста
 * нет, и это честнее, чем 500 на весь список.
 */
function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host
  } catch {
    return ''
  }
}

function toProfile(r: ProfileRow) {
  return {
    id: r.id,
    name: r.name ?? '',
    phone: r.phone,
    email: r.email,
    /* Признак сотрудника — про себя и только про себя: по нему в меню «Мы»
     * появляется «Админка». Списка сотрудников наружу нет, и настраиваемым
     * признак не сделан: в схеме он readOnly, а в теле PATCH его нет вовсе. */
    isStaff: r.is_staff,
    lang: r.lang.trim(),
    tz: r.tz ?? '',
    push: { tasks: r.tasks, chats: r.chats, deals: r.deals, tips: r.tips },
    quietHours: { from: hhmm(r.quiet_from), to: hhmm(r.quiet_to) },
    urgentIncidents: r.urgent_incidents,
  }
}

export async function userRoutes(app: FastifyInstance): Promise<void> {
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }

  const loadProfile = async (userId: string, client: Queryable = db()) => {
    const { rows } = await client.query<ProfileRow>(
      `select u.id, u.name, u.phone, u.email, u.is_staff, u.lang, u.tz,
              coalesce(p.tasks, true) as tasks, coalesce(p.chats, true) as chats,
              coalesce(p.deals, true) as deals, coalesce(p.tips, true) as tips,
              coalesce(p.urgent_incidents, false) as urgent_incidents,
              coalesce(p.quiet_from, '22:00')::text as quiet_from,
              coalesce(p.quiet_to, '09:00')::text as quiet_to
         from users u left join notification_prefs p on p.user_id = u.id
        where u.id = $1 and u.deleted_at is null`,
      [userId],
    )
    if (!rows[0]) throw notFound('Пользователь не найден')
    return toProfile(rows[0])
  }

  /* ── согласие на обработку ПДн ────────────────────────────────────── */
  app.post(
    '/users/me/consent',
    {
      // Согласие — единственный защищённый путь без проверки согласия:
      // иначе дать его было бы невозможно.
      preHandler: app.requireAuth,
      schema: {
        body: {
          type: 'object',
          required: ['policyVersion'],
          properties: {
            policyVersion: { type: 'string', minLength: 1, maxLength: 40 },
            /* «Мне есть 18 лет» — отдельная галочка (план §7): версия документа
             * покрывает текст, возраст — нет. Пишется как есть; отсутствие поля
             * — «не подтверждал», а не отказ: старые клиенты поля не знают. */
            adult: { type: 'boolean' },
          },
        },
      },
    },
    async (request, reply) => {
      const { policyVersion, adult = false } = request.body as { policyVersion: string; adult?: boolean }
      if (policyVersion !== app.appConfig.policyVersion) {
        // Иначе в базе окажется подпись под редакцией, которой человек не видел.
        throw new AppError(
          409,
          'policy_version_stale',
          `Текст обновился. Перечитайте и подтвердите редакцию ${app.appConfig.policyVersion}.`,
        )
      }
      const { userId } = request.caller!
      await db().tx(async client => {
        await lockAccountSession(client, request)
        await assertSeatingToken(request)
        await client.query(
          'insert into consents (id, user_id, policy_version, ip, adult) values ($1, $2, $3, $4, $5)',
          [uuidv7(), userId, policyVersion, clientIp(request), adult],
        )
        await client.query(
          `insert into audit_log (actor_id, action, entity, entity_id, diff)
           values ($1, 'consent.given', 'user', $1, $2)`,
          [userId, JSON.stringify({ policyVersion, adult })],
        )
        await assertSeatingToken(request)
      })
      return reply.code(201).send()
    },
  )

  app.delete('/users/me/consent', { preHandler: app.requireAuth }, async (request, reply) => {
    // Отзыв согласия равносилен удалению аккаунта: без согласия обрабатывать
    // данные нельзя, а без данных сервис не работает.
    const userId = request.caller!.userId
    /* Все шаги — одной транзакцией.
     *
     * Раздельно они оставляли возможность половинчатого состояния: согласие
     * отозвано, а аккаунт жив. Человек после этого не может пользоваться
     * сервисом (`requireConsent` отвечает 403), его данные не поставлены
     * в очередь на удаление, и повторить отзыв ему нечем — согласия уже нет.
     * Для 152-ФЗ это хуже, чем неудавшийся запрос: тот можно повторить,
     * а зависшее состояние надо чинить руками в базе (ERR-0108). */
    await db().tx(async (client) => {
      await prepareAccountWithdrawal(client, userId)
      await client.query(`select id from weddings where id in
        (select wedding_id from wedding_members where user_id=$1) order by id for update`, [userId])
      await client.query("select set_config('tili.timeline_actor',$1,true)", [userId])
      // Keep wedding locks first, then pin the account before its consent rows.
      // Resource access holds the account before checking session/consent;
      // consent-first withdrawal could otherwise deadlock with that reader.
      await lockAccountSession(client, request)
      await assertSeatingToken(request)
      await client.query('update consents set withdrawn_at = now() where user_id = $1 and withdrawn_at is null', [
        userId,
      ])
      await client.query('update users set deleted_at = now() where id = $1 and deleted_at is null', [userId])
      await revokeUnacceptedInvites(client, userId, null)
      await client.query('update sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [userId])
      await client.query('delete from account_recovery_challenges where user_id = $1', [userId])
      await client.query(
        `insert into audit_log (actor_id, action, entity, entity_id) values ($1, 'consent.withdrawn', 'user', $1)`,
        [userId],
      )
    })
    return reply.code(204).send()
  })

  /* ── профиль ──────────────────────────────────────────────────────── */
  app.get('/users/me', { preHandler: app.requireConsent }, async (request) => loadProfile(request.caller!.userId))

  app.patch(
    '/users/me',
    {
      preHandler: app.requireConsent,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', maxLength: 120 },
            lang: { type: 'string', enum: ['ru', 'en'] },
            tz: { type: 'string', maxLength: 64 },
            urgentIncidents: { type: 'boolean' },
            push: {
              type: 'object',
              additionalProperties: false,
              properties: {
                tasks: { type: 'boolean' },
                chats: { type: 'boolean' },
                deals: { type: 'boolean' },
                tips: { type: 'boolean' },
              },
            },
            quietHours: {
              type: 'object',
              additionalProperties: false,
              properties: {
                /* Часы 00–23, а не любые две цифры: «25:00» проходило схему и
                 * падало уже в базе на приведении к `time` — 500 вместо 422
                 * (R-111: формат проверяется до базы). */
                from: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
                to: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
              },
            },
          },
        },
      },
    },
    async (request) => {
      const userId = request.caller!.userId
      const body = request.body as {
        name?: string
        lang?: string
        tz?: string
        urgentIncidents?: boolean
        push?: Partial<Record<'tasks' | 'chats' | 'deals' | 'tips', boolean>>
        quietHours?: { from?: string; to?: string }
      }

      /* Зона уходит в расчёт тихих часов и в `AT TIME ZONE`. Мусор там —
       * либо потерянное уведомление, либо ошибка базы; проверка длины
       * от этого не спасает (ERR-0055). */
      if (body.tz !== undefined && knownTimeZone(body.tz) !== body.tz) {
        throw new AppError(422, 'unknown_timezone', 'Неизвестный часовой пояс', {
          tz: 'ожидается зона вида Europe/Moscow',
        })
      }

      return db().tx(async (client) => {
        await lockProfileMutation(client, request)

      // coalesce, а не сборка SQL строками: пропущенное поле остаётся как было,
      // явный null стирает значение (правило R-17 — очистка это null, не пропуск).
      await client.query(
        `update users set name = coalesce($2, name), lang = coalesce($3, lang), tz = coalesce($4, tz)
          where id = $1 and deleted_at is null`,
        [userId, body.name ?? null, body.lang ?? null, body.tz ?? null],
      )

      if (body.push || body.quietHours || body.urgentIncidents !== undefined) {
        await client.query(
          `insert into notification_prefs (user_id) values ($1) on conflict (user_id) do nothing`,
          [userId],
        )
        await client.query(
          `update notification_prefs
              set tasks = coalesce($2, tasks), chats = coalesce($3, chats),
                  deals = coalesce($4, deals), tips = coalesce($5, tips),
                  quiet_from = coalesce($6::time, quiet_from), quiet_to = coalesce($7::time, quiet_to),
                  urgent_incidents = coalesce($8, urgent_incidents)
            where user_id = $1`,
          [
            userId,
            body.push?.tasks ?? null,
            body.push?.chats ?? null,
            body.push?.deals ?? null,
            body.push?.tips ?? null,
            body.quietHours?.from ?? null,
            body.quietHours?.to ?? null,
            body.urgentIncidents ?? null,
          ],
        )
      }

      const profile = await loadProfile(userId, client)
      // Preferences/unique constraints can wait after access rows were pinned.
      await assertSeatingToken(request)
      return profile
      })
    },
  )

  app.delete('/users/me', { preHandler: app.requireConsent }, async (request, reply) => {
    const userId = request.caller!.userId
    /* Живая сделка держит вторую сторону: у подрядчика занята дата, у пары
     * обещаны деньги. Контракт обещает здесь 409 со списком — до 2026-09-06
     * его не было, и аккаунт с забронированной свадьбой стирался молча,
     * оставляя подрядчику дату, занятую призраком. Сделки свадьбы принадлежат
     * свадьбе, а не человеку: партнёр, уходящий вторым из пары, свадьбу
     * не бросает — держит только последний из «пары». */
    // Мягкое удаление на 30 дней (План §19.1): человек передумывает чаще,
    // чем кажется, а восстановить стёртую свадьбу неоткуда.
    /* Проверка активных сделок — ВНУТРИ этой транзакции, за замком строк
     * `weddings` пары (SA-05, TR-1 §7 FL-9 mechanism (b), ERR-0271 сиблинг):
     * бронь (`POST …/slots/{slotId}/book`, `slots.ts` `weddingDate()`) читает
     * дату свадьбы `for share` внутри своей транзакции — тем же порядком
     * «свадьба → сделка», что и здесь. Раньше проверка шла отдельным чтением
     * ДО транзакции удаления, без единого замка: бронь успевала завестись
     * между проверкой и `update users`, и пара уходила (204) с только что
     * забронированной сделкой на удалённый аккаунт — не увидев её вовсе.
     * `for update` здесь ставит проверку и бронь в очередь друг за другом;
     * READ COMMITTED даёт каждому запросу транзакции свежий снимок, так что
     * проверка, дождавшись своей очереди, видит уже зафиксированную бронь. */
    await db().tx(async (client) => {
      await prepareAccountWithdrawal(client, userId)
      await client.query(
        `select id from weddings
          where id in (select wedding_id from wedding_members where user_id = $1)
          order by id for update`,
        [userId],
      )
      await client.query("select set_config('tili.timeline_actor',$1,true)", [userId])
      /* Своя строка `users` — следом за свадьбами, тем же порядком, что берёт
       * бронь (SA-05, хвост FL-9). Замка на свадьбах хватало только для
       * стороны пары и только в одном порядке: если удаление успевало
       * зафиксироваться первым, уже аутентифицированная бронь всё равно
       * заводила сделку — `slots.ts` не перепроверял `deleted_at` заявителя
       * после `preHandler`. Сторона подрядчика не сериализовалась вовсе:
       * удаление подрядчика вообще не трогает свадьбу, где его бронируют.
       * Порядок «свадьбы → users» одинаков в обеих транзакциях — цикла
       * ожидания нет. */
      await lockAccountSession(client, request)
      const { rows: active } = await client.query<{ side: string; title: string }>(
        `select 'vendor' as side, w.title
           from deals d join vendors v on v.id = d.vendor_id join weddings w on w.id = d.wedding_id
          where v.user_id = $1 and d.state in ('booked', 'paid_deposit')
         union all
         select 'couple' as side, coalesce(v.name, d.external_name, '')
           from deals d join weddings w on w.id = d.wedding_id
           left join vendors v on v.id = d.vendor_id
          where d.state in ('booked', 'paid_deposit')
            and w.archived_at is null
            and exists (select 1 from wedding_members m where m.wedding_id = w.id and m.user_id = $1 and m.role = 'couple')
            and not exists (select 1 from wedding_members m2 join users u2 on u2.id = m2.user_id
                             where m2.wedding_id = w.id and m2.user_id <> $1 and m2.role = 'couple' and u2.deleted_at is null)`,
        [userId],
      )
      await assertSeatingToken(request)
      if (active.length > 0) {
        const names = active.map((r) => r.title).filter(Boolean).slice(0, 5).join(', ')
        throw new AppError(
          409,
          'active_deals',
          `Сначала завершите или отмените сделки (${active.length}): ${names || 'см. раздел «Свадьба»'}`,
        )
      }
      await client.query('update users set deleted_at = now() where id = $1 and deleted_at is null', [userId])
      await revokeUnacceptedInvites(client, userId, null)
      await client.query('update sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [userId])
      await client.query('delete from account_recovery_challenges where user_id = $1', [userId])
      await client.query(
        `insert into audit_log (actor_id, action, entity, entity_id) values ($1, 'user.deleted', 'user', $1)`,
        [userId],
      )
    })
    return reply.code(204).send()
  })

  /* ── сессии и устройства ──────────────────────────────────────────── */
  // выход доступен и при согласии под прежней редакцией (F4)
  app.get('/users/me/sessions', { preHandler: app.requireAuth }, async (request) => {
    /* Сессия, не обновлявшаяся дольше срока refresh-токена (30 дней), уже
     * мертва — `POST /auth/refresh` по ней отвечает 401 и гасит её. В списке
     * устройств она стояла бы «живой» до первого такого обмена (ревью 015). */
    const { rows } = await db().query<{ id: string; device: string | null; created_at: Date }>(
      `select id, device, created_at from sessions
        where user_id = $1 and revoked_at is null
          and last_used_at > now() - make_interval(secs => $2)
        order by created_at desc`,
      [request.caller!.userId, REFRESH_TTL_SECONDS],
    )
    return rows.map((r) => ({
      id: r.id,
      device: r.device ?? 'Неизвестное устройство',
      current: r.id === request.caller!.sessionId,
      createdAt: r.created_at.toISOString(),
    }))
  })

  // выход доступен и при согласии под прежней редакцией (F4)
  app.delete('/users/me/sessions', { preHandler: app.requireAuth }, async (request, reply) => {
    // Текущая сессия остаётся: человек нажимает «выйти везде», чтобы выгнать
    // чужого, а не себя. Выгнать себя — это кнопка «выйти».
    await db().tx(async (client) => {
      await lockAccountSession(client, request)
      await assertSeatingToken(request)
      await client.query(
        'update sessions set revoked_at = statement_timestamp() where user_id = $1 and id <> $2 and revoked_at is null',
        [request.caller!.userId, request.caller!.sessionId],
      )
    })
    return reply.code(204).send()
  })

  app.delete(
    '/users/me/sessions/:sessionId',
    {
      // выход доступен и при согласии под прежней редакцией (F4)
      preHandler: app.requireAuth,
      // `sessions.id` — колонка uuid. Без проверки чужая строка уходит прямо
      // в запрос, драйвер отвечает ошибкой синтаксиса, а обработчик переводит
      // это в 500 с записью в лог как о падении сервера (R-108, R-111).
      schema: { params: { type: 'object', required: ['sessionId'], properties: { sessionId: UUID_ID } } },
    },
    async (request, reply) => {
      const { sessionId } = request.params as { sessionId: string }
      /* Свою текущую сессию этим путём гасить МОЖНО: именно так выходит
       * приложение — «Выйти со всех устройств» гасит чужие списком, а свою
       * последней по идентификатору, потому что до этого ей нужен доступ к
       * самому списку. Ревью D1-19 предлагало 409 для своей сессии; живая
       * проверка выхода показала, что тогда своя сессия оставалась живой на
       * сервере после «выхода» (ERR-0233). Экран устройств свою строку
       * кнопкой «Завершить» не снабжает — это его дело, не сервера. */
      // Условие по user_id обязательно: без него по чужому идентификатору
      // сессии можно выкинуть постороннего человека. Уже погашенная — 404,
      // а не 204 с перезаписью `revoked_at`.
      const res = await db().tx(async (client) => {
        await lockAccountSession(client, request)
        await assertSeatingToken(request)
        return client.query(
          'update sessions set revoked_at = statement_timestamp() where id = $1 and user_id = $2 and revoked_at is null',
          [sessionId, request.caller!.userId],
        )
      })
      if (res.rowCount === 0) throw notFound('Сессия не найдена')
      return reply.code(204).send()
    },
  )

  /* ── push-подписки: на каких устройствах включён push ─────────────── */
  app.get(
    '/users/me/push-subscriptions',
    {
      preHandler: app.requireConsent,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { endpoint: { type: 'string', minLength: 1, maxLength: 2048 } },
        },
      },
    },
    async (request) => {
      /* Адрес подписки — секрет устройства: push-служба принимает по нему
       * сообщения для этого браузера, и кто его знает, тот и шлёт. Наружу
       * уходит только хост службы (fcm.googleapis.com, web.push.apple.com…),
       * а «своя» подписка узнаётся сверкой с адресом, который прислало само
       * устройство, — как у `DELETE …?endpoint=` (R-232). Снять подписку
       * (свою или все) — тем же `DELETE` в `notifications.ts`; здесь только
       * список для экрана «Настройки» (контракт v0.29.0). */
      const { endpoint } = request.query as { endpoint?: string }
      const { rows } = await db().query<{ id: string; endpoint: string; created_at: Date }>(
        'select id, endpoint, created_at from push_subscriptions where user_id = $1 order by created_at',
        [request.caller!.userId],
      )
      return rows.map((r) => ({
        id: r.id,
        endpointHost: endpointHost(r.endpoint),
        createdAt: r.created_at.toISOString(),
        mine: endpoint !== undefined && r.endpoint === endpoint,
      }))
    },
  )

  /* ── экспорт данных (152-ФЗ) ──────────────────────────────────────── */
  async function exportAccount(request: FastifyRequest, client: Queryable) {
    // Membership writers take the wedding roots first. Pin the same roots in
    // ID order, then the requesting account, session, consent, and seats.
    await client.query('set transaction isolation level repeatable read')
    const actor = { ...request.caller!, policyVersion: app.appConfig.policyVersion }
    const { rows: candidates } = await client.query<{ id: string }>(
      `select w.id from weddings w where w.id in (
         select wedding_id from wedding_members where user_id=$1
         union
         select d.wedding_id from deals d join vendors v on v.id=d.vendor_id where v.user_id=$1
       ) order by w.id for share of w`, [actor.userId],
    )
    const candidateIds = candidates.map(row => row.id)
    await lockOrderPrincipal(client, actor)
    const { rows: seats } = await client.query<{ wedding_id: string }>(`select wedding_id from wedding_members
      where wedding_id=any($2::uuid[]) and user_id=$1 order by wedding_id for share`, [actor.userId, candidateIds])
    const seatIds = seats.map(seat => seat.wedding_id)
    const { rows: [company] } = await client.query<{ id: string; blocked_at: Date | null }>(
      'select id,blocked_at from vendors where user_id=$1 for share', [actor.userId],
    )
    const { userId } = actor
    const profile = await loadProfile(userId, client)
    const { rows: consents } = await client.query(
      'select policy_version, given_at, withdrawn_at from consents where user_id = $1 order by given_at',
      [userId],
    )
    const { rows: sessions } = await client.query(
      'select device, created_at, revoked_at from sessions where user_id = $1 order by created_at',
      [userId],
    )
    /* 152-ФЗ даёт право получить ВСЕ свои данные, а не выборку.
     *
     * Границы выгрузки: отдаём то, что человек внёс сам или что относится
     * лично к нему. НЕ отдаём чужие персональные данные, которые он видит
     * по роли: гостевые токены, тексты чужих сообщений, отзывы других людей.
     * Право на свои данные — не право на данные всех, кто рядом.
     *
     * Архивные (отменённые) свадьбы — тоже данные человека: до уборки они
     * лежат в базе со всем содержимым, и «всё, что принадлежит пользователю»
     * без них было бы неправдой.
     */
    const { rows: weddingRows } = await client.query<{ id: string; role: string; budget_total: string | null }>(
      `select w.id, w.title, w.date::text as date, w.tz, w.style, w.venue, w.format, w.planner,
              w.guests_planned, w.budget_total::text as budget_total, w.currency,
              w.archived_at, w.cancelled_at,
              m.role, m.joined_at, c.name as city, c.region
         from wedding_members m
         join weddings w on w.id = m.wedding_id
         left join cities c on c.id = w.city_id
        where m.user_id = $1 and m.wedding_id=any($2::uuid[]) and m.role in ('couple', 'helper', 'coordinator')
        order by m.joined_at`,
      [userId, seatIds],
    )
    /* Деньги — только по свадьбам, где человек в роли «пара». Помощник и
     * координатор не видят сумм НИГДЕ (§6, матрица доступа закрывает им
     * бюджет, сделки и вишлист) — выгрузка не должна становиться обходом:
     * до 2026-09-11 помощник получал цены всех сделок, платежи и статьи
     * бюджета одним GET (тот же класс, что ERR-0026/ERR-0175). */
    const weddings = weddingRows.map(({ budget_total, ...rest }) =>
      rest.role === 'couple' ? { ...rest, budget_total } : rest,
    )
    const coupleIds = weddings.filter((w) => w.role === 'couple').map((w) => w.id)
    const otherIds = weddings.filter((w) => w.role !== 'couple').map((w) => w.id)

    // Дальше — по свадьбам, где человек состоит. Пустой список свадеб
    // означает пустые выборки, а не выгрузку всей базы.
    const byWeddings = async <T extends Record<string, unknown>>(ids: string[], sql: string): Promise<T[]> => {
      if (ids.length === 0) return []
      const { rows } = await client.query<T>(sql, [ids])
      return rows
    }
    const allIds = [...coupleIds, ...otherIds]

    const { rows: guestRows } = await client.query(
      `select g.wedding_id, g.party_id, g.party_position, g.is_placeholder, g.name, g.rsvp,
              g.plus_one, g.group_name, g.diet, g.transfer, g.created_at, m.role,
              case when m.role='couple' then g.phone end as phone,
              case when m.role='couple' then g.comment end as comment,
              case when m.role='couple' then g.diet_note end as diet_note,
              case when m.role='couple' then g.child_needs end as child_needs,
              case when m.role='couple' then g.accessibility_needs end as accessibility_needs
         from guests g join wedding_members m on m.wedding_id=g.wedding_id and m.user_id=$2
        where g.wedding_id=any($1) and m.role in ('couple','helper','coordinator')
        order by m.role <> 'couple', g.created_at`,
      [allIds, userId],
    )
    const guests = guestRows.map(({ role, phone, comment, diet_note, child_needs, accessibility_needs, ...guest }) =>
      role === 'couple' ? { ...guest, phone, comment, diet_note, child_needs, accessibility_needs } : guest,
    )
    const shortlist = await byWeddings(
      coupleIds,
      `select s.wedding_id, sl.slot_id, sl.position, sl.created_at,
              case when sl.vendor_id is null then null else v.name end as vendor_name
         from slot_shortlist sl
         join slots s on s.id = sl.slot_id
         left join vendors v on v.id = sl.vendor_id
        where s.wedding_id = any($1) order by sl.created_at`,
    )
    const offerRequests = await byWeddings(
      coupleIds,
      `select s.wedding_id, r.id, r.slot_id, r.status, r.close_reason, r.wedding_date::text as wedding_date,
              r.guests, r.city, r.wishes, r.budget_hint::text as budget_hint, r.currency, r.created_at, r.closed_at, r.program_event_context,
              case when r.vendor_id is null then null else v.name end as vendor_name
         from offer_requests r
         join slots s on s.id = r.slot_id
         left join vendors v on v.id = r.vendor_id
        where s.wedding_id = any($1) order by r.created_at`,
    )
    const offerRequestIds = offerRequests.map((r) => r.id as string)
    const offers = offerRequestIds.length === 0 ? [] : (await client.query(
      `select o.request_id, o.kind, o.title, o.price::text as price, o.currency, o.includes, o.message,
              o.valid_until::text as valid_until, o.comparison_terms, o.superseded_at, o.accepted_at, o.created_at,
              pricing.components as price_components
         from offers o left join offer_price_breakdowns pricing on pricing.offer_id=o.id
        where o.request_id = any($1::uuid[]) order by o.created_at`,
      [offerRequestIds],
    )).rows
    const deals = [
      ...(await byWeddings(
        coupleIds,
        `select d.wedding_id, s.label as slot, d.state, d.price::text as price, d.currency,
                coalesce(v.name, d.external_name) as performer, d.created_at, d.booked_at, d.done_at,
                d.offer_comparison_terms_snapshot, pricing.base_amount::text as quoted_base_amount,
                pricing.components as offer_price_components_snapshot
           from deals d
           join slots s on s.id = d.slot_id
           left join vendors v on v.id = d.vendor_id
           left join offer_price_breakdowns pricing on pricing.deal_id=d.id
          where d.wedding_id = any($1) order by d.created_at`,
      )),
      ...(await byWeddings(
        otherIds,
        `select d.wedding_id, s.label as slot, d.state,
                coalesce(v.name, d.external_name) as performer, d.created_at, d.booked_at, d.done_at
           from deals d
           join slots s on s.id = d.slot_id
           left join vendors v on v.id = d.vendor_id
          where d.wedding_id = any($1) order by d.created_at`,
      )),
    ]
    const payments = await byWeddings(
      coupleIds,
      `select p.id, p.deal_id, p.kind, p.amount::text as amount, p.currency, p.status, p.installment_id,
              p.payment_method, p.visibility, p.amount_known, p.paid_on::text as paid_on, p.created_at
         from payments p join deals d on d.id = p.deal_id
        where d.wedding_id = any($1) order by p.paid_on, p.created_at`,
    )
    /* График платежей (018-A) — такие же деньги пары, как оплаты: только по свадьбам,
     * где человек «пара». Без него выгрузка по 152-ФЗ теряла названия, суммы, сроки и
     * причины отмены этапов (ревью 018, P-02). */
    const paymentInstallments = await byWeddings(
      coupleIds,
      `select d.wedding_id, i.id, i.deal_id, i.title, i.amount::text as amount, i.currency, i.due::text as due,
              i.cancelled_at, i.cancel_reason, i.created_at
         from payment_installments i join deals d on d.id = i.deal_id
        where d.wedding_id = any($1) order by i.created_at, i.id`,
    )
    const budget = await byWeddings(
      coupleIds,
      `select wedding_id, title, category_id, amount::text as amount, currency, created_at, linked_deal_id, deal_link_version
         from budget_items where wedding_id = any($1) order by created_at`,
    )
    /* Резерв, лимиты категорий и подтверждения оплат (018-B) — деньги пары, как бюджет:
     * только по свадьбам, где человек «пара». Подтверждения — без содержимого и без
     * автора (чужой идентификатор): файлы скачиваются в приложении по одному, а выгрузка
     * не превращается в десятки мегабайт base64 (ревью 018, BB-06). */
    const budgetSettings = await byWeddings(
      coupleIds,
      `select wedding_id, reserve_bps, version, updated_at
         from wedding_budget_settings where wedding_id = any($1) order by wedding_id`,
    )
    const budgetLimits = await byWeddings(
      coupleIds,
      `select wedding_id, category_id, amount::text as amount, currency, is_custom, version, updated_at
         from budget_category_limits where wedding_id = any($1) order by wedding_id, category_id`,
    )
    const paymentReceipts = await byWeddings(
      coupleIds,
      `select wedding_id, id, payment_id, filename, mime_type, size_bytes, created_at
         from payment_receipts where wedding_id = any($1) order by created_at, id`,
    )
    // Вишлист закрыт для помощника и координатора матрицей (ONLY_COUPLE) — и в выгрузке его нет (ревью 015).
    const gifts = await byWeddings(
      coupleIds,
      `select wedding_id, name, descr, price::text as price, currency, is_group,
              funded::text as funded, created_at
         from gifts where wedding_id = any($1) order by created_at`,
    )
    const { rows: taskRows } = await client.query<Record<string, unknown> & { excluded_reason: string | null }>(
      `select t.wedding_id, t.title, t.period, t.due::text as due, t.done_at, t.source, t.excluded_reason
         from tasks t join wedding_members m on m.wedding_id=t.wedding_id and m.user_id=$2
        where t.wedding_id=any($1::uuid[]) and (t.excluded_reason is null or m.role='couple') order by t.sort`,
      [allIds, userId],
    )
    const tasks = taskRows.map(({ excluded_reason, ...task }) =>
      excluded_reason === null ? task : { ...task, excluded_reason })
    // Приглашения в команду, которые выдал он сам. Кто принял — чужой идентификатор, его нет.
    const { rows: inviteRows } = await client.query<{ code: string | null }>(
      `select i.wedding_id, i.role, i.label, i.created_at, i.expires_at, i.accepted_at, i.revoked_at,
              case when i.wedding_id=any($2::uuid[]) and w.archived_at is null and i.accepted_at is null
                     and i.revoked_at is null and i.expires_at>statement_timestamp() and ${LIVE_INVITER_SQL}
                   then i.code end as code
         from invites i join weddings w on w.id=i.wedding_id
        where i.created_by = $1 order by i.created_at`,
      [userId, coupleIds],
    )
    const invites = inviteRows.map(({ code, ...metadata }) => code === null ? metadata : { ...metadata, code })
    // Записи журнала сделок, где действовал он: смены статуса и суммы его рукой.
    const { rows: dealEvents } = await client.query(
      `select deal_id, from_state, to_state, kind, note, at
         from deal_events where actor_id = $1 order by at`,
      [userId],
    )

    // Личное, не зависящее от свадьбы.
    const { rows: notifications } = await client.query(
      `select kind, title, body, link, read_at, created_at
         from notifications where user_id = $1 order by created_at`,
      [userId],
    )
    // Только СВОИ сообщения: чужие реплики — чужие персональные данные.
    const { rows: messages } = await client.query(
      `select chat_id, text, created_at from messages where sender_id = $1 order by created_at`,
      [userId],
    )
    /* Отметки «прочитано» — тоже его след: когда он открывал какой чат.
     * Таблица завелась после первой версии выгрузки и в ней не значилась —
     * «все свои данные» без неё были неправдой (фича 014, A12). */
    const { rows: chatReads } = await client.query(
      'select chat_id, read_at from chat_reads where user_id = $1 order by read_at',
      [userId],
    )
    // Заметки, которые написал он (фича 014): чужие заметки команды — чужие слова.
    const { rows: notes } = await client.query(
      'select wedding_id, text, created_at from notes where author_id = $1 order by created_at',
      [userId],
    )
    const { rows: favorites } = await client.query(
      'select vendor_id, created_at from favorites where user_id = $1 order by created_at',
      [userId],
    )
    const { rows: inspirationLikes } = await client.query(
      'select story_id, created_at from inspiration_likes where user_id = $1 order by created_at',
      [userId],
    )
    // Адрес подписки — его устройство; ключи шифрования канала — нет: это не сведения о человеке, а секрет доставки.
    const { rows: pushSubscriptions } = await client.query(
      'select endpoint from push_subscriptions where user_id = $1 order by created_at',
      [userId],
    )
    const { rows: conciergeRequests } = await client.query(
      `select r.category_id, c.name as city, r.budget::text as budget, r.currency, r.comment, r.status, r.created_at
         from concierge_requests r left join cities c on c.id = r.city_id
        where r.user_id = $1 order by r.created_at`,
      [userId],
    )
    const { rows: referral } = await client.query(
      'select code, created_at from referrals where owner_id = $1',
      [userId],
    )
    // Чужой код, который применил он сам. Кто пришёл по ЕГО коду — чужие люди, их здесь нет.
    const { rows: referralUses } = await client.query(
      `select code, applied_at, earned::text as earned, currency
         from referral_uses where invited_id = $1 order by applied_at`,
      [userId],
    )

    /* Анкета подрядчика — целиком, включая контакты и фото: это он сам её
     * заполнил. Документы верификации — без ссылки на файл: скан паспорта
     * лежит в хранилище по служебному адресу, и выдавать адрес наружу
     * значило бы раздать ключ от него. */
    const { rows: vendor } = await client.query<{ id: string }>(
      `select v.id, v.name, v.about, v.category_id, v.artist_genre, v.artist_set_duration, v.artist_rider,
              c.name as city, c.region, v.phone, v.photo_url,
              v.price_from::text as price_from, v.currency, v.years,
              v.published_at, v.verified_at, v.rating::text as rating, v.reviews_count, v.couple_reviews_count,
              v.created_at
         from vendors v left join cities c on c.id = v.city_id where v.user_id = $1`,
      [userId],
    )
    const vendorId = vendor[0]?.id ?? null
    const byVendor = async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
      if (!vendorId) return []
      const { rows } = await client.query<T>(sql, [vendorId])
      return rows
    }
    const vendorVerifications = await byVendor(
      'select kind, inn, status, checked_at, created_at from vendor_verifications where vendor_id = $1 order by created_at',
    )
    const vendorPackages = await byVendor(
      'select name, price::text as price, currency, items from vendor_packages where vendor_id = $1 order by sort',
    )
    const vendorMedia = await byVendor('select kind, url, duration_s from vendor_media where vendor_id = $1 order by sort')
    const venueHallPlans = await byVendor(
      'select id, name, preset, tables, published, version from vendor_hall_plans where vendor_id = $1 order by name,id',
    )
    const vendorOfferRequests = await byVendor(
      `select r.id, r.slot_id, r.status, r.close_reason, r.wedding_date::text as wedding_date, r.guests, r.city,
              r.wishes, r.budget_hint::text as budget_hint, r.currency, r.created_at, r.closed_at, r.program_event_context
         from offer_requests r where r.vendor_id = $1 order by r.created_at`,
    )
    const vendorRequestIds = vendorOfferRequests.map((r) => r.id as string)
    const vendorOffers = vendorRequestIds.length === 0 ? [] : (await client.query(
      `select o.request_id, o.kind, o.title, o.price::text as price, o.currency, o.includes, o.message,
              o.valid_until::text as valid_until, o.comparison_terms, o.superseded_at, o.accepted_at, o.created_at,
              pricing.components as price_components
         from offers o left join offer_price_breakdowns pricing on pricing.offer_id=o.id
        where o.request_id = any($1::uuid[]) order by o.created_at`,
      [vendorRequestIds],
    )).rows
    // Только отмеченные им самим дни: занятость по сделкам — производная от сделок пары.
    const vendorBusyDates = await byVendor(
      `select date::text as date from vendor_busy_dates where vendor_id = $1 and source <> 'deal' order by date`,
    )
    const managedMedia = await app.managedMedia!.export(client, company?.id ?? null)
    const amendments = await financialAmendmentExport(client, userId, coupleIds)
    const eventMoves = await eventMoveExport(client, candidateIds, coupleIds, company?.blocked_at === null ? company.id : null)
    const { rows: guestThanks } = await client.query(`select b.id,b.wedding_id as "weddingId",b.body as text,
      b.recipient_count as "recipientCount",b.sent_at as "sentAt"
      from guest_thanks_batches b join wedding_members m on m.wedding_id=b.wedding_id
      where b.wedding_id=any($2::uuid[]) and b.actor_id=$1 and m.user_id=$1 and m.role='couple'
      order by b.sent_at,b.id`, [userId, coupleIds])
    const { rows: familyContributions } = await client.query(`select f.wedding_id,f.id,f.version,f.label,f.side,
      f.promised_amount::text,f.received_amount::text,'RUB' as currency,f.archived,f.recorded_at
      from budget_family_contribution_versions f join wedding_members m on m.wedding_id=f.wedding_id
      where f.wedding_id=any($2::uuid[]) and m.user_id=$1 and m.role='couple'
      order by f.wedding_id,f.id,f.version`, [userId, coupleIds])
    const { rows: receivedGifts } = await client.query(`select g.wedding_id,g.id,g.version,g.giver_name,g.gift_name,
      g.cash_amount::text,'RUB' as currency,g.thanked,g.archived,g.recorded_at
      from received_wedding_gift_versions g join wedding_members m on m.wedding_id=g.wedding_id
      where g.wedding_id=any($2::uuid[]) and g.recorded_by=$1 and m.user_id=$1 and m.role='couple'
      order by g.wedding_id,g.id,g.version`, [userId, coupleIds])
    const { rows: purchases } = await client.query(`select p.wedding_id,p.id,p.version,p.title,p.quantity::text,p.unit,p.category_id,
      p.estimated_amount::text,p.agreed_amount::text,p.seller,p.seller_url,p.due_on::text,p.event_id,p.linked_deal_id,
      p.status,p.status_changed,p.recorded_at,p.rental_pickup_on::text,p.rental_return_on::text,
      p.deposit_expected::text,p.deposit_paid::text,p.deposit_refunded::text,p.deposit_disputed::text,p.rental_changed
      from wedding_purchase_versions p
      join wedding_members m on m.wedding_id=p.wedding_id
      where p.wedding_id=any($2::uuid[]) and m.user_id=$1 and m.role='couple'
      order by p.wedding_id,p.id,p.version`, [userId, coupleIds])
    const { rows: weddingItems } = await client.query(`select i.wedding_id,i.id,i.version,i.title,i.kit,i.purchase_id,
      i.archived,i.recorded_at,case when i.holder_user_id=$1 then true else false end as held_by_requester,
      case when i.deliverer_user_id=$1 then true else false end as delivered_by_requester
      from wedding_item_versions i join wedding_members m on m.wedding_id=i.wedding_id
      where i.wedding_id=any($2::uuid[]) and m.user_id=$1 and m.role='couple'
      order by i.wedding_id,i.id,i.version`, [userId, coupleIds])
    const { rows: prePartyPlans } = await client.query(`
      select p.wedding_id as "weddingId", jsonb_build_object('kind',p.kind,'date',p.party_on::text,
        'venue',p.venue,'budgetAmount',p.budget_amount,'participants',p.participants) as plan
      from wedding_pre_party_plans p join wedding_members m using(wedding_id,user_id)
      where p.user_id=$1 and p.wedding_id=any($2::uuid[]) and m.role='couple'
      order by p.wedding_id`, [userId, coupleIds])
    const supportCases = await readOwnedSupportExport(client, userId)
    const complaints = await exportOwnComplaints(client, userId)
    const complaintAppeals = await exportComplaintAppeals(client, userId)
    // The author survives wedding archive cleanup. Legacy rows without a recorded author cannot be attributed.
    const { rows: reviews } = await client.query(`select vendor_id,stars,text,created_at from reviews
      where author_user_id=$1 and source='couple' order by created_at,id`, [userId])
    const { rows: contractActions } = await client.query(`select doc.id as "documentId",d.id as "dealId",doc.version,
      receipt.action,receipt.side,receipt.recorded_at as "recordedAt"
      from contract_agreements a join documents doc on doc.id=a.document_id
      join deals d on d.id=doc.deal_id
      cross join lateral (values
        (a.proposed_by,'proposed',a.proposed_side,a.proposed_at),
        (a.couple_by,'agreed','couple',a.couple_at),
        (a.vendor_by,'agreed','vendor',a.vendor_at)
      ) receipt(actor_id,action,side,recorded_at)
      where (a.proposed_by=$1 or a.couple_by=$1 or a.vendor_by=$1)
        and receipt.actor_id=$1
        and ((receipt.side='couple' and exists(select 1 from wedding_members m
          where m.wedding_id=d.wedding_id and m.user_id=$1 and m.role='couple'))
          or (receipt.side='vendor' and exists(select 1 from vendors v
            where v.id=d.vendor_id and v.user_id=$1)))
      order by receipt.recorded_at,doc.id,receipt.action`, [userId])
    const { rows: [snapshot] } = await client.query<{ at: Date }>('select transaction_timestamp() as at')
    await assertSeatingToken(request)
    return {
      exportedAt: snapshot!.at.toISOString(),
      managedMedia,
      profile,
      consents,
      sessions,
      weddings,
      guests,
      guestThanks,
      supportCases,
      shortlist,
      offerRequests,
      offers,
      deals,
      payments,
      paymentInstallments,
      paymentReceipts,
      ...amendments,
      ...eventMoves,
      budget,
      budgetSettings,
      budgetLimits,
      familyContributions,
      receivedGifts,
      prePartyPlans,
      weddingItems,
      purchases,
      contractActions,
      gifts,
      tasks,
      invites,
      dealEvents,
      notifications,
      messages,
      chatReads,
      notes,
      favorites,
      inspirationLikes,
      pushSubscriptions,
      conciergeRequests,
      complaints,
      complaintAppeals,
      referral: referral[0] ?? null,
      referralUses,
      vendorProfile: vendor[0] ?? null,
      venueHallPlans,
      vendorVerifications,
      vendorPackages,
      vendorMedia,
      vendorOfferRequests,
      vendorOffers,
      vendorBusyDates,
      reviews,
    }
  }

  app.get('/users/me/export', { preHandler: app.requireConsent }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return db().tx(client => exportAccount(request, client)).catch((error: unknown) => {
      // PostgreSQL refuses to lock a row changed after the snapshot began.
      if (error && typeof error === 'object' && 'code' in error && error.code === '40001') {
        throw conflict('export_scope_changed', 'Доступ изменился во время выгрузки — запросите её заново')
      }
      throw error
    })
  })
}
