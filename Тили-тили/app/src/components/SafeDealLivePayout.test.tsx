// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SafeDealPanel } from './SafeDealPanel'
import { saveTokens } from '@/lib/api/client'
import type { SafeDealView } from '@/lib/api/safeDeal'
import { setI18nLang } from '@/lib/i18n'
import { YOOKASSA_PAYOUT_WIDGET_URL, type YooKassaPayoutOptions } from '@/lib/yookassaPayoutWidget'

const path = '/deals/d1/order/safe-deal'
const view: SafeDealView = {
  mode: 'live', payoutAccountId: '903110', phase: 'release_ready', amountMinor: 205000,
  refundedMinor: 0, plannedDeliveryAt: null, reviewDeadline: null, processorExpiresAt: null,
  canCheckout: false, canDispute: false, canPayout: true, canConsentToPartialRefund: false,
}

const open = 'Открыть форму карты в ЮKassa'
const submit = 'Отправить выплату'
const cardToken = 'synthetic-payout-token'

function mockAppApi(snapshot = view) {
  const calls: { path: string; body: unknown }[] = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const destination = String(input).replace(/^\/api/, '')
    if (destination === path && init?.method === 'GET') {
      return Promise.resolve(new Response(JSON.stringify(snapshot), { headers: { 'content-type': 'application/json' } }))
    }
    if (destination === path + '/payout' && init?.method === 'POST') {
      calls.push({ path: destination, body: JSON.parse(String(init.body)) })
      return Promise.resolve(new Response(JSON.stringify({ ...snapshot, mode: undefined, phase: 'payout_processing', canPayout: false }),
        { headers: { 'content-type': 'application/json' } }))
    }
    return Promise.reject(new Error('Unexpected mock request'))
  }))
  return calls
}

function interceptWidgetScript() {
  const captured: HTMLScriptElement[] = []
  const append = document.head.append.bind(document.head)
  vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
    for (const node of nodes) {
      if (node instanceof HTMLScriptElement && node.src === YOOKASSA_PAYOUT_WIDGET_URL) captured.push(node)
      else append(node)
    }
  })
  return captured
}

function mockSdk() {
  const options: YooKassaPayoutOptions[] = []
  const mounts: string[] = []
  const clearListeners = vi.fn()
  class MockWidget {
    constructor(config: YooKassaPayoutOptions) { options.push(config) }
    render(id: string) {
      mounts.push(id)
      const iframe = document.createElement('iframe')
      iframe.title = 'Форма виджета'
      document.getElementById(id)?.append(iframe)
      return Promise.resolve(undefined)
    }
    clearListeners() { clearListeners() }
  }
  vi.stubGlobal('PayoutsData', MockWidget)
  return { options, mounts, clearListeners }
}

beforeEach(() => {
  setI18nLang('ru')
  saveTokens({ accessToken: 'widget-fixture', refreshToken: 'widget-refresh-fixture' })
})
afterEach(() => { cleanup(); saveTokens(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); setI18nLang('ru') })

it('лениво загружает только закреплённый виджет и передаёт лишь токен по явной команде', async () => {
  const scripts = interceptWidgetScript()
  const calls = mockAppApi()
  render(<SafeDealPanel dealId="d1" />)
  const action = await screen.findByRole('button', { name: open })
  expect(screen.getByRole('region', { name: 'Безопасная сделка' })).toBeTruthy()
  expect(screen.queryByText(/песочница/i)).toBeNull()
  expect(screen.queryByLabelText('Токен выплаты из песочницы')).toBeNull()
  expect(scripts).toHaveLength(0)
  fireEvent.click(action)
  expect(scripts.map(script => script.src)).toEqual([YOOKASSA_PAYOUT_WIDGET_URL])
  const sdk = mockSdk()
  const script = scripts[0]
  if (!script) throw new Error('Expected intercepted widget script')
  fireEvent.load(script)
  await screen.findByTitle('Форма виджета')
  expect(sdk.options[0]).toMatchObject({ type: 'safedeal', account_id: '903110', lang: 'ru_RU' })
  const result = { payout_token: cardToken, pan: '4111111111111111', first6: '411111' }
  act(() => sdk.options[0]?.success_callback(result))
  expect(screen.queryByTitle('Форма виджета')).toBeNull()
  expect(screen.queryByText(cardToken)).toBeNull()
  expect(screen.queryByText(result.pan)).toBeNull()
  expect(sdk.clearListeners).toHaveBeenCalledTimes(1)
  expect(calls).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: submit }))
  await screen.findByText('Выплата обрабатывается')
  expect(screen.queryByText(/песочница/i)).toBeNull()
  expect(calls).toEqual([{ path: path + '/payout', body: { payoutToken: cardToken } }])
})

