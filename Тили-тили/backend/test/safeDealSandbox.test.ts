import { describe, expect, it, vi } from 'vitest'
import { createYooKassaSafeDealProvider, createYooKassaSafeDealSandboxProvider } from '../src/safe-deal/yooKassaSandbox.js'

const uuid = '2855940e-000f-5000-9000-1ef78d597562'
const dealId = 'dl-' + uuid
const payoutId = 'po-' + uuid
const refundId = '28618906-0015-5000-a000-1555d6d94c48'
const createdAt = new Date()
const date = createdAt.toISOString()
const expiresAt = new Date(+createdAt + 90 * 86_400_000).toISOString()
const config = { shopId: '11111', secretKey: 'test_secret', returnOrigin: 'https://example.invalid' }
const base = { reference: 'wedding-1', createdAt }
const key = { idempotencyKey: 'stable-key', firstAttemptAt: createdAt }
const metadata = { reference: base.reference }
const input = { ...base, dealId, amountMinor: 12501 }
const amount = { currency: 'RUB', value: '125.01' }
const settlement = [{ type: 'payout', amount }]
const shop = { test: true, account_id: config.shopId, status: 'enabled' }
const deal = { id: dealId, type: 'safe_deal', fee_moment: 'deal_closed', status: 'opened', expires_at: expiresAt,
  test: true, metadata, created_at: date }
const payment = { id: uuid, amount, recipient: { account_id: config.shopId }, test: true, status: 'succeeded', paid: true,
  metadata, deal: { id: dealId, settlements: settlement }, created_at: date }
const payout = { id: payoutId, amount, test: true, status: 'pending', metadata, created_at: date, deal: { id: dealId } }
const refund = { id: refundId, amount, payment_id: uuid, status: 'succeeded', created_at: date,
  deal: { id: dealId, refund_settlements: settlement } }
const refundInput = { ...input, paymentId: uuid, paymentAmountMinor: input.amountMinor }
const returnUrl = config.returnOrigin + '/orders/1'

function transport(...responses: unknown[]) {
  const calls: { path: string; method: string; key: string | null; body?: Record<string, unknown> }[] = []
  const send: typeof fetch = async (url, options) => {
    const address = new URL(String(url))
    expect(address.origin).toBe('https://api.yookassa.ru')
    expect(options?.redirect).toBe('error')
    expect(options?.signal).toBeInstanceOf(AbortSignal)
    const body = typeof options?.body === 'string' ? JSON.parse(options.body) : undefined
    calls.push({ path: address.pathname + address.search, method: options!.method!, key: new Headers(options?.headers).get('Idempotence-Key'), body })
    const result = responses.shift()
    if (result instanceof Error) throw result
    if (!result) throw new Error('Unexpected request')
    return Response.json(result)
  }
  return { send, calls }
}

function fixture(...responses: unknown[]) {
  const { send, calls } = transport(...responses)
  return { provider: createYooKassaSafeDealSandboxProvider(config, send), calls }
}

