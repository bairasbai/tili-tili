import { createHash } from 'node:crypto'
import { OPEN_BOOKINGS } from '../deals/state.js'
import { conflict, forbidden, notFound } from '../errors.js'
import { uuidv7 } from '../ids.js'
import { knownTimeZone } from '../notify/quiet.js'
import type { Queryable } from '../plugins/db.js'
import { loadBanquetMenuSummary } from '../wedding/banquet-menu.js'
import type { OrderContext } from './context.js'

interface VenueBanquet {
  deal_id: string
  id: string
  name: string
  date: string | null
  time_zone: string | null
  schedule_revision: string
  is_main: boolean
  vendor_id: string
  vendor_name: string
  vendor_user_id: string
  assignment_id: string | null
  assignment_version: string | null
}

/** Call after pinning current wedding access and, for a venue, current order access. */
async function venueBanquets(client: Queryable, weddingId: string, dealId: string | null, eventId: string | null) {
  const { rows } = await client.query<VenueBanquet>(
    `select d.id as deal_id,e.id,e.name,e.date::text,e.time_zone,e.is_main,coalesce(schedule.revision,1)::text as schedule_revision,
            v.id as vendor_id,v.name as vendor_name,v.user_id as vendor_user_id,
            assignment.id as assignment_id,assignment.version::text as assignment_version
       from deals d
       join weddings w on w.id=d.wedding_id and w.archived_at is null and w.cancelled_at is null
       join slots s on s.wedding_id=d.wedding_id and s.id=d.slot_id and s.deal_id=d.id
       join wedding_events e on e.wedding_id=s.wedding_id and ($3::uuid is null or e.id=$3)
       join vendors v on v.id=d.vendor_id and v.blocked_at is null
       join users u on u.id=v.user_id and u.deleted_at is null
       left join venue_banquet_schedule_revisions schedule on schedule.wedding_id=e.wedding_id and schedule.event_id=e.id
       left join lateral (
         select a.id,a.version
           from order_assignments a
           join slots target on target.id=a.slot_id and target.wedding_id=a.wedding_id
          where a.wedding_id=s.wedding_id and a.deal_id=d.id and a.program_event_id=e.id and a.cancelled_at is null
            and target.category_id=s.category_id and (target.deal_id is null or target.deal_id=d.id)
            and (target.program_event_id=e.id or (target.program_event_id is null and target.id=s.id))
          order by a.id limit 1 for share of a,target
       ) assignment on (s.program_event_id=e.id or (s.program_event_id is null and e.is_main)) is not true
      where d.wedding_id=$1 and ($2::uuid is null or d.id=$2)
        and d.state=any($4::text[]) and s.category_id='venue'
        and (s.program_event_id=e.id or (s.program_event_id is null and e.is_main) or assignment.id is not null)
      order by e.date nulls last,e.id,d.id
      for share of d,s,e,v,u`,
    [weddingId, dealId, eventId, OPEN_BOOKINGS],
  )
  return rows
}

async function readVenueBanquet(client: Queryable, order: OrderContext, eventId: string): Promise<VenueBanquet> {
  const [event] = await venueBanquets(client, order.weddingId, order.dealId, eventId)
  if (!event) throw notFound('Банкет в заказе не найден')
  return event
}

function menuEvent(event: VenueBanquet) {
  return { id: event.id, name: event.name, date: event.date, timeZone: event.time_zone }
}

function menuRecipient(event: VenueBanquet) {
  return { id: event.vendor_id, name: event.vendor_name }
}

export async function listVenueBanquetBookings(client: Queryable, weddingId: string, dealId: string | null = null) {
  const rows = await venueBanquets(client, weddingId, dealId, null)
  return { bookings: rows.map(event => ({
    dealId: event.deal_id, event: menuEvent(event), recipient: menuRecipient(event), isMain: event.is_main,
  })) }
}

async function loadPreview(client: Queryable, order: OrderContext, event: VenueBanquet) {
  const summary = await loadBanquetMenuSummary(client, order.weddingId, event.is_main ? undefined : event.id)
  const view = { event: menuEvent(event), recipient: menuRecipient(event), summary }
  const revision = createHash('sha256').update(JSON.stringify([
    'venue-banquet-preview/1', order.weddingId.toLowerCase(), order.dealId.toLowerCase(), order.slotId,
    event.assignment_id, event.assignment_version, event.vendor_user_id, event.schedule_revision, view,
  ])).digest('hex')
  return { ...view, revision }
}

export async function previewVenueBanquetMenu(client: Queryable, order: OrderContext, eventId: string) {
  if (order.actorRole !== 'couple') throw forbidden('Предпросмотр меню доступен паре')
  return loadPreview(client, order, await readVenueBanquet(client, order, eventId))
}

