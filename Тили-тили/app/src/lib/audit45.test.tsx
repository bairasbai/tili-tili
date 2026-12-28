// @vitest-environment jsdom
/*
 * Ревью 015 (фичи 005–014) — фронт.
 *
 *  FA1 смерть сессии (сервер отверг refresh) — стор забывает свадьбу, как при
 *      выходе кнопкой: `tt_wedding_id` стёрт, экран говорит «войдите снова».
 *  FA2 отказ сервера на выходе (4xx) — словами под кнопкой, токены на месте.
 *  FB1 выбранный пакет уходит в бронь (`packageId`).
 *  FB2 мягкая бронь другой пары (`holdDates`) — не «свободен на вашу дату».
 *  FB5 с приглашения гостя есть путь к подаркам (`/gifts`).
 *  FB6 экран свадьбы без свадьбы — «заведите её», а не «0 гостей».
 *  V5  очередь консьержа в панели: телефон в карточке, «Подобрано» — POST {status: done}.
 * Харнесс `serve` — из audit36/audit41.
 */
import { render, cleanup, waitFor, fireEvent, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import App from '@/App'
import { VendorAvailabilityCalendar } from '@/components/VendorAvailabilityCalendar'
import { formatWeddingDate } from '@/lib/weddingDate'
import Invite from '@/pages/Invite'

vi.mock('@/lib/api/chats', async (orig) => ({
  ...await orig<object>(),
  openChatSocket: () => () => undefined,
}))

type Routes = Record<string, unknown>
type Call = { method: string; path: string; url: string; body: unknown }

function isStatus(v: unknown): v is { __status: number; body: unknown } {
  return typeof v === 'object' && v !== null && '__status' in v
}
const withStatus = (status: number, code: string, message: string, details?: Record<string, unknown>) =>
  ({ __status: status, body: { error: { code, message, ...(details ? { details } : {}) } } })

function serve(routes: Routes): Call[] {
  const calls: Call[] = []
  const json = (body: unknown, status = 200) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const full = String(input).replace(/^\/api/, '')
    const path = decodeURIComponent(full.split('?')[0] ?? '')
    let body: unknown = null
    try { body = init?.body ? JSON.parse(String(init.body)) : null } catch { body = init?.body }
    const call: Call = { method: init?.method ?? 'GET', path, url: full, body }
    calls.push(call)
    if (!(path in routes)) return Promise.resolve(json({ error: { code: 'not_found', message: `нет ответа для ${path}` } }, 404))
    const stored = routes[path]
    const reply = typeof stored === 'function' ? (stored as (c: Call) => unknown)(call) : stored
    if (isStatus(reply)) return Promise.resolve(json(reply.body, reply.__status))
    return Promise.resolve(json(reply))
  }))
  return calls
}

const text = (r: { container: HTMLElement }) => r.container.textContent ?? ''
const posts = (calls: Call[], path: string) => calls.filter(c => c.method === 'POST' && c.path === path)
const settle = () => new Promise(resolve => setTimeout(resolve, 60))

async function open(route: string, settled: string) {
  const r = render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>)
  await waitFor(() => expect(r.container.querySelector('[data-testid="route-loading"]')).toBeNull(), { timeout: 4000 })
  await waitFor(() => expect(text(r)).toContain(settled), { timeout: 4000 })
  return r
}

const couple = () => {
  localStorage.clear()
  localStorage.setItem('tt_onboarded', '1')
  localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'a', refreshToken: 'r' }))
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  localStorage.setItem('tt_wedding_date', JSON.stringify('2027-06-14'))
}
const WEDDING = { id: 'w1', title: 'Аня ♥ Боря', date: '2027-06-14', city: { name: 'Уфа', region: 'Башкортостан' }, tz: 'Asia/Yekaterinburg', members: [{ user: { id: 'u1', name: 'Аня' }, role: 'couple' }] }
const ME = { id: 'u1', name: 'Аня', phone: '+79990000000', isStaff: false, push: { tasks: true, chats: true, deals: true, tips: true }, quietHours: { from: '22:00', to: '09:00' } }
const SLOT = (id: string, categoryId: string, label: string) => ({ id, categoryId, label, deal: null, tileState: 'empty' })
const base = (over: Routes = {}): Routes => ({
  '/weddings': [{ ...WEDDING, role: 'couple' }],
  '/weddings/w1': WEDDING,
  '/weddings/w1/slots': [SLOT('s-photo', 'photo', 'Фотограф')],
  '/notifications': [],
  '/me/favorites': [],
  '/users/me': ME,
  '/users/me/sessions': [{ id: 'ses1', device: 'Этот телефон', current: true, createdAt: '2026-09-01T10:00:00.000Z' }],
  '/catalog/categories': [{ id: 'photo', title: 'Фотограф', icon: '📷' }],
  ...over,
})

