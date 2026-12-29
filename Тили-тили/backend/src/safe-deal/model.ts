import { conflict, forbidden, notFound, validationFailed } from '../errors.js'
import type { OrderContext } from '../orders/context.js'
import type { Queryable } from '../plugins/db.js'
import { acceptsNewSafeDeals, type SafeDealConnection } from './activation.js'
import { uncertainWindowMs } from './provider.js'
import { deliveryPaymentPhase, safeDealDisplayPhase, safeDealResolutionAmount, type SafeDealPhase } from './review.js'

export interface SafeDealRow {
  deal_id: string
  wedding_id: string
  terms_id: string
  provider_scope: string
  vendor_id: string | null
  buyer_id: string | null
  reviewer_id: string | null
  amount_minor: string
  planned_delivery_at: Date
  phase: SafeDealPhase
  provider_deal_id: string | null
  provider_payment_id: string | null
  provider_expiry_refund_id: string | null
  provider_expires_at: Date | null
  checkout_url: string | null
  checkout_cancel_requested_at: Date | null
  delivery_revision: number | null
  review_due_at: Date | null
  disputed_by: string | null
  dispute_reason: string | null
  customer_statement: string | null
  vendor_statement: string | null
  customer_refund_minor: string | null
  vendor_refund_minor: string | null
  planned_refund_minor: string | null
  refunded_minor: string
  resolution_reason: string | null
  created_at: Date
  now: Date
}

interface TermsSource {
  id: string
  price: string
  currency: string
  vendor_id: string
  snapshot: {
    economics: { amount: string | null; currency: string; amountKnown: boolean;
      performer?: { vendor?: { id?: string } } }
    parts: { kind: string; details: { dueAt?: string | null; items?: string[] | null } }[]
  }
}

export function safeDealUnavailable() {
  return conflict('safe_deal_unavailable', 'Этот заказ недоступен для тестовой безопасной сделки')
}

export async function loadSafeDeal(client: Queryable, dealId: string, write = false) {
  return (await client.query<SafeDealRow>(
    'select *, clock_timestamp() as now from vendor_safe_deals where deal_id=$1' + (write ? ' for update' : ''),
    [dealId],
  )).rows[0] ?? null
}

export async function loadSafeDealForProvider(client: Queryable, dealId: string, scope: string, write = false) {
  const row = await loadSafeDeal(client, dealId, write)
  if (row && row.provider_scope !== scope) {
    throw conflict('safe_deal_provider_changed', 'Для этой сделки требуется её первоначальный платёжный магазин')
  }
  return row
}

async function eligibleTerms(client: Queryable, order: OrderContext) {
  if (!order.vendorId || order.state !== 'booked' || !['photo', 'video'].includes(order.categoryId)) return null
  const source = (await client.query<TermsSource>(`
    select t.id,d.price::text,d.currency,d.vendor_id,t.snapshot
    from deal_orders o join deals d on d.wedding_id=o.wedding_id and d.id=o.deal_id
    join deal_terms_versions t on t.wedding_id=o.wedding_id and t.deal_id=o.deal_id and t.id=o.agreed_terms_id
    join vendors v on v.id=d.vendor_id and v.verified_at is not null and v.blocked_at is null
    join users u on u.id=v.user_id and u.deleted_at is null
    where o.wedding_id=$1 and o.deal_id=$2 and d.price>0 and o.proposed_terms_id=o.agreed_terms_id
      and not exists(select 1 from payments p where p.deal_id=d.id and p.status<>'cancelled')
      and not exists(select 1 from order_delivery_steps s where s.wedding_id=d.wedding_id and s.deal_id=d.id)
  `, [order.weddingId, order.dealId])).rows[0]
  if (!source) return null
  const { economics, parts } = source.snapshot
  if (!economics || !Array.isArray(parts) || !economics.amountKnown || economics.currency !== 'RUB' ||
      economics.amount !== source.price || source.currency !== 'RUB' || economics.performer?.vendor?.id !== source.vendor_id) return null
  const delivery = parts.filter(part => part.kind === 'deliverable')
  const details = delivery[0]?.details
  if (delivery.length !== 1 || !details?.dueAt || !details.items?.length) return null
  const deadline = new Date(details.dueAt)
  const amount = Number(source.price)
  if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isFinite(deadline.getTime()) || deadline <= new Date()) return null
  return { termsId: source.id, amount, deadline, vendorId: source.vendor_id }
}