type MenuSummary = Awaited<ReturnType<typeof loadBanquetMenuSummary>>
type SendWindow = 'regular' | 'late' | 'closed' | 'unscheduled'
export type BanquetMenuAction =
  | { action: 'approve'; previewRevision: string }
  | { action: 'send'; versionId: string; acceptLate: boolean }
  | { action: 'revoke' | 'confirm'; versionId: string }

interface AgreementScope {
  order: OrderContext
  event: VenueBanquet
  key: [string, string, string]
  binding: string
}

interface MenuVersion {
  id: string
  preview_revision: string
  event_name: string
  event_date: string
  event_time_zone: string
  schedule_revision: string
  recipient_id: string
  recipient_name: string
  summary: MenuSummary
  approved_at: Date
  sent_at: Date | null
  late: boolean
  confirmed_at: Date | null
  state: 'approved' | 'pending' | 'confirmed'
}

function assertBanquetMenuAction(order: OrderContext, input: BanquetMenuAction): void {
  if (input.action === 'confirm' ? order.actorRole !== 'vendor' : order.actorRole !== 'couple') {
    throw forbidden('Действие недоступно для вашей роли')
  }
}

export async function readVenueMenuScope(client: Queryable, order: OrderContext, eventId: string): Promise<AgreementScope> {
  const event = await readVenueBanquet(client, order, eventId)
  const key: AgreementScope['key'] = [order.weddingId.toLowerCase(), order.dealId.toLowerCase(), event.id]
  const binding = createHash('sha256').update(JSON.stringify([
    'venue-banquet-binding/1', key, order.slotId, event.assignment_id, event.vendor_id, event.vendor_user_id,
  ])).digest('hex')
  return { order, event, key, binding }
}

export function banquetMenuSendWindow(eventDate: string | null, zone: string | null, now: Date): SendWindow {
  if (!eventDate || !zone || knownTimeZone(zone) !== zone) return 'unscheduled'
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now)
  const localDay = ['year', 'month', 'day'].map(unit => parts.find(part => part.type === unit)!.value).join('-')
  const days = (Date.parse(eventDate + 'T00:00:00Z') - Date.parse(localDay + 'T00:00:00Z')) / 86_400_000
  if (days < 0) return 'closed'
  return days < 3 ? 'late' : 'regular'
}

async function readSendWindow(client: Queryable, event: VenueBanquet): Promise<SendWindow> {
  const { rows: [clock] } = await client.query<{ now: Date }>('select clock_timestamp() as now')
  return banquetMenuSendWindow(event.date, event.time_zone, clock!.now)
}

async function readVersions(client: Queryable, scope: AgreementScope) {
  const { rows } = await client.query<MenuVersion>(
    `select v.id,v.preview_revision,v.event_name,v.event_date::text,v.event_time_zone,v.schedule_revision::text,
            v.recipient_id,v.recipient_name,v.summary,v.approved_at,v.sent_at,v.late,v.confirmed_at,
            case when v.id=a.approved_id then 'approved' when v.id=a.pending_id then 'pending' else 'confirmed' end as state
       from venue_banquet_menu_agreements a
       join venue_banquet_menu_versions v
         on (v.wedding_id,v.deal_id,v.event_id)=(a.wedding_id,a.deal_id,a.event_id)
        and v.id in (case when $5::boolean then a.approved_id end,a.pending_id,a.confirmed_id)
      where a.wedding_id=$1 and a.deal_id=$2 and a.event_id=$3 and v.binding=$4`,
    [...scope.key, scope.binding, scope.order.actorRole === 'couple'],
  )
  return {
    approved: rows.find(row => row.state === 'approved'),
    pending: rows.find(row => row.state === 'pending'),
    confirmed: rows.find(row => row.state === 'confirmed'),
  }
}

function sameDate(version: MenuVersion, event: VenueBanquet): boolean {
  return version.event_date === event.date && version.event_time_zone === event.time_zone
    && version.schedule_revision === event.schedule_revision
}

function projectVersion(row: MenuVersion | undefined, event: VenueBanquet, previewRevision?: string) {
  if (!row) return null
  return {
    id: row.id,
    event: { id: event.id, name: row.event_name, date: row.event_date, timeZone: row.event_time_zone },
    recipient: { id: row.recipient_id, name: row.recipient_name },
    summary: row.summary,
    approvedAt: row.approved_at.toISOString(),
    sentAt: row.sent_at?.toISOString() ?? null,
    confirmedAt: row.confirmed_at?.toISOString() ?? null,
    late: row.late,
    needsApproval: !sameDate(row, event) || (previewRevision !== undefined && row.preview_revision !== previewRevision),
  }
}

export async function readVenueMenuAgreement(client: Queryable, scope: AgreementScope) {
  const { event, order } = scope
  const versions = await readVersions(client, scope)
  const revision = versions.approved ? (await loadPreview(client, order, event)).revision : undefined
  return {
    role: order.actorRole,
    event: menuEvent(event),
    recipient: menuRecipient(event),
    sendWindow: await readSendWindow(client, event),
    approved: projectVersion(versions.approved, event, revision),
    pending: projectVersion(versions.pending, event),
    confirmed: projectVersion(versions.confirmed, event),
  }
}