describe('ревью 015: сессия и выход (FA1, FA2)', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('FA1: сервер отверг refresh — свадьба забыта на устройстве, экран зовёт войти', async () => {
    serve(base({
      '/weddings/w1/guests': withStatus(401, 'token_expired', 'Токен истёк'),
      '/auth/refresh': withStatus(401, 'refresh_expired', 'Сессия истекла'),
    }))
    /* Стор забыл свадьбу — запрос гостей сменился на «войдите»: та же кнопка
       «Войти», что у «сессия истекла», и никакого «свадьбы нет — заведите». */
    const r = await open('/wedding/guests', 'Войдите, чтобы увидеть свою свадьбу')
    expect(text(r)).toContain('Войти')
    expect(text(r)).not.toContain('заведите её')
    await waitFor(() => expect(localStorage.getItem('tt_wedding_id'), 'память стора очищена, как при выходе').toBeNull(), { timeout: 4000 })
    expect(localStorage.getItem('tt_auth')).toBeNull()
  })

  it('FA1: экран, не зависящий от свадьбы, после смерти сессии — «войдите», а не «Нужен заголовок Authorization» (живая проверка 2026-09-18)', async () => {
    /* Анкета подрядчика: сервер отверг токен и refresh — стор снял токены, экран
       перечитал анкету уже без заголовка. Служебный текст сервера про заголовок
       не должен доходить до человека; кнопка — «Войти», не «Повторить». */
    const noBearer = withStatus(401, 'unauthorized', 'Нужен заголовок Authorization: Bearer')
    serve(base({
      '/catalog/vendors/v1': () => (localStorage.getItem('tt_auth') ? withStatus(401, 'token_expired', 'Токен истёк') : noBearer),
      '/catalog/vendors/v1/availability': noBearer,
      '/catalog/vendors/v1/reviews': noBearer,
      '/catalog/vendors': noBearer,
      '/auth/refresh': withStatus(401, 'refresh_expired', 'Сессия истекла'),
    }))
    /* Первый ответ — «сессия истекла» (refresh отвергнут); перечитанный без
       токена — «войдите, чтобы продолжить». Оба ведут на вход, ни один не
       предлагает повтор. */
    const r = await open('/vendor/v1', 'Войти')
    expect(text(r)).toMatch(/Сессия истекла — войдите снова|Войдите, чтобы продолжить/)
    expect(text(r)).not.toContain('Нужен заголовок')
    expect(text(r)).not.toContain('Повторить')
    expect(localStorage.getItem('tt_auth')).toBeNull()
  })

  it('FA1: запрос без токена — «Нужен заголовок Authorization» становится «Войдите, чтобы продолжить», другие 401 идут как есть', async () => {
    localStorage.removeItem('tt_auth')
    serve(base({
      '/catalog/vendors/v1': withStatus(401, 'unauthorized', 'Нужен заголовок Authorization: Bearer'),
      '/auth/otp/verify': withStatus(401, 'unauthorized', 'Код неверный или устарел. Запросите новый.'),
    }))
    const { api, ApiError, SIGN_IN_REQUIRED, url } = await import('@/lib/api/client')
    const bare = await api.get(url('/catalog/vendors/{vendorId}', { vendorId: 'v1' })).catch((e: unknown) => e) as InstanceType<typeof ApiError>
    expect(bare).toBeInstanceOf(ApiError)
    expect([bare.status, bare.code, bare.message]).toEqual([401, 'unauthorized', SIGN_IN_REQUIRED])
    const otp = await api.post('/auth/otp/verify', { phone: '+79990000000', code: '0000', device: 'test' }).catch((e: unknown) => e) as InstanceType<typeof ApiError>
    expect(otp.message).toBe('Код неверный или устарел. Запросите новый.')
  })

  it('FA2: отказ сервера на «Выйти со всех устройств» — словами, токены остаются', async () => {
    serve(base({
      '/users/me/sessions': (c: Call) => (c.method === 'DELETE'
        ? withStatus(409, 'busy', 'Сначала завершите оплату')
        : [{ id: 'ses1', device: 'Этот телефон', current: true, createdAt: '2026-09-01T10:00:00.000Z' }]),
    }))
    const r = await open('/settings', 'Выйти со всех устройств')
    fireEvent.click(screen.getByText('Выйти со всех устройств').closest('button')!)
    await waitFor(() => expect(text(r)).toContain('Сначала завершите оплату'), { timeout: 4000 })
    expect(localStorage.getItem('tt_auth'), 'выход не состоялся — токены на месте').not.toBeNull()
    expect(text(r), 'экран не ушёл на вход').toContain('Выйти со всех устройств')
  })
})

