import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrderDelivery } from './OrderDelivery'
import { SafeDealPanel } from './SafeDealPanel'
import { saveTokens } from '@/lib/api/client'
import type { SafeDealView } from '@/lib/api/safeDeal'
import { setI18nLang } from '@/lib/i18n'

const path = '/deals/d1/order/safe-deal'
const initial: SafeDealView = {
  phase: 'unpaid',
  amountMinor: 200_050,
  refundedMinor: 0,
  plannedDeliveryAt: null,
  reviewDeadline: null,
  processorExpiresAt: null,
  canCheckout: false,
  canDispute: false,
  canPayout: false,
  canConsentToPartialRefund: false,
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

function serve(handler: (route: string, init?: RequestInit) => Response) {
  const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(handler(String(input).replace(/^\/api/, ''), init)))
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

beforeEach(() => {
  setI18nLang('ru')
  saveTokens({ accessToken: 'a', refreshToken: 'r' })
})

afterEach(() => {
  cleanup()
  saveTokens(null)
  setI18nLang('ru')
  vi.unstubAllGlobals()
})

it.each(['payout_processing', 'refund_processing'])('показывает ожидание сверки без повторной отправки %s', async phase => {
  const fetcher = serve(() => json({ ...initial, phase, requiresProcessorReview: true }))
  render(<SafeDealPanel dealId="d1" />)
  await screen.findByText('Нужна сверка с поддержкой. Повторять перевод не нужно.')
  expect(screen.queryByLabelText('Токен выплаты из песочницы')).toBeNull()
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each([undefined, false, true])('монтирует пилот только по флагу API %s', async safeDealEnabled => {
  const fetcher = serve(route => {
    if (route === path) return json(initial)
    if (route !== '/deals/d1/order/delivery') return json({}, 404)
    return json({ safeDealEnabled, available: true, actorRole: 'couple', revision: 0,
      uploadEnabled: false, drafts: [], steps: [] })
  })
  render(<OrderDelivery dealId="d1" />)
  fireEvent.click(screen.getByRole('button', { name: 'Материалы по сделке' }))
  await screen.findByText('Результат ещё не сдан.')
  if (safeDealEnabled) await screen.findByText('Оплата ещё не начата')
  else expect(screen.queryByRole('region', { name: 'Безопасная сделка · песочница' })).toBeNull()
  expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith(path))).toHaveLength(safeDealEnabled ? 1 : 0)
})

it.each([
  ['https://yoomoney.ru/checkout', true],
  ['https://yookassa.ru/checkout', true],
  ['https://yookassa.ru.example.invalid/checkout', false],
  ['http://yookassa.ru/checkout', false],
  ['https://user@YooKassa.ru/checkout', false],
] as const)('открывает оплату только явной ссылкой для разрешённого HTTPS адреса %s', async (checkoutUrl, allowed) => {
  const fetcher = serve(route => json(route === path
    ? { ...initial, canCheckout: true }
    : { ...initial, phase: 'payment_pending', checkoutUrl }))
  render(<SafeDealPanel dealId="d1" />)
  const checkout = await screen.findByRole('button', { name: 'Создать ссылку для тестовой оплаты' })
  expect(screen.queryByRole('link')).toBeNull()
  fireEvent.click(checkout)
  await screen.findByText('Ожидается подтверждение оплаты')
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', body: '{}' })
  if (allowed) {
    const link = screen.getByRole('link', { name: 'Открыть тестовую оплату в новой вкладке' })
    expect(link.getAttribute('href')).toBe(checkoutUrl)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
  } else {
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe('Ссылка для тестовой оплаты недоступна')
  }
})

it('показывает срок приёмки, выдаёт действия по флагам и отправляет сумму возврата в копейках', async () => {
  setI18nLang('en')
  const deadline = '2027-06-21T12:00:00Z'
  const fetcher = serve(route => json(route === path
    ? { ...initial, phase: 'review', reviewDeadline: deadline, canDispute: true, canConsentToPartialRefund: true }
    : { ...initial, phase: 'manual_review' }))
  render(<SafeDealPanel dealId="d1" />)
  await screen.findByText('Work is in the seven-day review period')
  expect(screen.getByText('2,000.50 ₽')).toBeTruthy()
  expect(screen.getByText('Review deadline').nextElementSibling?.querySelector('time')?.dateTime).toBe(deadline)
  expect(screen.getByRole('button', { name: 'Open financial dispute' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Send a test payout' })).toBeNull()
  fireEvent.change(screen.getByLabelText('Partial refund amount in rubles'), { target: { value: '125.50' } })
  fireEvent.click(screen.getByRole('button', { name: 'Agree to a partial refund' }))
  await screen.findByText('The review period ended. A manual review has started')
  expect(String(fetcher.mock.calls[1]?.[0])).toMatch(/\/partial-consent$/)
  expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', body: '{"refundMinor":12550}' })
})

it.each([false, undefined, true])('показывает ручную сверку с учётом canSync=%s', async canSync => {
  serve(() => json({ ...initial, phase: 'payment_pending', canSync }))
  render(<SafeDealPanel dealId="d1" />)
  await screen.findByText('Ожидается подтверждение оплаты')
  expect(!!screen.queryByRole('button', { name: 'Сверить статус безопасной сделки' })).toBe(canSync !== false)
})

it.each([
  ['payment_pending', false],
  ['payment_pending', undefined],
  ['held', true],
] as const)('не сверяет возврат из %s при флаге %s', async (phase, canSync) => {
  const fetcher = serve(() => json({ ...initial, phase, canSync }))
  const claimPaymentReturn = vi.fn(() => true)
  render(<SafeDealPanel dealId="d1" claimPaymentReturn={claimPaymentReturn} />)
  await waitFor(() => expect(claimPaymentReturn).toHaveBeenCalledTimes(1))
  expect(fetcher.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['GET'])
})

it.each([true, false])('показывает отдельную первичную причину только после её уточнения (%s)', async updated => {
  const original = 'Первая причина спора'
  const statement = updated ? 'Уточнённая позиция пары' : original
  serve(() => json({ ...initial, phase: 'disputed', disputeReason: original, customerStatement: statement,
    ownPartialConsentMinor: 12550, agreedPartialRefundMinor: 25050 }))
  render(<SafeDealPanel dealId="d1" />)
  await screen.findByText(statement)
  const label = screen.queryByText('Первичная причина спора')
  if (updated) expect(label?.nextElementSibling?.textContent).toBe(original)
  else expect(label).toBeNull()
  expect(screen.getByText('Сумма частичного возврата, на которую вы согласились').nextElementSibling?.textContent).toBe('125,50 ₽')
  expect(screen.getByText('Сумма частичного возврата, согласованная обеими сторонами').nextElementSibling?.textContent).toBe('250,50 ₽')
})

it.each([
  ['vendor', false, false],
  ['vendor', true, true],
  ['couple', false, false],
  ['couple', true, true],
  ['couple', undefined, true],
] as const)('соблюдает разрешённые действия сдачи для %s при флаге %s', async (actorRole, allowed, visible) => {
  const safeDealActions = allowed === undefined ? undefined : { canSubmit: allowed, canReview: allowed }
  const steps = actorRole === 'couple' ? [{
    kind: 'submitted', revision: 1, summary: 'Готовая работа', materialUrl: null,
    dueOn: null, comment: null, createdAt: '2027-06-14T12:00:00Z', files: [],
  }] : []
  serve(route => json(route === path ? initial : {
    safeDealEnabled: true, safeDealActions, available: true, actorRole, revision: steps.length,
    uploadEnabled: false, drafts: [], steps,
  }))
  render(<OrderDelivery dealId="d1" />)
  fireEvent.click(screen.getByRole('button', { name: 'Материалы по сделке' }))
  await screen.findByText(actorRole === 'couple' ? 'Готовая работа' : 'Результат ещё не сдан.')
  const name = actorRole === 'couple' ? 'Принять результат' : 'Сдать результат'
  expect(!!screen.queryByRole('button', { name })).toBe(visible)
  expect(!!screen.queryByRole('button', { name: 'Запросить правки' })).toBe(visible && actorRole === 'couple')
})

it('отправляет причину спора и отдельно сверяет его состояние', async () => {
  const disputed = { ...initial, phase: 'disputed', canDispute: true }
  const fetcher = serve(route => {
    if (route === path) return json({ ...initial, phase: 'review', canDispute: true })
    if (route === path + '/dispute') return json(disputed)
    return json({ ...initial, phase: 'refund_ready' })
  })
  render(<SafeDealPanel dealId="d1" />)
  const reason = await screen.findByLabelText('Причина спора')
  const openDispute = screen.getByRole('button', { name: 'Открыть финансовый спор' })
  expect(screen.getByText('После открытия спора выплата приостанавливается до решения.')).toBeDefined()
  fireEvent.change(reason, { target: { value: '  Результат не соответствует договорённости  ' } })
  fireEvent.click(openDispute)
  await screen.findByText('Финансовый спор рассматривается')
  expect(screen.queryByRole('button', { name: 'Открыть финансовый спор' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Добавить позицию по спору' })).toBeDefined()
  expect(screen.queryByText('После открытия спора выплата приостанавливается до решения.')).toBeNull()
  expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/complaints'))).toBe(false)
  expect(String(fetcher.mock.calls[1]?.[0])).toMatch(/\/dispute$/)
  expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
    method: 'POST', body: JSON.stringify({ reason: 'Результат не соответствует договорённости' }),
  })
  fireEvent.click(screen.getByRole('button', { name: 'Сверить статус безопасной сделки' }))
  await screen.findByText('Средства готовы к возврату')
  expect(String(fetcher.mock.calls[2]?.[0])).toMatch(/\/sync$/)
  expect(fetcher.mock.calls[2]?.[1]).toMatchObject({ method: 'POST', body: '{}' })
})

it('при потере ответа на подготовку ссылки показывает действие и обновляет статус чтением', async () => {
  let reads = 0
  const fetcher = serve(route => {
    if (route === path) {
      reads++
      return json({ ...initial, canCheckout: reads === 1, phase: reads === 1 ? 'unpaid' : 'payment_pending' })
    }
    throw new TypeError('Учебная потеря ответа')
  })
  render(<SafeDealPanel dealId="d1" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Создать ссылку для тестовой оплаты' }))
  await screen.findByText('Результат операции не подтверждён')
  expect(screen.getByText('Создание ссылки для оплаты')).toBeTruthy()
  const update = await screen.findByRole('button', { name: 'Обновить статус сделки' })
  await waitFor(() => expect((update as HTMLButtonElement).disabled).toBe(false))
  const previous = reads
  fireEvent.click(update)
  await waitFor(() => expect(reads).toBeGreaterThan(previous))
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  expect(screen.queryByRole('button', { name: 'Создать ссылку для тестовой оплаты' })).toBeNull()
})

it('сразу очищает токен песочницы и скрывает возможные реквизиты из ошибки сервера', async () => {
  const payoutToken = 'synthetic:sandbox-token'
  const fetcher = serve(route => route === path
    ? json({ ...initial, phase: 'release_ready', canPayout: true })
    : json({ error: { code: 'invalid', message: payoutToken } }, 422))
  render(<SafeDealPanel dealId="d1" />)
  const field = (await screen.findByLabelText('Токен выплаты из песочницы')) as HTMLInputElement
  expect(field.type).toBe('password')
  fireEvent.change(field, { target: { value: '4111111111111111' } })
  fireEvent.click(screen.getByRole('button', { name: 'Отправить тестовую выплату' }))
  expect(field.value).toBe('')
  expect(fetcher).toHaveBeenCalledTimes(1)
  fireEvent.change(field, { target: { value: payoutToken } })
  fireEvent.click(screen.getByRole('button', { name: 'Отправить тестовую выплату' }))
  expect(field.value).toBe('')
  await screen.findByText('Действие не подтверждено. Сверьте статус безопасной сделки.')
  expect(screen.queryByText(payoutToken)).toBeNull()
  expect(String(fetcher.mock.calls[1]?.[0])).toMatch(/\/payout$/)
  expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ payoutToken }) })
  await waitFor(() => expect(fetcher.mock.calls).toHaveLength(3))
})
