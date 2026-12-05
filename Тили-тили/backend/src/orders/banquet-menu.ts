import { createHash } from 'node:crypto'
import { OPEN_BOOKINGS } from '../deals/state.js'
import { forbidden, notFound } from '../errors.js'
import type { Queryable } from '../plugins/db.js'
import { loadBanquetMenuSummary } from '../wedding/banquet-menu.js'
import type { OrderContext } from './context.js'

interface VenueBanquet {
  id: string
  name: string
  date: string | null
  time_zone: string | null
  is_main: boolean
  vendor_id: string
  vendor_name: string
  vendor_user_id: string
  assignment_id: string | null
  assignment_version: string | null
}

/** The caller holds the current wedding, order, slot, actor and consent locks. */
async function readVenueBanquet(client: Queryable, order: OrderContext, eventId: string): Promise<VenueBanquet> {
  if (order.categoryId !== 'venue' || !order.vendorId || !OPEN_BOOKINGS.some(state => state === order.state)) {
    throw notFound('Действующая бронь площадки не найдена')
  }
  const { rows: [event] } = await client.query<VenueBanquet>(
    `select e.id,e.name,e.date::text,e.time_zone,e.is_main,
            v.id as vendor_id,v.name as vendor_name,v.user_id as vendor_user_id,
            assignment.id as assignment_id,assignment.version::text as assignment_version
       from slots s
       join wedding_events e on e.wedding_id=s.wedding_id and e.id=$5
       join vendors v on v.id=$4 and v.blocked_at is null
       join users u on u.id=v.user_id and u.deleted_at is null
       left join lateral (
         select a.id,a.version
           from order_assignments a
           join slots target on target.id=a.slot_id and target.wedding_id=a.wedding_id
          where a.wedding_id=s.wedding_id and a.deal_id=$3 and a.program_event_id=e.id and a.cancelled_at is null
            and target.category_id=s.category_id and (target.deal_id is null or target.deal_id=$3)
            and (target.program_event_id=e.id or (target.program_event_id is null and target.id=s.id))
          order by a.id limit 1 for share of a,target
       ) assignment on (s.program_event_id=e.id or (s.program_event_id is null and e.is_main)) is not true
      where s.wedding_id=$1 and s.id=$2 and s.deal_id=$3
        and (s.program_event_id=e.id or (s.program_event_id is null and e.is_main) or assignment.id is not null)
        for share of e,v,u`,
    [order.weddingId, order.slotId, order.dealId, order.vendorId, eventId],
  )
  if (!event) throw notFound('Банкет в заказе не найден')
  return event
}

export async function previewVenueBanquetMenu(client: Queryable, order: OrderContext, eventId: string) {
  if (order.actorRole !== 'couple') throw forbidden('Предпросмотр меню доступен паре')
  const event = await readVenueBanquet(client, order, eventId)
  const summary = await loadBanquetMenuSummary(client, order.weddingId, event.is_main ? undefined : event.id)
  const view = {
    event: { id: event.id, name: event.name, date: event.date, timeZone: event.time_zone },
    recipient: { id: event.vendor_id, name: event.vendor_name },
    summary,
  }
  const revision = createHash('sha256').update(JSON.stringify([
    'venue-banquet-preview/1', order.weddingId.toLowerCase(), order.dealId.toLowerCase(), order.slotId,
    event.assignment_id, event.assignment_version, event.vendor_user_id, view,
  ])).digest('hex')
  return { ...view, revision }
}
