import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import type { ServicePaymentRegistration } from '../src/service-plans/provider.js'
import { createYooKassaSandboxProvider, YOOKASSA_SANDBOX } from '../src/service-plans/yooKassaSandbox.js'

const config = { shopId: '123456', secretKey: 'synthetic-test-key', returnOrigin: 'https://web.example.test' }
const bankPage = 'https://yoomoney.ru/checkout/payments/v2/contract?orderId=synthetic'
const testShop = () => Response.json({ account_id: config.shopId, test: true, status: 'enabled' })

function sample() {
  const orderId = randomUUID(), paymentId = randomUUID()
  const createdAt = new Date(Date.now() - 2000)
  const request: ServicePaymentRegistration = {
    orderId, amount: 12345, currency: 'RUB', createdAt, firstAttempt: true,
    quoteExpiresAt: new Date(Date.now() + 60_000), claimRetry: async () => false,
    description: 'Synthetic test order', returnPath: '/settings?serviceOrder=' + orderId,
  }
  const pending = {
    id: paymentId, test: true, status: 'pending', paid: false, created_at: createdAt.toISOString(),
    amount: { value: '123.45', currency: 'RUB' }, recipient: { account_id: config.shopId },
    metadata: { order_id: orderId }, confirmation: { type: 'redirect', confirmation_url: bankPage },
  }
  return { orderId, paymentId, request, pending }
}