const versionChanged = () => conflict('banquet_menu_changed', 'Версия меню изменилась — обновите сводку')

export async function applyVenueMenuAction(
  client: Queryable, order: OrderContext, eventId: string, actorId: string, requestKey: string, input: BanquetMenuAction,
) {
  assertBanquetMenuAction(order, input)
  const scope = await readVenueMenuScope(client, order, eventId)
  const keyDigest = createHash('sha256').update(JSON.stringify([actorId.toLowerCase(), requestKey])).digest('hex')
  const expected = input.action === 'approve' ? input.previewRevision : input.versionId.toLowerCase()
  const actionDigest = createHash('sha256').update(JSON.stringify([
    input.action, expected, input.action === 'send' ? input.acceptLate : null,
  ])).digest('hex')
  const { rows: [receipt] } = await client.query<{ action_digest: string }>(
    `select action_digest from venue_banquet_menu_receipts
      where wedding_id=$1 and deal_id=$2 and event_id=$3 and key_digest=$4`, [...scope.key, keyDigest],
  )
  if (receipt) {
    if (receipt.action_digest !== actionDigest) throw conflict('idempotency_key_reused', 'Ключ уже использован для другого запроса')
    return readVenueMenuAgreement(client, scope)
  }
  const result = await changeVenueMenuAgreement(client, scope, input)
  await client.query(
    `insert into venue_banquet_menu_receipts(wedding_id,deal_id,event_id,key_digest,action_digest)
     values($1,$2,$3,$4,$5)`, [...scope.key, keyDigest, actionDigest],
  )
  return result
}

/** Mutations hold the wedding lock exclusively, including when the agreement has no head yet. */
async function changeVenueMenuAgreement(client: Queryable, scope: AgreementScope, input: BanquetMenuAction) {
  const { order, event, key, binding } = scope
  const versions = await readVersions(client, scope)
  const preview = input.action === 'approve' || input.action === 'send' ? await loadPreview(client, order, event) : null
  const window = await readSendWindow(client, event)
  if (window === 'unscheduled') throw conflict('banquet_unscheduled', 'Укажите дату и часовой пояс банкета')
  if (window === 'closed') throw conflict('banquet_menu_closed', 'Банкет завершился')

  if (input.action === 'approve') {
    if (preview!.revision !== input.previewRevision) throw versionChanged()
    if (versions.approved?.preview_revision === preview!.revision) return readVenueMenuAgreement(client, scope)
    const id = uuidv7()
    await client.query(
      `insert into venue_banquet_menu_versions(wedding_id,deal_id,event_id,id,binding,preview_revision,
         event_name,event_date,event_time_zone,schedule_revision,recipient_id,recipient_name,summary)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)`,
      [...key, id, binding, preview!.revision, event.name, event.date, event.time_zone, event.schedule_revision,
        event.vendor_id, event.vendor_name, JSON.stringify(preview!.summary)],
    )
    await client.query(
      `insert into venue_banquet_menu_agreements(wedding_id,deal_id,event_id,approved_id) values($1,$2,$3,$4)
       on conflict(wedding_id,deal_id,event_id) do update set approved_id=excluded.approved_id`,
      [...key, id],
    )
  } else {
    const id = input.versionId.toLowerCase()
    if (input.action === 'send') {
      if (versions.approved?.id !== id || versions.approved.preview_revision !== preview!.revision) throw versionChanged()
      if (window === 'late' && !input.acceptLate) throw conflict('banquet_menu_late_confirmation', 'Подтвердите позднюю отправку')
      await client.query('update venue_banquet_menu_versions set sent_at=clock_timestamp(),late=$2 where id=$1', [id, window === 'late'])
      await client.query(
        'update venue_banquet_menu_agreements set approved_id=null,pending_id=$4 where wedding_id=$1 and deal_id=$2 and event_id=$3',
        [...key, id],
      )
    } else {
      if (versions.pending?.id !== id) throw versionChanged()
      if (input.action === 'confirm') {
        if (!sameDate(versions.pending, event)) throw versionChanged()
        await client.query('update venue_banquet_menu_versions set confirmed_at=clock_timestamp() where id=$1', [id])
        await client.query(
          'update venue_banquet_menu_agreements set pending_id=null,confirmed_id=$4 where wedding_id=$1 and deal_id=$2 and event_id=$3',
          [...key, id],
        )
      } else {
        await client.query(
          'update venue_banquet_menu_agreements set pending_id=null where wedding_id=$1 and deal_id=$2 and event_id=$3', key,
        )
      }
    }
  }
  return readVenueMenuAgreement(client, scope)
}
