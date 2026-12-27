import { AppError, conflict } from '../errors.js'
import { uncertainWindowMs } from './provider.js'
import type { SafeDealAmount, SafeDealLookup, SafeDealOperation, SafeDealProvider, SafeDealReference, SafeDealRefund } from './provider.js'

export interface YooKassaSafeDealSandboxConfig { shopId: string; secretKey: string; returnOrigin: string }
export interface YooKassaSafeDealConfig extends YooKassaSafeDealSandboxConfig { mode: 'sandbox' | 'live' }
type ConnectedProvider = SafeDealProvider & { checkConnection(): Promise<void> }
type Json = Record<string, unknown>
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const idPatterns = { deal: new RegExp('^dl-' + uuid + '$'), payout: new RegExp('^po-' + uuid + '$'), payment: new RegExp('^' + uuid + '$'), refund: new RegExp('^' + uuid + '$') }
const skew = 60_000

export function createYooKassaSafeDealSandboxProvider(config: YooKassaSafeDealSandboxConfig, send: typeof fetch = fetch): ConnectedProvider {
  return createYooKassaSafeDealProvider({ ...config, mode: 'sandbox' }, send)
}

export function createYooKassaSafeDealProvider(config: YooKassaSafeDealConfig, send: typeof fetch = fetch): ConnectedProvider {
  const { mode, shopId, secretKey, returnOrigin } = config
  const isSandbox = mode === 'sandbox'
  const requiredEnvironment = isSandbox ? 'test' : 'production'
  function invalid(): never {
    throw new AppError(502, isSandbox ? 'safe_deal_sandbox_invalid' : 'safe_deal_provider_invalid', 'Не удалось подтвердить данные безопасной сделки')
  }
  function record(value: unknown): Json {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
    return value as Json
  }
  function id(value: unknown, kind: keyof typeof idPatterns): string {
    if (typeof value !== 'string' || !idPatterns[kind].test(value)) invalid()
    return value
  }
  function money(minor: number) {
    if (!Number.isSafeInteger(minor) || minor <= 0) invalid()
    const n = BigInt(minor)
    return { value: String(n / 100n) + '.' + String(n % 100n).padStart(2, '0'), currency: 'RUB' }
  }
  function checkAmount(value: unknown, expected: number) {
    const amount = record(value)
    if (amount.currency !== 'RUB' || amount.value !== money(expected).value) invalid()
  }
  function checkSettlement(values: unknown, expected: number) {
    if (!Array.isArray(values) || values.length !== 1) invalid()
    const settlement = record(values[0])
    if (settlement.type !== 'payout') invalid()
    checkAmount(settlement.amount, expected)
  }
  function date(value: unknown) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) invalid()
    const timestamp = new Date(value)
    if (!Number.isFinite(timestamp.getTime())) invalid()
    return timestamp
  }
  function checkReference(input: SafeDealReference) {
    if (!/^[a-zA-Z0-9:_-]{1,128}$/.test(input.reference) || !(input.createdAt instanceof Date) ||
        !Number.isFinite(input.createdAt.getTime()) || input.createdAt.getTime() > Date.now() + skew) invalid()
  }
  function checkCreation(body: Json, input: SafeDealReference) {
    checkReference(input)
    const created = date(body.created_at)
    if (created.getTime() < input.createdAt.getTime() - skew || created.getTime() > Date.now() + skew) invalid()
    return created
  }
  function verifyObject(body: Json, input: SafeDealReference) {
    if (body.test !== isSandbox || record(body.metadata).reference !== input.reference) invalid()
    return checkCreation(body, input)
  }
  function operation(body: Json, kind: 'payment' | 'payout' | 'refund', expected?: string): SafeDealOperation {
    const objectId = id(body.id, kind)
    if (expected !== undefined && expected !== objectId) invalid()
    const status = body.status
    if (status !== 'pending' && status !== 'succeeded' && status !== 'canceled') invalid()
    return { id: objectId, status }
  }

  const origin = URL.parse(returnOrigin)
  if ((mode !== 'live' && !isSandbox) || process.env.NODE_ENV !== requiredEnvironment || !/^\d{3,20}$/.test(shopId) || !secretKey ||
      !origin || origin.protocol !== 'https:' || origin.origin !== returnOrigin) invalid()
  const authorization = 'Basic ' + Buffer.from(shopId + ':' + secretKey).toString('base64')

  async function request(path: string, command?: { key: string; body: Json }): Promise<Json> {
    if (process.env.NODE_ENV !== requiredEnvironment) invalid()
    const headers = new Headers({ Authorization: authorization, Accept: 'application/json' })
    if (command) {
      if (!/^[a-zA-Z0-9:_.-]{1,64}$/.test(command.key)) invalid()
      headers.set('Idempotence-Key', command.key)
      headers.set('Content-Type', 'application/json')
    }
    let body: unknown
    try {
      const response = await send(new URL(path, 'https://api.yookassa.ru/v3/'), {
        method: command ? 'POST' : 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(8000),
        ...(command ? { body: JSON.stringify(command.body) } : {}),
      })
      if (response.status < 200 || response.status >= 300) throw new Error()
      body = await response.json()
    } catch {
      throw new AppError(502, isSandbox ? 'safe_deal_sandbox_unavailable' : 'safe_deal_provider_unavailable',
        isSandbox ? 'Тестовая ЮKassa не подтвердила операцию' : 'ЮKassa не подтвердила операцию')
    }
    return record(body)
  }

  async function ensureShop() {
    const shop = await request('me')
    if (shop.test !== isSandbox || shop.account_id !== shopId || shop.status !== 'enabled') invalid()
  }
  async function create(path: string, key: string, body: Json, firstAttemptAt?: Date) {
    await ensureShop()
    // The provider lookups above may have consumed the remaining retry window.
    if (path === 'payouts' || path === 'refunds') {
      if (!firstAttemptAt || !Number.isFinite(firstAttemptAt.getTime()) ||
          Date.now() - firstAttemptAt.getTime() >= uncertainWindowMs) {
        throw conflict('safe_deal_needs_reconciliation', 'Операция требует сверки сотрудником поддержки')
      }
    }
    return request(path, { key, body })
  }
  function dealSnapshot(body: Json, input: SafeDealReference, expected?: string) {
    const created = verifyObject(body, input)
    const dealId = id(body.id, 'deal')
    const status = body.status
    const expiresAt = date(body.expires_at)
    if ((expected !== undefined && dealId !== expected) || (status !== 'opened' && status !== 'closed') ||
        body.type !== 'safe_deal' || body.fee_moment !== 'deal_closed' || expiresAt <= created) invalid()
    return { id: dealId, status, expiresAt } as const
  }
  async function readDeal(input: SafeDealLookup) {
    return dealSnapshot(await request('deals/' + id(input.dealId, 'deal')), input, input.dealId)
  }
  async function openDeal(input: SafeDealLookup) {
    const deal = await readDeal(input)
    if (deal.status !== 'opened' || deal.expiresAt.getTime() <= Date.now()) invalid()
  }

  function paymentSnapshot(body: Json, input: SafeDealAmount, expected?: string) {
    verifyObject(body, input)
    checkAmount(body.amount, input.amountMinor)
    const deal = record(body.deal)
    if (record(body.recipient).account_id !== shopId || deal.id !== input.dealId) invalid()
    checkSettlement(deal.settlements, input.amountMinor)
    const result = operation(body, 'payment', expected)
    if (body.paid !== (result.status === 'succeeded')) invalid()
    let confirmationUrl: string | null = null
    if (result.status === 'pending' && body.confirmation !== undefined) {
      const confirmation = record(body.confirmation)
      const url = typeof confirmation.confirmation_url === 'string' && URL.parse(confirmation.confirmation_url)
      if (!url || url.protocol !== 'https:' || !['yoomoney.ru', 'yookassa.ru'].includes(url.hostname) ||
          url.port || url.username || url.password || confirmation.type !== 'redirect') invalid()
      confirmationUrl = url.href
    }
    return { ...result, confirmationUrl }
  }
  async function readPayment(input: SafeDealAmount & { paymentId: string }) {
    id(input.dealId, 'deal')
    return paymentSnapshot(await request('payments/' + id(input.paymentId, 'payment')), input, input.paymentId)
  }
  function payoutSnapshot(body: Json, input: SafeDealAmount, expected?: string) {
    verifyObject(body, input)
    checkAmount(body.amount, input.amountMinor)
    if (record(body.deal).id !== id(input.dealId, 'deal')) invalid()
    return operation(body, 'payout', expected)
  }

  // Refunds have no mandatory test flag or metadata. Re-read their parent payment
  // to establish shop, reference, test mode and deal before accepting a refund.
  async function checkParentPayment(input: SafeDealRefund) {
    if (input.amountMinor > input.paymentAmountMinor) invalid()
    money(input.amountMinor)
    const payment = await readPayment({ ...input, amountMinor: input.paymentAmountMinor })
    if (payment.status !== 'succeeded') invalid()
  }
  function refundSnapshot(body: Json, input: SafeDealRefund, expected?: string) {
    checkCreation(body, input)
    if ((body.test !== undefined && body.test !== isSandbox) || body.payment_id !== input.paymentId) invalid()
    const deal = record(body.deal)
    if (deal.id !== input.dealId) invalid()
    checkAmount(body.amount, input.amountMinor)
    checkSettlement(deal.refund_settlements, input.amountMinor)
    return operation(body, 'refund', expected)
  }
  return {
    async checkConnection() {
      await ensureShop()
      const list = await request('deals?limit=1')
      if (list.type !== 'list' || !Array.isArray(list.items) || list.items.length > 1) invalid()
      for (const item of list.items) {
        const deal = record(item)
        if (deal.type !== 'safe_deal' || deal.test !== isSandbox) invalid()
        id(deal.id, 'deal')
      }
    },
    readDeal, readPayment,
    async createDeal(input) {
      checkReference(input)
      const body = await create('deals', input.idempotencyKey, {
        type: 'safe_deal', fee_moment: 'deal_closed', metadata: { reference: input.reference },
      })
      return dealSnapshot(body, input)
    },
    async createPayment(input) {
      const amount = money(input.amountMinor)
      const url = URL.parse(input.returnUrl)
      if (!url || url.origin !== returnOrigin || url.username || url.password) invalid()
      await openDeal(input)
      const body = await create('payments', input.idempotencyKey, {
        amount, capture: true, deal: { id: input.dealId, settlements: [{ type: 'payout', amount }] },
        confirmation: { type: 'redirect', return_url: url.href }, metadata: { reference: input.reference },
      })
      return paymentSnapshot(body, input)
    },
    async findCheckoutPayment(input) {
      await ensureShop()
      await readDeal(input)
      const earliest = input.firstAttemptAt.getTime() - skew
      if (!Number.isFinite(earliest) || earliest < Date.now() - 365 * 86400000 || earliest < input.createdAt.getTime() - 2 * skew) invalid()
      const query = new URLSearchParams({ 'created_at.gte': new Date(earliest).toISOString(), limit: '100' })
      const matches: string[] = []
      const cursors = new Set<string>()
      // Incomplete listings are never evidence of an uncreated payment.
      for (let page = 0; page < 10; page++) {
        const list = await request('payments?' + query)
        if (list.type !== 'list' || !Array.isArray(list.items) || list.items.length > 100) invalid()
        for (const entry of list.items) {
          const payment = record(entry)
          const metadata = payment.metadata == null ? null : record(payment.metadata)
          const deal = payment.deal == null ? null : record(payment.deal)
          if (metadata?.reference === input.reference || deal?.id === input.dealId) {
            const scoped = paymentSnapshot(payment, input)
            if (date(payment.created_at).getTime() < earliest || matches.includes(scoped.id)) invalid()
            matches.push(scoped.id)
          }
        }
        if (list.next_cursor == null) {
          if (matches.length > 1) invalid()
          return matches[0] ? readPayment({ ...input, paymentId: matches[0] }) : null
        }
        if (typeof list.next_cursor !== 'string' || !list.next_cursor || list.next_cursor.length > 256 ||
            cursors.has(list.next_cursor) || list.items.length === 0) invalid()
        cursors.add(list.next_cursor)
        query.set('cursor', list.next_cursor)
      }
      invalid()
    },
    async createPayout(input) {
      const amount = money(input.amountMinor)
      if (typeof input.payoutToken !== 'string' || !/^[A-Za-z0-9_:.=+/-]{1,2048}$/.test(input.payoutToken) ||
          /^[\d-]+$/.test(input.payoutToken)) invalid()
      await openDeal(input)
      const body = await create('payouts', input.idempotencyKey, {
        amount, deal: { id: input.dealId }, payout_token: input.payoutToken,
        description: 'Выплата по безопасной сделке', metadata: { reference: input.reference },
      }, input.firstAttemptAt)
      return payoutSnapshot(body, input)
    },
    async readPayout(input) {
      return payoutSnapshot(await request('payouts/' + id(input.payoutId, 'payout')), input, input.payoutId)
    },
    async createRefund(input) {
      await checkParentPayment(input)
      const amount = money(input.amountMinor)
      // For a full refund with fee_moment=deal_closed the provider distributes
      // the whole refund from payment_id. A partial one specifies the allocation.
      const body = await create('refunds', input.idempotencyKey, {
        amount, payment_id: input.paymentId,
        ...(input.amountMinor < input.paymentAmountMinor ? { deal: { refund_settlements: [{ type: 'payout', amount }] } } : {}),
      }, input.firstAttemptAt)
      return refundSnapshot(body, input)
    },
    async findTransfer(input) {
      // One local transfer of each kind per deal. A missing, ambiguous or
      // truncated list never proves that another transfer would be safe.
      await checkParentPayment(input)
      const payout = input.kind === 'payout'
      const path = payout
        ? 'payouts/search?' + new URLSearchParams({ 'metadata[reference]': input.reference })
        : 'refunds?' + new URLSearchParams({ payment_id: input.paymentId })
      const list = await request(path)
      if (list.type !== 'list' || !Array.isArray(list.items)) invalid()
      if (list.next_cursor != null || list.items.length !== 1) return null
      const start = input.firstAttemptAt.getTime()
      const expiry = input.expiresAt.getTime()
      if (!Number.isFinite(start) || !Number.isFinite(expiry) || start < input.createdAt.getTime() || start >= expiry) invalid()
      function checked(body: Json, expectedId?: string) {
        const created = date(body.created_at).getTime()
        if (created < start - skew || created >= start + uncertainWindowMs + skew || created >= expiry) invalid()
        return payout ? payoutSnapshot(body, input, expectedId) : refundSnapshot(body, input, expectedId)
      }
      const match = checked(record(list.items[0]))
      const detail = await request((payout ? 'payouts/' : 'refunds/') + match.id)
      return checked(detail, match.id)
    },
    async findConfirmedRefund(input) {
      await checkParentPayment(input)
      const query = new URLSearchParams({ payment_id: input.paymentId, status: 'succeeded', limit: '100' })
      const list = await request('refunds?' + query)
      if (list.type !== 'list' || !Array.isArray(list.items) || list.next_cursor != null || list.items.length > 100) invalid()
      const expected = money(input.amountMinor)
      const matches = list.items.map(record).filter(refund => {
        const amount = record(refund.amount)
        return refund.payment_id === input.paymentId && refund.id !== input.priorRefundId &&
          amount.currency === expected.currency && amount.value === expected.value
      })
      if (matches.length > 1) invalid()
      if (!matches.length) return null
      const refundId = id(matches[0]!.id, 'refund')
      const read = refundSnapshot(await request('refunds/' + refundId), input, refundId)
      return read.status === 'succeeded' ? read : null
    },
    async readRefund(input) {
      const refundId = id(input.refundId, 'refund')
      await checkParentPayment(input)
      return refundSnapshot(await request('refunds/' + refundId), input, refundId)
    },
  }
}