describe('sandbox safe deal protocol', () => {
  it('reads the negotiated deadline and checks the test shop before creating a deal', async () => {
    const { provider, calls } = fixture(shop, deal, deal)
    expect(await provider.createDeal({ ...base, ...key })).toEqual({ id: dealId, status: 'opened', expiresAt: new Date(expiresAt) })
    expect(await provider.readDeal({ ...base, dealId })).toMatchObject({ id: dealId })
    expect(calls.map(c => c.path)).toEqual(['/v3/me', '/v3/deals', '/v3/deals/' + dealId])
    expect(calls[1]).toMatchObject({ method: 'POST', key: key.idempotencyKey,
      body: { type: 'safe_deal', fee_moment: 'deal_closed', metadata } })
  })
  it('binds a payment and its full RUB settlement, then reconciles by id without issuing a second POST', async () => {
    const pending = { ...payment, status: 'pending', paid: false,
      confirmation: { type: 'redirect', confirmation_url: 'https://yoomoney.ru/checkout/test' } }
    const { provider, calls } = fixture(deal, shop, pending, payment)
    const result = await provider.createPayment({ ...input, ...key, returnUrl })
    expect(result).toEqual({ id: uuid, status: 'pending', confirmationUrl: pending.confirmation.confirmation_url })
    expect(calls.map(c => c.path)).toEqual(['/v3/deals/' + dealId, '/v3/me', '/v3/payments'])
    expect(calls[2]).toMatchObject({ key: key.idempotencyKey, body: { amount, capture: true, deal: payment.deal,
      confirmation: { type: 'redirect', return_url: returnUrl }, metadata } })
    expect(await provider.readPayment({ ...input, paymentId: uuid })).toEqual({ id: uuid, status: 'succeeded', confirmationUrl: null })
    expect(calls[3]).toMatchObject({ method: 'GET', path: '/v3/payments/' + uuid })
  })
  it('looks for the unique scoped checkout before resolving a lost payment response', async () => {
    const operation = { ...input, firstAttemptAt: createdAt }
    const absent = fixture(shop, deal, { type: 'list', items: [] })
    expect(await absent.provider.findCheckoutPayment(operation)).toBeNull()
    expect(absent.calls[2]?.path).toMatch(/^\/v3\/payments\?created_at\.gte=/)
    const first = { type: 'list', items: [{ amount }], next_cursor: 'other-page' }
    const second = { type: 'list', items: [payment] }
    const present = fixture(shop, deal, first, second, payment)
    expect(await present.provider.findCheckoutPayment(operation)).toMatchObject({ id: uuid, status: 'succeeded' })
    expect(present.calls[3]?.path).toContain('&cursor=other-page')
    expect(present.calls[4]?.path).toBe('/v3/payments/' + uuid)
    await expect(fixture(shop, deal, first, first).provider.findCheckoutPayment(operation)).rejects.toThrow()
    const wrongDeal = { ...payment, deal: { ...payment.deal, id: 'dl-' + refundId } }
    await expect(fixture(shop, deal, { ...second, items: [wrongDeal] }).provider.findCheckoutPayment(operation)).rejects.toThrow()
  })
  it('sends an opaque payout token only in the request and reconciles the saved payout id', async () => {
    const { provider, calls } = fixture(deal, shop, payout, { ...payout, status: 'succeeded' })
    expect(await provider.createPayout({ ...input, ...key, payoutToken: 'opaque_test_token' })).toEqual({ id: payoutId, status: 'pending' })
    expect(calls.map(c => c.path)).toEqual(['/v3/deals/' + dealId, '/v3/me', '/v3/payouts'])
    expect(calls[2]).toMatchObject({ key: key.idempotencyKey, body: { deal: { id: dealId }, payout_token: 'opaque_test_token', amount, metadata } })
    expect(calls[2]?.body).not.toHaveProperty('payout_destination_data')
    expect(await provider.readPayout({ ...input, payoutId })).toEqual({ id: payoutId, status: 'succeeded' })
  })
  it.each([12501, 503])('confirms parent test payment, creates and re-reads refund of %i kopecks', async amountMinor => {
    const partial = amountMinor !== input.amountMinor
    const refunded = partial ? { value: '5.03', currency: 'RUB' } : amount
    const refundDeal = { id: dealId, refund_settlements: [{ type: 'payout', amount: refunded }] }
    const dto = { ...refund, amount: refunded, deal: refundDeal }
    const { calls, provider } = fixture(payment, shop, dto, payment, dto)
    expect(await provider.createRefund({ ...refundInput, ...key, amountMinor })).toEqual({ id: refundId, status: 'succeeded' })
    expect(calls[2]?.body).toEqual({ amount: refunded, payment_id: uuid,
      ...(partial ? { deal: { refund_settlements: refundDeal.refund_settlements } } : {}) })
    expect(calls[2]?.key).toBe(key.idempotencyKey)
    expect(await provider.readRefund({ ...refundInput, amountMinor, refundId })).toMatchObject({ id: refundId })
    expect(calls.map(c => c.path)).toEqual(['/v3/payments/' + uuid, '/v3/me', '/v3/refunds', '/v3/payments/' + uuid, '/v3/refunds/' + refundId])
  })
  it.each(['payout', 'refund'] as const)('does not send a %s when shop verification crosses the retry boundary', async kind => {
    const { send, calls } = transport(kind === 'payout' ? deal : payment, shop, kind === 'payout' ? payout : refund)
    const boundary = +createdAt + 23 * 3600000
    vi.useFakeTimers()
    try {
      vi.setSystemTime(boundary - 1)
      const provider = createYooKassaSafeDealSandboxProvider(config, async (url, options) => {
        if (String(url).endsWith('/me')) vi.setSystemTime(boundary)
        return send(url, options)
      })
      const action = kind === 'payout' ? provider.createPayout({ ...input, ...key, payoutToken: 'opaque_token' })
        : provider.createRefund({ ...refundInput, ...key })
      await expect(action).rejects.toMatchObject({ code: 'safe_deal_needs_reconciliation' })
      expect(calls.map(c => c.method)).toEqual(['GET', 'GET'])
    } finally { vi.useRealTimers() }
  })
  it.each(['payout', 'refund'] as const)('recovers a lost %s using only verified provider reads', async kind => {
    const dto = kind === 'payout' ? payout : refund
    const { provider, calls } = fixture(payment, { type: 'list', items: [dto] }, { ...dto, status: 'succeeded' })
    const lookup = { ...refundInput, kind, firstAttemptAt: createdAt, expiresAt: new Date(expiresAt) }
    expect(await provider.findTransfer(lookup)).toEqual({ id: dto.id, status: 'succeeded' })
    const path = kind === 'payout' ? '/v3/payouts/search?metadata%5Breference%5D=wedding-1' : '/v3/refunds?payment_id=' + uuid
    expect(calls.map(c => c.path)).toEqual(['/v3/payments/' + uuid, path, '/v3/' + kind + 's/' + dto.id])
    expect(calls.every(c => c.method === 'GET' && c.key === null && !c.body)).toBe(true)
  })
  it.each(['payout', 'refund'] as const)('leaves absent, ambiguous or incomplete %s listings unresolved', async kind => {
    const dto = kind === 'payout' ? payout : refund
    for (const list of [{ items: [] }, { items: [dto, dto] }, { items: [dto], next_cursor: 'more' }]) {
      const { provider, calls } = fixture(payment, { type: 'list', ...list })
      expect(await provider.findTransfer({ ...refundInput, kind, firstAttemptAt: createdAt, expiresAt: new Date(expiresAt) })).toBeNull()
      expect(calls).toHaveLength(2)
    }
  })
  it.each(['payout', 'refund'] as const)('checks the %s listing and detail against the exact original attempt', async kind => {
    const dto = kind === 'payout' ? payout : refund
    const lookup = { ...refundInput, kind, createdAt: new Date(+createdAt - 3600000), firstAttemptAt: createdAt, expiresAt: new Date(expiresAt) }
    const list = { type: 'list', items: [dto] }
    const wrong = kind === 'payout' ? { metadata: { reference: 'other' } } : { payment_id: refundId }
    const beforeAttempt = new Date(+createdAt - 120000).toISOString()
    for (const overrides of [wrong, { test: false }, { deal: { id: 'dl-' + refundId } },
      { amount: { ...amount, value: '125.02' } }, { created_at: beforeAttempt }]) {
      const other = { ...dto, ...overrides }
      await expect(fixture(payment, { ...list, items: [other] }, dto).provider.findTransfer(lookup)).rejects.toThrow()
      await expect(fixture(payment, list, other).provider.findTransfer(lookup)).rejects.toThrow()
    }
    await expect(fixture({ ...payment, recipient: { account_id: '99999' } }, list, dto).provider.findTransfer(lookup)).rejects.toThrow()
    const afterWindow = new Date(+createdAt + 24 * 3600000)
    vi.useFakeTimers()
    try {
      vi.setSystemTime(afterWindow)
      const late = { ...dto, created_at: afterWindow.toISOString() }
      await expect(fixture(payment, { ...list, items: [late] }, late).provider.findTransfer(lookup)).rejects.toThrow()
    } finally { vi.useRealTimers() }
  })
  it('reconciles an expired deal only from a separately confirmed matching refund', async () => {
    const previousId = '3a618906-0015-5000-a000-1555d6d94c48'
    const list = { type: 'list', items: [{ ...refund, id: previousId }, refund] }
    const { provider, calls } = fixture(payment, list, refund)
    expect(await provider.findConfirmedRefund({ ...refundInput, priorRefundId: previousId })).toEqual({
      id: refundId, status: 'succeeded',
    })
    expect(calls.map(c => [c.method, c.path])).toEqual([
      ['GET', '/v3/payments/' + uuid],
      ['GET', '/v3/refunds?payment_id=' + uuid + '&status=succeeded&limit=100'],
      ['GET', '/v3/refunds/' + refundId],
    ])
    await expect(fixture(payment, { ...list, next_cursor: 'cursor' }).provider.findConfirmedRefund(refundInput)).rejects.toThrow()
    await expect(fixture(payment, list).provider.findConfirmedRefund(refundInput)).rejects.toThrow()
    expect(await fixture(payment, { type: 'list', items: [] }).provider.findConfirmedRefund(refundInput)).toBeNull()
  })
  it.each([{ ...shop, test: false }, { ...shop, account_id: 'other' }, { ...shop, status: 'disabled' }])('refuses an unconfirmed test shop', async bad => {
    const { calls, provider } = fixture(bad)
    await expect(provider.createDeal({ ...base, ...key })).rejects.toMatchObject({ code: 'safe_deal_sandbox_invalid' })
    expect(calls.map(c => c.method)).toEqual(['GET'])
  })
  it.each([{ ...payment, test: false }, { ...payment, recipient: { account_id: 'other' } }, { ...payment, metadata: {} },
    { ...payment, id: refundId }, { ...payment, deal: { ...payment.deal, id: 'dl-' + refundId } },
    { ...payment, deal: { ...payment.deal, settlements: [] } }, { ...payment, amount: { ...amount, currency: 'USD' } },
    { ...payment, status: 'pending', paid: false, confirmation: { type: 'redirect', confirmation_url: 'https://evil.invalid' } },
  ])('refuses a mismatched payment response before accepting its state', async bad => {
    await expect(fixture(bad).provider.readPayment({ ...input, paymentId: uuid })).rejects.toMatchObject({ code: 'safe_deal_sandbox_invalid' })
  })
  it('rejects a foreign deal before opening checkout or payout, and mismatched child objects', async () => {
    const { provider, calls } = fixture({ ...deal, metadata: { reference: 'other' } })
    await expect(provider.createPayout({ ...input, ...key, payoutToken: 'opaque_token' })).rejects.toMatchObject({ code: 'safe_deal_sandbox_invalid' })
    expect(calls.map(c => c.method)).toEqual(['GET'])
    await expect(fixture({ ...payout, test: false }).provider.readPayout({ ...input, payoutId })).rejects.toMatchObject({ code: 'safe_deal_sandbox_invalid' })
    await expect(fixture(payment, { ...refund, payment_id: refundId }).provider.readRefund({ ...refundInput, refundId })).rejects.toMatchObject({ code: 'safe_deal_sandbox_invalid' })
    await expect(fixture(payment, { ...refund, deal: {} }).provider.readRefund({ ...refundInput, refundId })).rejects.toMatchObject({ code: 'safe_deal_sandbox_invalid' })
  })
  it('rejects card numbers, foreign return URLs and excess refunds before network I/O', async () => {
    const { provider, calls } = fixture()
    await expect(provider.createPayout({ ...input, ...key, payoutToken: '5555555555554444' })).rejects.toThrow()
    await expect(provider.createPayment({ ...input, ...key, returnUrl: 'https://evil.invalid' })).rejects.toThrow()
    await expect(provider.createRefund({ ...refundInput, ...key, amountMinor: 12502 })).rejects.toThrow()
    expect(calls).toEqual([])
  })
  it('fails closed outside test and masks upstream details after a transport failure', async () => {
    const { provider } = fixture(shop, new Error('sensitive-provider-message'))
    await expect(provider.createDeal({ ...base, ...key })).rejects.toMatchObject({ code: 'safe_deal_sandbox_unavailable', message: 'Тестовая ЮKassa не подтвердила операцию' })
    vi.stubEnv('NODE_ENV', 'production')
    try {
      expect(() => fixture()).toThrow()
      await expect(provider.readDeal({ ...base, dealId })).rejects.toMatchObject({ code: 'safe_deal_sandbox_invalid' })
    } finally { vi.unstubAllEnvs() }
  })
})

