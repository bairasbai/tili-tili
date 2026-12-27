import type { Db, Queryable } from '../plugins/db.js'
import { uuidv7 } from '../ids.js'
import { deliverAfter, knownTimeZone, localDayBounds } from './quiet.js'
import { planBPushIsUrgent } from './planb-urgency.js'

/**
 * Одна дверь для всех уведомлений.
 *
 * Тихие часы и дневной лимит считаются здесь, а не в каждом месте, откуда
 * приходит новость: иначе первое же уведомление, добавленное на следующем
 * этапе, разбудит человека в три ночи — просто потому, что про правило
 * забыли.
 */
export type NotificationKind = 'deal' | 'chat' | 'task' | 'guest' | 'system'

export interface NewNotification {
  userId: string
  kind: NotificationKind
  title: string
  body: string
  link?: string | null
  /** Legacy caller hint; never authorizes bypass of personal quiet hours. */
  critical?: boolean
  /** Personal task notices never bypass the recipient's quiet hours, even on day X. */
  respectQuietHours?: boolean
  /** Explicit inbox-only information; never wakes the recipient. */
  push?: boolean
  task?: { id: string; version: string; event: 'assignment' | 'reminder'; expiresAt: Date }
}

/** Ordinary push quota, including on the wedding day. */
export const PUSH_LIMIT_PER_DAY = 3

/**
 * На сколько суток вперёд можно раскладывать переполнение.
 *
 * Дальше двух недель push уже не новость, а археология: уведомление
 * остаётся в приложении, но звонить о нём поздно.
 */
export const PUSH_SPILL_DAYS = 14

/** Какая настройка выключает какой вид. `guest` и `system` не выключаются. */
const PREF_COLUMN: Partial<Record<NotificationKind, string>> = {
  deal: 'deals',
  chat: 'chats',
  task: 'tasks',
}

interface Prefs {
  enabled: boolean
  quiet_from: string
  quiet_to: string
  tz: string | null
}

/**
 * @param weddingTz  пояс свадьбы, о которой новость, — запасной, когда в
 *                   профиле пояс не задан. Клиент его не отправляет, и без
 *                   запасного вся страна жила по Москве: паре во Владивостоке
 *                   push молчали весь рабочий день и звонили в два ночи (D4-04).
 */
/**
 * Замок дневного лимита push — по человеку (класс R-271). Двухключевая форма,
 * как `OTP_PHONE_LOCK`: строки, которую можно запереть, ещё нет.
 */
const NOTIFY_LIMIT_LOCK = 4_210_005

/** Пул умеет `tx`, клиент внутри транзакции — нет. Отличаем по этому. */
const hasTx = (db: Queryable): db is Db => typeof (db as Partial<Db>).tx === 'function'

export interface CapturedNotification {
  item: NewNotification; now: Date; tz: string; pushRequested: boolean; startAt: Date
}

/** All quota locks held by one transaction follow PostgreSQL's signed key order. */
export async function lockNotificationQuota(client: Queryable, notices: readonly CapturedNotification[]): Promise<void> {
  const { rows } = await client.query<{ key: number }>(
    'select distinct hashtext(u) as key from unnest($1::text[]) u order by key',
    [notices.filter(notice => notice.pushRequested).map(notice => notice.item.userId)],
  )
  for (const { key } of rows) {
    if (!Number.isInteger(key) || key < -2147483648 || key > 2147483647) throw new Error('Invalid PostgreSQL quota key')
    await client.query('select pg_advisory_xact_lock($1::int,$2::int)', [NOTIFY_LIMIT_LOCK, key])
  }
}

/** Called after the wedding is pinned and before locking the acting principal. */
export async function lockWeddingNotificationAudience(client: Queryable, weddingId: string, actorId: string): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `select u.id from users u
      where u.id=$2 or exists (select 1 from wedding_members m where m.wedding_id=$1 and m.user_id=u.id)
      order by u.id for share`,
    [weddingId, actorId],
  )
  await client.query('select user_id from notification_prefs where user_id=any($1::uuid[]) order by user_id for share',
    [rows.map(row => row.id)])
}

/** Internal capture shared by immediate and explicitly enrolled emitters. */
export async function captureNotification(db: Queryable, item: NewNotification, now: Date,
  weddingTz: string | null, broadcastId?: string): Promise<CapturedNotification | null> {
  const column = PREF_COLUMN[item.kind]
  const { rows } = await db.query<Prefs>(
    `select coalesce(${column ? `p.${column}` : 'true'}, true) as enabled,
            coalesce(p.quiet_from::text, '22:00') as quiet_from,
            coalesce(p.quiet_to::text, '09:00') as quiet_to,
            u.tz
       from users u left join notification_prefs p on p.user_id = u.id
      where u.id = $1 and u.deleted_at is null`,
    [item.userId],
  )
  const prefs = rows[0]
  // A disabled push channel still permits the in-app notice; a deleted user does not.
  if (!prefs) return null

  // Пояс: профиль → свадьба, о которой новость → Москва. Таймзона может быть
  // не указана или испорчена: сервис работает в РФ, считаем по Москве.
  // Уронить уведомление из-за настройки профиля нельзя.
  const tz = knownTimeZone(prefs.tz || weddingTz)
  // Date and a generic critical flag cannot prove a current scoped incident.
  const pushRequested = prefs.enabled && item.push !== false
  const urgent = pushRequested && await planBPushIsUrgent(db, broadcastId, item.userId, now)
  const startAt = deliverAfter(now, tz, { from: prefs.quiet_from, to: prefs.quiet_to }, urgent)


  return { item, now, tz, pushRequested, startAt }
}

