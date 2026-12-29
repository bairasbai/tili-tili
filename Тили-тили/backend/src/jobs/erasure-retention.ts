import { RESTORE_WINDOW_DAYS } from '../auth/otp.js'
import type { Queryable } from '../plugins/db.js'

// 'unpaid' can hide a lost payment response. Only an empty checkout is safe
// to discard (as in cancelCheckout). The reservation takes the wedding lock
// again after creating the provider deal, before any payment request.
export const pendingWeddingSettlement = `exists (
  select 1 from vendor_safe_deals s where s.wedding_id=w.id
    and s.phase not in ('payment_canceled','paid_out','refunded')
    and (s.phase<>'unpaid' or s.provider_payment_id is not null or exists (
      select 1 from vendor_safe_deal_operations o where o.deal_id=s.deal_id and o.kind<>'deal'
    ))
)`

// Use the same heir and cutoff for the eligibility check and the actual transfer.
const heir = `select m.user_id from wedding_members m join users partner on partner.id=m.user_id
  where m.wedding_id=w.id and m.role='couple' and m.user_id<>w.owner_id
    and (partner.deleted_at is null or partner.deleted_at > statement_timestamp()-make_interval(days => ${RESTORE_WINDOW_DAYS}))
  order by (partner.deleted_at is not null), m.joined_at, m.user_id limit 1`

// The legacy write trigger also forbids dropping a paid-out deal's vendor.
// Skip such accounts before LIMIT rather than repeatedly failing the same batch.
export const canEraseAccount = `not exists (
  select 1 from weddings w where w.owner_id=u.id and ${pendingWeddingSettlement} and (${heir}) is null
) and not exists (
  select 1 from vendors v join deals d on d.vendor_id=v.id join vendor_safe_deals s on s.deal_id=d.id
    where v.user_id=u.id and s.phase not in ('payment_canceled','refunded')
)`

/** Called after the ordered wedding, deal and account locks, before any cascade.
 * Enrolment takes the same locks. Background selection alone is not authoritative. */
export async function prepareAccountSuccession(client: Queryable, id: string): Promise<boolean> {
  // A partner's restoration window can close during the lock wait. Check and
  // transfer in one statement so both decisions use the same post-wait time.
  const eligible = await client.query(`with eligible as (
      select u.id from users u where u.id=$1 and ${canEraseAccount}
    ), heirs as (
      select w.id, (${heir}) as successor from weddings w join eligible e on e.id=w.owner_id
    ), transferred as (
      update weddings w set owner_id=h.successor from heirs h
        where w.id=h.id and h.successor is not null
    )
    select id from eligible`, [id])
  return eligible.rowCount === 1
}
