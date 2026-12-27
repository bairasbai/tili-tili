import { createHash, randomUUID } from 'node:crypto'
import { AppError, conflict, forbidden, notFound, validationFailed } from '../errors.js'
import type { Db, Queryable } from '../plugins/db.js'
import type { OrderContext } from '../orders/context.js'
import { enrollSafeDeal, financialParties, loadSafeDealForProvider, safeDealUnavailable, type SafeDealRow } from './model.js'
import { acceptsNewSafeDeals, type SafeDealConnection } from './activation.js'
import { uncertainWindowMs, type SafeDealOperation, type SafeDealPayment, type SafeDealProvider, type SafeDealSnapshot } from './provider.js'

type Kind = 'deal' | 'payment' | 'refund' | 'payout'
interface OperationRow {
  kind: Kind
  operation_id: string
  amount_minor: string | null
  destination_digest: string | null
  result: 'unconfirmed' | 'not_created' | SafeDealOperation['status']
  provider_id: string | null
  first_attempt_at: Date
  lease_until: Date | null
}
type Permit = (client: Queryable) => Promise<{ order: OrderContext; userId: string }>

const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const reconcile = () => conflict('safe_deal_needs_reconciliation', 'Операция требует сверки сотрудником поддержки')
const inProgress = () => conflict('safe_deal_operation_in_progress', 'Операция выполняется, обновите статус позже')

async function existingOperation(client: Queryable, dealId: string, kind: Kind) {
  return (await client.query<OperationRow>('select * from vendor_safe_deal_operations where deal_id=$1 and kind=$2',
    [dealId, kind])).rows[0]
}

async function acquire(client: Queryable, row: SafeDealRow, kind: Kind, amount: number | null, token?: string) {
  let op = await existingOperation(client, row.deal_id, kind)
  if (op?.result === 'succeeded' || op?.result === 'canceled' || op?.result === 'not_created') return null
  if (op?.lease_until && op.lease_until > row.now) throw inProgress()
  if (op && !op.provider_id && row.now.getTime() - op.first_attempt_at.getTime() >= uncertainWindowMs) throw reconcile()
  if (op && !op.provider_id && op.destination_digest && (!token || digest(token) !== op.destination_digest)) {
    throw conflict('safe_deal_payout_token_changed', 'Для повтора используйте исходный тестовый токен выплаты')
  }
  if (!op) {
    op = (await client.query<OperationRow>(`insert into vendor_safe_deal_operations
      (deal_id,kind,operation_id,amount_minor,destination_digest) values($1,$2,$3,$4,$5) returning *`,
    [row.deal_id, kind, randomUUID(), amount, token ? digest(token) : null])).rows[0]!
  }
  return reserve(client, row, op, token)
}

async function reserve(client: Queryable, row: SafeDealRow, op: OperationRow, token?: string) {
  const lease = randomUUID()
  await client.query(`update vendor_safe_deal_operations set lease_id=$2,lease_until=clock_timestamp()+interval '90 seconds'
    where operation_id=$1`, [op.operation_id, lease])
  return { row, op, lease, token }
}
type Work = NonNullable<Awaited<ReturnType<typeof acquire>>>

function reference(row: SafeDealRow) {
  return { reference: 'tili-safe-deal:' + row.deal_id, createdAt: row.created_at }
}

function paymentReference(row: SafeDealRow, amount: number) {
  if (!row.provider_deal_id) throw reconcile()
  return { ...reference(row), dealId: row.provider_deal_id, amountMinor: amount }
}

function refundReference(row: SafeDealRow, amount: number) {
  if (!row.provider_payment_id) throw reconcile()
  return { ...paymentReference(row, amount), paymentId: row.provider_payment_id, paymentAmountMinor: Number(row.amount_minor) }
}

function requireProcessorWindow(row: SafeDealRow) {
  if (!row.provider_expires_at || row.provider_expires_at <= row.now) throw reconcile()
}

