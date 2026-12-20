import { prepareLegacyCalendarScope } from '../resources/legacy-calendar-scope.js'
import { Queue, Worker, type Job } from 'bullmq'
import type { FastifyInstance } from 'fastify'
import type { Queryable } from '../plugins/db.js'
import { lockOtpPhone, RESTORE_WINDOW_DAYS } from '../auth/otp.js'
import { sendDuePushes } from '../notify/push.js'
import { sendTaskReminders } from '../notify/task-notifications.js'
import { notify, notifyWedding } from '../notify/notify.js'
import { recomputeAllRatings } from '../reviews/rating.js'
import { reportJobFailure } from '../plugins/sentry.js'
import { uuidv7 } from '../ids.js'
import { plural } from '../text/plural.js'
import { prepareUserResourceErasure, prepareWeddingResourceErasure } from '../resources/erasure.js'
import { releasePreparedDealResources } from '../resources/commitments.js'
import { readCompletionReminderCandidates } from '../wedding/completion.js'
import { readMenuPoll } from '../wedding/menu.js'
import type { Role } from '../wedding/access.js'
import { createTelegramSender } from '../telegram/bot.js'
import { cleanupTelegramGuestNotices, sendDueTelegramGuestNotices } from '../telegram/guest-notices.js'
import { DELETE_OLD_SMS_RESERVATIONS } from '../auth/sms-budget.js'
import { processRecoveryRequests } from './recovery-requests.js'
import { sendDueRecoveryMail } from './recovery-mail.js'
import { createRecoveryMailGateway } from './recovery-mail-gateway.js'

/**
 * Фоновые задачи — BullMQ на том же Redis (раздел 5 плана).
 *
 * Расписание живёт в очереди, а не в системном cron: очередь одна и деплой
 * один, а cron пришлось бы настраивать отдельно на каждой машине и он
 * запустил бы задачу на всех сразу.
 *
 * Каждая задача идемпотентна: повтор — no-op. Это не роскошь, а условие
 * работы очереди с повторами при падении.
 */
const QUEUE = 'tili'

export interface JobStats {
  push: { sent: number; dropped: number }
  cleaned: Record<string, number>
  holds: number
}

/** Уборка просроченного. Всё, что чистится, чистится по времени жизни. */
export async function cleanup(app: FastifyInstance): Promise<Record<string, number>> {
  const db = app.db!
  const out: Record<string, number> = {}
  const drop = async (name: string, sql: string) => {
    const res = await db.query(sql)
    out[name] = res.rowCount ?? 0
  }
  await drop('otp_codes', DELETE_OLD_SMS_RESERVATIONS)
  await drop('idempotency_keys', "delete from idempotency_keys where created_at < now() - interval '1 day'")
  await drop('chat_message_revisions', "delete from chat_message_revisions where edited_at <= statement_timestamp() - interval '720 hours'")
  // Account withdrawal and delivery can hold these rows. Expiry can wait for
  // the next pass. Use the tuple IDs only within the statement that locks them.
  for (const table of ['account_recovery_challenges', 'account_recovery_mail', 'account_recovery_limits', 'account_recovery_requests']) {
    await drop(table, `with expired as (
      select ctid from ${table} where expires_at <= statement_timestamp() for update skip locked
    )
    delete from ${table} as item using expired where item.ctid = expired.ctid`)
  }
  if (app.appConfig.telegramGuest) await cleanupTelegramGuestNotices(db)
  /* Срок refresh — 30 дней (ревью 015). Аккаунты, на которых сейчас
   * меняется доступ, оставляем следующему проходу. */
  await drop(
    'sessions_expired',
    `with accounts as (
       select u.id from users u
       where exists (
         select 1 from sessions s where s.user_id = u.id and s.revoked_at is null
           and s.last_used_at < statement_timestamp() - interval '30 days'
       )
       order by u.id for update of u skip locked
     )
     update sessions s set revoked_at = statement_timestamp()
       from accounts a where s.user_id = a.id and s.revoked_at is null
         and s.last_used_at < statement_timestamp() - interval '30 days'`,
  )
  await drop(
    'sessions',
    "delete from sessions where revoked_at is not null and revoked_at < now() - interval '90 days'",
  )
  // Мягко удалённый аккаунт живёт 30 дней (План §19.1) — потом насовсем.
  out['users'] = await eraseDeletedUsers(app)
  /* Прочитанное уведомление старше 90 дней никому не нужно, а таблица
   * растёт от каждого сообщения в чате. Это ERR-0041 в другом месте:
   * журнал рассылок рос ровно так же. Непрочитанное не трогаем — человек
   * его ещё не видел. Отменённые task-уведомления тоже удаляются через
   * 90 дней: они скрыты из inbox, но до этого сохраняют потраченный push-лимит. */
  await drop(
    'notifications',
    "delete from notifications where (read_at is not null and read_at < now() - interval '90 days') or cancelled_at < now() - interval '90 days'",
  )
  /* Архив отменённых свадеб — отдельным изолированным шагом.
   *
   * Остальная уборка выше — это `delete` по времени жизни, безобидные сами по
   * себе. Здесь удаляется проект целиком, запросов несколько, и любой из них
   * может упасть на чужой блокировке. Без изоляции такое падение унесло бы с
   * собой и уборку кодов, и ключи идемпотентности: они идут одним списком.
   */
  out['weddings_purged'] = 0
  const pass = startPass('cleanup')
  await isolated(app, pass, {}, 'не удалось убрать отменённые свадьбы из архива', async () => {
    const purged = await purgeArchivedWeddings(app)
    out['weddings_purged'] = purged
    // Число за проход — в лог: без него удаление сотен проектов не оставляет
    // следа нигде, кроме самих строк, которых уже нет (FR-008).
    if (purged > 0) app.log.info({ purged }, 'уборка архива: отменённые свадьбы удалены')
  })
  if (app.managedMedia && app.appConfig.mediaStorage) {
    await isolated(app, pass, {}, 'не удалось выполнить очистку управляемых фотографий', async () => {
      const media = await app.managedMedia!.collect()
      out['media_objects_removed'] = media.removed
      out['media_objects_failed'] = media.failed
    })
  }
  reportPass(app, pass)
  return out
}

