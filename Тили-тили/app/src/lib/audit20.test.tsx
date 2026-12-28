// @vitest-environment jsdom
/*
 * Аудит, блок 8: живой канал и уведомления.
 *
 *  — ссылки уведомлений сервера переводятся в маршруты приложения по роли:
 *    `/wedding` и `/vendor-app` раньше вели в никуда, подрядчика по
 *    `/deal/{id}` вели на экран сделки пары;
 *  — канал чата после 4401 (истёк токен) обновляет токен запросом, а не
 *    переподключается десять раз с тем же истёкшим;
 *  — push на устройстве: клиентская половина (подписка → сервер) существует
 *    и честно показывает отказ сервера без ключей.
 */
import { render, cleanup, waitFor, fireEvent, screen, within } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { notificationRoute } from '@/lib/api/notifications'
import { openChatSocket } from '@/lib/api/chats'
import type { components } from '@/lib/api/schema'
import App from '@/App'

const DELIVERY_DEAL_ID = '368a34a2-f646-4ebb-88bd-ff9aeb75455c'
const DELIVERY_NOTICE = `/deal/${DELIVERY_DEAL_ID}?delivery=1`
const DELIVERY_API = `/deals/${DELIVERY_DEAL_ID}/order/delivery`

describe('ссылки уведомлений → маршруты приложения', () => {
  it('пара: сделка, гости, чек-лист, день X, свадьба, чат', () => {
    expect(notificationRoute('/deal/d1')).toBe('/deal/d1')
    expect(notificationRoute('/guests')).toBe('/wedding/guests')
    expect(notificationRoute('/checklist')).toBe('/wedding/checklist')
    expect(notificationRoute('/dayx')).toBe('/dayx')
    expect(notificationRoute('/wedding')).toBe('/wedding')
    expect(notificationRoute('/chats/c1')).toBe('/us/chats/c1')
    expect(notificationRoute('/vendor-app')).toBe('/vendor-app')
  })
  it('подрядчик: сделки списком в кабинете, чужие экраны пары — никуда', () => {
    expect(notificationRoute('/deal/d1', { vendor: true })).toBe('/vendor-app/deals')
    expect(notificationRoute('/wedding', { vendor: true })).toBe('/vendor-app')
    expect(notificationRoute('/dayx', { vendor: true })).toBe('/vendor-app')
    expect(notificationRoute('/guests', { vendor: true })).toBeNull()
    /* Переписка подрядчика — в кабинете (фича 007), а не на экранах пары (ревью 015). */
    expect(notificationRoute('/chats/c1', { vendor: true })).toBe('/vendor-app/chats/c1')
    expect(notificationRoute('/vendor-app/verification', { vendor: true })).toBe('/vendor-app/verification')
    expect(notificationRoute('/support/moderation', { vendor: true })).toBe('/support/moderation')
    expect(notificationRoute('/support')).toBe('/support')
    expect(notificationRoute('/search', { vendor: true })).toBeNull()
    expect(notificationRoute('/search')).toBe('/search')
  })
  it('незнакомая ссылка — никуда', () => {
    expect(notificationRoute('/nowhere')).toBeNull()
    expect(notificationRoute(null)).toBeNull()
  })
  it('отказ в заявке ведёт в чат пары и при наличии анкеты подрядчика', () => {
    expect(notificationRoute('/us/chats/c1')).toBe('/us/chats/c1')
    expect(notificationRoute('/us/chats/c1', { vendor: true })).toBe('/us/chats/c1')
    expect(notificationRoute('/us/chats/c1/extra')).toBeNull()
    expect(notificationRoute('https://elsewhere.invalid/us/chats/c1')).toBeNull()
  })
  it('открывает материалы пары и при наличии анкеты подрядчика', () => {
    expect(notificationRoute(DELIVERY_NOTICE)).toBe(DELIVERY_NOTICE)
    expect(notificationRoute(DELIVERY_NOTICE, { vendor: true })).toBe(DELIVERY_NOTICE)
  })
  it.each([
    '/deal/d1?delivery=1',
    `/deal/${DELIVERY_DEAL_ID}?delivery=0`,
    `${DELIVERY_NOTICE}&delivery=1`,
    `${DELIVERY_NOTICE}#materials`,
    `//example.invalid${DELIVERY_NOTICE}`,
  ])('отклоняет ссылку вне формата материалов %s', link => {
    expect(notificationRoute(link, { vendor: true })).toBeNull()
  })
})

