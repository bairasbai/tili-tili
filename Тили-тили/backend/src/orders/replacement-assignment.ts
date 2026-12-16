import type { Queryable } from '../plugins/db.js'
import type { OrderContext } from './context.js'

type PrimaryScope = Pick<OrderContext, 'weddingId' | 'dealId' | 'slotId'>
interface PendingReplacementPrimary { oldDealId: string; current: boolean }

export async function findPendingReplacementPrimary(client: Queryable, scope: PrimaryScope): Promise<PendingReplacementPrimary | undefined> {
  return (await client.query<PendingReplacementPrimary>(`
    select r.old_deal_id as "oldDealId",
      (predecessor.state='booked' and s.deal_id is not distinct from r.old_deal_id and s.prebooked_at is null
        and draft.state in ('candidate','contacted','negotiating')) as current
    from resource_order_replacements r
    join slots s on (s.wedding_id,s.id)=(r.wedding_id,r.slot_id)
    join deals predecessor on predecessor.id=r.old_deal_id
    join deals draft on draft.id=r.new_deal_id
    where r.wedding_id=$1 and r.slot_id=$2 and r.new_deal_id=$3 and r.phase='pending'`,
  [scope.weddingId, scope.slotId, scope.dealId])).rows[0]
}