describe('ревью 015: анкета подрядчика (FB1, FB2) и экран без свадьбы (FB6)', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const VENDOR = {
    id: 'v1', name: 'Студия «Пион»', categoryId: 'photo', city: 'Уфа', verified: false, hasVideo: false,
    priceFrom: { amount: 4_000_000, currency: 'RUB' }, rating: null, reviewsCount: 0,
    packages: [
      { id: 'p-small', name: 'Малый', price: { amount: 4_000_000, currency: 'RUB' }, items: [] },
      { id: 'p-big', name: 'Полный день', price: { amount: 9_000_000, currency: 'RUB' }, items: [] },
    ],
  }
  const vendorRoutes = (over: Routes = {}): Routes => base({
    '/vendors/v1/booking-policy': { mode: 'legacy_day', revision: '0' },
    '/catalog/vendors/v1': VENDOR,
    '/catalog/vendors': { items: [], nextCursor: null },
    '/catalog/vendors/v1/availability': { busyDates: [], holdDates: [] },
    '/catalog/vendors/v1/reviews': { items: [], nextCursor: null },
    '/weddings/w1/slots/s-photo/book': SLOT('s-photo', 'photo', 'Фотограф'),
    ...over,
  })

  it('FB1: выбранный пакет уходит в бронь как packageId', async () => {
    const calls = serve(vendorRoutes({
      '/weddings/w1/events': [{
        id: '82000000-0000-4000-8000-000000000005', name: 'Церемония', kind: 'ceremony',
        date: WEDDING.date, timeZone: WEDDING.tz, location: null, isMain: true, rsvpDeadline: null,
      }],
    }))
    await open('/vendor/v1', 'Забронировать')
    fireEvent.click(screen.getByText('Полный день'))
    const booking = screen.getByRole('button', { name: 'Забронировать' })
    await waitFor(() => expect((booking as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(booking)
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Подтвердить' }))
    await waitFor(() => expect(posts(calls, '/weddings/w1/slots/s-photo/book')).toHaveLength(1), { timeout: 4000 })
    expect(posts(calls, '/weddings/w1/slots/s-photo/book')[0]!.body).toMatchObject({ vendorId: 'v1', packageId: 'p-big', price: { amount: 9_000_000 } })
  })

  it('FB2: дата с переговорами отображается без подтверждения доступности', async () => {
    serve(vendorRoutes({ '/catalog/vendors/v1/availability': { busyDates: [], holdDates: ['2027-06-14'] } }))
    const r = await open('/vendor/v1', 'Забронировать')
    await waitFor(() => expect(text(r)).toContain('На эту дату идут переговоры'), { timeout: 4000 })
    expect(text(r)).not.toContain('Свободен на вашу дату')
  })

  it('VEND-11: календарь озвучивает дату и её статус, обычную дату озвучивает без статуса', () => {
    const query = {
      data: { busyDates: ['2027-06-12'], holdDates: ['2027-06-12', '2027-06-13'] },
      loading: false, refreshing: false, error: null, forbidden: false, reload: vi.fn(),
    }
    render(<VendorAvailabilityCalendar query={query} month="2027-06" date="2027-06-14" noDateText="" online ready
      mode="legacy_day" status="confirmed" urgent={false} refreshPolicy={query.reload} />)

    expect(screen.getByText(`${formatWeddingDate('2027-06-12')}, На эту дату в календаре есть занятость`)).toBeTruthy()
    expect(screen.getByText(`${formatWeddingDate('2027-06-13')}, На эту дату идут переговоры`)).toBeTruthy()
    expect(screen.getByText(`${formatWeddingDate('2027-06-14')}, Подрядчик подтвердил доступность на эту дату`)).toBeTruthy()
    const ordinaryDay = screen.getByText(formatWeddingDate('2027-06-15'))
    expect(ordinaryDay.parentElement?.textContent).toBe(`15${formatWeddingDate('2027-06-15')}`)
    expect(ordinaryDay.previousElementSibling?.getAttribute('aria-hidden')).toBe('true')
  })

  it('FB6: экран гостей без свадьбы — «заведите её», а не «0 гостей»', async () => {
    localStorage.removeItem('tt_wedding_id')
    localStorage.removeItem('tt_wedding_date')
    serve(base({ '/weddings': [] }))
    const r = await open('/wedding/guests', 'Свадьбы пока нет — заведите её')
    expect(text(r)).toContain('Завести свадьбу')
    expect(text(r)).not.toMatch(/\b0 гостей|Гостей: 0/)
  })

  it('FB6: мозаика без свадьбы — та же кнопка «Завести свадьбу», а не красная строка (живая проверка 2026-09-18)', async () => {
    localStorage.removeItem('tt_wedding_id')
    localStorage.removeItem('tt_wedding_date')
    serve(base({ '/weddings': [] }))
    const r = await open('/wedding', 'Свадьбы пока нет — заведите её')
    expect(screen.getByText('Завести свадьбу')).toBeTruthy()
    expect(r.container.querySelector('[role="alert"]')).toBeNull()
  })
})

describe('ревью 015: очередь консьержа в панели (V5)', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('возврат из звонков не меняет заявку, только подтверждённое «Подобрано» отправляет done', async () => {
    const request = { id: 'c1', status: 'new', categoryId: 'firework', categoryName: 'Пиротехника', city: 'Уфа', budget: { amount: 3_000_000, currency: 'RUB' }, comment: 'Салют на 5 минут', phone: '+79170001122', name: 'Алина', createdAt: '2026-09-17T10:00:00.000Z' }
    let closed = false
    const calls = serve(base({
      '/users/me': { ...ME, isStaff: true },
      '/admin/metrics': { users: 1, weddings: 1, vendorsPublished: 0, moderationQueue: 0, verificationQueue: 0, complaintsOpen: 0, complaintsOverdue: 0, deals: 0, gmv: { amount: 0, currency: 'RUB' }, cities: [] },
      '/admin/concierge': () => ({ items: closed ? [] : [request], nextCursor: null }),
      '/admin/concierge/c1': (c: Call) => {
        if (closed) return withStatus(409, 'concierge_closed', 'Заявка уже закрыта')
        closed = true
        return { requestId: 'c1', status: (c.body as { status: string }).status }
      },
    }))
    const r = await open('/admin/concierge', 'Пиротехника')
    expect(text(r)).toContain('+79170001122')
    expect(screen.getByRole('link', { name: 'Позвонить' }).getAttribute('href')).toBe('tel:+79170001122')
    expect(text(r)).toContain('Алина')
    expect(text(r)).toContain('Салют на 5 минут')
    const link = screen.getByRole('link', { name: 'Позвонить' })
    link.addEventListener('click', event => event.preventDefault(), { once: true })
    link.focus()
    fireEvent.click(link)
    link.blur()
    fireEvent(window, new Event('focus'))
    expect(document.activeElement).toBe(link)
    expect(screen.getByText('новая')).toBeTruthy()
    expect(posts(calls, '/admin/concierge/c1')).toHaveLength(0)
    fireEvent.click(screen.getByText('Подобрано'))
    const dialog = screen.getByRole('dialog', { name: 'Закрыть заявку с результатом подбора?' })
    expect(dialog.textContent).toContain('Пиротехника · Алина · Уфа')
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Отмена' }))
    expect(posts(calls, '/admin/concierge/c1')).toHaveLength(0)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Подтвердить' }))
    await waitFor(() => expect(posts(calls, '/admin/concierge/c1')).toHaveLength(1), { timeout: 4000 })
    expect(posts(calls, '/admin/concierge/c1')[0]!.body).toEqual({ status: 'done' })
    await waitFor(() => expect(text(r)).toContain('Открытых заявок нет'), { timeout: 4000 })
  })

  it('не превращает некорректный исторический контакт в ссылку вызова', async () => {
    const request = { id: 'c1', status: 'new', categoryId: 'synthetic', categoryName: 'Тестовая категория', phone: '+12345678 ext 2', name: 'Тест', createdAt: '2026-09-17T10:00:00.000Z' }
    serve(base({
      '/users/me': { ...ME, isStaff: true },
      '/admin/metrics': { users: 1, weddings: 1, vendorsPublished: 0, moderationQueue: 0, verificationQueue: 0, complaintsOpen: 0, complaintsOverdue: 0, deals: 0, gmv: { amount: 0, currency: 'RUB' }, cities: [] },
      '/admin/concierge': { items: [request], nextCursor: null },
    }))
    const r = await open('/admin/concierge', 'Тестовая категория')
    expect(text(r)).toContain(request.phone)
    expect(screen.getByText('Звонок недоступен')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Позвонить' })).toBeNull()
  })

  it('не снимает заявку после отмены, при чужом закрытии перечитывает очередь без второго POST', async () => {
    const request = { id: 'c2', status: 'in_progress', categoryName: 'Свет', city: 'Уфа', createdAt: '2026-09-17T10:00:00.000Z' }
    let reads = 0
    const calls = serve(base({
      '/users/me': { ...ME, isStaff: true },
      '/admin/concierge': () => ({ items: ++reads === 1 ? [request] : [], nextCursor: null }),
      '/admin/concierge/c2': withStatus(409, 'concierge_closed', 'Заявка уже закрыта'),
    }))
    const r = await open('/admin/concierge', 'в работе')
    expect(screen.queryByRole('button', { name: 'В работу' })).toBeNull()
    expect(text(r)).not.toContain('0 ₽')
    const remove = screen.getByRole('button', { name: 'Снять заявку с подбора' })
    fireEvent.click(remove)
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    await waitFor(() => expect(document.activeElement).toBe(remove))
    expect(posts(calls, '/admin/concierge/c2')).toHaveLength(0)
    fireEvent.click(remove)
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' }))
    await screen.findByText('Открытых заявок нет')
    expect(screen.getByRole('alert').textContent).toBe('Заявка уже закрыта')
    expect(posts(calls, '/admin/concierge/c2').map(call => call.body)).toEqual([{ status: 'cancelled' }])
    expect(reads).toBe(2)
  })
})

describe('ревью 015: подарки с приглашения (FB5)', () => {
  const page = { guestName: 'Марина', status: 'pending', wedding: { title: 'Аня ♥ Боря', date: '2027-06-14', city: { name: 'Уфа' }, inviteText: 'Ждём вас', inviteThemeId: 0 } }
  beforeEach(() => { localStorage.clear(); localStorage.setItem('tt_guest_token', 'tok1') })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('на приглашении есть «Подарки и складчина», ведущая на /gifts', async () => {
    serve({ '/rsvp/tok1': page, '/join/tok1/day': withStatus(423, 'not_yet', 'рано') })
    const r = render(
      <MemoryRouter initialEntries={['/invite']}>
        <Routes>
          <Route path="/invite" element={<Invite />} />
          <Route path="/gifts" element={<p>ЭКРАН ПОДАРКОВ</p>} />
        </Routes>
      </MemoryRouter>,
    )
    await waitFor(() => expect(text(r)).toContain('Ждём вас'), { timeout: 4000 })
    await settle()
    fireEvent.click(screen.getByText('Подарки и складчина'))
    await waitFor(() => expect(text(r)).toContain('ЭКРАН ПОДАРКОВ'), { timeout: 4000 })
  })
})