it.each([
  { payoutAccountId: null },
  { payoutAccountId: 'merchant-123' },
  { canPayout: false },
])('не подключает виджет при недостающих серверных разрешениях или shopId', async override => {
  const scripts = interceptWidgetScript()
  const calls = mockAppApi({ ...view, ...override })
  render(<SafeDealPanel dealId="d1" />)
  await screen.findByText('Средства готовы к выплате')
  expect(screen.queryByRole('button', { name: open })).toBeNull()
  expect(screen.queryByLabelText('Токен выплаты из песочницы')).toBeNull()
  expect(scripts).toHaveLength(0)
  expect(calls).toEqual([])
})

it('называет оплату и отмену в реальном режиме без тестовых подписей', async () => {
  const checkoutUrl = 'https://yookassa.ru/checkout'
  mockAppApi({ ...view, phase: 'payment_pending', checkoutUrl, canCheckout: true,
    canCancelCheckout: true, canPayout: false })
  render(<SafeDealPanel dealId="d1" />)
  expect((await screen.findByRole('link', { name: 'Открыть оплату в новой вкладке' })).getAttribute('href')).toBe(checkoutUrl)
  expect(screen.getByRole('button', { name: 'Создать ссылку для оплаты' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Запросить отмену оплаты' })).toBeTruthy()
  expect(screen.queryByText(/тестов|песочница/i)).toBeNull()
})

it('отбрасывает callback после закрытия и сносит отделённый контейнер при уходе', async () => {
  const calls = mockAppApi()
  const sdk = mockSdk()
  const page = render(<SafeDealPanel dealId="d1" />)
  fireEvent.click(await screen.findByRole('button', { name: open }))
  await screen.findByTitle('Форма виджета')
  const previous = sdk.options[0]
  fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
  expect(sdk.clearListeners).toHaveBeenCalledTimes(1)
  act(() => previous?.success_callback({ payout_token: cardToken }))
  expect(screen.queryByRole('button', { name: submit })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: open }))
  await screen.findByTitle('Форма виджета')
  expect(sdk.mounts[1]).not.toBe(sdk.mounts[0])
  page.unmount()
  expect(sdk.clearListeners).toHaveBeenCalledTimes(2)
  act(() => sdk.options[1]?.success_callback({ payout_token: cardToken }))
  expect(document.querySelector('[id^="safe-deal-payout-card-"]')).toBeNull()
  expect(calls).toEqual([])
})

it('отменяет незавершённую загрузку скрипта и отбрасывает поздний load', async () => {
  const scripts = interceptWidgetScript()
  const calls = mockAppApi()
  const page = render(<SafeDealPanel dealId="d1" />)
  fireEvent.click(await screen.findByRole('button', { name: open }))
  const script = scripts[0]
  if (!script) throw new Error('Expected intercepted widget script')
  page.unmount()
  const sdk = mockSdk()
  fireEvent.load(script)
  expect(script.onload).toBeNull()
  expect(script.onerror).toBeNull()
  expect(sdk.options).toHaveLength(0)
  expect(calls).toEqual([])
})

it('не принимает номер карты вместо токена и не показывает исходный ответ SDK', async () => {
  const calls = mockAppApi()
  const sdk = mockSdk()
  render(<SafeDealPanel dealId="d1" />)
  fireEvent.click(await screen.findByRole('button', { name: open }))
  await waitFor(() => expect(sdk.options).toHaveLength(1))
  act(() => sdk.options[0]?.success_callback({ payout_token: '4111111111111111' }))
  expect(screen.getByRole('alert').textContent).toBe('Не удалось открыть или подтвердить форму ЮKassa')
  expect(screen.queryByText('4111111111111111')).toBeNull()
  expect(screen.queryByRole('button', { name: submit })).toBeNull()
  expect(calls).toEqual([])
})
