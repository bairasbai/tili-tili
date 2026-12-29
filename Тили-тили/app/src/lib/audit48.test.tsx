// @vitest-environment jsdom
/*
 * Живой обход ролей и кнопок (2026-09-19) — фронт.
 *
 *  О1 знакомство: первый кадр декоративный, прямой вход доступен сразу (ERR-0269).
 *  Б1 главная помощника: бюджет закрыт матрицей (403) — «ведёт пара», а не «не загрузился».
 *  В1 анкета подрядчика, который уже в слоте: CTA «открыть сделку» вместо «Забронировать» (409 slot_taken).
 *  В2 «Поделиться» без Web Share подтверждает копирование словом «Скопировано».
 * Харнесс `serve` — из audit45/46/47.
 */
import { act, render, cleanup, waitFor, fireEvent, screen } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import App from '@/App'
import Home from '@/pages/Home'
import { Budget, SlotDetail, WeddingTeam } from '@/pages/Wedding'
import { StoreProvider, useStore } from './store'
import { fmt } from './money'
import { formatWeddingDate } from './weddingDate'

vi.mock('@/lib/api/chats', async (orig) => ({
  ...await orig<object>(),
  openChatSocket: () => () => undefined,
}))

type Routes = Record<string, unknown>
type Call = { method: string; path: string; url: string; body: unknown }

function isStatus(v: unknown): v is { __status: number; body: unknown } {
  return typeof v === 'object' && v !== null && '__status' in v
}
const withStatus = (status: number, code: string, message: string) => ({ __status: status, body: { error: { code, message } } })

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

async function open(route: string, settled: string) {
  const r = render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>)
  await waitFor(() => expect(r.container.querySelector('[data-testid="route-loading"]')).toBeNull(), { timeout: 4000 })
  await waitFor(() => expect(text(r)).toContain(settled), { timeout: 4000 })
  return r
}

const signedIn = () => {
  localStorage.clear()
  localStorage.setItem('tt_onboarded', '1')
  localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'a', refreshToken: 'r' }))
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  localStorage.setItem('tt_wedding_date', JSON.stringify('2027-06-14'))
  localStorage.setItem('tt_city', JSON.stringify('Уфа'))
}
const WEDDING = { id: 'w1', title: 'Аня ♥ Боря', date: '2027-06-14', city: { name: 'Уфа', region: 'Башкортостан' }, tz: 'Asia/Yekaterinburg', members: [{ user: { id: 'u1', name: 'Аня' }, role: 'couple' }] }
const ME = { id: 'u1', name: 'Аня', phone: '+79990000000', isStaff: false, push: { tasks: true, chats: true, deals: true, tips: true }, quietHours: { from: '22:00', to: '09:00' } }
const VENDOR = {
  id: 'v1', name: 'Студия «Пион»', categoryId: 'photo', city: 'Уфа', verified: false, hasVideo: false,
  priceFrom: { amount: 4_000_000, currency: 'RUB' }, rating: null, reviewsCount: 0,
  packages: [{ id: 'p1', name: 'Полный день', price: { amount: 9_000_000, currency: 'RUB' }, items: [] }],
}
const DEAL = { id: 'd1', state: 'booked', vendor: VENDOR, externalName: null, externalPhone: null, packageName: 'Полный день', price: { amount: 9_000_000, currency: 'RUB' }, paid: { amount: 0, currency: 'RUB' }, paidAt: null }
const base = (over: Routes = {}): Routes => ({
  '/weddings': [{ ...WEDDING, role: 'couple' }],
  '/weddings/w1': WEDDING,
  '/weddings/w1/slots': [{ id: 's-photo', categoryId: 'photo', label: 'Фотограф', deal: null, tileState: 'empty' }],
  '/weddings/w1/budget': { total: { amount: 100_000_000, currency: 'RUB' }, spent: { amount: 0, currency: 'RUB' }, reserve: { amount: 10_000_000, currency: 'RUB' }, categories: [] },
  '/weddings/w1/tips': { items: [] },
  '/weddings/w1/tasks': [],
  '/weddings/w1/events': [],
  '/weddings/w1/guests': [],
  '/notifications': [],
  '/me/favorites': [],
  '/users/me': ME,
  '/catalog/categories': [{ id: 'photo', title: 'Фотограф', icon: '📸', vendorsCount: 3 }],
  '/catalog/vendors': { items: [], nextCursor: null },
  '/catalog/vendors/v1': VENDOR,
  '/catalog/vendors/v1/availability': { busyDates: [] },
  '/catalog/vendors/v1/reviews': { items: [], nextCursor: null },
  '/vendor/profile': withStatus(404, 'not_found', 'Анкета ещё не создана'),
  ...over,
})

describe('обход ролей: онбординг', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('О1: первый экран открывает вход сразу и предоставляет необязательное знакомство', async () => {
    serve({})
    const r = await open('/', 'Спланируйте свадьбу вместе')
    expect(r.container.querySelector('.welcome-art img')?.getAttribute('alt')).toBe('')
    expect(screen.getByRole('link', { name: 'Войти по телефону' }).getAttribute('href')).toBe('/auth')
    fireEvent.click(screen.getByRole('button', { name: 'Как это работает' }))
    await waitFor(() => expect(text(r)).toContain('Соберите команду'), { timeout: 4000 })
  })
})