class FakeSocket {
  static last: FakeSocket | null = null
  onopen: (() => void) | null = null
  onmessage: ((e: MessageEvent<string>) => void) | null = null
  onclose: ((e: CloseEvent) => void) | null = null
  url: string
  constructor(url: string) { this.url = url; FakeSocket.last = this }
  close() { /* закрыт клиентом */ }
}

describe('живой канал чата', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'a', refreshToken: 'r' }))
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))))
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('4401 от сервера → запрос, обновляющий токен, а не тихий повтор с тем же', async () => {
    const close = openChatSocket('c1', () => undefined)
    expect(FakeSocket.last?.url).toContain('/chats/c1/ws?token=a')
    FakeSocket.last!.onclose!({ code: 4401 } as CloseEvent)
    await waitFor(() => expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.some(c => String(c[0]).includes('/users/me'))).toBe(true))
    close()
  })

  it('обычный обрыв токен не трогает', async () => {
    const close = openChatSocket('c1', () => undefined)
    FakeSocket.last!.onclose!({ code: 1006 } as CloseEvent)
    await new Promise(r => setTimeout(r, 20))
    expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.some(c => String(c[0]).includes('/users/me'))).toBe(false)
    close()
  })
})

/* Сеть по таблице; значение с `status` — ответ с этим кодом. */
type Reply = unknown | { status: number; body: unknown }
function serve(routes: Record<string, Reply>) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const json = (body: unknown, status = 200) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^\/api/, '').split('?')[0] ?? ''
    let body: unknown = null
    try { body = init?.body ? JSON.parse(String(init.body)) : null } catch { body = null }
    calls.push({ method: init?.method ?? 'GET', path, body })
    if (!(path in routes)) return Promise.resolve(json({ error: { code: 'not_found', message: `нет ответа для ${path}` } }, 404))
    const r = routes[path] as { status?: number; body?: unknown }
    if (r && typeof r === 'object' && 'status' in r && typeof r.status === 'number') return Promise.resolve(json(r.body, r.status))
    return Promise.resolve(routes[path]).then(body => json(body))
  }))
  return calls
}

function fakeBrowserPush(subscribed: boolean) {
  const subscription = {
    toJSON: () => ({ endpoint: 'https://push.example/abc', keys: { p256dh: 'p256', auth: 'auth' } }),
    unsubscribe: vi.fn(async () => true),
  }
  const pushManager = {
    getSubscription: async () => (subscribed ? subscription : null),
    subscribe: async () => subscription,
  }
  Object.defineProperty(navigator, 'serviceWorker', { value: { ready: Promise.resolve({ pushManager }) }, configurable: true })
  vi.stubGlobal('PushManager', function PushManager() { /* признак поддержки */ })
  const requestPermission = vi.fn(async () => 'granted')
  vi.stubGlobal('Notification', { permission: 'default', requestPermission })
  return { subscription, requestPermission }
}

const ME = { id: 'u1', name: 'Аня', phone: '+79990000000', push: {}, quietHours: null }
const CHANNELS = { inApp: true, webPush: { state: 'configured', applicationServerKey: 'AQID' } }

