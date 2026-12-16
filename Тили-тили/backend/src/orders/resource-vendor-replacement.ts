import { createHash } from 'node:crypto'
import { cancelDeal } from '../deals/cancel.js'
import { lockSlotProgramContext } from '../deals/program-event-context.js'
import { conflict, forbidden, notFound, validationFailed } from '../errors.js'
import type { Queryable } from '../plugins/db.js'
import { commitVendorReplacementResources, loadOrderResourceCommitments,
  validateResourceCommitment, type CommitmentView, type CommitResourceInput } from '../resources/commitments.js'
import { prepareLegacyCalendarScope } from '../resources/legacy-calendar-scope.js'
import { lockOrderContext, type OrderContext } from './context.js'
import { checkEntityId, checkVersion, sameJson, type OrderInput } from './model.js'
import { inspectOrderResourcePlanForBooking } from './resource-plan.js'
import { findPendingReplacementPrimary } from './replacement-assignment.js'
import { verifyAgreedOrderTermsForBooking } from './terms.js'

interface ReplacementSlot { weddingId: string; slotId: string; oldDealId: string }
export interface ReplacementSource {
  orderVersion: string
  commitmentRevision: string
  dayRevision: string
  deliverySteps: string
  vendorId: string | null
  agreedTermsId: string | null
  proposedTermsId: string | null
  price: string | null
  currency: string
  eventAnchor: Awaited<ReturnType<typeof lockSlotProgramContext>>
}
interface ReplacementRow {
  newDealId: string
  oldDealId: string
  phase: 'pending' | 'committed' | 'abandoned'
  confirmationHash: string | null
  targetPackageId: string | null
  source: ReplacementSource
}
export interface VendorReplacementView { replacesDealId?: string; pendingDealId?: string; draft?: true; stale?: true }

const sourceChanged = () => conflict('resource_replacement_source_changed', 'Прежняя бронь или мероприятие изменились — проверьте условия замены')
const replacementRequired = () => conflict('resource_replacement_pending', 'Сначала отмените или завершите текущую подготовку замены')
type PendingDealState = 'candidate' | 'contacted' | 'negotiating'
const isPendingDealState = (state: string): state is PendingDealState =>
  state === 'candidate' || state === 'contacted' || state === 'negotiating'

const replacementColumns = `new_deal_id as "newDealId",old_deal_id as "oldDealId",phase,
  confirmation_hash as "confirmationHash",target_package_id as "targetPackageId",
  jsonb_build_object('orderVersion',old_order_version::text,'commitmentRevision',old_commitment_revision::text,
    'dayRevision',old_day_revision::text,'deliverySteps',old_delivery_steps::text,'vendorId',old_vendor_id,
    'agreedTermsId',old_agreed_terms_id,'proposedTermsId',old_proposed_terms_id,
    'price',old_price::text,'currency',old_currency,'eventAnchor',event_anchor) as source`

/** Both callers already hold the wedding, selected slot and the financial roots. */
export async function readReplacementSource(client: Queryable, scope: ReplacementSlot): Promise<ReplacementSource> {
  const source = (await client.query<Omit<ReplacementSource, 'eventAnchor'> & { state: string }>(`
    select d.state,d.vendor_id as "vendorId",d.price::text,d.currency,
      o.version::text as "orderVersion",o.agreed_terms_id as "agreedTermsId",o.proposed_terms_id as "proposedTermsId",
      coalesce(c.revision,0)::text as "commitmentRevision",coalesce(day.revision,0)::text as "dayRevision",
      (select count(*)::text from order_delivery_steps delivery where delivery.deal_id=d.id) as "deliverySteps"
    from deals d
      join slots s on s.wedding_id=d.wedding_id and s.id=d.slot_id and s.deal_id=d.id and s.prebooked_at is null
      join deal_orders o on o.wedding_id=d.wedding_id and o.deal_id=d.id
      left join deal_resource_commitments c on c.deal_id=d.id
      left join deal_day_scope_heads day on day.deal_id=d.id
    where d.wedding_id=$1 and d.slot_id=$2 and d.id=$3 for update of d,o`,
  [scope.weddingId, scope.slotId, scope.oldDealId])).rows[0]
  if (!source) throw sourceChanged()
  const { state, ...snapshot } = source
  if (state === 'paid_deposit') {
    throw conflict('resource_replacement_payment_exists', 'Сначала урегулируйте оплату прежней сделки')
  }
  if (state !== 'booked') throw sourceChanged()
  const legacyPayment = await client.query("select id from payments where deal_id=$1 and status<>'cancelled' limit 1", [scope.oldDealId])
  if (legacyPayment.rowCount) throw conflict('resource_replacement_payment_exists', 'Сначала урегулируйте оплату прежней сделки')
  const safeDeal = await client.query(`select deal_id from vendor_safe_deals
    where deal_id=$1 and phase not in ('payment_canceled','refunded') for share`, [scope.oldDealId])
  if (safeDeal.rowCount) throw conflict('safe_deal_in_progress', 'Сначала урегулируйте безопасную сделку прежнего подрядчика')
  return { ...snapshot, eventAnchor: await lockSlotProgramContext(client, scope.weddingId, scope.slotId) }
}