/**
 * Отменённая свадьба хранится ограниченный срок, потом удаляется насовсем.
 *
 * План §19.1 обещает 12 месяцев, а лежала она бессрочно
 * (`RELEASE-BLOCKERS.md` №10): персональные данные полутора сотен гостей —
 * телефоны, имена, диеты — оставались в базе навсегда после свадьбы, которой
 * не было. Срок — `WEDDING_ARCHIVE_DAYS`, не меньше 30 дней.
 *
 * Убираются ТОЛЬКО отменённые: `archived_at` сам по себе ничего не решает —
 * состоявшийся проект хранится бессрочно (План §18.5 п. 4).
 *
 * Партия — сотня за проход, как у `eraseDeletedUsers`: один `delete` на
 * тысячи свадеб держал бы блокировки на половине таблиц минутами.
 *
 * Транзакция — на КАЖДУЮ свадьбу, а не на партию, и тоже как у
 * `eraseDeletedUsers`. Общая транзакция означала «одна плохая свадьба —
 * и уборки нет вовсе»: сбой откатывал всю партию, `isolated()` глотал
 * ошибку, а первая по `archived_at` свадьба возвращалась в выборку
 * следующего прохода и блокировала архив навсегда.
 *
 * Занятость подрядчика снимается ЯВНО, до удаления: `vendor_busy_dates.deal_id`
 * стоит `ON DELETE SET NULL`, и каскад оставил бы дату занятой навсегда —
 * с обнулённой ссылкой её не нашёл бы уже никто, включая самого подрядчика.
 *
 * Отзывы — и пары, и гостя — уборку переживают: это история подрядчика, а
 * не свадьбы. `reviews.wedding_id`, `reviews.deal_id` и `reviews.guest_id`
 * (гость уходит каскадом вместе со свадьбой) стоят `ON DELETE SET NULL`, и
 * `CHECK reviews_key_matches_source` после миграции 1760500000000 (фича 014,
 * решение владельца) сделку у отзыва пары больше не требует. До неё отзыв
 * пары удалялся здесь заранее — иначе каскад упирался в проверку и падала
 * вся партия (ERR-0209); рейтинг подрядчика от уборки теперь не меняется,
 * пересчитывать нечего. То же при стирании аккаунта ниже.
 */
export async function purgeArchivedWeddings(app: FastifyInstance): Promise<number> {
  const db = app.db!
  const days = app.appConfig.weddingArchiveDays
  const { rows } = await db.query<{ id: string; cancelled_at: Date; archived_at: Date }>(
    `select id, cancelled_at, archived_at from weddings
      where cancelled_at is not null and archived_at < now() - make_interval(days => $1)
      order by archived_at limit 100`,
    [days],
  )
  let purged = 0
  for (const row of rows) {
    try {
      /* Транзакция на свадьбу: между записью в журнал и удалением не должно
       * быть состояния «свадьбы нет, а следа не осталось» — и наоборот.
       *
       * Первый запрос транзакции — блокировка САМОЙ свадьбы (F6-g, V-1, V-4):
       * без неё два одновременных прохода видят одну и ту же строку в своей
       * (нелокирующей) выборке выше и оба пишут след + удаляют — один след
       * остаётся, другой лишний (двойной `wedding.purged`). С блокировкой
       * второй проход ждёт первого, а после ждёт — либо блокировка уже не
       * встречает свадьбы вовсе (сосед её убрал первым, F6-g2): тогда свой
       * след не пишется и `purged` не растёт — уборка не лжёт о том, что не
       * сделала. */
      const ok = await db.tx(async (client) => {
        await prepareLegacyCalendarScope(client, { weddingIds: [row.id], mode: 'erase' })
        const { rows: current } = await client.query<{cancelled_at:Date;archived_at:Date}>(
          `select cancelled_at,archived_at from weddings where id=$1 and cancelled_at is not null
            and archived_at<now()-make_interval(days=>$2) for update`,
          [row.id,days],
        )
        if (!current[0]) return false
        const resources=await prepareWeddingResourceErasure(client,row.id)
        for(const scope of resources)await releasePreparedDealResources(client,scope,'wedding_erased')
        const erasedDays = (await client.query<{ id: string }>(`select b.id from vendor_busy_dates b
          where b.source='deal' and (b.deal_id in(select id from deals where wedding_id=$1)
            or exists(select 1 from legacy_day_groups g where g.day_id=b.id and g.wedding_id=$1))
            and not exists(select 1 from legacy_day_groups g where g.day_id=b.id and g.wedding_id is distinct from $1::uuid)
          order by b.id for update`, [row.id])).rows.map(day => day.id)
        /* `actor_id` пустой: уборку делает платформа, а не человек, и записать
         * сюда чьё-то имя значило бы соврать в журнале. Колонка это допускает. */
        await client.query(
          `insert into audit_log (actor_id, action, entity, entity_id, diff)
           values (null, 'wedding.purged', 'wedding', $1, $2)`,
          [row.id, JSON.stringify({ cancelledAt: current[0].cancelled_at, archivedAt: current[0].archived_at })],
        )
        // Каскад по `weddings.id` уносит участников, гостей, сделки, слоты,
        // чаты, задачи — все двадцать три таблицы свадьбы.
        await client.query('delete from weddings where id = $1', [row.id])
        await client.query(`delete from vendor_busy_dates where id=any($1::uuid[]) and source='deal'
          and not exists(select 1 from weddings where id=$2)`, [erasedDays, row.id])
        return true
      })
      if (ok) purged += 1
    } catch (err) {
      // Сбой на одной свадьбе не останавливает остальные: ошибка в лог с
      // идентификатором — иначе искать её было бы негде.
      app.log.error({ err, weddingId: row.id }, 'не удалось убрать отменённую свадьбу из архива')
    }
  }
  return purged
}

