import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { TopBar } from '@/components/chrome'
import { saveTokens } from '@/lib/api/client'
import { Notifications } from './Account'
import { VendorDashboard, VendorDeals } from './VendorApp'
import { VendorDealCard, VendorLead } from './VendorExtras'

const profile = { id: 'v1', name: 'Студия', city: 'Уфа', published: true, blocked: false, verified: true }
const lead = { id: 'l1', coupleName: 'Саша и Женя', weddingDate: '2030-08-14', city: 'Уфа', status: 'new', chatId: 'c1' }
const orderId = '77777777-7777-4777-8777-777777777777'
const order = { id: orderId, leadId: lead.id, coupleName: lead.coupleName, weddingDate: lead.weddingDate,
  state: 'paid_deposit', programEvent: { name: 'Ужин второго дня', date: '2030-08-15' },
  price: { amount: 300000, currency: 'RUB' }, paid: { amount: 50000, currency: 'RUB' }, unknownAmountPayments: 1 }
const deals = { items: [{ ...order, id: 'd1', programEvent: { name: 'Регистрация', date: '2030-08-14' } }, order],
  amountIncomplete: true, expected: { amount: 500000, currency: 'RUB' } }
const notices = [
  { id: 'n1', title: 'Обычное изменение', link: `/deal/${orderId}`, kind: 'deal' },
  { id: 'n2', title: 'Запрошены правки', link: `/vendor-app/deals/${orderId}`, kind: 'deal' },
  { id: 'n3', title: 'Информация', link: '/unknown', kind: 'system' },
]
const failure = (status: number) => new Response(JSON.stringify({ error: { code: 'error', message: 'Нет ответа' } }),
  { status, headers: { 'Content-Type': 'application/json' } })
function deferred() {
  let resolve!: (value: unknown) => void
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function open(path: string, overrides: Record<string, unknown> = {}) {
  const calls: { route: string; body: unknown }[] = []
  const routes: Record<string, unknown> = {
    '/vendor/profile': profile, '/chats': [], '/vendor/calendar': [], '/vendor/calendar/external': [],
    '/vendor/leads': [lead], '/vendor/reviews': [], '/vendor/updates': [], '/vendor/deals': deals,
    [`/deals/${orderId}/events`]: [], [`/vendor/deals/${orderId}/payments`]: [],
    [`/deals/${orderId}/order/banquet-menu-bookings`]: { bookings: [] },
    [`/deals/${orderId}/order/next-action`]: { action: 'wait_delivery' },
    [`/deals/${orderId}/order/delivery`]: { actorRole: 'vendor', available: true, revision: 1, drafts: [],
      steps: [{ revision: 1, kind: 'submitted', summary: 'Переданные кадры', files: [], createdAt: '2030-08-20T12:00:00Z' }] },
    '/notifications': notices,
    ...overrides,
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^\/api/, '').split('?')[0]!
    const route = (init?.method ?? 'GET') === 'GET' ? url : `${init?.method} ${url}`
    calls.push({ route, body: init?.body ? JSON.parse(String(init.body)) : null })
    if (notices.some(n => route === `POST /notifications/${n.id}/read`)) return new Response(null, { status: 204 })
    const response = routes[route]
    if (response === undefined) throw Error('Unexpected synthetic route ' + route)
    const value = await (typeof response === 'function' ? response() : response)
    return value instanceof Response ? value : new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } })
  }))
  saveTokens({ accessToken: 'fixture-one', refreshToken: 'fixture-refresh' })
  window.history.replaceState({ idx: 0, key: 'entry' }, '', path)
  render(<BrowserRouter><Routes>
    <Route path="/vendor-app" element={<VendorDashboard />} />
    <Route path="/vendor-app/leads/:id" element={<VendorLead />} />
    <Route path="/vendor-app/chats/:id" element={<TopBar back title="Чат заявки" />} />
    <Route path="/vendor-app/deals" element={<VendorDeals />} />
    <Route path="/vendor-app/deals/:id" element={<VendorDealCard />} />
    <Route path="/vendor-app/notifications" element={<Notifications />} />
    <Route path="*" element={<p>Вне кабинета</p>} />
  </Routes></BrowserRouter>)
  return calls
}

afterEach(() => {
  cleanup()
  saveTokens(null)
  vi.unstubAllGlobals()
  window.history.replaceState({ idx: 0 }, '', '/')
})

const button = (name: string | RegExp) => screen.findByRole('button', { name })
const back = () => fireEvent.click(screen.getByRole('button', { name: 'Назад' }))

it('не предлагает вторую анкету до первой проверки, при перепроверке после 404 и после отказа', async () => {
  const initial = deferred(), next = deferred()
  let response = initial.promise
  const calls = open('/vendor-app', { '/vendor/profile': () => response })
  await waitFor(() => expect(calls.filter(c => c.route === '/vendor/profile')).toHaveLength(1))
  expect(screen.queryByText('Заполнить анкету')).toBeNull()
  initial.resolve(failure(404))
  await button('Заполнить анкету')
  response = next.promise
  fireEvent.focus(window)
  await screen.findByText('Проверяем статус анкеты…')
  expect(screen.queryByText('Заполнить анкету')).toBeNull()
  next.resolve(failure(403))
  await screen.findByText('Нет ответа')
  expect(screen.queryByText('Заполнить анкету')).toBeNull()
  expect(screen.queryByText(lead.coupleName)).toBeNull()
})

