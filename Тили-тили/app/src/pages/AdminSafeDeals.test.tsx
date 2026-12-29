// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from '@/App'
import { AdminSafeDeals } from './AdminSafeDeals'
import { saveTokens } from '@/lib/api/client'
import type { SafeDealQueueItem } from '@/lib/api/adminSafeDeals'
import { setI18nLang } from '@/lib/i18n'

const path = '/admin/safe-deals'
const dealId = '3c249db6-a6d2-4deb-86b9-1a022d9bc375'
const paymentId = '5714ecd3-30cf-45b8-87ca-88e534729d7e'
const row: SafeDealQueueItem = {
  dealId, weddingId: '504e847c-9e07-4326-bcde-7cc593724852',
  phase: 'disputed', amountMinor: '250050', processorExpiresAt: '2027-06-25T12:00:00Z',
  reviewDeadline: '2027-06-22T12:00:00Z', disputeReason: 'Первая причина спора',
  resolutionReason: null, customerStatement: 'Позиция пары по заказу', vendorStatement: 'Позиция исполнителя по заказу',
  customerRefundMinor: '10050', vendorRefundMinor: '10050', deliveryRevision: 1,
  requiresProcessorReview: false, checkoutCancellationRequestedAt: null,
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

function serve(queue: () => Response, respond: (route: string) => Response = () => json({ ok: true })) {
  const calls: { route: string; body: unknown }[] = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const [route = ''] = String(input).replace(/^\/api/, '').split('?')
    if (route === path + '/activation' && init?.method === 'GET') {
      return Promise.resolve(json({ mode: 'unconfigured', status: 'unconfigured', acceptingNew: false, canManage: true, revision: 0 }))
    }
    if (route === path && init?.method === 'GET') return Promise.resolve(queue())
    if (route.startsWith(path + '/') && init?.method === 'POST') {
      calls.push({ route, body: JSON.parse(String(init.body)) })
      return Promise.resolve(respond(route))
    }
    return Promise.resolve(json({ error: { code: 'not_found', message: 'Неизвестный тестовый маршрут' } }, 404))
  }))
  return calls
}

function open(useApp = false) {
  render(<MemoryRouter initialEntries={[path]}>{useApp ? <App /> : <AdminSafeDeals />}</MemoryRouter>)
}