describe('уведомления о материалах сделки', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('tt_onboarded', '1')
    localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'a', refreshToken: 'r' }))
    localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('откатывает отказ прочитать всё, открывает задачу другой свадьбы и возвращает фокус', async () => {
    function Back() {
      const navigate = useNavigate()
      return <button type="button" onClick={() => void navigate(-1)}>Тестовый возврат</button>
    }

    const weddingId = '00000000-0000-4000-8000-000000000063'
    const taskId = '00000000-0000-4000-8000-000000000064'
    const active = { id: 'w1', title: 'Текущая свадьба', date: '2027-06-17', role: 'couple' }
    const target = { ...active, id: weddingId, title: 'Другая свадьба' }
    const calls = serve({
      '/users/me': ME, '/weddings': [active, target], '/weddings/w1': active, '/weddings/w1/slots': [], '/me/favorites': [],
      '/notifications': [
        { id: 'note-task', title: 'Пора позвонить', kind: 'task', read: false, link: `/wedding/checklist?task=${taskId}&wedding=${weddingId}` },
        { id: 'note-info', title: 'Новость без ссылки', read: false },
      ],
      '/notifications/read-all': { status: 503, body: { error: { code: 'unavailable', message: 'Не удалось отметить' } } },
      '/notifications/note-task/read': { status: 204, body: null },
      [`/weddings/${weddingId}`]: target,
      [`/weddings/${weddingId}/members`]: [],
      [`/weddings/${weddingId}/tasks`]: [{ id: taskId, title: 'Созвон с командой другой свадьбы', done: false }],
    })
    render(<MemoryRouter initialEntries={['/notifications']}><App /><Back /></MemoryRouter>)
    const taskNotice = await screen.findByRole('button', { name: /Пора позвонить/ })
    const information = screen.getByRole('button', { name: /Новость без ссылки/ })
    expect(within(information).queryByText('Открыть')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Прочитать все' }))
    expect(within(taskNotice).getByText('Прочитано')).toBeTruthy()
    expect(within(information).getByText('Прочитано')).toBeTruthy()
    await waitFor(() => expect(within(information).getByText('Не прочитано')).toBeTruthy())
    expect(within(taskNotice).getByText('Не прочитано')).toBeTruthy()
    expect(calls.filter(call => call.method === 'POST' && call.path === '/notifications/read-all')).toHaveLength(1)

    await within(taskNotice).findByText('Открыть')
    fireEvent.click(taskNotice)
    expect(await screen.findByRole('button', { name: 'Созвон с командой другой свадьбы', expanded: true }, { timeout: 5000 })).toBeTruthy()
    expect(calls.some(call => call.path === '/weddings/w1/tasks')).toBe(false)
    expect(localStorage.getItem('tt_wedding_id')).toBe(JSON.stringify('w1'))
    fireEvent.click(screen.getByRole('button', { name: 'Тестовый возврат' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /Пора позвонить/ })))
  })

  it('открывает материалы другой свадьбы из входящих до ответа на запрос анкеты', async () => {
    const active = { id: 'w1', title: 'Текущая свадьба', date: '2027-06-17', role: 'couple' }
    const target = { ...active, id: 'w2', title: 'Другая свадьба' }
    const delivery: components['schemas']['OrderDeliveryView'] = {
      available: true, actorRole: 'couple', revision: 1, uploadEnabled: false, drafts: [],
      steps: [{ revision: 1, kind: 'submitted', summary: 'Готовая галерея другой свадьбы', materialUrl: null,
        dueOn: '2027-06-15', comment: null, createdAt: '2027-06-14T12:00:00Z', files: [] }],
    }
    const calls = serve({
      '/users/me': ME, '/weddings': [active, target], '/weddings/w1': active,
      '/weddings/w1/slots': [], '/me/favorites': [],
      '/vendor/profile': new Promise(() => {}),
      '/notifications': [{ id: 'notice', kind: 'deal', title: 'Подрядчик сдал результат', read: false, link: DELIVERY_NOTICE }],
      '/notifications/notice/read': { status: 204, body: null },
      [DELIVERY_API]: delivery,
    })
    render(<MemoryRouter initialEntries={['/notifications']}><App /></MemoryRouter>)
    const notice = await screen.findByRole('button', { name: /Подрядчик сдал результат/ })
    await waitFor(() => {
      expect(calls.some(c => c.path === '/vendor/profile')).toBe(true)
      expect(calls.some(c => c.path === '/weddings/w1/slots')).toBe(true)
    })
    fireEvent.click(notice)

    await screen.findByRole('button', { name: 'Материалы по сделке', expanded: true }, { timeout: 5000 })
    await screen.findByText('Готовая галерея другой свадьбы')
    expect(calls.filter(c => c.path === DELIVERY_API).map(c => c.method)).toEqual(['GET'])
    expect(calls.some(c => c.method === 'POST' && c.path === '/notifications/notice/read')).toBe(true)
    expect(calls.some(c => c.path === '/weddings/w2/slots')).toBe(false)
    expect(localStorage.getItem('tt_wedding_id')).toBe(JSON.stringify('w1'))
  })

  it('открывает конкретную карточку подрядчика до ответа на запрос анкеты', async () => {
    const calls = serve({
      '/users/me': ME, '/weddings': [], '/me/favorites': [],
      '/vendor/profile': new Promise(() => {}),
      '/notifications': [
        { id: 'legacy', kind: 'deal', title: 'Обычная ссылка', read: false, link: `/deal/${DELIVERY_DEAL_ID}` },
        { id: 'list', kind: 'deal', title: 'Список сделок', read: false, link: '/vendor-app/deals' },
        { id: 'notice', kind: 'deal', title: 'Пара приняла результат', read: false, link: `/vendor-app/deals/${DELIVERY_DEAL_ID}` },
      ],
      '/notifications/legacy/read': { status: 204, body: null },
      '/notifications/list/read': { status: 204, body: null },
      '/notifications/notice/read': { status: 204, body: null },
      '/vendor/deals': { items: [{ id: DELIVERY_DEAL_ID, coupleName: 'Саша и Женя', state: 'done' }] },
      [`/deals/${DELIVERY_DEAL_ID}/events`]: [],
    })
    render(<MemoryRouter initialEntries={['/notifications']}><App /></MemoryRouter>)
    await screen.findByRole('button', { name: /Обычная ссылка/ })
    await waitFor(() => expect(calls.some(c => c.path === '/vendor/profile')).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: /Обычная ссылка/ }))
    fireEvent.click(screen.getByRole('button', { name: /Список сделок/ }))
    expect(calls.some(c => c.path === '/vendor/deals')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: /Пара приняла результат/ }))

    await screen.findByRole('heading', { name: 'Саша и Женя' })
    expect(calls.some(c => c.method === 'GET' && c.path === '/vendor/deals')).toBe(true)
    expect(calls.some(c => c.method === 'POST' && c.path === '/notifications/notice/read')).toBe(true)
  })

  it('показывает отказ сервера по прямой ссылке и не даёт принять результат', async () => {
    const calls = serve({
      '/users/me': ME, '/weddings': [], '/me/favorites': [],
      [DELIVERY_API]: { status: 403, body: { error: { code: 'forbidden', message: 'Доступ к материалам закрыт' } } },
    })
    render(<MemoryRouter initialEntries={[DELIVERY_NOTICE]}><App /></MemoryRouter>)

    await screen.findByRole('button', { name: 'Материалы по сделке', expanded: true })
    await screen.findByText('Доступ к материалам закрыт')
    expect(screen.queryByRole('button', { name: 'Принять результат' })).toBeNull()
    expect(calls.filter(c => c.path === DELIVERY_API).map(c => c.method)).toEqual(['GET'])
  })
})