it('возвращает к заявке после чата, перечитывает истёкшее удержание и выбирает нужный заказ пары', async () => {
  const hold = deferred(), read = deferred()
  let leads: unknown = [lead]
  const calls = open('/vendor-app', {
    '/vendor/leads': () => leads,
    'POST /vendor/leads/l1': () => hold.promise,
  })
  const start = await button(/Саша и Женя.*Новая · Ответить/)
  expect(screen.getAllByText(lead.coupleName)).toHaveLength(1)
  fireEvent.click(start)
  await screen.findByText('Нажатие сразу отправит текст паре.')
  const holdButton = await button('Держать дату 72 часа')
  fireEvent.click(holdButton)
  fireEvent.click(holdButton)
  const held = { ...lead, status: 'hold', holdUntil: '2030-07-12T13:30:00Z' }
  leads = read.promise
  hold.resolve(held)
  await waitFor(() => expect(calls.filter(c => c.route === '/vendor/leads')).toHaveLength(3))
  expect((holdButton as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(holdButton)
  read.resolve([held])
  await screen.findByText('Ждём решения пары')
  expect(document.querySelector('time')?.dateTime).toBe(held.holdUntil)
  fireEvent.click(await button('Открыть чат'))
  await screen.findByText('Чат заявки')
  expect(location.pathname).toBe('/vendor-app/chats/c1')
  leads = [lead]
  back()
  const chat = await button('Открыть чат')
  await waitFor(() => expect(document.activeElement).toBe(chat))
  expect(screen.queryByText('Ждём решения пары')).toBeNull()
  await button('Держать дату 72 часа')
  fireEvent.click(chat)
  await screen.findByText('Чат заявки')
  leads = [{ ...lead, status: 'won' }]
  back()
  fireEvent.click(await button(/Открыть сделки/))
  fireEvent.click(await button(/15 августа 2030.*Ужин второго дня/))
  const action = await button('Пара проверяет результат')
  expect(location.pathname).toBe(`/vendor-app/deals/${orderId}`)
  expect(screen.getByText('Числовой остаток их не учитывает.')).toBeTruthy()
  fireEvent.click(action)
  await screen.findByText('Переданные кадры')
  expect(screen.queryByRole('button', { name: 'Принять результат' })).toBeNull()
  back()
  const selected = await button(/Ужин второго дня/)
  await waitFor(() => expect(document.activeElement).toBe(selected))
  expect(calls.filter(c => c.route.startsWith('POST'))).toEqual([{ route: 'POST /vendor/leads/l1', body: { action: 'hold' } }])
})

it('открывает из кабинета новости списка и заказа, возвращая фокус к каждому уведомлению', async () => {
  const calls = open('/vendor-app')
  fireEvent.click(await button('Уведомления'))
  const ordinary = await button(/Обычное изменение.*Открыть сделки/)
  fireEvent.click(ordinary)
  await button(/Ужин второго дня/)
  expect(location.pathname).toBe('/vendor-app/deals')
  back()
  const restored = await button(/Обычное изменение/)
  await waitFor(() => expect(document.activeElement).toBe(restored))
  fireEvent.click(await button(/Запрошены правки.*Открыть заказ/))
  await button('Пара проверяет результат')
  expect(location.pathname).toBe(`/vendor-app/deals/${orderId}`)
  back()
  const exact = await button(/Запрошены правки/)
  await waitFor(() => expect(document.activeElement).toBe(exact))
  fireEvent.click(await button(/Информация/))
  await waitFor(() => expect(calls.filter(c => c.route.startsWith('POST')).map(c => c.route))
    .toEqual(['POST /notifications/n1/read', 'POST /notifications/n2/read', 'POST /notifications/n3/read']))
  expect(location.pathname).toBe('/vendor-app/notifications')
})

it('ждёт роль, даёт повторить чтение после ошибки и не отправляет в карточку пары', async () => {
  const profileRead = deferred()
  let response: unknown = profileRead.promise
  open('/vendor-app/notifications', { '/vendor/profile': () => response })
  await screen.findByText('Проверяем, какие разделы вам доступны…')
  fireEvent.click(await button(/Обычное изменение/))
  expect(location.pathname).toBe('/vendor-app/notifications')
  profileRead.resolve(failure(500))
  await screen.findByText('Для перехода по части уведомлений нужно проверить доступ.')
  response = profile
  fireEvent.click(await button('Повторить'))
  await button(/Обычное изменение.*Открыть сделки/)
  back()
  await button('Уведомления')
  expect(location.pathname).toBe('/vendor-app')
})

it('при смене сеанса на вложенном экране не восстанавливает старую строку', async () => {
  open('/vendor-app/deals')
  fireEvent.click(await button(/Ужин второго дня/))
  await button('Пара проверяет результат')
  act(() => saveTokens({ accessToken: 'fixture-two', refreshToken: 'second-refresh' }))
  back()
  const row = await button(/Ужин второго дня/)
  expect(document.activeElement).not.toBe(row)
})