function decision(value: string, reason: string) {
  fireEvent.change(screen.getByLabelText('Решение по безопасной сделке'), { target: { value } })
  fireEvent.change(screen.getByLabelText('Причина решения'), { target: { value: reason } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить решение' }))
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('tt_onboarded', '1')
  setI18nLang('ru')
  saveTokens({ accessToken: 'operator-fixture', refreshToken: 'operator-refresh-fixture' })
})
afterEach(() => { cleanup(); saveTokens(null); vi.unstubAllGlobals(); localStorage.clear(); setI18nLang('ru') })

it('просит отдельное подтверждение боевого возврата', async () => {
  const calls = serve(() => json({ mode: 'live', items: [{ ...row, phase: 'refund_ready', plannedRefundMinor: '10050' }] }))
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Подготовить возврат покупателю' }))
  expect(calls).toEqual([])
  expect(screen.getByText(/операция с реальными деньгами/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Подтвердить операцию с реальными деньгами' }))
  await waitFor(() => expect(calls).toEqual([{ route: path + '/' + dealId + '/refund', body: { confirmLive: true } }]))
})

it('после неизвестного возврата показывает сделку и первым предлагает перечитать очередь', async () => {
  let refreshed = false
  const calls = serve(() => json({ mode: 'live', items: [{
    ...row, phase: refreshed ? 'refund_processing' : 'refund_ready', plannedRefundMinor: '10050',
    requiresProcessorReview: refreshed, canReconcileTransfer: refreshed,
  }] }), () => {
    refreshed = true
    return json({ error: { code: 'unavailable', message: 'Учебная потеря ответа' } }, 503)
  })
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Подготовить возврат покупателю' }))
  fireEvent.click(screen.getByRole('button', { name: 'Подтвердить операцию с реальными деньгами' }))
  await screen.findByText('Результат операции не подтверждён')
  expect(screen.getByText('Возврат покупателю')).toBeTruthy()
  expect(screen.getByText('Сделка ' + dealId)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Возобновить обработку возврата' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Обновить очередь' }))
  await screen.findByRole('button', { name: 'Найти возврат по сделке' })
  expect(screen.getByText('Результат операции не подтверждён')).toBeTruthy()
  expect(calls).toEqual([{ route: path + '/' + dealId + '/refund', body: { confirmLive: true } }])
})

it('открывает внутренний маршрут, показывает спор и отдельно запускает согласованный частичный возврат', async () => {
  let items = [row]
  const calls = serve(() => json({ items }), route => {
    items = route.endsWith('/resolve') ? [{ ...row, phase: 'refund_ready', resolutionReason: 'Подтверждено соглашение' }] : []
    return json({ ok: true })
  })
  open(true)
  const card = await screen.findByRole('region', { name: 'Сделка ' + dealId })
  expect(within(card).getByText('Первая причина спора')).toBeTruthy()
  expect(within(card).getByText('Позиция пары по заказу')).toBeTruthy()
  expect(within(card).getByText('Позиция исполнителя по заказу')).toBeTruthy()
  expect(within(card).getByText('Срок приёмки').nextElementSibling?.querySelector('time')?.dateTime).toBe(row.reviewDeadline)
  expect(within(card).getByRole('option', { name: /Разрешить согласованный частичный возврат.*100,50 ₽/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Запустить возврат в песочнице' })).toBeNull()
  expect(calls).toEqual([])
  decision('partial', '   ')
  expect(screen.getByRole('alert').textContent).toBe('Укажите причину решения')
  expect(calls).toEqual([])
  decision('partial', ' Подтверждено соглашение ')
  const refund = await screen.findByRole('button', { name: 'Запустить возврат в песочнице' })
  expect(screen.getByText('Решение по безопасной сделке записано')).toBeTruthy()
  expect(screen.getByText('Подтверждено соглашение')).toBeTruthy()
  expect(calls).toEqual([{ route: path + '/' + dealId + '/resolve',
    body: { decision: 'refund', reason: 'Подтверждено соглашение', refundMinor: 10050 } }])
  fireEvent.click(refund)
  await screen.findByText('В очереди безопасных сделок нет заявок')
  expect(screen.getByText('Запрос на возврат обработан')).toBeTruthy()
  expect(calls[1]).toEqual({ route: path + '/' + dealId + '/refund', body: {} })
})

it.each(['release', 'refund'] as const)('разбирает просроченную приёмку без опции частичного возврата при разных согласиях (%s)', async kind => {
  let items = [{ ...row, phase: 'manual_review', vendorRefundMinor: '25050' }]
  const calls = serve(() => json({ items }), () => { items = []; return json({ ok: true }) })
  open()
  await screen.findByText('Срок приёмки истёк, начата ручная проверка')
  expect(screen.queryByRole('option', { name: /Разрешить согласованный частичный возврат/ })).toBeNull()
  decision(kind, 'Просроченная приёмка разобрана')
  await screen.findByText('Решение по безопасной сделке записано')
  expect(calls).toEqual([{ route: path + '/' + dealId + '/resolve',
    body: { decision: kind, reason: 'Просроченная приёмка разобрана' } }])
})

it.each(['payout', 'refund'] as const)('ищет потерянный ответ %s без платёжной команды и обновляет очередь', async kind => {
  let items = [{ ...row, phase: kind + '_processing', requiresProcessorReview: true, canReconcileTransfer: true }]
  const calls = serve(() => json({ mode: 'live', items }), () => { items = []; return json({ ok: true }) })
  open()
  const name = kind === 'refund' ? 'Найти возврат по сделке' : 'Найти выплату по сделке'
  const button = await screen.findByRole('button', { name })
  expect(screen.queryByRole('button', { name: 'Возобновить обработку возврата' })).toBeNull()
  fireEvent.click(button)
  await screen.findByText('В очереди безопасных сделок нет заявок')
  expect(calls).toEqual([{ route: path + '/' + dealId + '/reconcile-transfer', body: { kind } }])
})

it('продолжение возврата требует явного подтверждения и использует команду возврата', async () => {
  const calls = serve(() => json({ mode: 'live', items: [{ ...row, phase: 'refund_processing', plannedRefundMinor: '10050' }] }))
  open()
  const resume = await screen.findByRole('button', { name: 'Возобновить обработку возврата' })
  expect(screen.queryByRole('button', { name: 'Найти возврат по сделке' })).toBeNull()
  fireEvent.click(resume)
  expect(calls).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Подтвердить операцию с реальными деньгами' }))
  await waitFor(() => expect(calls).toEqual([{ route: path + '/' + dealId + '/refund', body: { confirmLive: true } }]))
})

it('оставляет отменённую операцию на ручной проверке без новых команд', async () => {
  const calls = serve(() => json({ items: [{ ...row, phase: 'refund_processing', requiresProcessorReview: true, canReconcileTransfer: false }] }))
  open()
  await screen.findByText('Нужна сверка с платёжным сервисом')
  expect(screen.queryByRole('button', { name: /возврат/i })).toBeNull()
  expect(calls).toEqual([])
})

it.each([true, false])('сверяет неоплаченный заказ по подтверждённому UUID или по сделке (%s)', async byId => {
  let items = [{ ...row, phase: 'unpaid', requiresProcessorReview: true,
    checkoutCancellationRequestedAt: '2027-06-23T12:00:00Z' }]
  const calls = serve(() => json({ items }), () => { items = []; return json({ ok: true }) })
  open()
  const input = await screen.findByLabelText('UUID платежа из кабинета ЮKassa')
  expect(screen.getByText('Нужна сверка с платёжным сервисом')).toBeTruthy()
  if (byId) {
    const reconcile = screen.getByRole('button', { name: 'Сверить платёж из кабинета' })
    fireEvent.change(input, { target: { value: 'не идентификатор' } })
    fireEvent.click(reconcile)
    expect(screen.getByRole('alert').textContent).toBe('Укажите UUID платежа')
    expect(calls).toEqual([])
    fireEvent.change(input, { target: { value: paymentId } })
    fireEvent.click(reconcile)
  } else {
    fireEvent.click(screen.getByRole('button', { name: 'Найти платёж по сделке' }))
  }
  await screen.findByText('Сверка платежа завершена')
  expect(calls).toEqual([{ route: path + '/' + dealId + '/reconcile-payment', body: byId ? { providerPaymentId: paymentId } : {} }])
})

it.each([
  [true, null],
  [false, '2027-06-23T12:00:00Z'],
] as const)('не предлагает поиск по сделке без условия очереди (%s, %s)', async (requiresProcessorReview, checkoutCancellationRequestedAt) => {
  const calls = serve(() => json({ items: [{ ...row, phase: 'unpaid', requiresProcessorReview, checkoutCancellationRequestedAt }] }))
  open()
  await screen.findByLabelText('UUID платежа из кабинета ЮKassa')
  expect(screen.queryByRole('button', { name: 'Найти платёж по сделке' })).toBeNull()
  expect(calls).toEqual([])
})

it.each([403, 503])('закрывает очередь при отказе чтения %s', async status => {
  const calls = serve(() => json({ error: { code: 'closed', message: 'Тестовая безопасная сделка выключена' } }, status))
  open()
  expect((await screen.findByRole('alert')).textContent).toContain(status === 403
    ? 'Раздел для сотрудников платформы' : 'Очередь безопасных сделок недоступна')
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByText('В очереди безопасных сделок нет заявок')).toBeNull()
  expect(calls).toEqual([])
})

it.each([403, 503])('закрывает ранее полученные данные при отказе записи %s', async status => {
  const calls = serve(() => json({ items: [row] }), () => json({ error: { code: 'closed', message: 'Отказ' } }, status))
  open()
  await screen.findByText('Позиция пары по заказу')
  decision('release', 'Подтверждено')
  expect((await screen.findByRole('alert')).textContent).toContain(status === 403
    ? 'Раздел для сотрудников платформы' : 'Очередь безопасных сделок недоступна')
  expect(screen.queryByText('Позиция пары по заказу')).toBeNull()
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(calls).toHaveLength(1)
})