/**
 * Стирание аккаунта через 30 дней после мягкого удаления (152-ФЗ, План §19.1).
 *
 * Голый `delete from users` здесь стоял с этапа 1 и не прошёл бы ни у кого,
 * кто хоть раз выдавал приглашение: три внешних ключа без каскада —
 * `invites.created_by`/`accepted_by`, `weddings.cancel_requested_by`,
 * `deals.vendor_id` — роняли запрос, а с ним и всю остальную уборку (она
 * идёт одним списком). Хуже второе: `weddings.owner_id` каскадный, и
 * стирание одного партнёра сносило бы свадьбу целиком у второго — гостей,
 * сделки, переписку. Найдено аудитом 2026-09-06 по графу внешних ключей.
 *
 * Поэтому по шагам, в транзакции на человека:
 *   1. свадьбы, где он владелец, переходят живому партнёру с ролью «пара»
 *      (нет партнёра — свадьба уходит вместе с ним, это его данные);
 *   2. у свадеб, которые уходят с ним, заранее снимается занятость
 *      подрядчиков по сделкам — см. ниже;
 *   3. ссылки на него в приглашениях и запросе отмены обнуляются;
 *   4. его сделки как подрядчика остаются паре историей — с именем
 *      исполнителя и без ссылки на анкету (`deals_has_performer` держит);
 *   5. сам аккаунт удаляется — остальное уносит каскад.
 * Сбой на одном человеке не останавливает остальных: ошибка в лог, дальше.
 *
 * Шаг 2 — по той же причине, что в архиве: `vendor_busy_dates.deal_id`
 * стоит `SET NULL`, и дата осталась бы занятой призраком навсегда (R-221
 * требует пройти по всем удалениям родителя). Отзывы пары здесь тоже
 * удалялись — «SET NULL против CHECK», ERR-0209, D5-01/D6-04: каскад
 * `weddings → deals` обнулял `reviews.deal_id`, проверка откатывала
 * транзакцию, и аккаунт не стирался никогда. После миграции 1760500000000
 * (фича 014) проверка сделку у отзыва пары не требует, отзыв остаётся
 * подрядчику историей.
 */
export async function eraseDeletedUsers(app: FastifyInstance): Promise<number> {
  const db = app.db!
  const { rows } = await db.query<{ id: string; phone: string }>(
    `select id, phone from users
      where deleted_at <= statement_timestamp() - make_interval(days => $1::int)
      order by deleted_at limit 100`,
    [RESTORE_WINDOW_DAYS],
  )
  let erased = 0
  for (const { id, phone } of rows) {
    try {
      const removed = await db.tx(async (client) => {
        await lockOtpPhone(client, phone)
        // Аккаунт мог восстановиться, пока уборка ждала завершения входа.
        const current = await client.query(
          `select 1 from users where id = $1 and phone = $2
            and deleted_at <= clock_timestamp() - make_interval(days => $3::int)`,
          [id, phone, RESTORE_WINDOW_DAYS],
        )
        if (!current.rowCount) return false
        await eraseUser(client, id)
        return true
      })
      if (removed) erased += 1
    } catch (err) {
      app.log.error({ err, userId: id }, 'не удалось стереть аккаунт')
    }
  }
  return erased
}

/**
 * Стирание одного аккаунта — шаги из `eraseDeletedUsers`, в транзакции
 * вызывающего. Вынесено, потому что дверей две: ежечасная уборка и вход по
 * телефону, чья строка старше окна восстановления (фича 014, A18): до прохода
 * уборки такой вход выдавал токены, с которыми каждый запрос отвечал 401
 * «Аккаунт удалён», — SMS потрачена, войти нельзя. Вход стирает строку сразу
 * тем же путём и заводит аккаунт заново.
 */
export async function eraseUser(client: Queryable, id: string, preserveOtpCodeId: string | null = null): Promise<void> {
  const resources=await prepareUserResourceErasure(client,id)
  /* 019/T039: request is the response mutex. Lock all vendor requests before
   * the user cascade so account erasure and an offer reply use one order. */
  const { rows: ownedVendors } = await client.query<{ id: string }>(
    'select id from vendors where user_id = $1',
    [id],
  )
  for (const vendor of ownedVendors) {
    await client.query('select id from offer_requests where vendor_id = $1 order by id for update', [vendor.id])
    await client.query(
      `delete from offers o using offer_requests r
        where o.request_id = r.id and r.vendor_id = $1`,
      [vendor.id],
    )
    await client.query(
      `update offer_requests
          set status = 'closed', close_reason = 'vendor_erased', closed_at = coalesce(closed_at, now())
        where vendor_id = $1 and status = 'open'`,
      [vendor.id],
    )
  }
  /* Наследник — живой партнёр, а если такого нет — партнёр, мягко удалённый
   * в своём 30-дневном окне: он ещё может вернуться входом (`auth.ts`), и
   * свадьба должна дождаться его, а не уйти каскадом вместе с первым
   * стёртым (ревью 015). Не вернётся — уборка дойдёт и до него, и тогда
   * свадьба уйдёт с ним, как положено. */
  await client.query(
    `update weddings w set owner_id = heir.user_id
       from (select distinct on (m.wedding_id) m.wedding_id, m.user_id
               from wedding_members m join users u on u.id = m.user_id
              where m.role = 'couple' and m.user_id <> $1
                and (u.deleted_at is null or u.deleted_at > now() - interval '30 days')
              order by m.wedding_id, (u.deleted_at is not null), m.joined_at) heir
      where w.owner_id = $1 and heir.wedding_id = w.id`,
    [id],
  )
  /* Retained heir weddings are excluded. Capture the exact physical identities
   * before parent erasure, then release only after that parent really vanished. */
  const erasedDays = (await client.query<{ id: string; wedding_id: string }>(`select distinct b.id,w.id wedding_id
    from weddings w join vendor_busy_dates b on b.source='deal' and (
      b.deal_id in(select d.id from deals d where d.wedding_id=w.id)
      or exists(select 1 from legacy_day_groups g where g.day_id=b.id and g.wedding_id=w.id))
    where w.owner_id=$1 and not exists(select 1 from legacy_day_groups g
      where g.day_id=b.id and g.wedding_id is distinct from w.id) order by b.id,w.id`, [id])).rows
  await client.query(`update invites set created_by = null,
    revoked_at = case when accepted_at is null and expires_at > now() then coalesce(revoked_at, now()) else revoked_at end
    where created_by = $1`, [id])
  await client.query('update invites set accepted_by = null where accepted_by = $1', [id])
  await client.query(
    'update weddings set cancel_requested_by = null, cancel_requested_at = null where cancel_requested_by = $1',
    [id],
  )
  await client.query(
    `update deals d set vendor_id = null, external_name = 'Удалённый подрядчик'
       from vendors v where v.id = d.vendor_id and v.user_id = $1`,
    [id],
  )
  for(const scope of resources)await releasePreparedDealResources(client,scope,'vendor_erased')
  /* Idempotency responses are a one-day transport cache, not archive
   * data. Scheduled cleanup runs this before hard erasure; stale-account
   * login can call eraseUser directly, so enforce the same TTL here too.
   * Never match/delete live caches by free-form names. */
  await client.query("delete from idempotency_keys where created_at < now() - interval '1 day'")
  /* OTP rows are not FK-linked to users, but still contain the phone.
   * A stale-account login must keep only the code currently being verified;
   * scheduled/final erasure keeps none. */
  await client.query(
    `delete from otp_codes
      where phone = (select phone from users where id = $1)
        and ($2::text is null or id::text <> $2)`,
    [id, preserveOtpCodeId],
  )
  await client.query('delete from users where id = $1', [id])
  for (const day of erasedDays) await client.query(`delete from vendor_busy_dates
    where id=$1 and source='deal' and not exists(select 1 from weddings where id=$2)`, [day.id, day.wedding_id])
  await client.query('select legacy_calendar_bounds_scrub_erased_person($1::uuid)', [id])
}