async function runRemote(provider: SafeDealProvider, work: Work, returnUrl: string) {
  const { row, op, token } = work
  const idempotencyKey = op.operation_id
  if (op.kind === 'deal') return provider.createDeal({ ...reference(row), idempotencyKey })
  const amount = Number(op.amount_minor)
  if (op.kind === 'payment') {
    const input = paymentReference(row, amount)
    if (op.provider_id) return provider.readPayment({ ...input, paymentId: op.provider_id })
    requireProcessorWindow(row)
    return provider.createPayment({ ...input, idempotencyKey, returnUrl })
  }
  if (op.kind === 'refund') {
    const input = refundReference(row, amount)
    if (op.provider_id) return provider.readRefund({ ...input, refundId: op.provider_id })
    requireProcessorWindow(row)
    return provider.createRefund({ ...input, idempotencyKey, firstAttemptAt: op.first_attempt_at })
  }
  const input = paymentReference(row, amount)
  if (op.provider_id) return provider.readPayout({ ...input, payoutId: op.provider_id })
  requireProcessorWindow(row)
  if (!token) throw reconcile()
  return provider.createPayout({ ...input, idempotencyKey, firstAttemptAt: op.first_attempt_at, payoutToken: token })
}

async function saveProviderResult(client: Queryable, work: Work, result: SafeDealSnapshot | SafeDealOperation | SafeDealPayment) {
  const row = await loadSafeDealForProvider(client, work.row.deal_id, work.row.provider_scope, true)
  if (!row) throw notFound('Безопасная сделка не найдена')
  const status = 'expiresAt' in result ? 'succeeded' : result.status
  const saved = await client.query(`update vendor_safe_deal_operations set provider_id=$3,result=$4,lease_id=null,lease_until=null
    where operation_id=$1 and lease_id=$2 and (provider_id is null or provider_id=$3) returning operation_id`,
  [work.op.operation_id, work.lease, result.id, status])
  if (!saved.rows.length) throw inProgress()
  const { kind } = work.op
  if (kind === 'deal' && 'expiresAt' in result) {
    await client.query('update vendor_safe_deals set provider_deal_id=$2,provider_expires_at=$3 where deal_id=$1',
      [row.deal_id, result.id, result.expiresAt])
  } else if (kind === 'payment' && 'confirmationUrl' in result) {
    const latePayment = row.checkout_cancel_requested_at !== null && result.status === 'succeeded'
    const phase = result.status === 'succeeded' ? latePayment ? 'disputed' : 'held'
      : result.status === 'canceled' ? 'payment_canceled' : 'payment_pending'
    await client.query(`update vendor_safe_deals set phase=$2,provider_payment_id=$3,checkout_url=$4,
      disputed_by=case when $5 then buyer_id else disputed_by end,
      dispute_reason=case when $5 then 'Оплата подтверждена после запроса отмены' else dispute_reason end
      where deal_id=$1`,
    [row.deal_id, phase, result.id, result.status === 'pending' && !row.checkout_cancel_requested_at ? result.confirmationUrl : null, latePayment])
  } else if (kind === 'refund' && result.status === 'succeeded') {
    const phase = Number(work.op.amount_minor) === Number(row.amount_minor) ? 'refunded' : 'release_ready'
    await client.query('update vendor_safe_deals set phase=$2,refunded_minor=$3 where deal_id=$1',
      [row.deal_id, phase, work.op.amount_minor])
  } else if (kind === 'payout' && result.status === 'succeeded') {
    await client.query("update vendor_safe_deals set phase='paid_out' where deal_id=$1", [row.deal_id])
  }
}

