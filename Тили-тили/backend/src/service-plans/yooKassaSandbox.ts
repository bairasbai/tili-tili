import { AppError } from '../errors.js'
import { isUuid } from '../ids.js'
import type { VerifiedPayment } from './orders.js'
import type { ServicePaymentLookup, ServicePaymentProvider, ServicePaymentRegistration, ServicePaymentStatus } from './provider.js'

const gateway = 'https://api.yookassa.ru/v3/'
const clockSkew = 60_000
const pageLimit = 8
export const YOOKASSA_SANDBOX = 'yookassa_sandbox'
export type YooKassaSandboxConfig = { shopId: string; secretKey: string; returnOrigin: string }

type RecordValue = Record<string, unknown>
type Snapshot = { status: VerifiedPayment; confirmationUrl: string | null }

function object(input: unknown): RecordValue | undefined {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as RecordValue : undefined
}

function invalid(): never {
  throw new AppError(502, 'yookassa_sandbox_invalid', 'ЮKassa вернула неподтверждённые данные тестового платежа')
}

function minor(input: unknown): number {
  const amount = object(input)
  if (amount?.currency !== 'RUB' || typeof amount.value !== 'string' || !/^\d{1,14}\.\d{2}$/.test(amount.value)) invalid()
  const value = Number(amount.value.replace('.', ''))
  if (!Number.isSafeInteger(value)) invalid()
  return value
}

function date(input: unknown): Date {
  const stamp = typeof input === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(input) ? new Date(input) : null
  if (!stamp || !Number.isFinite(stamp.getTime()) || stamp.getTime() > Date.now() + clockSkew) invalid()
  return stamp
}

function checkoutUrl(input: unknown): string | null {
  if (input === undefined) return null
  const confirmation = object(input)
  const url = typeof confirmation?.confirmation_url === 'string' ? URL.parse(confirmation.confirmation_url) : null
  if (confirmation?.type !== 'redirect' || !url || url.protocol !== 'https:' ||
      !['yoomoney.ru', 'yookassa.ru'].includes(url.hostname) || url.port || url.username || url.password) invalid()
  return url.href
}

function snapshot(body: unknown, orderId: string, lookup: ServicePaymentLookup, shopId: string): Snapshot {
  const payment = object(body)
  const id = payment?.id
  const paymentShop = object(payment?.recipient)?.account_id
  if (!payment || !isUuid(id) || (lookup.paymentId && id !== lookup.paymentId) ||
      payment.test !== true || paymentShop !== shopId || object(payment.metadata)?.order_id !== orderId ||
      minor(payment.amount) !== lookup.amount) invalid()
  const created = date(payment.created_at)
  if (created.getTime() < lookup.createdAt.getTime() - clockSkew) invalid()
  const refundedAmount = payment.refunded_amount === undefined ? 0 : minor(payment.refunded_amount)
  if (refundedAmount > lookup.amount) invalid()
  const common = { orderId, paymentId: id, provider: YOOKASSA_SANDBOX, amount: lookup.amount, currency: 'RUB', refundedAmount }
  if (payment.status === 'succeeded' && payment.paid === true) {
    const paidAt = date(payment.captured_at)
    if (paidAt.getTime() < created.getTime() - clockSkew) invalid()
    const status: VerifiedPayment = { ...common, state: refundedAmount === lookup.amount ? 'refunded' : 'paid', paidAt }
    return { status, confirmationUrl: null }
  }
  if (payment.paid !== false || refundedAmount !== 0) invalid()
  if (payment.status === 'canceled') return { status: { ...common, state: 'canceled' }, confirmationUrl: null }
  if (payment.status !== 'pending') invalid()
  return { status: { ...common, state: 'pending' }, confirmationUrl: checkoutUrl(payment.confirmation) }
}