/**
 * Страховка на истечение брони.
 *
 * Основной путь — ленивый: `expireHolds` вызывается при чтении сделок
 * и бюджета. Но пара может не открывать приложение неделями, а дата у
 * подрядчика всё это время занята. Ежечасный проход снимает такие брони
 * независимо от того, зашёл ли кто-нибудь.
 */
export async function expireStaleHolds(app: FastifyInstance): Promise<number> {
  // Each wedding gets its complete sorted prefix before any root mutation.
  // Conditional UPDATE after the wait makes concurrent sweeps idempotent.
  const weddings = (await app.db!.query<{ wedding_id: string }>(`select distinct wedding_id from deals
    where state='negotiating' and negotiating_until is not null and negotiating_until<=now() order by wedding_id`)).rows
  let expired = 0
  for (const wedding of weddings) expired += await app.db!.tx(async client => {
    await prepareLegacyCalendarScope(client, { weddingIds: [wedding.wedding_id] })
    const { rows } = await client.query<{ id: string }>(`update deals set state='candidate',negotiating_until=null
      where wedding_id=$1 and state='negotiating' and negotiating_until is not null and negotiating_until<=now()
      returning id`, [wedding.wedding_id])
    for (const row of rows) await client.query(`insert into deal_events(id,deal_id,from_state,to_state,note)
      values($1,$2,'negotiating','candidate','истёк срок мягкой брони')`, [uuidv7(), row.id])
    return rows.length
  })
  return expired
}

/**
 * Чат дня X открылся — об этом надо сказать.
 *
 * Ленивая проверка `opens_at <= now()` открывает чат, но никого не зовёт:
 * человек узнает об этом, только если сам зайдёт. Задача раздела 5 как раз
 * про «шлёт push участникам».
 *
 * Отметка `opened_notified_at` обязательна: без неё ежечасная задача звала
 * бы в чат каждый час до самой свадьбы.
 */
export async function announceOpenedDayChats(app: FastifyInstance): Promise<number> {
  const db = app.db!
  const { rows } = await db.query<{ id: string; wedding_id: string }>(
    `update chats set opened_notified_at = now()
      where kind = 'day' and opens_at is not null and opens_at <= now() and opened_notified_at is null
      returning id, wedding_id`,
  )
  const pass = startPass('dayx-open')
  for (const chat of rows) {
    await isolated(app, pass, { chatId: chat.id }, 'не удалось объявить открытие чата дня X', () =>
      notifyWedding(db, chat.wedding_id, null, {
        kind: 'system',
        title: 'Чат дня X открыт',
        body: 'Команда теперь на связи — можно писать; гости пишут в него по своей ссылке',
        link: `/chats/${chat.id}`,
        // День X критичен: тихие часы его не держат.
        critical: true,
      }),
    )
  }
  reportPass(app, pass)
  return rows.length
}

/**
 * Одна строка списка — одна попытка.
 *
 * Все задачи ниже устроены одинаково: сначала пометить строки как
 * обработанные (`returning`), потом пройти по ним и разослать. Без изоляции
 * первый же сбой — стёртый между выборкой и записью пользователь, упавшая
 * вставка уведомления — выбрасывал исключение из цикла, а помеченные строки
 * после него не получали ничего и уже никогда: повтор задачи их не видит.
 * Найдено аудитом 2026-09-07: `weeklyDigest` падал на внешнем ключе
 * `digest_sent`, когда `eraseDeletedUsers` стирал аккаунт параллельно.
 * Сбой уходит в лог со своим ключом, остальные строки идут дальше.
 *
 * Сбои при этом СЧИТАЮТСЯ по проходу (`Pass`), и итог уходит в Sentry:
 * помеченные строки повтор задачи уже не увидит (R-199), и систематический
 * сбой — `notify()` падает у всех — раньше не доходил никуда: задача была
 * «успешна», события сделок за проход помечены и потеряны, а обнаружилось бы
 * это через сутки по тому, что перестали приходить push (D4-12).
 */
interface Pass {
  job: string
  total: number
  failed: number
}

const startPass = (job: string): Pass => ({ job, total: 0, failed: 0 })

async function isolated(
  app: FastifyInstance,
  pass: Pass,
  context: Record<string, string>,
  message: string,
  fn: () => Promise<unknown>,
): Promise<boolean> {
  pass.total += 1
  try {
    await fn()
    return true
  } catch (err) {
    pass.failed += 1
    app.log.error({ err, ...context }, message)
    return false
  }
}

