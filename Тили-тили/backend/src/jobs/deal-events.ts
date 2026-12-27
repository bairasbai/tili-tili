import { notifyRecipients } from '../notify/notify.js'
import type { Queryable } from '../plugins/db.js'

const STATE_TITLE: Record<string, string> = {
  candidate: 'Сделка вернулась к статусу «Не связывались»',
  contacted: 'Подрядчику написали',
  negotiating: 'Дата под мягкой бронью',
  booked: 'Дата забронирована',
  paid_deposit: 'Аванс получен',
  done: 'Сделка закрыта',
  cancelled: 'Сделка отменена',
}

/** The batch is only a locator. A concurrent job may already own this event.
 * Hold the parent rows before the event and the full audience before quota.
 * Only the inbox and push schedule are written here. Push delivery runs later. */
export async function enqueueDealEvent(client: Queryable, eventId: string): Promise<void> {
  const { rows: [event] } = await client.query<{
    deal_id: string; wedding_id: string; tz: string; vendor_user_id: string | null
    to_state: string; kind: string; actor_id: string | null; note: string | null
  }>(`select e.deal_id, w.id as wedding_id, w.tz, v.user_id as vendor_user_id,
            e.to_state, e.kind, e.actor_id, e.note
       from weddings w join deals d on d.wedding_id=w.id join deal_events e on e.deal_id=d.id
       left join vendors v on v.id=d.vendor_id
      where e.id=$1 and e.notified_at is null
      for share of w,d for update of e skip locked`, [eventId])
  if (!event) return

  // Only the couple and this deal's vendor, even after cancellation. Never send
  // prices or free text to helpers, coordinators, other vendors or the actor.
  const { rows } = await client.query<{ user_id: string; tz: string | null }>(`
    select u.id as user_id, case when u.id is distinct from $2::uuid then $4::text end as tz
      from users u where u.id in (
        select m.user_id from wedding_members m where m.wedding_id=$1 and m.role='couple'
        union all select $2::uuid
      ) and u.id is distinct from $3 and u.deleted_at is null
     order by u.id for share of u`, [event.wedding_id, event.vendor_user_id, event.actor_id, event.tz])
  await notifyRecipients(client, rows, {
    kind: 'deal',
    title: event.kind === 'price' ? 'Изменилась сумма сделки' : (STATE_TITLE[event.to_state] ?? 'Статус сделки изменился'),
    body: event.note ?? 'Загляните в карточку сделки',
    link: `/deal/${event.deal_id}`,
    critical: true,
  }, new Date())
  await client.query('update deal_events set notified_at=now() where id=$1', [eventId])
}