describe('YooKassa sandbox', () => {
  it('is disabled by default and refuses an active configuration outside the isolated test runtime', async () => {
    expect(loadConfig({ NODE_ENV: 'test' }).servicePlanYooKassaSandbox).toBeNull()
    const variables = {
      SERVICE_PLAN_YOOKASSA_SANDBOX_ENABLED: 'true', SERVICE_PLAN_YOOKASSA_SANDBOX_SHOP_ID: config.shopId,
      SERVICE_PLAN_YOOKASSA_SANDBOX_SECRET_KEY: config.secretKey, SERVICE_PLAN_YOOKASSA_SANDBOX_RETURN_ORIGIN: config.returnOrigin,
    }
    expect(() => loadConfig({ NODE_ENV: 'development', ...variables })).toThrow('NODE_ENV=test')
    expect(loadConfig({ NODE_ENV: 'test', ...variables }).servicePlanYooKassaSandbox).toEqual(config)
    await expect(buildApp({ env: 'test', databaseUrl: null, servicePlanYooKassaSandbox: config }))
      .rejects.toThrow('isolated local test database')
  })

  it('registers an exact test amount and requests a redirect with a stable idempotence key', async () => {
    const { orderId, paymentId, request, pending } = sample()
    const http = vi.fn<typeof fetch>().mockResolvedValueOnce(testShop()).mockResolvedValueOnce(Response.json(pending))
    const result = await createYooKassaSandboxProvider(config, http).ensurePayment(request)
    expect(result).toMatchObject({ confirmationUrl: bankPage, status: { provider: YOOKASSA_SANDBOX, paymentId, state: 'pending' } })
    expect(String(http.mock.calls[0]?.[0])).toBe('https://api.yookassa.ru/v3/me')
    const [url, options] = http.mock.calls[1]!
    expect(String(url)).toBe('https://api.yookassa.ru/v3/payments')
    expect(new Headers(options?.headers).get('Idempotence-Key')).toBe(`tili-order-${orderId}`)
    expect(JSON.parse(String(options?.body))).toEqual({
      amount: { value: '123.45', currency: 'RUB' }, capture: true,
      confirmation: { type: 'redirect', return_url: `${config.returnOrigin}${request.returnPath}` },
      description: request.description, metadata: { order_id: orderId },
    })
  })

  it('finds a payment on a later page after a lost response, then reads its stored ID after a restart', async () => {
    const { orderId, paymentId, request, pending } = sample()
    const http = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(testShop())
      .mockRejectedValueOnce(new Error('lost response'))
      .mockResolvedValueOnce(Response.json({ type: 'list', items: [], next_cursor: 'next-page' }))
      .mockResolvedValueOnce(Response.json({ type: 'list', items: [pending] }))
      .mockResolvedValueOnce(Response.json({ ...pending, status: 'succeeded', paid: true, captured_at: new Date().toISOString() }))
    const provider = createYooKassaSandboxProvider(config, http)
    await expect(provider.ensurePayment(request)).rejects.toThrow('lost response')
    const claimRetry = vi.fn(async () => true)
    expect((await provider.ensurePayment({ ...request, firstAttempt: false, claimRetry })).status).toMatchObject({ paymentId, state: 'pending' })
    expect(claimRetry).not.toHaveBeenCalled()
    expect(String(http.mock.calls[3]?.[0])).toContain('cursor=next-page')
    const restarted = createYooKassaSandboxProvider(config, http)
    expect(await restarted.readPayment(orderId, { ...request, paymentId })).toMatchObject({ state: 'paid', paidAt: expect.any(Date) })
    expect(String(http.mock.calls[4]?.[0])).toBe(`https://api.yookassa.ru/v3/payments/${paymentId}`)
  })

  it('requires a retry claim and never starts a checkout after the quote expires', async () => {
    const { request, pending } = sample()
    const http = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ type: 'list', items: [] }))
      .mockResolvedValueOnce(Response.json({ type: 'list', items: [] }))
      .mockResolvedValueOnce(testShop())
      .mockResolvedValueOnce(Response.json(pending))
      .mockResolvedValueOnce(Response.json({ type: 'list', items: [] }))
    const provider = createYooKassaSandboxProvider(config, http)
    await expect(provider.ensurePayment({ ...request, firstAttempt: false })).rejects.toMatchObject({ code: 'yookassa_sandbox_unavailable' })
    const claimRetry = vi.fn(async () => true)
    expect((await provider.ensurePayment({ ...request, firstAttempt: false, claimRetry })).status.state).toBe('pending')
    expect(claimRetry).toHaveBeenCalledTimes(1)
    await expect(provider.ensurePayment({ ...request, firstAttempt: false, claimRetry, quoteExpiresAt: new Date(0) }))
      .rejects.toMatchObject({ code: 'yookassa_sandbox_unavailable' })
    expect(claimRetry).toHaveBeenCalledTimes(1)
    expect(http.mock.calls.map(([, options]) => options?.method)).toEqual(['GET', 'GET', 'GET', 'POST', 'GET'])
  })

  it('reads cancellation and full refund and rejects a live checkout or mismatched payment', async () => {
    const { paymentId, orderId, request, pending } = sample()
    const paid = { ...pending, status: 'succeeded', paid: true, captured_at: new Date().toISOString() }
    const http = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...pending, status: 'canceled' }))
      .mockResolvedValueOnce(Response.json({ ...paid, refunded_amount: paid.amount }))
      .mockResolvedValueOnce(testShop())
      .mockResolvedValueOnce(Response.json({ ...pending, test: false }))
      .mockResolvedValueOnce(testShop())
      .mockResolvedValueOnce(Response.json({ ...pending, amount: { value: '23.45', currency: 'RUB' } }))
      .mockResolvedValueOnce(testShop())
      .mockResolvedValueOnce(Response.json({ ...pending, confirmation: { type: 'redirect', confirmation_url: 'https://other.example.test' } }))
    const provider = createYooKassaSandboxProvider(config, http)
    expect(await provider.readPayment(orderId, { ...request, paymentId })).toMatchObject({ state: 'canceled' })
    expect(await provider.readPayment(orderId, { ...request, paymentId })).toMatchObject({ state: 'refunded', refundedAmount: 12345, paidAt: expect.any(Date) })
    for (let invalid = 0; invalid < 3; invalid++) {
      await expect(provider.ensurePayment(request)).rejects.toMatchObject({ code: 'yookassa_sandbox_invalid' })
    }
  })

  it('performs no POST with a live shop and leaves an unconfirmed order open for verification', async () => {
    const { orderId, request } = sample()
    const http = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ account_id: config.shopId, test: false, status: 'enabled' }))
      .mockResolvedValueOnce(Response.json({ type: 'list', items: [null] }))
      .mockResolvedValueOnce(Response.json({ type: 'list', items: [] }))
    const provider = createYooKassaSandboxProvider(config, http)
    await expect(provider.ensurePayment(request)).rejects.toMatchObject({ code: 'yookassa_sandbox_invalid' })
    await expect(provider.readPayment(orderId, request)).rejects.toMatchObject({ code: 'yookassa_sandbox_invalid' })
    expect(await provider.readPayment(orderId, request)).toBeNull()
    expect(http.mock.calls.map(([, options]) => options?.method)).toEqual(['GET', 'GET', 'GET'])
  })
})