/** Итог прохода: были сбои — инцидент с числом, как у падения задачи целиком. */
function reportPass(app: FastifyInstance, pass: Pass): void {
  if (pass.failed === 0) return
  const summary = `${pass.job}: ${pass.failed} из ${pass.total} строк не обработаны — см. лог задачи`
  app.log.error({ opsEvent: 'job_failure', job: pass.job, failed: pass.failed, total: pass.total }, 'фоновая задача прошла со сбоями')
  reportJobFailure(pass.job, new Error(summary))
}

/**
 * Напоминание за 12 часов до конца мягкой брони.
 *
 * Без него пара узнаёт об истечении постфактум — дата уже свободна, и её
 * успел занять кто-то другой. Раздел 5 называет это отдельной задачей.
 */
export async function remindExpiringHolds(app: FastifyInstance): Promise<number> {
  const db = app.db!
  const { rows } = await db.query<{ id: string; wedding_id: string }>(
    `update deals set hold_reminded_at = now()
      where state = 'negotiating' and hold_reminded_at is null
        and negotiating_until is not null
        and negotiating_until between now() and now() + interval '12 hours'
      returning id, wedding_id`,
  )
  const pass = startPass('holds')
  for (const deal of rows) {
    await isolated(app, pass, { dealId: deal.id }, 'не удалось напомнить об истечении брони', () =>
      notifyWedding(
        db,
        deal.wedding_id,
        null,
        {
          kind: 'deal',
          title: 'Бронь скоро истечёт',
          body: 'Осталось меньше 12 часов — подтвердите или отпустите дату',
          /* Со сделкой, а не «куда-то в сделки»: экран открывается по её
             идентификатору, и без него нажатие уводило бы в общий список. */
          link: `/deal/${deal.id}`,
          // Деньги и дата: ждать утра нельзя, к утру дату займут.
          critical: true,
        },
        new Date(),
        false,
        // Сделки по §18.6 — новость пары; помощнику и координатору они не адресованы.
        DEAL_AUDIENCE,
      ),
    )
  }
  reportPass(app, pass)
  return rows.length
}

/**
 * Еженедельный дайджест дедлайнов.
 *
 * ОДНО уведомление с задачами недели, а не по одному на задачу (План §18.6):
 * десять писем про десять дел человек не читает, он их выключает.
 */
export async function weeklyDigest(app: FastifyInstance): Promise<number> {
  const db = app.db!
  /* Уже получившие дайджест этой недели и удалённые аккаунты отсекаются в
   * выборке: иначе каждый повтор задачи перебирал бы всех подряд и ставил
   * `on conflict do nothing` на каждого — на тысячах строк это минуты. */
  const { rows } = await db.query<{ user_id: string; week: string; tasks: string }>(
    `select m.user_id,
            to_char(now(), 'IYYY-IW') as week,
            count(*)::text as tasks
       from tasks t
       join wedding_members m on m.wedding_id = t.wedding_id
       join weddings w on w.id = t.wedding_id
       join users u on u.id = m.user_id and u.deleted_at is null
      where t.done_at is null and t.excluded_reason is null and t.due is not null
        and t.due between current_date and current_date + 7
        and w.archived_at is null and w.cancelled_at is null
        and not exists (select 1 from digest_sent d
                         where d.user_id = m.user_id and d.week = to_char(now(), 'IYYY-IW'))
      group by m.user_id`,
  )
  let sent = 0
  const pass = startPass('digest')
  for (const row of rows) {
    const ok = await isolated(app, pass, { userId: row.user_id }, 'не удалось отправить дайджест недели', async () => {
      // Ключ по неделе делает повтор задачи пустым: вторая строка не встанет,
      // и второго дайджеста не будет, сколько раз задачу ни перезапусти.
      const claimed = await db.query(
        'insert into digest_sent (user_id, week) values ($1,$2) on conflict do nothing',
        [row.user_id, row.week],
      )
      if (claimed.rowCount === 0) return false
      await notify(db, {
        userId: row.user_id,
        kind: 'task',
        title: 'Задачи недели',
        body: `На этой неделе ${Number(row.tasks)} ${plural(Number(row.tasks), 'задача', 'задачи', 'задач')} — загляните в чек-лист`,
        link: '/checklist',
      })
      return true
    })
    if (ok) sent += 1
  }
  reportPass(app, pass)
  return sent
}

/**
 * Кому из команды идут события сделок: только паре. §18.6 адресует сделки
 * паре и подрядчику; помощник и координатор не видят денег нигде (§6), а
 * журнал сделки несёт суммы — «Сумма изменена: 50 000 ₽ → 80 000 ₽» — и
 * свободный текст пары. Подрядчик сделки получает своё отдельно.
 */
const DEAL_AUDIENCE = ['couple'] as const

/** Человеческое название состояния сделки — в тексте уведомления. */
const STATE_TITLE: Record<string, string> = {
  candidate: 'Сделка вернулась к статусу «Не связывались»',
  contacted: 'Подрядчику написали',
  negotiating: 'Дата под мягкой бронью',
  booked: 'Дата забронирована',
  paid_deposit: 'Аванс получен',
  done: 'Сделка закрыта',
  cancelled: 'Сделка отменена',
}

/**
 * Уведомления о сменах статуса сделки — по журналу, а не по коду перехода.
 *
 * Состояние меняется в четырёх местах: правка сделки, бронь слота, свой
 * подрядчик, истечение брони фоновой задачей. Вызов рассылки в каждом —
 * это четыре места, где о ней можно забыть, и одно из них уже забыли:
 * истечение брони не сообщало никому, хотя раздел 5 требует «push паре
 * и подрядчику».
 *
 * Каждый переход и так пишется в `deal_events`. Рассылаем по журналу:
 * один путь на все четыре, отметка `notified_at` делает повтор пустым.
 */