export async function findPendingVendorReplacement(client: Queryable, scope: ReplacementSlot,
  source: ReplacementSource, vendorId: string, packageId: string | null, replayDraftId?: string,
): Promise<{ dealId: string; orderVersion: string; state: PendingDealState } | null> {
  const row = (await client.query<ReplacementRow & { vendorId: string | null; orderVersion: string; state: string }>(`
    select ${replacementColumns},d.vendor_id as "vendorId",d.state,o.version::text as "orderVersion"
      from resource_order_replacements r
      join deals d on d.id=r.new_deal_id
      join deal_orders o on o.deal_id=d.id
    where r.wedding_id=$1 and r.slot_id=$2 and r.old_deal_id=$3 and r.phase='pending' for update of r`,
  [scope.weddingId, scope.slotId, scope.oldDealId])).rows[0]
  if (!row) {
    if (replayDraftId !== undefined) throw sourceChanged()
    return null
  }
  if (replayDraftId !== undefined && row.newDealId !== replayDraftId.toLowerCase()) throw sourceChanged()
  if (row.vendorId !== vendorId || row.targetPackageId !== packageId) throw replacementRequired()
  if (!sameJson(row.source, source) || !isPendingDealState(row.state)) throw sourceChanged()
  return { dealId: row.newDealId, orderVersion: row.orderVersion, state: row.state }
}

export async function recordPendingVendorReplacement(client: Queryable, scope: ReplacementSlot,
  source: ReplacementSource, newDealId: string, packageId: string | null): Promise<void> {
  await client.query(`insert into resource_order_replacements(new_deal_id,old_deal_id,wedding_id,slot_id,
      old_order_version,old_commitment_revision,old_day_revision,old_delivery_steps,old_vendor_id,
      old_agreed_terms_id,old_proposed_terms_id,old_price,old_currency,event_anchor,target_package_id)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15)`,
  [newDealId, scope.oldDealId, scope.weddingId, scope.slotId, source.orderVersion, source.commitmentRevision,
    source.dayRevision, source.deliverySteps, source.vendorId, source.agreedTermsId, source.proposedTermsId,
    source.price, source.currency, JSON.stringify(source.eventAnchor), packageId])
}

/** The caller supplies an authorised order context for this view. */
export async function loadVendorReplacement(client: Queryable, context: OrderContext): Promise<VendorReplacementView | undefined> {
  const dealId = context.dealId.toLowerCase()
  const replacements = (await client.query<{ new_deal_id: string; old_deal_id: string; phase: ReplacementRow['phase'] }>(`
    select new_deal_id,old_deal_id,phase from resource_order_replacements r
    where r.wedding_id=$1 and r.slot_id=$2 and (r.new_deal_id=$3
      or ($4='couple' and r.old_deal_id=$3 and r.phase='pending'
        and exists(select 1 from slots s where s.id=r.slot_id and s.deal_id=r.old_deal_id)))`,
  [context.weddingId, context.slotId, dealId, context.actorRole])).rows
  const own = replacements.find(row => row.new_deal_id === dealId)
  const stale = own?.phase === 'pending' && !(await findPendingReplacementPrimary(client, context))?.current
  if (context.actorRole === 'vendor') return own?.phase === 'pending' ? { draft: true, ...(stale ? { stale: true } : {}) } : undefined
  const next = replacements.find(row => row.old_deal_id === dealId)
  if (!own && !next) return undefined
  return { ...(own ? { replacesDealId: own.old_deal_id } : {}), ...(next ? { pendingDealId: next.new_deal_id } : {}),
    ...(stale ? { stale: true } : {}) }
}

function confirmationHash(input: CommitResourceInput, oldDealId: string): string {
  return createHash('sha256').update(JSON.stringify([
    input.weddingId, input.dealId, oldDealId, input.expectedOrderVersion, input.expectedCommitmentRevision,
    input.termsId.toLowerCase(), input.expectedTermsVersion, input.termsDigest, input.planRevisionId.toLowerCase(), input.expectedPolicyRevision,
  ])).digest('hex')
}