export function createSafeDealProcessor(db: Db, connection: SafeDealConnection) {
  const { provider, returnOrigin, scope } = connection
  async function execute(work: Work | null) {
    if (!work) return
    try {
      // Stable return target, independent of Host headers and request payload.
      const returnUrl = new URL('/deal/' + work.row.deal_id + '?safeDealReturn=1', returnOrigin).href
      const result = await runRemote(provider, work, returnUrl)
      await db.tx(client => saveProviderResult(client, work, result))
    } catch (error) {
      await db.query(`update vendor_safe_deal_operations set lease_id=null,lease_until=null
        where operation_id=$1 and lease_id=$2`, [work.op.operation_id, work.lease])
      throw error
    }
  }

  async function checkout(permit: Permit, reviewer?: string) {
    const createDeal = await db.tx(async client => {
      const { order, userId } = await permit(client)
      const row = await enrollSafeDeal(client, order, userId, scope, reviewer)
      if (row.checkout_cancel_requested_at) throw safeDealUnavailable()
      if (row.phase === 'unpaid' && !await acceptsNewSafeDeals(client, scope, true)) throw safeDealUnavailable()
      return row.phase === 'unpaid' && !row.provider_deal_id ? acquire(client, row, 'deal', null) : null
    })
    await execute(createDeal)
    const createPayment = await db.tx(async client => {
      const { order, userId } = await permit(client)
      const row = await loadSafeDealForProvider(client, order.dealId, scope, true)
      if (!row || row.buyer_id !== userId) throw notFound('Безопасная сделка не найдена')
      if (row.phase !== 'unpaid' || row.checkout_cancel_requested_at) return null
      if (!await acceptsNewSafeDeals(client, scope, true)) throw safeDealUnavailable()
      const minExpiry = Math.max(row.planned_delivery_at.getTime(), row.now.getTime()) + 11 * 24 * 60 * 60 * 1000
      if (!row.provider_expires_at || row.provider_expires_at.getTime() < minExpiry) {
        throw conflict('safe_deal_processor_expiring', 'Тестовый срок хранения заканчивается слишком рано для проверки заказа')
      }
      return acquire(client, row, 'payment', Number(row.amount_minor))
    })
    await execute(createPayment)
  }

  async function cancelCheckout(permit: Permit) {
    await db.tx(async client => {
      const { order, userId } = await permit(client)
      if (order.actorRole !== 'couple') throw forbidden('Отмену запрашивает плательщик')
      const row = await loadSafeDealForProvider(client, order.dealId, scope, true)
      if (!row || row.buyer_id !== userId) throw notFound('Безопасная сделка не найдена')
      if (row.phase === 'payment_canceled' || row.checkout_cancel_requested_at) return
      if (!['unpaid', 'payment_pending'].includes(row.phase)) throw safeDealUnavailable()
      const payment = await existingOperation(client, row.deal_id, 'payment')
      // Without a reserved payment command no provider payment can be running.
      await client.query(`update vendor_safe_deals set phase=$2,checkout_cancel_requested_at=clock_timestamp(),
        checkout_url=null where deal_id=$1`, [row.deal_id, payment ? row.phase : 'payment_canceled'])
    })
    await sync(permit)
  }

  async function syncExpiredRefund(permit: Permit) {
    const snapshot = await db.tx(async client => {
      const { order, userId } = await permit(client)
      const row = await loadSafeDealForProvider(client, order.dealId, scope, true)
      if (!row || !financialParties(order, row, userId) || row.vendor_id !== order.vendorId ||
          !row.provider_deal_id || !row.provider_payment_id || !row.provider_expires_at || row.provider_expires_at > row.now ||
          !['held', 'review', 'disputed', 'refund_ready', 'release_ready'].includes(row.phase)) return null
      const previousRefund = await existingOperation(client, row.deal_id, 'refund')
      if (previousRefund && previousRefund.result !== 'succeeded') throw reconcile()
      return { row, previousRefundId: previousRefund?.provider_id ?? undefined }
    })
    if (!snapshot) return
    const { row, previousRefundId } = snapshot
    const deal = await provider.readDeal({ ...reference(row), dealId: row.provider_deal_id! })
    if (deal.status !== 'closed' || deal.expiresAt > row.now) throw reconcile()
    const resolved = await provider.findConfirmedRefund({
      ...refundReference(row, Number(row.amount_minor) - Number(row.refunded_minor)),
      ...(previousRefundId ? { priorRefundId: previousRefundId } : {}),
    })
    if (resolved?.status !== 'succeeded') throw reconcile()
    await db.tx(async client => {
      const { order, userId } = await permit(client)
      const current = await loadSafeDealForProvider(client, order.dealId, scope, true)
      if (!current || order.dealId !== row.deal_id || current.vendor_id !== order.vendorId ||
          !financialParties(order, current, userId)) throw notFound('Безопасная сделка не найдена')
      if (current.phase === 'refunded' && current.provider_expiry_refund_id === resolved.id) return
      if (current.phase !== row.phase || current.refunded_minor !== row.refunded_minor) throw reconcile()
      await client.query(`update vendor_safe_deals set phase='refunded',refunded_minor=amount_minor,provider_expiry_refund_id=$2
        where deal_id=$1`, [row.deal_id, resolved.id])
    })
  }

  async function sync(permit: Permit) {
    const work = await db.tx(async client => {
      const { order, userId } = await permit(client)
      const row = await loadSafeDealForProvider(client, order.dealId, scope, true)
      if (!row) return null
      if (row.vendor_id !== order.vendorId || (order.actorRole === 'couple' && ![row.buyer_id, row.reviewer_id].includes(userId))) {
        throw notFound('Безопасная сделка не найдена')
      }
      const processing = { payment_pending: 'payment', refund_processing: 'refund', payout_processing: 'payout' } as const
      const kind = processing[row.phase as keyof typeof processing]
      if (!kind) return null
      const op = await existingOperation(client, row.deal_id, kind)
      // Payment recovery stays in checkout; unknown money transfers require a
      // new authenticated action by the same party that started the operation.
      if (!op?.provider_id) return null
      if (op.result === 'canceled') throw reconcile()
      return acquire(client, row, kind, Number(op.amount_minor))
    })
    if (work) await execute(work)
    else await syncExpiredRefund(permit)
  }

  async function payout(permit: Permit, payoutToken: string) {
    if (!/^[A-Za-z0-9_:.=+/-]{1,2048}$/.test(payoutToken) || /^[\d-]+$/.test(payoutToken)) {
      throw validationFailed({ payoutToken: 'Укажите тестовый токен из формы выплаты' })
    }
    const work = await db.tx(async client => {
      const { order } = await permit(client)
      if (order.actorRole !== 'vendor') throw forbidden('Выплату запрашивает подрядчик')
      const row = await loadSafeDealForProvider(client, order.dealId, scope, true)
      if (!row || row.vendor_id !== order.vendorId) throw notFound('Безопасная сделка не найдена')
      if (row.phase === 'paid_out') return null
      if (!['release_ready', 'payout_processing'].includes(row.phase)) throw safeDealUnavailable()
      const active = await client.query('select id from vendors where id=$1 and verified_at is not null and blocked_at is null for share',
        [row.vendor_id])
      if (!active.rows[0]) throw forbidden('Проверьте статус подрядчика перед выплатой')
      const amount = Number(row.amount_minor) - Number(row.refunded_minor)
      const op = await existingOperation(client, row.deal_id, 'payout')
      if (op?.result === 'canceled') throw reconcile()
      if (!op?.provider_id) requireProcessorWindow(row)
      const next = await acquire(client, row, 'payout', amount, payoutToken)
      await client.query("update vendor_safe_deals set phase='payout_processing' where deal_id=$1", [row.deal_id])
      return next
    })
    await execute(work)
  }

  async function reconcilePayment(dealId: string, paymentId: string | undefined, permit: (client: Queryable) => Promise<void>) {
    async function eligiblePayment(client: Queryable) {
      await permit(client)
      const row = await loadSafeDealForProvider(client, dealId, scope, true)
      if (!row) throw notFound('Безопасная сделка не найдена')
      const op = await existingOperation(client, dealId, 'payment')
      if (paymentId && row.provider_payment_id === paymentId && op?.provider_id === paymentId) return null
      if (!paymentId && row.phase === 'payment_canceled' && op?.result === 'not_created') return null
      if (row.phase !== 'unpaid' || !row.provider_deal_id || !op || op.result !== 'unconfirmed' || op.provider_id) {
        throw safeDealUnavailable()
      }
      if (op.lease_until && op.lease_until > row.now) throw inProgress()
      if (!paymentId && (!row.checkout_cancel_requested_at || row.now.getTime() - op.first_attempt_at.getTime() < uncertainWindowMs)) {
        throw conflict('safe_deal_checkout_review_too_early', 'Поиск без номера доступен после запроса отмены и окончания срока повтора')
      }
      return { row, op }
    }

    const snapshot = await db.tx(eligiblePayment)
    if (!snapshot) return
    const input = paymentReference(snapshot.row, Number(snapshot.op.amount_minor))
    const checked = paymentId ? await provider.readPayment({ ...input, paymentId })
      : await provider.findCheckoutPayment({ ...input, firstAttemptAt: snapshot.op.first_attempt_at })
    await db.tx(async client => {
      const current = await eligiblePayment(client)
      if (!current) return
      if (current.op.operation_id !== snapshot.op.operation_id || current.row.provider_deal_id !== snapshot.row.provider_deal_id) throw reconcile()
      if (!checked) {
        await client.query("update vendor_safe_deal_operations set result='not_created' where operation_id=$1", [current.op.operation_id])
        await client.query("update vendor_safe_deals set phase='payment_canceled',checkout_url=null where deal_id=$1", [dealId])
        return
      }
      await saveProviderResult(client, await reserve(client, current.row, current.op), checked)
    })
  }

  async function reconcileTransfer(dealId: string, kind: 'refund' | 'payout', permit: (client: Queryable) => Promise<string>) {
    async function eligible(client: Queryable) {
      const actor = await permit(client)
      const row = await loadSafeDealForProvider(client, dealId, scope, true)
      if (!row) throw notFound('Безопасная сделка не найдена')
      const op = await existingOperation(client, dealId, kind)
      if (row.phase !== kind + '_processing' || !op || op.result !== 'unconfirmed' || op.provider_id ||
          row.now.getTime() - op.first_attempt_at.getTime() < uncertainWindowMs) throw safeDealUnavailable()
      if (op.lease_until && op.lease_until > row.now) throw inProgress()
      const amount = kind === 'refund' ? Number(row.planned_refund_minor) : Number(row.amount_minor) - Number(row.refunded_minor)
      if (amount <= 0 || amount !== Number(op.amount_minor) || !row.provider_expires_at ||
          kind === 'refund' && row.refunded_minor !== '0') throw reconcile()
      return { row, op, actor, lookup: { ...refundReference(row, amount), kind, firstAttemptAt: op.first_attempt_at, expiresAt: row.provider_expires_at } }
    }

    const snapshot = await db.tx(eligible)
    const checked = await provider.findTransfer(snapshot.lookup)
    if (!checked) throw reconcile()
    await db.tx(async client => {
      const current = await eligible(client)
      const { row, op, actor } = current
      if (actor !== snapshot.actor || op.operation_id !== snapshot.op.operation_id ||
          op.destination_digest !== snapshot.op.destination_digest || op.amount_minor !== snapshot.op.amount_minor ||
          +op.first_attempt_at !== +snapshot.op.first_attempt_at || row.provider_deal_id !== snapshot.row.provider_deal_id ||
          row.provider_payment_id !== snapshot.row.provider_payment_id || row.amount_minor !== snapshot.row.amount_minor ||
          row.vendor_id !== snapshot.row.vendor_id || +current.lookup.expiresAt !== +snapshot.lookup.expiresAt) throw reconcile()
      await saveProviderResult(client, await reserve(client, row, op), checked)
      await client.query(`insert into audit_log(actor_id,action,entity,entity_id,diff)
        values($1,'safe_deal_transfer_reconciliation','deal',$2,$3::jsonb)`,
      [actor, dealId, JSON.stringify({ kind, status: checked.status })])
    })
  }

  async function refund(dealId: string, permit: (client: Queryable) => Promise<void>) {
    const work = await db.tx(async client => {
      await permit(client)
      const row = await loadSafeDealForProvider(client, dealId, scope, true)
      if (!row) throw notFound('Безопасная сделка не найдена')
      if (row.phase === 'refunded' || (row.refunded_minor !== '0' && row.refunded_minor === row.planned_refund_minor)) return null
      if (!['refund_ready', 'refund_processing'].includes(row.phase) || row.planned_refund_minor === null) throw safeDealUnavailable()
      const op = await existingOperation(client, row.deal_id, 'refund')
      if (op?.result === 'canceled') throw reconcile()
      if (!op?.provider_id) requireProcessorWindow(row)
      const next = await acquire(client, row, 'refund', Number(row.planned_refund_minor))
      await client.query("update vendor_safe_deals set phase='refund_processing' where deal_id=$1", [row.deal_id])
      return next
    })
    await execute(work)
  }

  return { checkout, cancelCheckout, sync, payout, refund, reconcilePayment, reconcileTransfer }
}

export type SafeDealProcessor = ReturnType<typeof createSafeDealProcessor>

export function safeDealDisabled(): never {
  throw new AppError(503, 'safe_deal_sandbox_disabled', 'Безопасная сделка недоступна')
}