export async function announceDealEvents(app: FastifyInstance, limit = 200): Promise<number> {
  const db = app.db!
  /* Событие старше двух суток помечается БЕЗ рассылки: push о позавчерашней
   * смене статуса — не новость, а шум. Раньше такие строки не помечались
   * вовсе: простой воркера дольше двух суток (или стенд без Redis) оставлял
   * их в частичном индексе `notified_at is null` навсегда (D4-25). Число —
   * в лог: потерянные уведомления должны быть видны хоть где-то. */
  const stale = await db.query(
    "update deal_events set notified_at = now() where notified_at is null and at <= now() - interval '2 days'",
  )
  if (stale.rowCount) app.log.warn({ stale: stale.rowCount }, 'события сделок старше двух суток помечены без рассылки')

  const { rows } = await db.query<{
    deal_id: string
    wedding_id: string
    vendor_user_id: string | null
    to_state: string
    kind: string
    actor_id: string | null
    note: string | null
  }>(
    `update deal_events e set notified_at = now()
      where e.id in (
        select id from deal_events
         where notified_at is null and at > now() - interval '2 days'
         order by at limit $1
      )
      returning e.deal_id,
                (select d.wedding_id from deals d where d.id = e.deal_id) as wedding_id,
                (select v.user_id from deals d join vendors v on v.id = d.vendor_id
                  where d.id = e.deal_id) as vendor_user_id,
                e.to_state, e.kind, e.actor_id, e.note`,
    [limit],
  )
  const pass = startPass('deal-events')
  for (const event of rows) {
    if (!event.wedding_id) continue
    const item = {
      kind: 'deal' as const,
      /* Смена цены не меняет состояние, и заголовок по состоянию объявил
       * бы «сделка забронирована» на правку сметы. Вид записи в журнале
       * различает эти два события. */
      title: event.kind === 'price' ? 'Изменилась сумма сделки' : (STATE_TITLE[event.to_state] ?? 'Статус сделки изменился'),
      body: event.note ?? 'Загляните в карточку сделки',
      // Та самая сделка, а не список: экран открывается по идентификатору.
      link: `/deal/${event.deal_id}`,
      // Деньги и дата: §18.6 относит сделки к неотключаемым.
      critical: true,
    }
    await isolated(app, pass, { dealId: event.deal_id }, 'не удалось разослать событие сделки', async () => {
      /* Тому, кто сам нажал кнопку, сообщать нечего. Из команды — только паре:
       * `note` несёт суммы («Сумма изменена: 50 000 ₽ → 80 000 ₽») и свободный
       * текст, а помощнику и координатору деньги закрыты везде (D4-02/D1-05). */
      await notifyWedding(db, event.wedding_id!, event.actor_id, item, new Date(), false, DEAL_AUDIENCE)
      /* Подрядчик ЭТОЙ сделки, а не «все забронированные на свадьбе».
       * Снятая мягкая бронь — новость того, чью дату держали, и состояние
       * сделки к этому моменту уже не `booked`: фильтр по забронированным
       * отсёк бы ровно тот случай, ради которого уведомление и нужно. */
      if (event.vendor_user_id && event.vendor_user_id !== event.actor_id) {
        await notify(db, { ...item, userId: event.vendor_user_id })
      }
    })
  }
  reportPass(app, pass)
  return rows.length
}

/**
 * Сводка по ответам гостей — раз в день, а не письмо на каждое «приду».
 *
 * §18.6 так и записано: «RSVP гостя → паре сводка 1/день». На свадьбе
 * полторы сотни гостей, и уведомление на каждый ответ — это способ
 * заставить пару выключить уведомления совсем.
 */
export async function rsvpDigest(app: FastifyInstance): Promise<number> {
  const db = app.db!
  const { rows } = await db.query<{ wedding_id: string; yes: string; no: string }>(
    `select w.id as wedding_id,
            count(*) filter (where g.rsvp = 'yes')::text as yes,
            count(*) filter (where g.rsvp = 'no')::text as no
       from guests g join weddings w on w.id = g.wedding_id
      where g.rsvp_at is not null and g.rsvp_at > now() - interval '1 day'
        and w.archived_at is null and w.cancelled_at is null
      group by w.id`,
  )
  const pass = startPass('rsvp-digest')
  /* Ключ задачи на свадьбу и сутки: без него два одновременных прохода
   * фоновых задач (перезапуск, два экземпляра сервера) рассылают одну и ту же
   * сводку дважды — всей команде свадьбы (F-RL3-03, ревью 016). Тот же
   * приём, что у `after:` и `catering:` ниже: первый вставивший ключ и шлёт. */
  const day = new Date().toISOString().slice(0, 10)
  for (const row of rows) {
    await isolated(app, pass, { weddingId: row.wedding_id }, 'не удалось отправить сводку ответов гостей', async () => {
      if (!(await claimJobKey(db, `rsvp:${row.wedding_id}:${day}`))) return false
      return notifyWedding(db, row.wedding_id, null, {
        kind: 'guest',
        title: 'Ответы гостей за сутки',
        body: `Придут: ${row.yes}. Не смогут: ${row.no}.`,
        link: '/guests',
      })
    })
  }
  reportPass(app, pass)
  return rows.length
}

/**
 * Ключ задачи раздела 5 (`after:{weddingId}:{step}`, `catering:{weddingId}:{date}`).
 * Первый, кто вставил ключ, и рассылает; повтор задачи получает `false` и
 * молчит — тот же приём, что `digest_sent`, только одна таблица на все ключи.
 */
async function claimJobKey(db: Queryable, key: string): Promise<boolean> {
  const res = await db.query('insert into job_marks (key) values ($1) on conflict do nothing', [key])
  return (res.rowCount ?? 0) > 0
}

/** The caller holds the wedding lock. Lock recipient rows before taking sorted push quota locks. */
async function lockJobWeddingRecipients(client: Queryable, weddingId: string, roles: readonly Role[]) {
  const { rows: recipients } = await client.query<{ id: string; tz: string | null; quota_key: number }>(`
    select u.id,w.tz,hashtext(u.id::text) as quota_key
      from wedding_members m join users u on u.id=m.user_id and u.deleted_at is null
      join weddings w on w.id=m.wedding_id
     where m.wedding_id=$1 and m.role=any($2::text[])
     order by u.id for share of u,m`, [weddingId, roles])
  if (recipients.length > 0) {
    await client.query(`
      select user_id from notification_prefs where user_id=any($1::uuid[])
      order by user_id for share`, [recipients.map(recipient => recipient.id)])
  }
  return recipients.sort((a,b) => a.quota_key-b.quota_key)
}