describe('read-only connection and live object isolation', () => {
  it.each(['sandbox', 'live'] as const)('probes an enabled %s shop with two GETs and returns no merchant data', async mode => {
    const sandbox = mode === 'sandbox'
    vi.stubEnv('NODE_ENV', sandbox ? 'test' : 'production')
    try {
      for (const items of [[], [{ ...deal, test: sandbox }]]) {
        const { send, calls } = transport({ ...shop, test: sandbox }, { type: 'list', items })
        const provider = createYooKassaSafeDealProvider({ ...config, mode }, send)
        await expect(provider.checkConnection()).resolves.toBeUndefined()
        expect(calls).toEqual([
          { path: '/v3/me', method: 'GET', key: null, body: undefined },
          { path: '/v3/deals?limit=1', method: 'GET', key: null, body: undefined },
        ])
      }
    } finally { vi.unstubAllEnvs() }
  })

  it('requires production at construction and request time, and rejects a wrong shop before POST', async () => {
    const { send, calls } = transport(shop)
    const build = () => createYooKassaSafeDealProvider({ ...config, mode: 'live' }, send)
    expect(build).toThrow()
    vi.stubEnv('NODE_ENV', 'production')
    try {
      const provider = build()
      await expect(provider.createDeal({ ...base, ...key })).rejects.toMatchObject({ code: 'safe_deal_provider_invalid' })
      vi.stubEnv('NODE_ENV', 'test')
      await expect(provider.checkConnection()).rejects.toThrow()
      expect(calls.map(c => [c.path, c.method])).toEqual([['/v3/me', 'GET']])
    } finally { vi.unstubAllEnvs() }
  })

  it('rejects a missing mode flag, mismatched account, suspended shop, wrong deal or malformed deal list', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    try {
      const liveShop = { ...shop, test: false }
      for (const responses of [
        [{ ...liveShop, test: undefined }], [{ ...liveShop, account_id: '22222' }], [{ ...liveShop, status: 'disabled' }],
        [liveShop, { items: [] }], [liveShop, { type: 'list', items: [deal] }],
        [liveShop, { type: 'list', items: [{ ...deal, test: false, type: 'other' }] }],
      ]) {
        const { send, calls } = transport(...responses)
        await expect(createYooKassaSafeDealProvider({ ...config, mode: 'live' }, send).checkConnection()).rejects.toThrow()
        expect(calls.every(c => c.method === 'GET')).toBe(true)
      }
    } finally { vi.unstubAllEnvs() }
  })

  it('uses the matching shop before each live-profile command with a mocked transport', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    try {
      const merchant = { ...shop, test: false }, registered = { ...deal, test: false }, paid = { ...payment, test: false }
      const { send, calls } = transport(merchant, registered, registered, merchant, paid,
        registered, merchant, { ...payout, test: false }, paid, merchant, refund)
      const provider = createYooKassaSafeDealProvider({ ...config, mode: 'live' }, send)
      await provider.createDeal({ ...base, idempotencyKey: 'deal-key' })
      await provider.createPayment({ ...input, returnUrl, idempotencyKey: 'payment-key' })
      await provider.createPayout({ ...input, ...key, payoutToken: 'synthetic_token', idempotencyKey: 'payout-key' })
      await provider.createRefund({ ...refundInput, ...key, idempotencyKey: 'refund-key' })
      expect(calls.filter(c => c.method === 'POST').map(c => [c.path, c.key])).toEqual([
        ['/v3/deals', 'deal-key'], ['/v3/payments', 'payment-key'], ['/v3/payouts', 'payout-key'], ['/v3/refunds', 'refund-key'],
      ])
      for (const [index, call] of calls.entries()) {
        if (call.method === 'POST') expect(calls[index - 1]).toMatchObject({ path: '/v3/me', method: 'GET' })
      }
    } finally { vi.unstubAllEnvs() }
  })

  it('binds every read to the requested mode and confirms a flagless refund through its live parent', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    try {
      const livePayment = { ...payment, test: false }
      const { send, calls } = transport(
        { ...deal, test: false }, deal, livePayment, payment, { ...payout, test: false }, payout,
        livePayment, refund, livePayment, { ...refund, test: true }, payment,
      )
      const provider = createYooKassaSafeDealProvider({ ...config, mode: 'live' }, send)
      await expect(provider.readDeal({ ...base, dealId })).resolves.toMatchObject({ id: dealId })
      await expect(provider.readDeal({ ...base, dealId })).rejects.toThrow()
      await expect(provider.readPayment({ ...input, paymentId: uuid })).resolves.toMatchObject({ id: uuid })
      await expect(provider.readPayment({ ...input, paymentId: uuid })).rejects.toThrow()
      await expect(provider.readPayout({ ...input, payoutId })).resolves.toMatchObject({ id: payoutId })
      await expect(provider.readPayout({ ...input, payoutId })).rejects.toThrow()
      await expect(provider.readRefund({ ...refundInput, refundId })).resolves.toMatchObject({ id: refundId })
      await expect(provider.readRefund({ ...refundInput, refundId })).rejects.toThrow()
      await expect(provider.readRefund({ ...refundInput, refundId })).rejects.toThrow()
      expect(calls.every(c => c.method === 'GET')).toBe(true)
    } finally { vi.unstubAllEnvs() }
  })
})