export async function confirmVendorReplacement(client: Queryable, supplied: CommitResourceInput,
  previousDealId: string, enforcePlan: boolean): Promise<CommitmentView> {
  validateResourceCommitment(supplied)
  checkEntityId(previousDealId, 'expectedReplacedDealId')
  const input = { ...supplied, weddingId: supplied.weddingId.toLowerCase(), dealId: supplied.dealId.toLowerCase() }
  const oldDealId = previousDealId.toLowerCase()
  const calendar = await prepareLegacyCalendarScope(client, { weddingIds: [input.weddingId], actor: input.actor })
  const order = await lockOrderContext(client, input.weddingId, input.dealId, input.actor, false)
  if (order.actorRole !== 'couple') throw forbidden('Замену подрядчика подтверждает участник пары')
  const scope = { weddingId: input.weddingId, slotId: order.slotId, oldDealId }
  const replacement = (await client.query<ReplacementRow>(`select ${replacementColumns} from resource_order_replacements
    where wedding_id=$1 and slot_id=$2 and old_deal_id=$3 and new_deal_id=$4 for update`,
  [scope.weddingId, scope.slotId, scope.oldDealId, input.dealId])).rows[0]
  if (!replacement || replacement.phase === 'abandoned') throw sourceChanged()
  const hash = confirmationHash(input, oldDealId)
  if (replacement.phase === 'committed') {
    if (replacement.confirmationHash !== hash) throw sourceChanged()
    return loadOrderResourceCommitments(client, input)
  }
  if (input.expectedCommitmentRevision !== '0') throw validationFailed({ expectedCommitmentRevision: 'Нужна первая бронь нового заказа' })
  if (!isPendingDealState(order.state)) throw sourceChanged()
  const old = await readReplacementSource(client, scope)
  if (!sameJson(replacement.source, old)) throw sourceChanged()
  if (!order.vendorId || order.vendorId === old.vendorId) throw sourceChanged()
  const company = (await client.query<{ mode: string | null; revision: string | null }>(`
    select p.mode,p.revision::text from vendors v join users u on u.id=v.user_id
    left join vendor_availability_policy p on p.vendor_id=v.id
    where v.id=$1 and v.category_id=$2 and v.published_at is not null and v.blocked_at is null and u.deleted_at is null`,
  [order.vendorId, order.categoryId])).rows[0]
  if (!company) throw notFound('Новый подрядчик недоступен')
  if (company.mode !== 'resources') throw conflict('resource_policy_required', 'Для замены нужен режим ресурсов нового подрядчика')
  checkVersion(company.revision ?? '0', input.expectedPolicyRevision, 'expectedPolicyRevision')
  const plan = await inspectOrderResourcePlanForBooking(client, { ...input, vendorId: order.vendorId })
  if (plan.planRevisionId !== input.planRevisionId.toLowerCase() || !plan.lines.length) {
    throw conflict('resource_plan_changed', 'Нужен точный непустой согласованный план')
  }
  await verifyAgreedOrderTermsForBooking(client, input)
  await cancelDeal(client, oldDealId, { actorId: input.actor.userId, sessionId: input.actor.sessionId,
    policyVersion: input.actor.policyVersion, reason: 'Замена подрядчика', replacementTargetId: input.dealId })
  await client.query(`update order_assignments set source='structured' where wedding_id=$1 and deal_id=$2 and slot_id=$3
    and source='replacement_draft' and cancelled_at is null`, [input.weddingId, input.dealId, order.slotId])
  const result = await commitVendorReplacementResources(client, input, oldDealId, enforcePlan)
  await client.query("update resource_order_replacements set phase='committed',confirmation_hash=$2 where new_deal_id=$1", [input.dealId, hash])
  await calendar.assertCurrent()
  return result
}

export async function cancelPendingVendorReplacement(client: Queryable, input: OrderInput): Promise<{ state: 'cancelled' }> {
  checkEntityId(input.weddingId, 'weddingId')
  checkEntityId(input.dealId, 'dealId')
  const calendar = await prepareLegacyCalendarScope(client, { weddingIds: [input.weddingId], actor: input.actor })
  const order = await lockOrderContext(client, input.weddingId, input.dealId, input.actor, false)
  if (order.actorRole !== 'couple') throw forbidden('Подготовку замены отменяет участник пары')
  const replacement = (await client.query<{ phase: ReplacementRow['phase'] }>(`
    select phase from resource_order_replacements where wedding_id=$1 and slot_id=$2 and new_deal_id=$3 for update`,
  [order.weddingId, order.slotId, order.dealId])).rows[0]
  if (replacement?.phase === 'committed') {
    throw conflict('resource_replacement_already_committed', 'Замена уже подтверждена — обновите заказ')
  }
  if (replacement?.phase === 'abandoned' && order.state === 'cancelled') return { state: 'cancelled' }
  if (replacement?.phase !== 'pending' || !isPendingDealState(order.state)) throw sourceChanged()
  await cancelDeal(client, order.dealId, { actorId: input.actor.userId, sessionId: input.actor.sessionId,
    policyVersion: input.actor.policyVersion })
  await calendar.assertCurrent()
  return { state: 'cancelled' }
}