/**
 * «После свадьбы» (раздел 5, План §18.5): отзывы на +1…+7, альбом на +3…+7
 * (только когда гости что-то прислали — напоминать о пустом альбоме нечем),
 * итоги на +14…+21, годовщина — в тот же день каждый год.
 *
 * Окна, а не точные дни: воркер мог стоять сутки (стенд без Redis, деплой),
 * и «ровно +1» пропал бы навсегда. Ключ шага держит один раз на свадьбу.
 * Получатель — пара: отзывы и итоги пишет она (§6, деньги и оценки — не
 * помощнику).
 */
export async function afterWedding(app: FastifyInstance): Promise<number> {
  const db = app.db!
  const candidates = await readCompletionReminderCandidates(db)
  const pass = startPass('after')
  let sent = 0
  for (const candidate of candidates) {
    let committed = 0
    const ok = await isolated(app, pass, { weddingId: candidate.id }, 'не удалось обработать план завершения', async () => {
      committed = await db.tx(async client => {
        // Event and timeline writers take the same wedding lock before mutation.
        await client.query('select id from weddings where id=$1 for update', [candidate.id])
        const [w] = await readCompletionReminderCandidates(client, candidate.id)
        if (!w) return 0
        const steps: { step: string; item: Omit<Parameters<typeof notify>[1], 'userId'> }[] = []
        if (w.days >= 1 && w.days <= 7 && w.deals) {
          steps.push({
            step: 'reviews',
            item: {
              kind: 'system',
              title: 'Свадьба прошла — оцените команду',
              body: 'Закройте сделки и оставьте отзывы подрядчикам: их увидят следующие пары',
              link: '/after',
            },
          })
        }
        if (w.days >= 3 && w.days <= 7 && w.photos > 0) {
          const n = w.photos
          steps.push({
            step: 'album',
            item: {
              kind: 'guest',
              title: 'Гости прислали кадры',
              body: `В альбоме ${n} ${plural(n, 'кадр', 'кадра', 'кадров')} — одобрите, что показывать всем`,
              link: '/album',
            },
          })
        }
        if (w.days >= 14 && w.days <= 21) {
          steps.push({
            step: 'results',
            item: {
              kind: 'system',
              title: 'Итоги свадьбы',
              body: 'Что получилось, сколько потрачено и кого стоит порекомендовать — всё собрано на одном экране',
              link: '/after',
            },
          })
        }
        if (w.anniversary && w.years >= 1) {
          steps.push({
            step: `anniversary:${w.years}`,
            item: {
              kind: 'system',
              title: `С годовщиной — ${w.years} ${plural(w.years, 'год', 'года', 'лет')}!`,
              body: 'Ваша свадьба и её альбом по-прежнему здесь',
              link: '/home',
            },
          })
        }
        if (steps.length === 0) return 0
        const recipients = await lockJobWeddingRecipients(client, w.id, ['couple'])
        if (recipients.length === 0) return 0
        const now = new Date()
        let placed = 0
        for (const { step, item } of steps) {
          if (!await claimJobKey(client, `after:${w.id}:${step}`)) continue
          for (const recipient of recipients) await notify(client, { ...item, userId: recipient.id }, now, recipient.tz)
          placed += 1
        }
        return placed
      })
    })
    if (ok) sent += committed
  }
  reportPass(app, pass)
  return sent
}

/**
 * Сводка кейтерингу (раздел 5): за 14 и за 7 дней до даты — порции, блюда
 * по опросу, диеты и трансфер. План обещал вебхук или письмо кейтерингу;
 * ни отправителя писем (№13), ни адресов кейтерингов у нас нет — сводка
 * уходит паре и координатору уведомлением со ссылкой на экран меню, откуда
 * её и передают. Второй срез (−7) — «новая версия сводки» из плана: ответы
 * гостей к тому времени меняются.
 */
export async function cateringSummary(app: FastifyInstance): Promise<number> {
  const db = app.db!
  const { rows } = await db.query<{ id: string }>(
    `select id from weddings
      where date in (current_date + 14, current_date + 7)
        and archived_at is null and cancelled_at is null`,
  )
  const pass = startPass('catering')
  let sent = 0
  for (const { id } of rows) {
    await isolated(app, pass, { weddingId: id }, 'не удалось отправить сводку кейтерингу', async () => {
      const placed = await db.tx(async client => {
        const { rows: [w] } = await client.query<{ date: string; days: number }>(
          `select to_char(date,'YYYY-MM-DD') as date,date-current_date as days from weddings
            where id=$1 and date in (current_date + 14, current_date + 7)
              and archived_at is null and cancelled_at is null for update`,
          [id],
        )
        if (!w) return false
        const recipients = await lockJobWeddingRecipients(client, id, ['couple', 'coordinator'])
        if (recipients.length === 0 || !await claimJobKey(client, `catering:${id}:${w.date}:${w.days}`)) return false

        const { expectedPortions, options } = await readMenuPoll(client, id)
        const { rows: [counts] } = await client.query<{ dietary: number; transfer: number }>(
          `select count(*) filter (where diet is not null or coalesce(diet_note ~ '[^[:space:]]',false))::int as dietary,
                  count(*) filter (where transfer='need')::int as transfer
             from guests where wedding_id=$1 and rsvp='yes'`,
          [id],
        )
        const dishes = options.filter(option => option.confirmedVotes > 0)
          .map(option => `${option.name} — ${option.confirmedVotes}`).join(', ')
        const parts = [
          `Порций: ${expectedPortions}`,
          dishes ? `по опросу: ${dishes}` : 'опрос меню без ответов',
          `особое питание: ${counts!.dietary}`,
          `трансфер нужен: ${counts!.transfer}`,
        ]
        const item = {
          kind: 'system',
          title: w.days === 14 ? 'Сводка для кейтеринга' : 'Сводка для кейтеринга — свежая версия',
          body: `${parts.join(' · ')}. Передайте кейтерингу с экрана меню`,
          link: `/wedding/catering?wedding=${id}`,
        } as const
        const now = new Date()
        for (const recipient of recipients) await notify(client, { ...item, userId: recipient.id }, now, recipient.tz)
        return true
      })
      if (placed) sent += 1
    })
  }
  if (pass.failed > 0) throw new Error(`Не обработана сводка кейтеринга для ${pass.failed} из ${pass.total} свадеб`)
  return sent
}