/** Internal placement. Enrolled owners already hold the complete sorted key batch. */
export async function placeCapturedNotification(client: Queryable, captured: CapturedNotification,
  keysAlreadyHeld = false): Promise<string> {
  const { item, now, tz, pushRequested, startAt } = captured

    let after = startAt
    let placed = pushRequested
    if (pushRequested) {
      if (!keysAlreadyHeld) await client.query('select pg_advisory_xact_lock($1::int, hashtext($2))', [NOTIFY_LIMIT_LOCK, item.userId])
      /* Лимит считается по УЖЕ ЗАПЛАНИРОВАННЫМ на эти сутки, а не по
       * отправленным: иначе три уведомления, отложенные до утра, утром
       * разбудят человека все три сразу и лимит окажется бумажным.
       *
       * Ищем ближайший день, где место есть, а не переносим на сутки один
       * раз: при десяти новостях единственный сдвиг сложил бы семь из них в
       * один следующий день, и лимит там был бы нарушен ровно так же.
       *
       * Сутки — МЕСТНЫЕ, как и тихие часы выше. Раньше границу резал
       * `date_trunc('day')` по таймзоне сессии базы, то есть по UTC, и на
       * Камчатке лимит разрешал шесть push за местный день вместо трёх. */
      placed = false
      for (let day = 0; day < PUSH_SPILL_DAYS; day++) {
        const bounds = localDayBounds(after, tz)
        const { rows: planned } = await client.query<{ n: string }>(
          `select count(*)::text as n from notifications
            where user_id = $1 and deliver_after >= $2 and deliver_after < $3
              and push_disposition <> 'inbox_only'
              and (cancelled_at is null or pushed_at is not null or exists (
                select 1 from notification_push_deliveries d
                 where d.notification_id = notifications.id and d.attempts > 0
              ))`,
          [item.userId, bounds.from, bounds.to],
        )
        // Свыше лимита — не выбрасываем, а переносим: непрочитанное
        // в приложении всё равно видно сразу.
        if (Number(planned[0]!.n) < PUSH_LIMIT_PER_DAY) {
          placed = true
          break
        }
        after = new Date(after.getTime() + 86_400_000)
      }
    }

    /* Места нет на две недели вперёд — push не будет вовсе: строка помечается
     * доставленной сразу. Раньше она вставлялась с `deliver_after` на +14
     * суток, и через две недели человеку звонили о новости двухнедельной
     * давности — при живой переписке каждый день по три таких (D4-16).
     * В приложении уведомление видно сразу, как и все остальные. */
    if (!placed) after = now
    const id = uuidv7()
    await client.query(
      `insert into notifications (id, user_id, kind, title, body, link, deliver_after, pushed_at,
         task_id,task_version,task_event,expires_at,push_disposition,delivery_time_zone)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [id, item.userId, item.kind, item.title, item.body, item.link ?? null, after, placed ? null : now,
        item.task?.id ?? null, item.task?.version ?? null, item.task?.event ?? null, item.task?.expiresAt ?? null,
        placed ? 'planned' : 'inbox_only',tz],
    )
    return id
}

/** Public immediate API: still returns the committed/transactional notice ID. */
export async function notify(db: Queryable, item: NewNotification, now = new Date(),
  weddingTz: string | null = null): Promise<string | null> {
  const captured = await captureNotification(db, item, now, weddingTz)
  if (!captured) return null
  const place = (client: Queryable) => placeCapturedNotification(client, captured)
  return hasTx(db) ? db.tx(place) : place(db)
}

/** One transactional audience, including all quota keys in canonical order. */
export async function notifyRecipients(client: Queryable, recipients: readonly { user_id: string; tz: string | null }[],
  item: Omit<NewNotification, 'userId'>, now: Date): Promise<number> {
  const notices: CapturedNotification[] = []
  for (const row of recipients) {
    const notice = await captureNotification(client, { ...item, userId: row.user_id }, now, row.tz)
    if (notice) notices.push(notice)
  }
  await lockNotificationQuota(client, notices)
  for (const notice of notices) await placeCapturedNotification(client, notice, true)
  return notices.length
}

/**
 * Всем участникам свадьбы, кроме автора события.
 *
 * `withVendors` добавляет подрядчиков с действующей сделкой. Матрица §18.6
 * ставит им галочку наравне с парой в трёх строках из шести — тайминг,
 * сделки, день X, — а участниками свадьбы они не числятся: у них своя
 * сторона, а не роль в команде.
 *
 * `roles` сужает круг до перечисленных ролей команды: события сделок по
 * §18.6 адресованы паре и подрядчику, и помощник с координатором, которым
 * деньги закрыты везде, не должны получать «Сумма изменена: … ₽» (D4-02).
 * Подрядчиков (`withVendors`) фильтр не касается — у них нет роли.
 */
export async function notifyWedding(
  db: Queryable,
  weddingId: string,
  exceptUserId: string | null,
  item: Omit<NewNotification, 'userId'>,
  now = new Date(),
  withVendors = false,
  roles: readonly string[] | null = null,
): Promise<number> {
  const { rows } = await db.query<{ user_id: string; tz: string | null }>(
    `select m.user_id, w.tz from wedding_members m join weddings w on w.id = m.wedding_id
      where m.wedding_id = $1 and ($3::text[] is null or m.role = any($3))
      union
     select v.user_id, w.tz from deals d join vendors v on v.id = d.vendor_id join weddings w on w.id = d.wedding_id
      where d.wedding_id = $1 and $2 and d.state in ('booked','paid_deposit','done')`,
    [weddingId, withVendors, roles],
  )
  const recipients = rows.filter(row => row.user_id !== exceptUserId)
  if (!hasTx(db)) return notifyRecipients(db, recipients, item, now)

  let sent = 0
  for (const row of recipients) {
    if (await notify(db, { ...item, userId: row.user_id }, now, row.tz)) sent += 1
  }
  return sent
}
