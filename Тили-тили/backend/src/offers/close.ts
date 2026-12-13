import type { EnrolledEmission } from '../notify/enrolled.js'
import type { Queryable } from '../plugins/db.js'
import { notifyVendorOfferEvent } from './notify.js'

/** Caller holds the wedding row. Close requests before taking deal/vendor locks. */
export async function closeWeddingOfferRequests(
  client: Queryable,
  weddingId: string,
  weddingTz: string | null,
  reason: 'date_changed' | 'wedding_cancelled', emissions?: EnrolledEmission
): Promise<void> {
  const { rows } = await client.query<{ user_id: string | null }>(
    `with targets as (
       select r.id from offer_requests r join slots s on s.id = r.slot_id
        where s.wedding_id = $1 and r.status = 'open' order by r.id for update of r
     ), closed as (
       update offer_requests r set status = 'closed', close_reason = $2, closed_at = now()
        from targets t where r.id = t.id returning r.id, r.vendor_id
     )
     select v.user_id from closed c left join vendors v on v.id = c.vendor_id order by c.id`,
    [weddingId, reason],
  )
  for (const row of rows) {
    if (row.user_id) await notifyVendorOfferEvent(client, row.user_id, weddingTz, reason, emissions)
  }
}

/** The wedding/calendar scope is already locked. Keep other proposals available
 * while the draft is pending, and close them only when the slot is booked. */
export async function finishResourceOfferRequests(client: Queryable, dealId: string, result: 'booked' | 'removed'): Promise<void> {
  await client.query(`with selected as (
      select r.id,r.slot_id,r.vendor_id from offers o
        join offer_requests r on r.id=o.request_id
        join deals d on d.id=o.deal_id and d.slot_id=r.slot_id and d.vendor_id=r.vendor_id
      where d.id=$1 and o.accepted_at is not null and r.close_reason='resource_agreement'
    )
    update offer_requests r
      set status='closed',
          close_reason=case when r.id=s.id or r.vendor_id=s.vendor_id then $2 else 'booked_other' end,
          closed_at=coalesce(r.closed_at,now())
      from selected s
      where r.id=s.id or ($2='booked' and r.slot_id=s.slot_id and r.status='open')`, [dealId, result])
}