async function runTick(app: FastifyInstance, name: string): Promise<unknown> {
  if (!app.db) return { skipped: 'нет базы' }
  if (name === 'account-recovery') {
    const recovery = app.appConfig.accountRecovery
    if (!recovery) return { skipped: 'Резервное восстановление отключено' }
    try {
      const requests = await processRecoveryRequests(app.db, recovery.secret)
      const mail = await sendDueRecoveryMail(app.db, {
        secret: recovery.secret,
        publicWebOrigin: app.appConfig.publicWebOrigin,
        send: createRecoveryMailGateway(recovery.mailGateway),
      })
      if (mail.retry > 0) {
        app.log.warn({ opsEvent: 'account_recovery_mail_retry', count: mail.retry }, 'Почтовый шлюз не принял часть писем восстановления')
      }
      return { requests, mail }
    } catch {
      throw new Error('Не удалось обработать очередь восстановления')
    }
  }
  if (name === 'push') return sendDuePushes(app.db, app.appConfig)
  if (name === 'telegram-guest-notices') return app.appConfig.telegramGuest
    ? sendDueTelegramGuestNotices(app.db, createTelegramSender(app.appConfig.telegramGuest)) : { skipped: 'Telegram не настроен' }
  if (name === 'cleanup') return cleanup(app)
  if (name === 'media-cleanup') return app.appConfig.mediaStorage && app.managedMedia
    ? app.managedMedia.collect() : { skipped: 'media disabled' }
  if (name === 'holds') return { expired: await expireStaleHolds(app), reminded: await remindExpiringHolds(app) }
  if (name === 'dayx-open') return announceOpenedDayChats(app)
  if (name === 'digest') return weeklyDigest(app)
  if (name === 'task-reminders') return sendTaskReminders(app)
  if (name === 'deal-events') return announceDealEvents(app)
  if (name === 'rsvp-digest') return rsvpDigest(app)
  if (name === 'ratings') return recomputeAllRatings(app.db)
  if (name === 'after') return afterWedding(app)
  if (name === 'catering') return cateringSummary(app)
  return { skipped: name }
}

declare module 'fastify' {
  interface FastifyInstance {
    jobs: Queue | null
  }
}

/** Расписание раздела 5. Ключ повтора — имя: вторая такая же не заводится. */
const SCHEDULE: { name: string; every?: number; pattern?: string }[] = [
  // Созревшие push разъезжаются раз в минуту: откладывать дальше значит
  // превращать «сдвинули тайминг» в новость вчерашнего дня.
  { name: 'push', every: 60_000 },
  { name: 'task-reminders', every: 60_000 },
  { name: 'cleanup', every: 60 * 60_000 },
  { name: 'media-cleanup', every: 60_000 },
  // Истечение брони и напоминание за 12 часов — один проход.
  { name: 'holds', every: 60 * 60_000 },
  { name: 'dayx-open', every: 60 * 60_000 },
  // Смена статуса сделки — новость срочная: дата уплывает.
  { name: 'deal-events', every: 60_000 },
  // Ответы гостей — сводкой раз в день, в 10 утра.
  { name: 'rsvp-digest', pattern: '0 10 * * *' },
  /* Затухание рейтинга идёт по времени, а не по событиям: без ночного
   * пересчёта у подрядчика без новых отзывов число застывает навсегда. */
  { name: 'ratings', pattern: '30 3 * * *' },
  // Понедельник, 10:00 — по времени сервера: у дайджеста нет получателя
  // в единственном числе, а значит и «его» таймзоны.
  { name: 'digest', pattern: '0 10 * * 1' },
  // «После свадьбы» — 00:05, как записано в разделе 5; окна шагов прощают простой воркера.
  { name: 'after', pattern: '5 0 * * *' },
  // Сводка кейтерингу — 09:00: паре читать её утром, а не ночью.
  { name: 'catering', pattern: '0 9 * * *' },
]

export async function registerJobs(app: FastifyInstance): Promise<void> {
  const config = app.appConfig
  // В тестах очередь не нужна: она бы стучалась в Redis между прогонами
  // и оставляла повторяющиеся задачи в общей базе.
  if (!config.redisUrl || config.env === 'test') {
    app.decorate('jobs', null)
    return
  }

  const connection = { url: config.redisUrl }
  const queue = new Queue(QUEUE, { connection })
  app.decorate('jobs', queue)

  const worker = new Worker(
    QUEUE,
    async (job: Job) => runTick(app, job.name),
    {
      connection,
      // Падение — три повтора с растущей задержкой (раздел 5), потом
      // задача остаётся в очереди неудачных и видна в отчёте.
      settings: { backoffStrategy: (attempts: number) => [60_000, 300_000, 1_500_000][attempts - 1] ?? 1_500_000 },
    },
  )
  worker.on('failed', (job, err) => {
    // Задачу никто не видит: без отчёта её падение обнаружится по тому,
    // что перестали приходить push — то есть через сутки.
    app.log.error({ err, opsEvent: 'job_failure', job: job?.name }, 'фоновая задача упала')
    reportJobFailure(job?.name ?? 'неизвестная', err)
  })

  /* Планировщик именованный: повторный вызов при рестарте обновляет
   * расписание, а не заводит вторую такую же задачу. Иначе после десяти
   * деплоев уборка шла бы десять раз в час. */
  const schedule = [...SCHEDULE]
  for (const [name, enabled] of [
    ['telegram-guest-notices', config.telegramGuest !== null],
    ['account-recovery', config.accountRecovery !== null],
  ] as const) {
    if (enabled) schedule.push({ name, every: 60_000 })
    else await queue.removeJobScheduler(`repeat:${name}`)
  }
  for (const item of schedule) {
    await queue.upsertJobScheduler(
      `repeat:${item.name}`,
      item.pattern ? { pattern: item.pattern } : { every: item.every! },
      {
        name: item.name,
        opts: { attempts: 3, backoff: { type: 'custom' }, removeOnComplete: 100, removeOnFail: 100 },
      },
    )
  }

  app.addHook('onClose', async () => {
    await worker.close()
    await queue.close()
  })
}