export async function enrollSafeDeal(client: Queryable, order: OrderContext, buyerId: string, scope: string, reviewer?: string) {
  if (order.actorRole !== 'couple') throw forbidden('Заказ оплачивает представитель пары')
  const reviewerId = reviewer?.toLowerCase() ?? buyerId
  const existing = await loadSafeDealForProvider(client, order.dealId, scope, true)
  if (existing) {
    if (existing.buyer_id !== buyerId) throw forbidden('Оплату начал другой представитель пары')
    if (reviewer !== undefined && existing.reviewer_id !== reviewerId) {
      throw conflict('safe_deal_reviewer_fixed', 'Представитель пары уже выбран для этой сделки')
    }
    return existing
  }
  if (!await acceptsNewSafeDeals(client, scope, true)) throw safeDealUnavailable()
  const terms = await eligibleTerms(client, order)
  if (!terms) throw safeDealUnavailable()
  const activeReviewer = await client.query(`
    select m.user_id from wedding_members m join users u on u.id=m.user_id
    where m.wedding_id=$1 and m.user_id=$2 and m.role='couple' and u.deleted_at is null for share of m
  `, [order.weddingId, reviewerId])
  if (!activeReviewer.rows[0]) throw validationFailed({ reviewerId: 'Выберите участника пары с действующим доступом' })

  await client.query(`insert into vendor_safe_deals
    (deal_id,wedding_id,terms_id,vendor_id,buyer_id,reviewer_id,amount_minor,planned_delivery_at,provider_scope)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [order.dealId, order.weddingId, terms.termsId, terms.vendorId, buyerId, reviewerId, terms.amount, terms.deadline, scope])
  return (await loadSafeDeal(client, order.dealId, true))!
}

const disputePhases = new Set<SafeDealPhase>(['held', 'review', 'release_ready'])
export const financialParties = (order: OrderContext, row: SafeDealRow, actor: string) =>
  order.actorRole === 'vendor' ? row.vendor_id === order.vendorId : [row.buyer_id, row.reviewer_id].includes(actor)

export async function safeDealDeliveryControls(client: Queryable, order: OrderContext, actorId: string, scope?: string) {
  const row = await loadSafeDeal(client, order.dealId)
  if (!row) {
    const enabled = scope && await acceptsNewSafeDeals(client, scope) && !!await eligibleTerms(client, order)
    return enabled ? { safeDealEnabled: true } : {}
  }
  if (row.phase === 'payment_canceled') return row.provider_scope === scope ? { safeDealEnabled: true } : {}
  if (row.provider_scope !== scope) return { safeDealActions: { canSubmit: false, canReview: false } }
  const current = row.provider_expires_at !== null && row.provider_expires_at > row.now
  const phase = safeDealDisplayPhase({ phase: row.phase, reviewerId: row.reviewer_id, reviewDueAt: row.review_due_at }, row.now)
  return { safeDealEnabled: true, safeDealActions: { canSubmit: current && order.actorRole === 'vendor' && phase === 'held',
    canReview: current && order.actorRole === 'couple' && row.reviewer_id === actorId && phase === 'review' } }
}

export async function safeDealView(client: Queryable, order: OrderContext, actorId: string, connection: SafeDealConnection) {
  const row = await loadSafeDealForProvider(client, order.dealId, connection.scope)
  const accepting = await acceptsNewSafeDeals(client, connection.scope)
  if (!row || row.vendor_id !== order.vendorId) {
    const terms = row || !accepting ? null : await eligibleTerms(client, order)
    return {
      mode: connection.mode, phase: terms ? 'unpaid' : 'unavailable', amountMinor: terms?.amount ?? null, refundedMinor: 0,
      plannedDeliveryAt: terms?.deadline.toISOString() ?? null, reviewDeadline: null, processorExpiresAt: null,
      canCheckout: !!terms && order.actorRole === 'couple', canDispute: false, canPayout: false, canConsentToPartialRefund: false, canSync: false,
    }
  }
  const permitted = financialParties(order, row, actorId)
  const phase = safeDealDisplayPhase({ phase: row.phase, reviewerId: row.reviewer_id, reviewDueAt: row.review_due_at }, row.now)
  const kind = phase === 'payout_processing' ? 'payout' : phase === 'refund_processing' ? 'refund' : null
  const transfer = kind && (await client.query<{ result: string; first_attempt_at: Date }>(
    'select result,first_attempt_at from vendor_safe_deal_operations where deal_id=$1 and kind=$2',
    [row.deal_id, kind])).rows[0]
  const requiresProcessorReview = !!kind && (!transfer || transfer.result === 'canceled' ||
    transfer.result === 'unconfirmed' && row.now.getTime() - transfer.first_attempt_at.getTime() >= uncertainWindowMs)
  const canPayout = order.actorRole === 'vendor' && (phase === 'release_ready' ||
    phase === 'payout_processing' && transfer?.result === 'unconfirmed' && !requiresProcessorReview)
  return {
    mode: connection.mode, phase, amountMinor: Number(row.amount_minor), refundedMinor: Number(row.refunded_minor),
    plannedDeliveryAt: row.planned_delivery_at.toISOString(), reviewDeadline: row.review_due_at?.toISOString() ?? null,
    processorExpiresAt: row.provider_expires_at?.toISOString() ?? null,
    checkoutUrl: row.buyer_id === actorId ? row.checkout_url : null,
    canCheckout: accepting && row.buyer_id === actorId && row.phase === 'unpaid' && row.checkout_cancel_requested_at === null,
    canCancelCheckout: row.buyer_id === actorId && row.checkout_cancel_requested_at === null &&
      ['unpaid', 'payment_pending'].includes(row.phase),
    checkoutCancellationPending: row.checkout_cancel_requested_at !== null && ['unpaid', 'payment_pending'].includes(row.phase),
    canDispute: permitted && (disputePhases.has(row.phase) || row.phase === 'disputed'),
    canPayout, requiresProcessorReview,
    payoutAccountId: connection.mode === 'live' && canPayout ? connection.accountId : null,
    canConsentToPartialRefund: permitted && row.phase === 'disputed',
    canSync: permitted && (row.checkout_cancel_requested_at !== null && row.phase === 'unpaid' ||
      !['unpaid', 'payment_canceled', 'paid_out', 'refunded'].includes(row.phase)),
    ownPartialConsentMinor: permitted ? Number(order.actorRole === 'vendor' ? row.vendor_refund_minor : row.customer_refund_minor) || null : null,
    agreedPartialRefundMinor: permitted && row.customer_refund_minor === row.vendor_refund_minor ? Number(row.customer_refund_minor) || null : null,
    disputeReason: permitted ? row.dispute_reason : null,
    customerStatement: permitted ? row.customer_statement : null,
    vendorStatement: permitted ? row.vendor_statement : null,
    resolutionReason: permitted ? row.resolution_reason : null,
  }
}

export async function applySafeDealDelivery(client: Queryable, order: OrderContext, actor: string, scope: string | undefined,
  update: { revision: number; kind: 'submitted' | 'accepted' | 'changes_requested' }): Promise<boolean> {
  const row = await loadSafeDeal(client, order.dealId, true)
  if (!row || row.phase === 'payment_canceled') return false
  if (row.provider_scope !== scope) throw safeDealUnavailable()
  if (row.provider_expires_at && row.provider_expires_at <= row.now) {
    throw conflict('safe_deal_processor_expired', 'Срок хранения истёк, обратитесь в поддержку')
  }
  const phase = deliveryPaymentPhase({ phase: row.phase, reviewerId: row.reviewer_id, reviewDueAt: row.review_due_at },
    update.kind, actor, row.now)
  const due = phase === 'review' ? (await client.query<{ deadline: Date; can_hold: boolean }>(`
    select deadline,deadline+interval '3 days'<$3 as can_hold from (
      select (($2::timestamptz at time zone coalesce(w.tz,'UTC')) + interval '7 days')
        at time zone coalesce(w.tz,'UTC') as deadline from weddings w where w.id=$1
    ) review`, [order.weddingId, row.now, row.provider_expires_at])).rows[0] : null
  if (due && !due.can_hold) {
    throw conflict('safe_deal_processor_expiring', 'Срок хранения истекает до конца проверки, обратитесь в поддержку')
  }
  await client.query('update vendor_safe_deals set phase=$2,delivery_revision=$3,review_due_at=$4 where deal_id=$1',
    [order.dealId, phase, update.revision, due?.deadline ?? row.review_due_at])
  return true
}

const reasonText = (reason: string) => {
  const clean = reason.trim()
  if (!clean || clean.includes('\0')) throw validationFailed({ reason: 'Укажите причину без служебных символов' })
  return clean
}

export async function openSafeDealDispute(client: Queryable, order: OrderContext, actorId: string, scope: string, reason: string) {
  const row = await loadSafeDealForProvider(client, order.dealId, scope, true)
  if (!row || !financialParties(order, row, actorId)) throw notFound('Безопасная сделка не найдена')
  if (row.phase !== 'disputed' && !disputePhases.has(row.phase)) throw safeDealUnavailable()
  const column = order.actorRole === 'vendor' ? 'vendor_statement' : 'customer_statement'
  await client.query(`update vendor_safe_deals set phase='disputed',disputed_by=coalesce(disputed_by,$2),
    dispute_reason=coalesce(dispute_reason,$3),` + column + '=$3 where deal_id=$1',
  [row.deal_id, actorId, reasonText(reason)])
}

export async function consentToSafeDealRefund(client: Queryable, order: OrderContext, actorId: string, scope: string, refundMinor: number) {
  const row = await loadSafeDealForProvider(client, order.dealId, scope, true)
  if (!row || !financialParties(order, row, actorId)) throw notFound('Безопасная сделка не найдена')
  if (row.phase !== 'disputed') throw safeDealUnavailable()
  if (!Number.isSafeInteger(refundMinor) || refundMinor < 1 || refundMinor >= Number(row.amount_minor)) {
    throw validationFailed({ refundMinor: 'Укажите сумму меньше суммы оплаты' })
  }
  const column = order.actorRole === 'vendor' ? 'vendor_refund_minor' : 'customer_refund_minor'
  await client.query('update vendor_safe_deals set ' + column + '=$2 where deal_id=$1', [row.deal_id, refundMinor])
}

export async function resolveSafeDeal(client: Queryable, dealId: string, staffId: string, scope: string,
  input: { decision: 'release' | 'refund'; reason: string; refundMinor?: number }) {
  const row = await loadSafeDealForProvider(client, dealId, scope, true)
  if (!row) throw notFound('Безопасная сделка не найдена')
  const display = safeDealDisplayPhase({ phase: row.phase, reviewerId: row.reviewer_id, reviewDueAt: row.review_due_at }, row.now)
  if (display !== 'manual_review' && row.phase !== 'disputed') throw safeDealUnavailable()
  const lastDelivery = (await client.query<{ kind: string }>(`select kind from order_delivery_steps
    where wedding_id=$1 and deal_id=$2 order by revision desc limit 1`,[row.wedding_id, row.deal_id])).rows[0]
  if (input.decision === 'release' && !['submitted', 'accepted'].includes(lastDelivery?.kind ?? '')) {
    throw conflict('safe_deal_missing_delivery', 'Подтвердите сдачу результата перед выплатой')
  }
  const refund = safeDealResolutionAmount(input.decision, Number(row.amount_minor), input.refundMinor,
    row.customer_refund_minor ? Number(row.customer_refund_minor) : null, row.vendor_refund_minor ? Number(row.vendor_refund_minor) : null)
  await client.query(`update vendor_safe_deals set phase=$2,planned_refund_minor=$3,resolved_by=$4,resolution_reason=$5 where deal_id=$1`,
    [row.deal_id, refund ? 'refund_ready' : 'release_ready', refund || null, staffId, reasonText(input.reason)])
}
