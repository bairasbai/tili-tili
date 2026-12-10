import { createHash, randomUUID } from 'node:crypto'
import { AppError, conflict, forbidden, notFound, validationFailed } from '../errors.js'
import type { Db, Queryable } from '../plugins/db.js'
import type { OrderContext } from '../orders/context.js'
import { enrollSafeDeal, loadSafeDeal, safeDealUnavailable, type SafeDealRow } from './model.js'
import type { SafeDealOperation, SafeDealPayment, SafeDealProvider, SafeDealSnapshot } from './provider.js'

type Kind = 'deal' | 'payment' | 'refund' | 'payout'
interface OperationRow {
  kind: Kind
  operation_id: string
  amount_minor: string | null
  destination_digest: string | null
  result: 'unconfirmed' | SafeDealOperation['status']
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
  if (op?.result === 'succeeded' || op?.result === 'canceled') return null
  if (op?.lease_until && op.lease_until > row.now) throw inProgress()
  if (op && !op.provider_id && row.now.getTime() - op.first_attempt_at.getTime() >= 23 * 60 * 60 * 1000) throw reconcile()
  if (op && !op.provider_id && op.destination_digest && (!token || digest(token) !== op.destination_digest)) {
    throw conflict('safe_deal_payout_token_changed', 'Для повтора используйте исходный тестовый токен выплаты')
  }
  if (!op) {
    op = (await client.query<OperationRow>(`insert into vendor_safe_deal_operations
      (deal_id,kind,operation_id,amount_minor,destination_digest) values($1,$2,$3,$4,$5) returning *`,
    [row.deal_id, kind, randomUUID(), amount, token ? digest(token) : null])).rows[0]!
  }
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
    return provider.createRefund({ ...input, idempotencyKey })
  }
  const input = paymentReference(row, amount)
  if (op.provider_id) return provider.readPayout({ ...input, payoutId: op.provider_id })
  requireProcessorWindow(row)
  if (!token) throw reconcile()
  return provider.createPayout({ ...input, idempotencyKey, payoutToken: token })
}

async function saveProviderResult(client: Queryable, work: Work, result: SafeDealSnapshot | SafeDealOperation | SafeDealPayment) {
  const row = await loadSafeDeal(client, work.row.deal_id, true)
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
    const phase = result.status === 'succeeded' ? 'held' : result.status === 'canceled' ? 'payment_canceled' : 'payment_pending'
    await client.query(`update vendor_safe_deals set phase=$2,provider_payment_id=$3,checkout_url=$4 where deal_id=$1`,
      [row.deal_id, phase, result.id, result.status === 'pending' ? result.confirmationUrl : null])
  } else if (kind === 'refund' && result.status === 'succeeded') {
    const phase = Number(work.op.amount_minor) === Number(row.amount_minor) ? 'refunded' : 'release_ready'
    await client.query('update vendor_safe_deals set phase=$2,refunded_minor=$3 where deal_id=$1',
      [row.deal_id, phase, work.op.amount_minor])
  } else if (kind === 'payout' && result.status === 'succeeded') {
    await client.query("update vendor_safe_deals set phase='paid_out' where deal_id=$1", [row.deal_id])
  }
}

export function createSafeDealProcessor(db: Db, provider: SafeDealProvider, returnOrigin: string) {
  async function execute(work: Work | null) {
    if (!work) return
    try {
      // Stable return target, independent of Host headers and request payload.
      const returnUrl = new URL('/wedding/slot/' + work.row.slot_id, returnOrigin).href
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
      const row = await enrollSafeDeal(client, order, userId, reviewer)
      return row.phase === 'unpaid' && !row.provider_deal_id ? acquire(client, row, 'deal', null) : null
    })
    await execute(createDeal)
    const createPayment = await db.tx(async client => {
      const { order, userId } = await permit(client)
      const row = await loadSafeDeal(client, order.dealId, true)
      if (!row || row.buyer_id !== userId) throw notFound('Безопасная сделка не найдена')
      if (row.phase !== 'unpaid') return null
      const minExpiry = Math.max(row.planned_delivery_at.getTime(), row.now.getTime()) + 11 * 24 * 60 * 60 * 1000
      if (!row.provider_expires_at || row.provider_expires_at.getTime() < minExpiry) {
        throw conflict('safe_deal_processor_expiring', 'Тестовый срок хранения заканчивается слишком рано для проверки заказа')
      }
      return acquire(client, row, 'payment', Number(row.amount_minor))
    })
    await execute(createPayment)
  }

  async function sync(permit: Permit) {
    const work = await db.tx(async client => {
      const { order, userId } = await permit(client)
      const row = await loadSafeDeal(client, order.dealId, true)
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
    await execute(work)
  }

  async function payout(permit: Permit, payoutToken: string) {
    if (!/^[A-Za-z0-9_:.=+/-]{1,2048}$/.test(payoutToken) || /^[\d-]+$/.test(payoutToken)) {
      throw validationFailed({ payoutToken: 'Укажите тестовый токен из формы выплаты' })
    }
    const work = await db.tx(async client => {
      const { order } = await permit(client)
      if (order.actorRole !== 'vendor') throw forbidden('Выплату запрашивает подрядчик')
      const row = await loadSafeDeal(client, order.dealId, true)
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

  async function refund(dealId: string, permit: (client: Queryable) => Promise<void>) {
    const work = await db.tx(async client => {
      await permit(client)
      const row = await loadSafeDeal(client, dealId, true)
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

  return { checkout, sync, payout, refund }
}

export type SafeDealProcessor = ReturnType<typeof createSafeDealProcessor>

export function safeDealDisabled(): never {
  throw new AppError(503, 'safe_deal_sandbox_disabled', 'Тестовая безопасная сделка выключена')
}