describe('обход ролей: главная помощника', () => {
  beforeEach(signedIn)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('показывает ближайшее открытое дело до бюджета со ссылкой на задачу этой свадьбы', async () => {
    serve(base({
      '/weddings/w1/tasks': [
        { id: 'done', title: 'Закрытая задача', done: true, due: '2027-04-01' },
        { id: 'later', title: 'Выбрать меню', done: false, due: '2027-06-01' },
        { id: 'next', title: 'Забронировать зал', done: false, due: '2027-05-01' },
      ],
    }))
    await open('/home', 'Забронировать зал')
    const next = screen.getByRole('link', { name: /Забронировать зал/ })
    expect(next.getAttribute('href')).toBe('/wedding/checklist?task=next&wedding=w1')
    expect(next.compareDocumentPosition(screen.getByRole('button', { name: /Бюджет/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByText('Выбрать меню')).toBeNull()
  })

  it('ставит ближайшую требующую проверки перемену перед обычным делом и бюджетом', async () => {
    serve(base({
      '/weddings/w1': { ...WEDDING, date: '2099-06-14' },
      '/weddings/w1/events': [
        { id: 'plain', name: 'Без изменений', date: '2099-06-11', timeZone: WEDDING.tz },
        { id: 'later', name: 'Сбор семьи', date: '2099-06-16', timeZone: WEDDING.tz, arrivalNeedsReview: true },
        { id: 'review', name: 'Второй день', date: '2099-06-15', timeZone: WEDDING.tz, arrivalNeedsReview: true },
        { id: 'past', name: 'Старая встреча', date: '2000-01-01', timeZone: WEDDING.tz, arrivalNeedsReview: true },
      ],
      '/weddings/w1/tasks': [{ id: 'next', title: 'Проверить бронирование', done: false, due: '2099-06-12' }],
    }))
    await open('/home', 'Проверить бронирование')
    const review = screen.getByRole('link', { name: /Второй день.*15\.06\.2099.*Открыть мероприятия/ })
    const next = screen.getByRole('link', { name: /Проверить бронирование/ })
    expect(review.getAttribute('href')).toBe('/wedding/events')
    expect(review.compareDocumentPosition(next)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(screen.queryByText('Без изменений')).toBeNull()
    expect(screen.queryByText('Сбор семьи')).toBeNull()
    expect(screen.queryByText('Старая встреча')).toBeNull()
  })

  it('открывает обычное дело, когда сервер не возвращает сведения о мероприятиях', async () => {
    serve(base({
      '/weddings/w1': { ...WEDDING, date: '2099-06-14' },
      '/weddings/w1/events': withStatus(503, 'unavailable', 'Сервер недоступен'),
      '/weddings/w1/tasks': [{ id: 'next', title: 'Проверить бронирование', done: false }],
    }))
    await open('/home', 'Проверить бронирование')
    expect(screen.getByRole('link', { name: /Проверить бронирование/ }).getAttribute('href')).toBe('/wedding/checklist?task=next&wedding=w1')
    expect(screen.queryByRole('heading', { name: 'Проверьте инструкции по приезду' })).toBeNull()
  })

  it('сохраняет длинное название рядом с H01 и показывает ближайшее дело перед бюджетом', async () => {
    const longTitle = 'Александра-Елизавета Константинопольская ♥ Константин Александр-Сергеевич'
    serve(base({
      '/weddings/w1': { ...WEDDING, title: longTitle },
      '/weddings/w1/tasks': [{ id: 'first', title: 'Уточнить меню', done: false }],
    }))
    await open('/home', 'Уточнить меню')
    const title = await screen.findByRole('heading', { name: longTitle })
    const art = screen.getByTestId('home-couple-art')
    const next = screen.getByRole('link', { name: /Уточнить меню/ })
    expect(art.getAttribute('aria-hidden')).toBe('true')
    expect(title.closest('header')?.contains(art)).toBe(true)
    expect(next.getAttribute('href')).toBe('/wedding/checklist?task=first&wedding=w1')
    expect(next.compareDocumentPosition(screen.getByRole('button', { name: /Бюджет/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('для старой задачи без идентификатора даёт открыть общий чек-лист', async () => {
    serve(base({ '/weddings/w1/tasks': [{ title: 'Дело из старого плана', done: false }] }))
    await open('/home', 'Дело из старого плана')
    expect(screen.getByRole('link', { name: /Дело из старого плана.*Открыть чек-лист/ }).getAttribute('href')).toBe('/wedding/checklist')
  })

  it.each(['helper', 'coordinator', 'vendor'])('Б1: роль %s не запрашивает бюджет и tips; переход к бюджету закрыт', async role => {
    const calls = serve(base({
      '/weddings': [{ ...WEDDING, role }],
      '/weddings/w1/budget': withStatus(403, 'forbidden', 'Роль «helper» не имеет доступа к этому разделу'),
      '/weddings/w1/tips': withStatus(403, 'forbidden', 'Роль «helper» не имеет доступа к этому разделу'),
    }))
    const r = await open('/home', 'Бюджет ведёт пара — у вашей роли к нему доступа нет.')
    expect(text(r)).not.toContain('Бюджет не загрузился')
    expect(calls.filter(c => /\/weddings\/w1\/(budget|tips)$/.test(c.path))).toHaveLength(0)
    expect((screen.getByRole('button', { name: /Бюджет/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('Б1: неизвестная роль скрывает данные свадьбы и не запускает финансовые запросы; после ответа пары данные загружаются', async () => {
    const staleDate = '2029-03-20'
    localStorage.setItem('tt_wedding_date', JSON.stringify(staleDate))
    let resolveMembership!: (value: Response) => void
    const pending = new Promise<Response>(resolve => { resolveMembership = resolve })
    const calls = serve(base())
    const respond = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      new URL(String(input), 'http://local').pathname.replace(/^\/api/, '') === '/weddings'
        ? pending : respond(input, init)))
    const r = await open('/home', 'Ваша свадьба')
    await waitFor(() => expect(calls.some(c => c.path === '/weddings/w1')).toBe(true))
    expect(text(r)).not.toContain(WEDDING.title)
    expect(text(r)).not.toContain(formatWeddingDate(WEDDING.date))
    expect(text(r)).not.toContain(formatWeddingDate(staleDate))
    expect(calls.filter(c => /\/weddings\/w1\/(budget|tips)$/.test(c.path))).toHaveLength(0)
    expect((screen.getByRole('button', { name: /Бюджет/ }) as HTMLButtonElement).disabled).toBe(true)
    resolveMembership(new Response(JSON.stringify([{ ...WEDDING, role: 'couple' }]), { headers: { 'Content-Type': 'application/json' } }))
    await waitFor(() => expect(calls.filter(c => /\/weddings\/w1\/(budget|tips)$/.test(c.path))).toHaveLength(2))
    await waitFor(() => expect((screen.getByRole('button', { name: /Бюджет/ }) as HTMLButtonElement).disabled).toBe(false))
    await waitFor(() => {
      expect(text(r)).toContain(WEDDING.title)
      expect(text(r)).toContain(formatWeddingDate(WEDDING.date))
    })
    expect(text(r)).not.toContain(formatWeddingDate(staleDate))
    expect(text(r)).not.toContain('Бюджет ведёт пара')
  })

  it('Б1: отказ проверки роли не выдаёт права пары и не запускает финансовые запросы', async () => {
    const calls = serve(base({ '/weddings': withStatus(500, 'internal', 'Сервер упал') }))
    await open('/home', 'Бюджет не загрузился')
    expect(calls.filter(c => /\/weddings\/w1\/(budget|tips)$/.test(c.path))).toHaveLength(0)
    expect((screen.getByRole('button', { name: /Бюджет/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it.each(['focus', 'online', 'pageshow'])('главная заново проверяет роль после %s', async event => {
    let membership = [{ ...WEDDING, role: 'couple' }]
    const calls = serve(base({
      '/weddings': () => membership,
      '/weddings/w1/tips': { items: [{ title: 'PRIVATE_BUDGET_TIP', body: 'PRIVATE_BUDGET_BODY' }] },
      '/weddings/w1/slots': [{ id: 's-photo', categoryId: 'photo', label: 'Фотограф', deal: DEAL, tileState: 'booked' }],
    }))
    const stageName = 'Инструменты по этапам подготовки'
    await open('/home', 'PRIVATE_BUDGET_TIP')
    const price = fmt(DEAL.price.amount)
    expect((await screen.findByText(VENDOR.name)).closest('button')?.textContent).toContain(price)
    expect(screen.getByRole('region', { name: stageName })).toBeTruthy()

    if (event === 'online') {
      fireEvent(window, new Event('offline'))
      expect(screen.queryByRole('region', { name: stageName })).toBeNull()
      expect(screen.queryByText('PRIVATE_BUDGET_TIP')).toBeNull()
    }
    const priorReads = calls.filter(c => c.path === '/weddings').length
    const financialReads = calls.filter(c => /\/weddings\/w1\/(budget|tips)$/.test(c.path)).length
    membership = [{ ...WEDDING, role: 'helper' }]
    fireEvent(window, event === 'pageshow' ? new PageTransitionEvent('pageshow', { persisted: true }) : new Event(event))

    expect(screen.queryByRole('region', { name: stageName })).toBeNull()
    expect(screen.queryByText('PRIVATE_BUDGET_TIP')).toBeNull()
    await screen.findByText('Бюджет ведёт пара — у вашей роли к нему доступа нет.')
    expect((await screen.findByText(VENDOR.name)).closest('button')?.textContent).not.toContain(price)
    expect(calls.filter(c => c.path === '/weddings').length).toBeGreaterThan(priorReads)
    expect(calls.filter(c => /\/weddings\/w1\/(budget|tips)$/.test(c.path))).toHaveLength(financialReads)
  })

  it('свежая дата свадьбы меняет этап при возврате во вкладку', async () => {
    let date: string | null = null
    serve(base({ '/weddings/w1': () => ({ ...WEDDING, date, tz: 'UTC' }) }))
    await open('/home', 'Без даты этап подготовки не определяется.')
    date = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
    fireEvent.focus(window)

    await screen.findByText('Рекомендуемый этап')
    expect(screen.queryByText('Без даты этап подготовки не определяется.')).toBeNull()
  })

  it('переход с главной к слоту не раскрывает прежнюю цену после смены роли', async () => {
    let membership = [{ ...WEDDING, role: 'couple' }]
    serve(base({
      '/weddings': () => membership,
      '/weddings/w1/slots': [{ id: 's-photo', categoryId: 'photo', label: 'Фотограф', deal: DEAL, tileState: 'booked' }],
    }))
    const r = render(<MemoryRouter initialEntries={['/home']}><StoreProvider><Routes>
      <Route path="/home" element={<Home />} />
      <Route path="/wedding" element={<WeddingTeam />} />
      <Route path="/wedding/slot/:id" element={<SlotDetail />} />
    </Routes></StoreProvider></MemoryRouter>)
    await screen.findByText(VENDOR.name)
    expect(text(r)).toContain(fmt(DEAL.price.amount))
    membership = [{ ...WEDDING, role: 'helper' }]
    fireEvent.focus(window)
    await screen.findByText('Бюджет ведёт пара — у вашей роли к нему доступа нет.')

    fireEvent.click(await screen.findByRole('button', { name: /Студия «Пион»/ }))
    await screen.findByText('Команда собрана')
    fireEvent.click(await screen.findByRole('button', { name: /Фотограф.*забронирован/i }))
    await screen.findByText('Слот команды')
    await screen.findByText(VENDOR.name)
    expect(text(r)).not.toContain(fmt(DEAL.price.amount))
    expect(screen.queryByRole('button', { name: 'Отменить бронь' })).toBeNull()

    membership = []
    fireEvent.focus(window)
    await screen.findByText('Доступ к этой свадьбе закрыт')
    expect(screen.queryByText(VENDOR.name)).toBeNull()
  })

  it('команда скрывает старую сумму после понижения роли и мозаику после отзыва', async () => {
    let membership = [{ ...WEDDING, role: 'couple' }]
    serve(base({
      '/weddings': () => membership,
      '/weddings/w1/slots': [{ id: 's-photo', categoryId: 'photo', label: 'Фотограф', deal: DEAL, tileState: 'booked' }],
    }))
    const r = render(<MemoryRouter><StoreProvider><WeddingTeam /></StoreProvider></MemoryRouter>)
    await waitFor(() => expect(text(r)).toContain(fmt(DEAL.price.amount)))

    membership = [{ ...WEDDING, role: 'coordinator' }]
    fireEvent.focus(window)
    await screen.findByText('Бюджет ведёт пара — у вашей роли к нему доступа нет.')
    expect(text(r)).not.toContain(fmt(DEAL.price.amount))
    expect(await screen.findByRole('button', { name: /Фотограф.*забронирован/i })).toBeTruthy()

    membership = []
    fireEvent.focus(window)
    await screen.findByText('Доступ к этой свадьбе закрыт')
    expect(screen.queryByRole('button', { name: /Фотограф.*забронирован/i })).toBeNull()
  })

  it('повышение помощника до пары обновляет уже открытый слот', async () => {
    let role = 'helper'
    const { price, paid, ...readonlyDeal } = DEAL
    serve(base({
      '/weddings': () => [{ ...WEDDING, role }],
      '/weddings/w1/slots': () => [{ id: 's-photo', categoryId: 'photo', label: 'Фотограф',
        deal: role === 'couple' ? { ...readonlyDeal, price, paid } : readonlyDeal, tileState: 'booked' }],
    }))
    const r = render(<MemoryRouter initialEntries={['/wedding/slot/s-photo']}><StoreProvider><Routes>
      <Route path="/wedding/slot/:id" element={<SlotDetail />} />
    </Routes></StoreProvider></MemoryRouter>)
    await screen.findByText(VENDOR.name)
    expect(text(r)).not.toContain(fmt(price.amount))

    role = 'couple'
    fireEvent.focus(window)
    await screen.findByRole('button', { name: 'Отменить бронь' })
    expect(text(r)).toContain(fmt(price.amount))
  })

  it('открытый бюджет скрывает данные после понижения роли', async () => {
    let role = 'couple'
    serve(base({ '/weddings': () => [{ ...WEDDING, role }] }))
    render(<MemoryRouter><StoreProvider><Budget /></StoreProvider></MemoryRouter>)
    await screen.findByRole('button', { name: /График платежей/ })

    role = 'helper'
    fireEvent.focus(window)
    await screen.findByText('Бюджет ведёт пара — у вашей роли к нему доступа нет.')
    expect(screen.queryByRole('button', { name: /График платежей/ })).toBeNull()
  })

  it('переход в команду после повышения роли перечитывает снимок без события фокуса', async () => {
    let role = 'helper'
    const { price, paid, ...readonlyDeal } = DEAL
    serve(base({
      '/weddings': () => [{ ...WEDDING, role }],
      '/weddings/w1/slots': () => [{ id: 's-photo', categoryId: 'photo', label: 'Фотограф',
        deal: role === 'couple' ? { ...readonlyDeal, price, paid } : readonlyDeal, tileState: 'booked' }],
    }))
    const r = render(<MemoryRouter initialEntries={['/home']}><StoreProvider><Routes>
      <Route path="/home" element={<Home />} />
      <Route path="/wedding" element={<WeddingTeam />} />
    </Routes></StoreProvider></MemoryRouter>)
    await screen.findByText(VENDOR.name)
    expect(text(r)).not.toContain(fmt(price.amount))

    role = 'couple'
    fireEvent.click(screen.getByRole('button', { name: /Студия «Пион»/ }))
    await screen.findByText('Забронировано на сумму')
    await waitFor(() => expect(text(r)).toContain(fmt(price.amount)))
  })

  it.each(['focus', 'online'])('свежая роль без свежей брони после %s не открывает сумму и отмену', async event => {
    const slot = { id: 's-photo', categoryId: 'photo', label: 'Фотограф', deal: DEAL, tileState: 'booked' }
    const calls = serve(base({ '/weddings/w1/slots': [slot] }))
    const respond = globalThis.fetch
    let holdSlots = false
    let releaseSlots: (() => void) | undefined
    const freshPrice = { amount: 7_700_000, currency: 'RUB' }
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const route = new URL(String(input), 'http://local').pathname.replace(/^\/api/, '')
      if (holdSlots && route === '/weddings/w1/slots') {
        return new Promise<Response>(resolve => {
          releaseSlots = () => resolve(new Response(JSON.stringify([{ ...slot, deal: { ...DEAL, price: freshPrice } }]), {
            headers: { 'Content-Type': 'application/json' },
          }))
        })
      }
      return respond(input, init)
    }))
    const r = render(<MemoryRouter initialEntries={['/wedding/slot/s-photo']}><StoreProvider><Routes>
      <Route path="/wedding/slot/:id" element={<SlotDetail />} />
    </Routes></StoreProvider></MemoryRouter>)
    await screen.findByRole('button', { name: 'Отменить бронь' })
    const before = calls.filter(c => c.path === '/weddings').length
    if (event === 'online') fireEvent(window, new Event('offline'))
    holdSlots = true
    fireEvent(window, new Event(event))
    await waitFor(() => {
      expect(releaseSlots).toBeDefined()
      expect(calls.filter(c => c.path === '/weddings').length).toBeGreaterThan(before)
    })
    await screen.findByText('Загружаем…')
    expect(screen.queryByRole('button', { name: 'Отменить бронь' })).toBeNull()
    expect(text(r)).not.toContain(fmt(DEAL.price.amount))

    holdSlots = false
    releaseSlots!()
    await screen.findByRole('button', { name: 'Отменить бронь' })
    expect(text(r)).toContain(fmt(freshPrice.amount))
  })

  it('свежая роль не открывает старый бюджет, пока его ответ задержан', async () => {
    serve(base())
    const respond = globalThis.fetch
    const listeners = vi.spyOn(window, 'addEventListener')
    let checking = false
    let releaseBudget!: () => void
    let newBudgetReads = 0
    let deliveredRoles = 0
    const held = new Promise<void>(resolve => { releaseBudget = resolve })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const route = new URL(String(input), 'http://local').pathname.replace(/^\/api/, '')
      if (checking && route === '/weddings/w1/budget') {
        newBudgetReads++
        await held
      }
      const response = await respond(input, init)
      if (checking && route === '/weddings') {
        const consume = response.text.bind(response)
        response.text = async () => {
          const body = await consume()
          deliveredRoles++
          return body
        }
      }
      return response
    }))
    try {
      render(<MemoryRouter><StoreProvider><Budget /></StoreProvider></MemoryRouter>)
      const initialFocus = listeners.mock.calls.flatMap(([event, listener]) =>
        event === 'focus' && typeof listener === 'function' ? [listener] : [])
      expect(initialFocus.length).toBeGreaterThan(0)
      await screen.findByRole('button', { name: /График платежей/ })

      checking = true
      // A focus can reach the initial handlers before passive effects replace their subscriptions.
      act(() => { initialFocus.forEach(listener => listener.call(window, new Event('focus'))) })
      await waitFor(() => {
        expect(newBudgetReads).toBeGreaterThan(0)
        expect(deliveredRoles).toBeGreaterThan(0)
      })
      expect(screen.queryByRole('button', { name: /График платежей/ })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Добавить расход' })).toBeNull()

      checking = false
      await act(async () => releaseBudget())
      await screen.findByRole('button', { name: 'Добавить расход' })
    } finally {
      releaseBudget()
      listeners.mockRestore()
    }
  })

  it.each([{ status: 403, draft: true }, { status: 404, draft: false }])(
    'скрывает действия бюджета при отказе нового чтения $status', async ({ status, draft }) => {
      const route = '/weddings/w1/budget'
      const allowed = base()[route]
      let denied = false
      serve(base({
        [route]: () => denied ? withStatus(status, 'budget_denied', 'Бюджет недоступен') : allowed,
      }))
      render(<MemoryRouter><StoreProvider><Budget /></StoreProvider></MemoryRouter>)
      const add = await screen.findByRole('button', { name: 'Добавить расход' })
      const input = /Статья расхода/
      if (draft) {
        fireEvent.click(add)
        fireEvent.change(screen.getByPlaceholderText(input), { target: { value: 'Несохранённый расход' } })
      }
      denied = true
      fireEvent.focus(window)
      await screen.findByText(status === 403 ? 'Бюджет ведёт пара — у вашей роли к нему доступа нет.' : 'Бюджет недоступен')
      expect(screen.queryByRole('button', { name: /График платежей/ })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Добавить расход' })).toBeNull()
      expect(screen.queryByPlaceholderText(input)).toBeNull()

      denied = false
      fireEvent.focus(window)
      if (draft) {
        expect((await screen.findByPlaceholderText<HTMLInputElement>(input)).value).toBe('Несохранённый расход')
      } else {
        expect(await screen.findByRole('button', { name: 'Добавить расход' })).toBeTruthy()
      }
    },
  )

  it('возврат к слоту через историю читает бронь заново при прежней роли', async () => {
    const slot = { id: 's-photo', categoryId: 'photo', label: 'Фотограф', deal: DEAL, tileState: 'booked' }
    let currentSlot = slot
    serve(base({ '/weddings/w1/slots': () => [currentSlot] }))
    function HistoryButtons() {
      const navigate = useNavigate()
      return <>
        <button onClick={() => navigate('/away')}>Уйти со слота</button>
        <button onClick={() => navigate(-1)}>Вернуться по истории</button>
      </>
    }
    const r = render(<MemoryRouter initialEntries={['/wedding/slot/s-photo']}><StoreProvider>
      <HistoryButtons />
      <Routes>
        <Route path="/wedding/slot/:id" element={<SlotDetail />} />
        <Route path="/away" element={<p>Другая страница</p>} />
      </Routes>
    </StoreProvider></MemoryRouter>)
    await screen.findByText(VENDOR.name)
    fireEvent.click(screen.getByRole('button', { name: 'Уйти со слота' }))
    await screen.findByText('Другая страница')

    currentSlot = { ...slot, deal: { ...DEAL, id: 'd2', vendor: { ...VENDOR, name: 'Новый исполнитель' }, price: { ...DEAL.price, amount: 5_500_000 } } }
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться по истории' }))
    await screen.findByText('Новый исполнитель')
    expect(screen.queryByText(VENDOR.name)).toBeNull()
    expect(text(r)).toContain(fmt(currentSlot.deal.price.amount))
  })

  it('отзыв доступа скрывает сохранённую сводку задач, гостей и команды без перезагрузки', async () => {
    let membership = [{ ...WEDDING, role: 'couple' }]
    const calls = serve(base({
      '/weddings': () => membership,
      '/weddings/w1/tasks': [{ id: 't1', title: 'PRIVATE_DEADLINE', done: false }],
    }))
    await open('/home', 'PRIVATE_DEADLINE')
    expect(screen.getByText('Моя команда')).toBeTruthy()
    expect(screen.getByText(/подтвердили/)).toBeTruthy()
    const previousReads = calls.filter(c => c.path === '/weddings').length
    membership = []
    fireEvent.focus(window)

    await waitFor(() => expect(calls.filter(c => c.path === '/weddings').length).toBeGreaterThan(previousReads))
    await screen.findByText('Доступ к этой свадьбе закрыт')
    expect(screen.queryByText('PRIVATE_DEADLINE')).toBeNull()
    expect(screen.queryByText('Моя команда')).toBeNull()
    expect(screen.queryByText(/подтвердили/)).toBeNull()
  })

  it('Б1: смена свадьбы ждёт свежую роль и сразу убирает сведения о прежней свадьбе', async () => {
    const initialWedding = { ...WEDDING, date: '2099-06-14' }
    const nextWedding = { ...WEDDING, id: 'w2', title: 'Галя ♥ Дима', date: '2027-08-22' }
    const firstNewFrame: Array<string | null> = []
    const counters = (root: HTMLElement) => ['готово', 'гостей'].map(label =>
      [...root.querySelectorAll('span')].find(node => node.textContent === label)?.previousElementSibling?.textContent ?? null)
    let switching = false
    let resolveMembership!: (value: Response) => void
    const pending = new Promise<Response>(resolve => { resolveMembership = resolve })
    const calls = serve(base({
      '/weddings': [{ ...initialWedding, role: 'couple' }, { ...nextWedding, role: 'couple' }],
      '/weddings/w1': initialWedding,
      '/weddings/w1/tips': { items: [{ title: 'PRIVATE_BUDGET_TIP', body: 'PRIVATE_BUDGET_BODY' }] },
      '/weddings/w1/events': [{ id: 'old', name: 'PRIVATE_ARRIVAL_REVIEW', date: '2099-06-15', timeZone: WEDDING.tz, arrivalNeedsReview: true }],
      '/weddings/w1/tasks': [{ id: 't1', title: 'Первая задача', done: true }],
      '/weddings/w1/guests': [{ id: 'g1', name: 'Первый гость', status: 'yes' }],
      '/weddings/w2': nextWedding, '/weddings/w2/slots': [],
      '/weddings/w2/guests': [], '/weddings/w2/tasks': [],
    }))
    const respond = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      switching && new URL(String(input), 'http://local').pathname.replace(/^\/api/, '') === '/weddings'
        ? pending : respond(input, init)))
    function SwitchWedding() {
      const { weddingId, setWeddingId } = useStore()
      const home = useRef<HTMLDivElement>(null)
      useLayoutEffect(() => {
        if (weddingId === 'w2' && home.current) firstNewFrame.push(...counters(home.current))
      }, [weddingId])
      return <><button onClick={() => setWeddingId('w2')}>Switch wedding</button><div ref={home}><Home /></div></>
    }
    const r = render(<MemoryRouter><StoreProvider><SwitchWedding /></StoreProvider></MemoryRouter>)
    await waitFor(() => expect(text(r)).toContain('PRIVATE_BUDGET_TIP'))
    await waitFor(() => expect(counters(r.container)).toEqual(['100%', '1']))
    expect(await screen.findByText('PRIVATE_ARRIVAL_REVIEW')).toBeTruthy()
    expect(await screen.findByRole('heading', { name: 'Инструменты по этапам подготовки' })).toBeTruthy()
    expect(screen.getByTestId('home-couple-art')).toBeTruthy()
    switching = true
    fireEvent.click(screen.getByRole('button', { name: 'Switch wedding' }))
    expect(firstNewFrame).toEqual(['—', '—'])
    expect(screen.queryByTestId('home-couple-art')).toBeNull()
    expect(screen.queryByText('PRIVATE_ARRIVAL_REVIEW')).toBeNull()
    await waitFor(() => expect(calls.some(c => c.path === '/weddings/w2')).toBe(true))
    expect(text(r)).not.toContain('PRIVATE_BUDGET_TIP')
    expect(text(r)).not.toContain(WEDDING.title)
    expect(text(r)).not.toContain(formatWeddingDate(initialWedding.date))
    expect(text(r)).not.toContain(nextWedding.title)
    expect(text(r)).not.toContain(formatWeddingDate(nextWedding.date))
    expect(screen.queryByRole('heading', { name: 'Инструменты по этапам подготовки' })).toBeNull()
    expect(calls.filter(c => /\/weddings\/w2\/(budget|tips|events)$/.test(c.path))).toHaveLength(0)
    expect((screen.getByRole('button', { name: /Бюджет/ }) as HTMLButtonElement).disabled).toBe(true)
    resolveMembership(new Response(JSON.stringify([{ ...nextWedding, role: 'helper' }]), { headers: { 'Content-Type': 'application/json' } }))
    await waitFor(() => {
      expect(text(r)).toContain('Бюджет ведёт пара — у вашей роли к нему доступа нет.')
      expect(text(r)).toContain(nextWedding.title)
      expect(text(r)).toContain(formatWeddingDate(nextWedding.date))
    })
    expect(text(r)).not.toContain(WEDDING.title)
    expect(text(r)).not.toContain(formatWeddingDate(initialWedding.date))
    expect(screen.queryByRole('heading', { name: 'Инструменты по этапам подготовки' })).toBeNull()
    expect(screen.queryByTestId('home-couple-art')).toBeNull()
    expect(calls.filter(c => /\/weddings\/w2\/(budget|tips|events)$/.test(c.path))).toHaveLength(0)
  })

  it('Б1: сетевой отказ на бюджете по-прежнему «не загрузился»', async () => {
    serve(base({ '/weddings/w1/budget': withStatus(500, 'internal', 'Сервер упал') }))
    await open('/home', 'Бюджет не загрузился')
  })

})

describe('обход ролей: команда и бюджет', () => {
  beforeEach(signedIn)

  const emptyPlanImage = (root: HTMLElement) => root.querySelector<HTMLImageElement>('img[src*="empty-plan-w02"]')

  it('показывает W02 после ссылки на чек-лист только после ответа о пустых задачах', async () => {
    const calls = serve(base())
    const respond = globalThis.fetch
    let readStarted = false
    let finishTasks!: (response: Response) => void
    const tasks = new Promise<Response>(resolve => { finishTasks = resolve })
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/tasks?includeExcluded=true')) return respond(input, init)
      readStarted = true
      return tasks
    }))
    const view = render(<MemoryRouter><StoreProvider><WeddingTeam /></StoreProvider></MemoryRouter>)
    await waitFor(() => expect(readStarted).toBe(true))
    expect(emptyPlanImage(view.container)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Открыть чек-лист' })).toBeNull()
    finishTasks(new Response('[]', { headers: { 'Content-Type': 'application/json' } }))
    const start = await screen.findByRole('link', { name: 'Открыть чек-лист' })
    const image = emptyPlanImage(view.container)
    expect(image?.alt).toBe('')
    expect(image && start.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(start.getAttribute('href')).toBe('/wedding/checklist')
    expect(calls.some(call => call.path === '/weddings/w1/slots' && call.method === 'GET')).toBe(true)
  })

  it.each([
    ['работа в плане', [{ id: 't1', title: 'Найти площадку', done: false }]],
    ['выполненные задачи', [{ id: 't1', title: 'Найти площадку', done: true }]],
    ['исключённые задачи', [{ id: 't1', title: 'Найти площадку', done: false, excludedReason: 'Выбрали сами' }]],
    ['отказ', withStatus(403, 'forbidden', 'Нет доступа к чек-листу')],
    ['сбой', withStatus(500, 'unavailable', 'Чек-лист недоступен')],
    ['успешный ответ без тела', withStatus(204, 'empty', '')],
  ])('состояние задач «%s» не показывает иллюстрацию пустого плана', async (_label, tasks) => {
    const calls = serve(base({ '/weddings/w1/tasks': tasks }))
    const view = await open('/wedding', 'Команда собрана')
    await waitFor(() => expect(calls.some(call => call.url === '/weddings/w1/tasks?includeExcluded=true')).toBe(true))
    expect(emptyPlanImage(view.container)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Открыть чек-лист' })).toBeNull()
  })

  it.each([
    ['занята', [{ id: 's1', categoryId: 'photo', label: 'Фотограф', deal: DEAL, tileState: 'booked' }], VENDOR.name],
    ['недоступна', withStatus(403, 'forbidden', 'Нет доступа к слотам'), 'Сервер недоступен — команда не загрузилась'],
  ])('не показывает W02, если команда %s', async (_label, slots, visible) => {
    const calls = serve(base({ '/weddings/w1/slots': slots }))
    const view = await open('/wedding', visible === VENDOR.name ? 'забронирован' : visible)
    expect(emptyPlanImage(view.container)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Открыть чек-лист' })).toBeNull()
    expect(calls.filter(call => call.path === '/weddings/w1/tasks')).toEqual([])
  })

  it('сразу убирает W02 при смене свадьбы и не показывает его поверх нового плана с задачами', async () => {
    const nextWedding = { ...WEDDING, id: 'w2', title: 'Галя ♥ Дима' }
    serve(base({
      '/weddings': [{ ...WEDDING, role: 'couple' }, { ...nextWedding, role: 'couple' }],
      '/weddings/w2': nextWedding,
      '/weddings/w2/slots': [],
    }))
    const respond = globalThis.fetch
    let readStarted = false
    let finishNextTasks!: (response: Response) => void
    const nextTasks = new Promise<Response>(resolve => { finishNextTasks = resolve })
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/w2/tasks?includeExcluded=true')) return respond(input, init)
      readStarted = true
      return nextTasks
    }))
    function SwitchWedding() {
      const { setWeddingId } = useStore()
      return <><button onClick={() => setWeddingId('w2')}>Сменить свадьбу</button><WeddingTeam /></>
    }
    const view = render(<MemoryRouter><StoreProvider><SwitchWedding /></StoreProvider></MemoryRouter>)
    await screen.findByRole('link', { name: 'Открыть чек-лист' })
    expect(emptyPlanImage(view.container)).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Сменить свадьбу' }))
    expect(emptyPlanImage(view.container)).toBeNull()
    await waitFor(() => expect(readStarted).toBe(true))
    expect(emptyPlanImage(view.container)).toBeNull()
    await act(async () => {
      finishNextTasks(new Response('[{"id":"t2","title":"Заказать торт","done":false}]', { headers: { 'Content-Type': 'application/json' } }))
    })
    expect(emptyPlanImage(view.container)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Открыть чек-лист' })).toBeNull()
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it.each(['helper', 'coordinator', 'vendor'].flatMap(role => ['/wedding', '/wedding/budget'].map(route => ({ role, route }))))('$role на $route не запрашивает бюджет и tips', async ({ role, route }) => {
    const calls = serve(base({ '/weddings': [{ ...WEDDING, role }] }))
    await open(route, route === '/wedding' ? 'Наш день' : 'Распределение средств')
    await waitFor(() => expect(screen.getByText('Бюджет ведёт пара — у вашей роли к нему доступа нет.')).toBeTruthy())
    expect(calls.filter(c => /\/weddings\/w1\/(budget|tips)$/.test(c.path))).toHaveLength(0)
    if (route === '/wedding') expect((screen.getByRole('button', { name: 'Бюджет' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it.each(['/wedding', '/wedding/budget'])('пара на %s получает бюджет и tips после подтверждения роли', async route => {
    const calls = serve(base())
    await open(route, route === '/wedding' ? 'Наш день' : 'Распределение средств')
    await waitFor(() => expect(calls.filter(c => /\/weddings\/w1\/(budget|tips)$/.test(c.path))).toHaveLength(2))
    if (route === '/wedding') expect((screen.getByRole('button', { name: 'Бюджет' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('команда ждёт подтверждения роли перед финансовыми запросами', async () => {
    let resolveMembership!: (value: unknown) => void
    const pending = new Promise<unknown>(resolve => { resolveMembership = resolve })
    const calls = serve(base())
    const respond = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      new URL(String(input), 'http://local').pathname.replace(/^\/api/, '') === '/weddings'
        // У каждого fetch свой поток ответа; общие только payload и момент его выдачи.
        ? pending.then(membership => new Response(JSON.stringify(membership), { headers: { 'Content-Type': 'application/json' } })) : respond(input, init)))
    await open('/wedding', 'Наш день')
    expect(calls.filter(c => /\/weddings\/w1\/(budget|tips)$/.test(c.path))).toHaveLength(0)
    expect((screen.getByRole('button', { name: 'Бюджет' }) as HTMLButtonElement).disabled).toBe(true)
    resolveMembership([{ ...WEDDING, role: 'couple' }])
    await waitFor(() => expect(calls.filter(c => /\/weddings\/w1\/(budget|tips)$/.test(c.path))).toHaveLength(2))
  })
})

describe('обход ролей: анкета подрядчика', () => {
  beforeEach(signedIn)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('В1: подрядчик уже в слоте — CTA ведёт к сделке, «Забронировать» нет', async () => {
    const calls = serve(base({
      '/weddings/w1/slots': [{ id: 's-photo', categoryId: 'photo', label: 'Фотограф', deal: DEAL, tileState: 'booked' }],
      '/deals/d1/events': { items: [] },
    }))
    const r = await open('/vendor/v1', '✓ В моей свадьбе · открыть сделку')
    expect(text(r)).not.toContain('Забронировать')
    fireEvent.click(screen.getByText('✓ В моей свадьбе · открыть сделку'))
    await waitFor(() => expect(text(r)).toContain('Сделка'), { timeout: 4000 })
    expect(calls.filter(c => c.method === 'POST' && c.path.endsWith('/book'))).toHaveLength(0)
  })

  it('В1: слот пуст — видна кнопка «Забронировать»', async () => {
    serve(base())
    const r = await open('/vendor/v1', 'Забронировать')
    expect(text(r)).not.toContain('открыть сделку')
  })

  it('В2: «Поделиться» без Web Share копирует и говорит «Скопировано»', async () => {
    serve(base())
    vi.stubGlobal('navigator', { ...navigator, share: undefined, clipboard: { writeText: vi.fn(() => Promise.resolve()) } })
    const r = await open('/vendor/v1', 'Поделиться')
    fireEvent.click(screen.getByText('Поделиться'))
    await waitFor(() => expect(text(r)).toContain('Скопировано'), { timeout: 4000 })
  })
})