describe('push на устройстве', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('tt_onboarded', '1')
    localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'a', refreshToken: 'r' }))
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    Reflect.deleteProperty(navigator, 'serviceWorker')
  })

  it('различает приём push-сервисом, доставку и прочтение во входящих', async () => {
    const pending = { providerAcceptedAt: null, confirmedDeliveryAt: null }
    const accepted = { state: 'provider_accepted', ...pending, providerAcceptedAt: '2026-11-11T09:01:00Z' }
    const calls = serve({ '/users/me': ME, '/weddings': [], '/me/favorites': [],
      '/notifications': [
        { id: 'queue', title: 'Очередь', read: false, push: { ...pending, state: 'queued' } },
        { id: 'accepted', title: 'Отправка', read: false, push: accepted },
        { id: 'quiet', title: 'Тихое сообщение', read: true, push: { ...pending, state: 'inbox_only' } },
        { id: 'unknown', title: 'История', read: false, push: { ...pending, state: 'unconfirmed' } },
        { id: 'legacy', title: 'Старый ответ сервера', read: true },
      ],
      '/notifications/accepted/read': { status: 204, body: null },
    })
    render(<MemoryRouter initialEntries={['/notifications']}><App /></MemoryRouter>)
    expect(await screen.findByText('Push в очереди')).toBeTruthy()
    expect(screen.getByText('Только в приложении')).toBeTruthy()
    expect(screen.getByText('Доставка push не подтверждена')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Старый ответ сервера Прочитано/ })).toBeTruthy()
    const acceptedRow = screen.getByRole('button', { name: /Принято push-сервисом, доставка не подтверждена Не прочитано/ })
    fireEvent.click(acceptedRow)
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.path === '/notifications/accepted/read')).toBe(true))
    expect(screen.getByRole('button', { name: /Принято push-сервисом, доставка не подтверждена Прочитано/ })).toBeTruthy()
    expect(screen.queryByText('Доставка push подтверждена')).toBeNull()
  })

  it('включение подписывает браузер и регистрирует подписку на сервере', async () => {
    fakeBrowserPush(false)
    const calls = serve({ '/users/me': ME, '/users/me/sessions': [], '/weddings': [], '/me/favorites': [], '/notifications': [],
      '/notifications/channels': CHANNELS, '/users/me/push-subscriptions': {} })
    render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('Push на этом устройстве выключен')).toBeTruthy(), { timeout: 4000 })
    fireEvent.click(screen.getByLabelText('Push на этом устройстве'))
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.path === '/users/me/push-subscriptions')).toBe(true))
    expect(calls.find(c => c.method === 'POST' && c.path === '/users/me/push-subscriptions')!.body).toEqual({
      endpoint: 'https://push.example/abc', applicationServerKey: 'AQID', keys: { p256dh: 'p256', auth: 'auth' },
    })
    await waitFor(() => expect(screen.getByText('Push включён на этом устройстве')).toBeTruthy())
  })

  it('сервер без ключей VAPID (501) — его текст на экране, подписка не считается включённой', async () => {
    const browser = fakeBrowserPush(false)
    serve({
      '/users/me': ME, '/users/me/sessions': [], '/weddings': [], '/me/favorites': [], '/notifications': [],
      '/notifications/channels': CHANNELS,
      '/users/me/push-subscriptions': { status: 501, body: { error: { code: 'push_not_configured', message: 'Web Push ещё не настроен: нет ключей VAPID. Уведомления приходят в приложении.' } } },
    })
    render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('Push на этом устройстве выключен')).toBeTruthy(), { timeout: 4000 })
    fireEvent.click(screen.getByLabelText('Push на этом устройстве'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Web Push ещё не настроен'))
    expect(browser.subscription.unsubscribe).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Push включён на этом устройстве')).toBeNull()
  })

  it('без ключей на сервере тумблера нет даже в сборке со старым ключом', async () => {
    vi.stubEnv('VITE_VAPID_PUBLIC_KEY', 'AQID')
    const browser = fakeBrowserPush(false)
    const calls = serve({ '/users/me': ME, '/users/me/sessions': [], '/weddings': [], '/me/favorites': [], '/notifications': [],
      '/notifications/channels': { inApp: true, webPush: { state: 'unavailable', reason: 'not_configured' } }, '/users/me/push-subscriptions': [] })
    render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>)
    await waitFor(() => expect(screen.getByText('Push появится, когда будут подключены ключи Web Push — уведомления пока в приложении')).toBeTruthy(), { timeout: 4000 })
    expect(screen.queryByLabelText('Push на этом устройстве')).toBeNull()
    expect(screen.getByRole('link', { name: 'Открыть уведомления' }).getAttribute('href')).toBe('/notifications')
    expect(browser.requestPermission).not.toHaveBeenCalled()
    expect(calls.some(c => c.method === 'POST' && c.path === '/users/me/push-subscriptions')).toBe(false)
  })

  it('после отказа запроса статус можно обновить и получить серверный ключ', async () => {
    fakeBrowserPush(false)
    const routes: Record<string, Reply> = { '/users/me': ME, '/users/me/sessions': [], '/weddings': [], '/me/favorites': [], '/notifications': [],
      '/notifications/channels': { status: 503, body: {} }, '/users/me/push-subscriptions': [] }
    const calls = serve(routes)
    render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>)
    const retry = await screen.findByRole('button', { name: 'Проверить Web Push снова' })
    expect(screen.queryByLabelText('Push на этом устройстве')).toBeNull()
    routes['/notifications/channels'] = CHANNELS
    fireEvent.click(retry)
    await screen.findByText('Push на этом устройстве выключен')
    expect(calls.filter(c => c.path === '/notifications/channels')).toHaveLength(2)
  })
})