export function createYooKassaSandboxProvider(config: YooKassaSandboxConfig, send: typeof fetch = fetch): ServicePaymentProvider {
  const authorization = 'Basic ' + Buffer.from(`${config.shopId}:${config.secretKey}`).toString('base64')

  async function query(path: string, action?: { key: string; body: RecordValue }): Promise<unknown> {
    const headers = new Headers({ Authorization: authorization, Accept: 'application/json' })
    if (action) {
      headers.set('Idempotence-Key', action.key)
      headers.set('Content-Type', 'application/json')
    }
    const response = await send(new URL(path, gateway), {
      method: action ? 'POST' : 'GET', headers, redirect: 'error',
      ...(action ? { body: JSON.stringify(action.body) } : {}), signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw new AppError(502, 'yookassa_sandbox_unavailable', 'Тестовый шлюз ЮKassa не подтвердил ответ')
    return response.json()
  }

  async function lookupPayment(orderId: string, lookup: ServicePaymentLookup): Promise<Snapshot | null> {
    if (lookup.paymentId) {
      if (!isUuid(lookup.paymentId)) invalid()
      return snapshot(await query(`payments/${lookup.paymentId}`), orderId, lookup, config.shopId)
    }
    const search = new URLSearchParams({ 'created_at.gte': new Date(lookup.createdAt.getTime() - clockSkew).toISOString(), limit: '100' })
    const seen = new Set<string>()
    for (let page = 0; page < pageLimit; page++) {
      const list = object(await query(`payments?${search}`))
      if (list?.type !== 'list' || !Array.isArray(list.items)) invalid()
      for (const item of list.items) {
        const payment = object(item)
        if (!payment || !isUuid(payment.id) || payment.test !== true ||
            (payment.metadata !== undefined && !object(payment.metadata))) invalid()
        if (object(payment.metadata)?.order_id === orderId) return snapshot(item, orderId, lookup, config.shopId)
      }
      // A missing item can still be an earlier registration with an ambiguous response.
      // Keep the local order pending instead of asserting that it never registered.
      if (list.next_cursor === undefined) return null
      if (typeof list.next_cursor !== 'string' || !list.next_cursor || seen.has(list.next_cursor)) invalid()
      seen.add(list.next_cursor)
      search.set('cursor', list.next_cursor)
    }
    return invalid()
  }

  async function register(request: ServicePaymentRegistration): Promise<Snapshot> {
    const returnUrl = new URL(request.returnPath, config.returnOrigin)
    if (returnUrl.origin !== config.returnOrigin || !isUuid(request.orderId) || !Number.isSafeInteger(request.amount) || request.amount <= 0) invalid()
    const shop = object(await query('me'))
    if (shop?.test !== true || shop.account_id !== config.shopId || shop.status !== 'enabled') invalid()
    if (request.quoteExpiresAt.getTime() <= Date.now() + 1000) invalid()
    const amount = BigInt(request.amount)
    const value = `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`
    const payment = await query('payments', { key: `tili-order-${request.orderId}`, body: {
      amount: { value, currency: 'RUB' }, capture: true,
      confirmation: { type: 'redirect', return_url: returnUrl.href },
      description: request.description.slice(0, 128), metadata: { order_id: request.orderId },
    } })
    return snapshot(payment, request.orderId, request, config.shopId)
  }

  return {
    code: YOOKASSA_SANDBOX,
    async ensurePayment(request) {
      const canRegister = () => request.quoteExpiresAt.getTime() > Date.now() + 1000
      const current = request.firstAttempt && !request.paymentId && canRegister()
        ? await register(request)
        : await lookupPayment(request.orderId, request)
      const eligible = !request.firstAttempt && !current && canRegister()
      const result = eligible && await request.claimRetry() && canRegister() ? await register(request) : current
      if (!result) throw new AppError(502, 'yookassa_sandbox_unavailable', 'Тестовый шлюз ЮKassa пока не подтвердил состояние заказа')
      return { ...result, confirmationUrl: result.status.state === 'pending' && canRegister() ? result.confirmationUrl : null }
    },
    async readPayment(orderId, lookup): Promise<ServicePaymentStatus | null> { return (await lookupPayment(orderId, lookup))?.status ?? null },
  }
}
