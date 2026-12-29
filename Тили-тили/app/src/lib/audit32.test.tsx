// @vitest-environment jsdom
/*
 * Фича 005, экраны под контракт v0.29.0 (задание FE-A). Каждый тест здесь был
 * красным на коде до фикса — цитаты красного в отчёте `REPORT-FE-A.md`.
 *
 * Что закрывается:
 *  — гость видит свою бронь отеля (`HotelBlock.mine`) и переносит её только
 *    с подтверждением, а не молчаливым тапом (T1);
 *  — пара видит комментарий гостя из RSVP и «телефон записан» там, где номер
 *    ей не отдаётся; «Напомнить не ответившим» — только паре (T2);
 *  — столы переименовываются и удаляются (`PATCH`/`DELETE …/tables/{id}`),
 *    409 `table_full` — словами сервера под кнопкой (T3);
 *  — мастер договора без `?deal=` предлагает выбрать сделку из мозаики (T4);
 *  — системная запись чата рисуется по `Message.system`, закрытый чат своего
 *    подрядчика — без поля ввода и с пометкой в списке (T5);
 *  — день X после «+15 мин» и плана Б называет, скольких гостей это касается
 *    (`guestsAffected`), и не читает `notifiedGuests` (T6);
 *  — кабинет: `blocked` — плашка и никакой кнопки публикации, `shortfall` —
 *    строка недоплаты, `packageName` на карточке сделки (T7);
 *  — настройки: список push-подписок с «это устройство», снятие всех; 429 на
 *    «Получить код» — таймер `Retry-After` и закрытая кнопка (T8);
 *  — квиз: 409 `wedding_exists` — текст и переход к своей свадьбе (T9);
 *  — рассылки: ответ 202 словами из `BroadcastResult` (T10).
 *
 * Проверяется то, что ушло на сервер и что видно на экране, а не то, что
 * нарисовал обработчик (приём из `audit25`/`audit30`/`audit31`).
 */
import { act, render, cleanup, waitFor, fireEvent, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { StoreProvider, useStore } from './store'
import { api, url } from './api/client'
import { LEGAL_TEXT_VERSION } from './legal'
import { setI18nLang } from './i18n'
import type { SeatingRead } from './useSeating'
import Invite from '@/pages/Invite'
import Quiz from '@/pages/Quiz'
import { GuestReviewForm } from '@/pages/Wishlist'
import { Guests } from '@/pages/Wedding'
import { ContractWizard, Deal, Seating } from '@/pages/Tools'
import { Chat, Chats } from '@/pages/Us'
import Catering from '@/pages/Catering'
import { Logistics } from '@/pages/Logistics'
import { DayX } from '@/pages/Smart'
import { VendorDashboard, VendorDeals, VendorProfileWizard } from '@/pages/VendorApp'
import { Auth, Settings } from '@/pages/Account'
import { shiftPreviewFixture } from '@/test/timelineShiftFixture'
import { planBPreviewFixture } from '@/test/planBPreviewFixture'

/* Живой канал чата подменяется, как в audit27: настоящий WebSocket в jsdom
   тянулся бы к серверу и переподключался по таймеру. Остальное — настоящее. */
vi.mock('@/lib/api/chats', async (orig) => ({
  ...await orig<object>(),
  openChatSocket: () => () => undefined,
}))

type Routes = Record<string, unknown>
type Call = { method: string; path: string; url: string; body: unknown; headers: Record<string, string> }

/* Сеть падает на этом адресе: `TypeError` — то, что бросает настоящий fetch. */
const DOWN = Symbol('down')
/* Ответ, которого ещё нет: запрос ушёл и висит. На `abort` отвечает, как настоящий fetch. */
const PENDING = Symbol('pending')

function isStatus(v: unknown): v is { __status: number; body: unknown; headers: Record<string, string> } {
  return typeof v === 'object' && v !== null && '__status' in v
}
function isLater(v: unknown): v is { __later: Promise<unknown> } {
  return typeof v === 'object' && v !== null && '__later' in v
}

/** Отказ сервера в формате контракта: код и текст, при желании — заголовки и `details`. */
const withStatus = (status: number, code: string, message: string, headers: Record<string, string> = {}, details?: Record<string, unknown>) =>
  ({ __status: status, body: { error: { code, message, ...(details ? { details } : {}) } }, headers })

/** Ответ, который придёт, когда тест его отпустит (окно «свежий ответ в пути»). */
function gate() {
  let release!: (body: unknown) => void
  const promise = new Promise<unknown>(resolve => { release = resolve })
  return { reply: { __later: promise }, release }
}

function serve(routes: Routes): Call[] {
  const calls: Call[] = []
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const full = String(input).replace(/^\/api/, '')
    const path = decodeURIComponent(full.split('?')[0] ?? '')
    let body: unknown = null
    try { body = init?.body ? JSON.parse(String(init.body)) : null } catch { body = init?.body }
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]))
    const call: Call = { method: init?.method ?? 'GET', path, url: full, body, headers }
    calls.push(call)
    if (!(path in routes)) return Promise.resolve(json({ error: { code: 'not_found', message: `нет ответа для ${path}` } }, 404))
    const stored = routes[path]
    const reply = typeof stored === 'function' ? (stored as (c: Call) => unknown)(call) : stored
    if (reply === DOWN) return Promise.reject(new TypeError('Failed to fetch'))
    if (reply === PENDING) {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')))
      })
    }
    if (isLater(reply)) return reply.__later.then(body =>
      isStatus(body) ? json(body.body, body.__status, body.headers) : json(body))
    if (isStatus(reply)) return Promise.resolve(json(reply.body, reply.__status, reply.headers))
    return Promise.resolve(json(reply))
  }))
  return calls
}

const TOKENS = { accessToken: 'a', refreshToken: 'r' }
const signedIn = () => {
  localStorage.clear()
  localStorage.setItem('tt_onboarded', '1')
  localStorage.setItem('tt_auth', JSON.stringify(TOKENS))
}
const couple = () => {
  signedIn()
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  localStorage.setItem('tt_wedding_date', JSON.stringify('2027-06-14'))
}

const WEDDING = { id: 'w1', title: 'Аня ♥ Боря', date: '2027-06-14', city: { name: 'Уфа' }, tz: 'Asia/Yekaterinburg' }
const ME = { id: 'u1', name: 'Аня', phone: '+79990000000', isStaff: false, push: {}, quietHours: null }

/** Всё, что читают стор и экраны пары. `role` — своя роль в свадьбе. */
const base = (over: Routes = {}, role = 'couple'): Routes => ({
  '/weddings': [{ ...WEDDING, role }],
  '/weddings/w1': WEDDING,
  '/weddings/w1/slots': [],
  '/me/favorites': [],
  '/users/me': ME,
  ...over,
})

function renderAt(initial: string, routes: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <StoreProvider>
        <Routes>{routes}</Routes>
      </StoreProvider>
    </MemoryRouter>,
  )
}

const text = (r: { container: HTMLElement }) => r.container.textContent ?? ''
const button = (label: string) => screen.getByText(label).closest('button')!
const disabled = (label: string) => button(label).hasAttribute('disabled')
const posts = (calls: Call[], path: string) => calls.filter(c => c.method === 'POST' && c.path === path)
const patches = (calls: Call[], path: string) => calls.filter(c => c.method === 'PATCH' && c.path === path)
const deletes = (calls: Call[], path: string) => calls.filter(c => c.method === 'DELETE' && c.path === path)
const gets = (calls: Call[], path: string) => calls.filter(c => c.method === 'GET' && c.path === path)
const settle = () => new Promise(resolve => setTimeout(resolve, 50))

/* Пока не понадобились: тот же набор помощников, что в audit31. */
void PENDING; void gets; void DOWN

/* ── T6: день X — «касается N гостей» из `guestsAffected` ─────────────────── */

describe('T6: после «+15 мин» и плана Б экран называет, скольких гостей это касается, и не читает notifiedGuests', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const CEREMONY = { id: 'e1', name: 'Церемония', startsAt: '2027-06-14T11:00:00.000Z' }
  const dayx = (over: Routes) => base({
    '/weddings/w1/timeline': [CEREMONY],
    '/weddings/w1/planb': { checklist: [], activatedAt: null, canActivate: true },
    '/weddings/w1/planb/preview': planBPreviewFixture(),
    '/weddings/w1/events': [],
    '/weddings/w1/timeline/shift/preview': { __status: 200, body: shiftPreviewFixture(), headers: { etag: '"1"' } },
    ...over,
  })

  it('«+15 мин»: {guestsAffected: 15, notifiedGuests: 0} → «касается гостей: 15 — сообщите им сами»', async () => {
    serve(dayx({ '/weddings/w1/timeline/shift': { minutes: 15, shiftedBlocks: 1, guestsAffected: 15, notifiedGuests: 0 } }))
    const r = renderAt('/dayx', <Route path="/dayx" element={<DayX />} />)
    await waitFor(() => expect(text(r)).toContain('Церемония'), { timeout: 4000 })
    await waitFor(() => expect(disabled('Сдвиг тайминга')).toBe(false))
    fireEvent.click(button('Сдвиг тайминга'))
    fireEvent.click(button('Предпросмотр сдвига'))
    await waitFor(() => expect(disabled('Подтвердить сдвиг')).toBe(false))
    fireEvent.click(button('Подтвердить сдвиг'))
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('касается гостей: 15'), { timeout: 4000 })
    expect(screen.getByRole('status').textContent).toContain('сообщите им сами')
    expect(screen.getByRole('dialog').textContent, 'ноль из устаревшего notifiedGuests попал на экран').not.toContain('гостей: 0')
  })

  it('план Б: ответ с guestsAffected: 3 → строка про трёх гостей', async () => {
    serve(dayx({ '/weddings/w1/planb/activate': { scenario: 'rain', guestsAffected: 3, notifiedGuests: 0 } }))
    const r = renderAt('/dayx', <Route path="/dayx" element={<DayX />} />)
    await waitFor(() => expect(text(r)).toContain('Церемония'), { timeout: 4000 })
    await waitFor(() => expect(disabled('Предпросмотр Плана Б')).toBe(false))
    fireEvent.click(button('Предпросмотр Плана Б'))
    await waitFor(() => expect(disabled('Подтвердить')).toBe(false))
    fireEvent.click(button('Подтвердить'))
    await waitFor(() => expect(screen.getAllByRole('status').filter(status =>
      status.textContent?.includes('касается гостей: 3'))).toHaveLength(1), { timeout: 4000 })
  })

  it('сервер числа не назвал (только notifiedGuests: 0) — строки нет: ноль ≠ неизвестно', async () => {
    serve(dayx({ '/weddings/w1/timeline/shift': { minutes: 15, shiftedBlocks: 1, notifiedGuests: 0 } }))
    const r = renderAt('/dayx', <Route path="/dayx" element={<DayX />} />)
    await waitFor(() => expect(text(r)).toContain('Церемония'), { timeout: 4000 })
    await waitFor(() => expect(disabled('Сдвиг тайминга')).toBe(false))
    fireEvent.click(button('Сдвиг тайминга'))
    fireEvent.click(button('Предпросмотр сдвига'))
    await waitFor(() => expect(disabled('Подтвердить сдвиг')).toBe(false))
    fireEvent.click(button('Подтвердить сдвиг'))
    await waitFor(() => expect(screen.queryByText('Двигаем…')).toBeNull(), { timeout: 4000 })
    await settle()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('dialog').textContent).not.toContain('undefined')
  })
})

/* ── T10: рассылки — ответ 202 словами из `BroadcastResult` ─────────────── */

describe('T10: «Разослать точки сбора» и «Напомнить» показывают, скольким из команды ушло и скольких гостей касается', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const BUS = { id: 'b1', name: 'Автобус №1', from: 'Центр', time: '14:30', seats: 20, taken: 3 }

  it('точки сбора: 202 {notified: 2, recipients: 7} → «Команде ушло: 2 · касается гостей: 7»', async () => {
    serve(base({
      '/weddings/w1/logistics/buses': [BUS],
      '/weddings/w1/logistics/hotels': [],
      '/weddings/w1/logistics/notify-pickup': { __status: 202, body: { broadcastId: 'x', recipients: 7, notified: 2, debounced: false }, headers: {} },
    }))
    const r = renderAt('/wedding/logistics', <Route path="/wedding/logistics" element={<Logistics />} />)
    await waitFor(() => expect(text(r)).toContain('Автобус №1'), { timeout: 4000 })
    fireEvent.click(screen.getByText('Сообщить команде о точках сбора'))
    await waitFor(() => expect(text(r)).toContain('Команде ушло: 2'), { timeout: 4000 })
    expect(text(r), 'экран не назвал, скольких гостей касается рассылка').toContain('касается гостей: 7')
    expect(text(r)).toContain('гостям пока не доставляется')
  })

  it('точки сбора: debounced → «уже сообщали», чисел нет', async () => {
    serve(base({
      '/weddings/w1/logistics/buses': [BUS],
      '/weddings/w1/logistics/hotels': [],
      '/weddings/w1/logistics/notify-pickup': { __status: 202, body: { broadcastId: 'x', recipients: 7, notified: 0, debounced: true }, headers: {} },
    }))
    const r = renderAt('/wedding/logistics', <Route path="/wedding/logistics" element={<Logistics />} />)
    await waitFor(() => expect(text(r)).toContain('Автобус №1'), { timeout: 4000 })
    fireEvent.click(screen.getByText('Сообщить команде о точках сбора'))
    await waitFor(() => expect(text(r)).toContain('Команде уже сообщали'), { timeout: 4000 })
    expect(text(r)).not.toContain('Команде ушло')
  })

  it('меню: «Напомнить команде» — те же два числа из 202', async () => {
    serve(base({
      '/weddings/w1/menu-poll': { question: 'Что на горячее?', options: [{ id: 'o1', name: 'Мясо', votes: 0, confirmedVotes: 0 }], expectedPortions: 1, unselectedGuests: 1 },
      '/weddings/w1/guests': [{ id: 'g1', name: 'Ольга', status: 'yes', plusOne: false }],
      '/weddings/w1/menu-poll/remind': { __status: 202, body: { broadcastId: 'y', recipients: 4, notified: 1, debounced: false }, headers: {} },
    }))
    const r = renderAt('/wedding/catering', <Route path="/wedding/catering" element={<Catering />} />)
    await waitFor(() => expect(text(r)).toContain('Мясо'), { timeout: 4000 })
    fireEvent.click(screen.getByRole('button', { name: 'Напомнить команде' }))
    await waitFor(() => expect(text(r)).toContain('Команде ушло: 1'), { timeout: 4000 })
    expect(text(r)).toContain('касается гостей: 4')
  })
})

/* ── T1: гость — своя бронь отеля и «свадьба прошла» по поясу свадьбы ───── */

describe('T1: гость видит свою бронь отеля и переносит её только с подтверждением', () => {
  beforeEach(() => { localStorage.clear(); localStorage.setItem('tt_guest_token', 'tok1') })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const PAGE = { guestName: 'Марина', status: 'yes', wedding: { title: 'Аня ♥ Боря', date: '2027-06-14', city: { name: 'Уфа' }, inviteText: 'Ждём вас', inviteThemeId: 0 } }
  const HOTELS = '/join/tok1/hotels'
  const guestRoutes = (hotels: unknown): Routes => ({
    '/rsvp/tok1': PAGE,
    '/join/tok1/menu-vote': { question: '', options: [] },
    '/join/tok1/shuttle': { routes: [] },
    [HOTELS]: hotels,
  })
  const H1 = { id: 'h1', name: 'Отель «Башкирия»', rooms: 10, booked: 3, mine: true }
  const H2 = { id: 'h2', name: 'Гостиница «Агидель»', rooms: 5, booked: 0 }
  const openInvite = () => render(<MemoryRouter initialEntries={['/invite']}><Routes><Route path="/invite" element={<Invite />} /></Routes></MemoryRouter>)

  it('сохраняет контраст вторичного текста на выбранном отеле и маршруте', async () => {
    const calls = serve({
      ...guestRoutes([{ ...H1, promo: 'Код первого отеля' }, { ...H2, promo: 'Код второго отеля' }]),
      '/join/tok1/shuttle': {
        myBusId: 'bus1',
        routes: [
          { id: 'bus1', name: 'Первый автобус', stops: ['Первая остановка'], seats: 12, taken: 1 },
          { id: 'bus2', name: 'Второй автобус', stops: ['Вторая остановка'], seats: 12, taken: 0 },
        ],
      },
    })
    openInvite()
    const currentHotel = await screen.findByText('Код первого отеля')
    const nextHotel = screen.getByText('Код второго отеля')
    const currentStop = await screen.findByText('Первая остановка')
    const otherStop = screen.getByText('Вторая остановка')

    expect(currentHotel.classList.contains('opacity-80')).toBe(false)
    expect(currentStop.classList.contains('opacity-80')).toBe(false)
    expect(otherStop.classList.contains('opacity-80')).toBe(true)
    expect(nextHotel.classList.contains('opacity-80')).toBe(true)

    fireEvent.click(screen.getByText('Гостиница «Агидель»'))
    expect(nextHotel.classList.contains('opacity-80')).toBe(false)
    expect(posts(calls, HOTELS)).toHaveLength(0)
  })

  it('свой блок подписан «Вы здесь»; тап по другому — «Перенести бронь?», POST только после второго тапа', async () => {
    const calls = serve(guestRoutes([H1, H2]))
    const r = openInvite()
    await waitFor(() => expect(text(r)).toContain('Агидель'), { timeout: 4000 })
    expect(text(r), 'гость не видит своей брони').toContain('Вы здесь')
    fireEvent.click(screen.getByText('Гостиница «Агидель»'))
    await settle()
    expect(posts(calls, HOTELS).length, 'бронь перенесена молча, без подтверждения').toBe(0)
    expect(text(r)).toContain('Перенести бронь?')
    fireEvent.click(screen.getByText('Перенести бронь?'))
    await waitFor(() => expect(posts(calls, HOTELS).length).toBe(1))
    expect(posts(calls, HOTELS)[0]!.body).toEqual({ hotelId: 'h2', expectedHotelId: 'h1' })
  })


  it('после потери ответа сверяет бронь и запрашивает подтверждение перед переносом', async () => {
    const fresh = gate()
    let committed = false
    const calls = serve(guestRoutes((call: Call) => {
      if (call.method === 'POST') {
        committed = true
        return DOWN
      }
      return committed ? fresh.reply : [{ ...H1, mine: false }, H2]
    }))
    openInvite()
    const otherHotel = await screen.findByRole('button', { name: /Агидель/ })
    const hotelReads = () => calls.filter(call => call.path === HOTELS && call.method === 'GET')
    const originalReads = hotelReads().length
    fireEvent.click(screen.getByRole('button', { name: /Башкирия/ }))

    await waitFor(() => expect(hotelReads().length).toBeGreaterThan(originalReads))
    expect(otherHotel.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(otherHotel)
    expect(posts(calls, HOTELS)).toHaveLength(1)
    expect(screen.queryByText('Бронь номера сохранена')).toBeNull()

    await act(async () => fresh.release([H1, H2]))
    expect(await screen.findByText('Бронь номера сохранена')).toBeTruthy()
    expect(screen.getByText('Вы здесь')).toBeTruthy()
    expect(screen.queryByText('Сервер недоступен. Попробуйте позже')).toBeNull()
    fireEvent.click(otherHotel)
    expect(screen.getByText('Перенести бронь?')).toBeTruthy()
    expect(posts(calls, HOTELS)).toHaveLength(1)
  })



  it('не объявляет сохранение по снимку, который устарел во время запроса', async () => {
    const delayedPost = gate()
    const finalRead = gate()
    let readDuringPost = false
    let finalReadStarted = false
    let responseLost = false
    const calls = serve(guestRoutes((call: Call) => {
      if (call.method === 'POST') return delayedPost.reply
      if (responseLost) {
        finalReadStarted = true
        return finalRead.reply
      }
      return readDuringPost ? [H1, H2] : [{ ...H1, mine: false }, H2]
    }))
    openInvite()
    const first = await screen.findByRole('button', { name: /Башкирия/ })
    fireEvent.click(first)
    await waitFor(() => expect(posts(calls, HOTELS)).toHaveLength(1))
    readDuringPost = true
    fireEvent.focus(window)
    await screen.findByText('Вы здесь')

    responseLost = true
    await act(async () => delayedPost.release(withStatus(503, 'unavailable', 'Сервис временно недоступен')))
    await waitFor(() => expect(finalReadStarted).toBe(true))
    expect(screen.queryByText('Бронь номера сохранена')).toBeNull()
    expect(screen.getByText('Проверяем бронь…')).toBeTruthy()
    await act(async () => finalRead.release([{ ...H1, mine: false }, { ...H2, mine: true }]))
    expect(screen.queryByText('Бронь номера сохранена')).toBeNull()
    expect(screen.getByText('Сервер недоступен. Попробуйте позже')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Агидель/ })).toBeNull()
  })

  it('не отправляет заявку по приглашению, которое уже сменили в другой вкладке', async () => {
    const calls = serve(guestRoutes([{ ...H1, mine: false }, H2]))
    openInvite()
    const first = await screen.findByRole('button', { name: /Башкирия/ })
    localStorage.setItem('tt_guest_token', 'new-token')
    fireEvent.click(first)
    expect(posts(calls, HOTELS)).toHaveLength(0)
  })


  it('своей брони нет — первый тап занимает номер сразу (контроль)', async () => {
    const calls = serve(guestRoutes([{ ...H1, mine: false }, H2]))
    const r = openInvite()
    await waitFor(() => expect(text(r)).toContain('Агидель'), { timeout: 4000 })
    expect(text(r)).not.toContain('Вы здесь')
    fireEvent.click(screen.getByText('Гостиница «Агидель»'))
    await waitFor(() => expect(posts(calls, HOTELS).length).toBe(1))
    expect(text(r)).not.toContain('Перенести бронь?')
  })
})

describe('T1: доступность гостевого отзыва берётся из GET /join/{t}/team', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('tt_guest_token', 'tok1')
    /* Пара ответов приходит при одном времени устройства. */
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-06-15T00:30:00.000Z'))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  const TEAM = { weddingId: 'w1', weddingDate: '2027-06-14', vendors: [{ vendorId: 'v1', name: 'Фото «Кадр»', categoryId: 'photo' }] }
  const openForm = () => render(<MemoryRouter><GuestReviewForm /></MemoryRouter>)

  it('показывает форму при подтверждённом завершении и скрывает, пока есть незавершённое мероприятие', async () => {
    serve({ '/join/tok1/team': { ...TEAM, tz: 'Pacific/Kiritimati', reviewsOpen: true } })
    const r = openForm()
    await waitFor(() => expect(text(r)).toContain('Фото «Кадр»'), { timeout: 4000 })
    expect(text(r)).toContain('Отправить отзыв гостя')
    cleanup(); vi.unstubAllGlobals()
    serve({ '/join/tok1/team': { ...TEAM, tz: 'Pacific/Kiritimati', reviewsOpen: false } })
    const r2 = openForm()
    await waitFor(() => expect(text(r2)).toContain('после последнего мероприятия'), { timeout: 4000 })
    expect(text(r2)).not.toContain('Отправить отзыв гостя')
  })
})

/* ── T2: пара — комментарий гостя, «телефон записан», «Напомнить» только паре ── */

describe('T2: пара видит комментарий гостя и «телефон записан»; «Напомнить не ответившим» — только паре', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const OLGA = { id: 'g1', name: 'Ольга', status: 'yes', plusOne: false, comment: 'Будем с тортом!', phone: '+79170000001', hasPhone: true }
  const DENIS = { id: 'g2', name: 'Денис', status: 'pending', plusOne: false, phone: null, hasPhone: false }
  const openGuests = () => renderAt('/wedding/guests', <Route path="/wedding/guests" element={<Guests />} />)

  it('комментарий из RSVP — в строке гостя, как написал; без комментария строки нет', async () => {
    serve(base({ '/weddings/w1/guests': [OLGA, DENIS] }))
    const r = openGuests()
    await waitFor(() => expect(text(r)).toContain('Денис'), { timeout: 4000 })
    expect(text(r), 'комментарий гостя не показан паре').toContain('«Будем с тортом!»')
    expect(text(r)).not.toContain('«»')
  })

  it('помощник: номера в ответе нет, hasPhone — «телефон записан» без цифр и без поля; кнопки «Напомнить» нет', async () => {
    serve(base({ '/weddings/w1/guests': [{ id: 'g1', name: 'Ольга', status: 'yes', plusOne: false, hasPhone: true }, { id: 'g2', name: 'Денис', status: 'pending', plusOne: false, hasPhone: false }] }, 'helper'))
    const r = openGuests()
    await waitFor(() => expect(text(r)).toContain('Денис'), { timeout: 4000 })
    expect(text(r), 'факт «телефон записан» не показан').toContain('телефон записан')
    expect(text(r)).toContain('+ телефон для напоминания')
    await waitFor(() => expect(text(r)).not.toContain('Загружаем…'), { timeout: 4000 })
    expect(screen.queryByText('Напомнить не ответившим'), 'кнопка с заведомым 403 показана помощнику').toBeNull()
  })

  it('пара: кнопка «Напомнить не ответившим» есть (контроль)', async () => {
    serve(base({ '/weddings/w1/guests': [DENIS] }))
    const r = openGuests()
    await waitFor(() => expect(text(r)).toContain('Денис'), { timeout: 4000 })
    await waitFor(() => expect(screen.getByText('Напомнить не ответившим')).toBeTruthy(), { timeout: 4000 })
  })
})

/* ── T3: столы — PATCH / DELETE, 409 table_full словами сервера ──────────── */

describe('T3: столы переименовываются и удаляются через PATCH/DELETE; 409 table_full — словами сервера под кнопкой', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  type Guest = Required<Pick<SeatingRead['guests'][number], 'id' | 'name' | 'status' | 'tableId'>>
  const AUTO_SEAT_RU = /^(?:✨ )?Рассадить автоматически$/
  const TABLE = { id: 't1', name: 'Стол №1', capacity: 8 }
  const T1 = '/weddings/w1/tables/t1'
  const seating = (over: Routes = {}) => base({
    '/weddings/w1/guests': [{ id: 'g1', name: 'Ольга', status: 'yes', plusOne: false, tableId: 't1' }],
    '/weddings/w1/tables': [TABLE],
    ...over,
  })
  const openSeating = () => renderAt('/wedding/seating', <Route path="/wedding/seating" element={<Seating />} />)
  const alerts = () => screen.queryAllByRole('alert').map(e => e.textContent).join(' | ')

  it('группирует инструменты после загрузки рассадки и ведёт на действующие экраны', async () => {
    const calls = serve(seating())
    openSeating()

    const hall = await screen.findByRole('tab', { name: 'Зал и печать' })
    expect(hall.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('button', { name: 'Сводка для ресторана' }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('link', { name: 'Клятвы и тосты' })).toBeNull()
    hall.focus()
    fireEvent.keyDown(hall, { key: 'ArrowRight' })
    const program = screen.getByRole('tab', { name: 'Ведущий, музыка и речи' })
    expect(document.activeElement).toBe(program)
    expect(screen.getByRole('link', { name: 'Клятвы и тосты' }).getAttribute('href')).toBe('/tools/speech')
    expect(screen.getByRole('link', { name: 'День X' }).getAttribute('href')).toBe('/dayx')
    fireEvent.keyDown(program, { key: 'End' })
    expect(screen.getByRole('link', { name: 'Сравнение подрядчиков' }).getAttribute('href')).toBe('/compare')
    expect(screen.getByRole('link', { name: 'Заметки и идеи' }).getAttribute('href')).toBe('/notes')
    expect(screen.getByRole('button', { name: 'Переименовать стол' })).toBeTruthy()
    expect(calls.filter(call => /\/weddings\/w1\/(guests|tables)/.test(call.path)).every(call => call.method === 'GET')).toBe(true)
  })

  it('не открывает ресторанную сводку роли помощника при доступной рассадке', async () => {
    const calls = serve(seating({ '/weddings': [{ ...WEDDING, role: 'helper' }] }))
    openSeating()
    expect(await screen.findByRole('button', { name: 'Переименовать стол' })).toBeTruthy()
    const seatingReads = () => calls.filter(call => /\/weddings\/w1\/(guests|tables)/.test(call.path)).length
    const before = seatingReads()
    fireEvent.click(screen.getByRole('button', { name: 'Сводка для ресторана' }))
    await screen.findByText('Сводка для ресторана доступна паре.')
    expect(screen.queryByRole('button', { name: 'Скачать PDF для ресторана' })).toBeNull()
    expect(seatingReads()).toBe(before)
  })

  it('назначает место одной персоне и возвращает фокус к выбранному столу', async () => {
    const guest = { id: 'g1', name: 'Ольга', status: 'yes', tableId: null }
    const path = '/weddings/w1/guests/g1'
    const calls = serve(seating({ '/weddings/w1/guests': [guest], [path]: { ...guest, tableId: TABLE.id } }))
    openSeating()

    const person = await screen.findByRole('button', { name: 'Ольга' })
    const label = 'Посадить за стол Стол №1'
    expect(screen.queryByRole('button', { name: label })).toBeNull()
    fireEvent.click(person)

    const destination = screen.getByRole('button', { name: label })
    expect(destination.tagName).toBe('BUTTON')
    destination.focus()
    fireEvent.click(destination, { detail: 0 })

    await waitFor(() => expect(patches(calls, path).map(call => call.body)).toEqual([{ tableId: TABLE.id, expectedTableId: null }]))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: TABLE.name })))
  })

  it('назначает место только по кнопке стола, не по нейтральной области карточки', async () => {
    const guest: Guest = { id: 'g1', name: 'Ольга', status: 'yes', tableId: null }
    const path = '/weddings/w1/guests/g1'
    const calls = serve(seating({ '/weddings/w1/guests': [guest], [path]: { ...guest, tableId: TABLE.id } }))
    openSeating()
    const person = await screen.findByRole('button', { name: 'Ольга' })
    fireEvent.click(person)
    const destination = screen.getByRole('button', { name: 'Посадить за стол Стол №1' })
    await act(async () => {
      fireEvent.click(screen.getByText('0/8'), { detail: 1 })
      fireEvent.click(screen.getByText('Пусто'), { detail: 1 })
    })
    expect(patches(calls, path)).toHaveLength(0)
    expect(person.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(destination, { detail: 1 })
    await waitFor(() => expect(patches(calls, path).map(call => call.body)).toEqual([{ tableId: TABLE.id, expectedTableId: null }]))
  })

  it.each([
    { detail: 0, focusAway: false },
    { detail: 1, focusAway: false },
    { detail: 0, focusAway: true },
  ])('сохраняет ручной выбор при 503 (click detail=$detail, focusAway=$focusAway)', async ({ detail, focusAway }) => {
    const claims = btoa(JSON.stringify({ sub: 'u1', sid: 'seating-session' }))
    localStorage.setItem('tt_auth', JSON.stringify({ accessToken: `header.${claims}.signature`, refreshToken: 'r' }))
    const guest: Guest = { id: 'g1', name: 'Ольга', status: 'yes', tableId: null }
    const guestRoute = '/weddings/w1/guests'
    const memberRoute = '/weddings/w1/members'
    const path = `${guestRoute}/${guest.id}`
    const freshMembers = gate()
    let reads = 0
    let writes = 0
    let guests = [guest]
    const calls = serve(seating({
      [guestRoute]: () => guests,
      '/weddings/w1/tables': () => [{ ...TABLE, guestIds: guests.filter(g => g.tableId === TABLE.id).map(g => g.id) }],
      [memberRoute]: () => ++reads === 2 ? freshMembers.reply : [{ user: ME, role: 'couple' }],
      [path]: () => {
        if (++writes === 1) return withStatus(503, 'db_unavailable', 'База временно недоступна')
        const seated = { ...guest, tableId: TABLE.id }
        guests = [seated]
        return seated
      },
    }))
    openSeating()

    fireEvent.click(await screen.findByRole('button', { name: guest.name, pressed: false }))
    const label = `Посадить за стол ${TABLE.name}`
    const first = screen.getByRole('button', { name: label })
    first.focus()
    fireEvent.click(first, { detail })
    await waitFor(() => expect(reads).toBe(2))
    expect(screen.queryByRole('button', { name: label })).toBeNull()
    expect(patches(calls, path)).toHaveLength(1)
    if (focusAway) screen.getByRole('button', { name: 'Назад' }).focus()

    freshMembers.release([{ user: ME, role: 'couple' }])
    const retry = await screen.findByRole('button', { name: label })
    expect(alerts()).toContain('Сервер недоступен. Попробуйте позже')
    expect(screen.getByRole('button', { name: guest.name, pressed: true })).toBeTruthy()
    expect(document.activeElement).toBe(focusAway ? screen.getByRole('button', { name: 'Назад' }) : retry)
    retry.focus()
    fireEvent.click(retry, { detail })
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: TABLE.name })))
    expect(patches(calls, path).map(call => call.body)).toEqual([
      { tableId: TABLE.id, expectedTableId: null },
      { tableId: TABLE.id, expectedTableId: null },
    ])
    expect(alerts()).not.toContain('Сервер недоступен')
  })

  it.each([
    { lang: 'ru', seatAt: 'Посадить за стол', saving: 'Сохраняем рассадку…', full: 'Стол заполнен — выберите другой или добавьте стол' },
    { lang: 'en', seatAt: 'Seat at table', saving: 'Saving seating changes…', full: 'This table is full — pick another one or add a table' },
  ] as const)('WP02 ($lang): объявляет сохранение, блокирует смену гостя и позволяет повторить запрос после конфликта', async ({ lang, seatAt, saving, full }) => {
    localStorage.setItem('tt_lang', lang)
    setI18nLang(lang)
    try {
      const guest: { id: string; name: string; status: string; tableId: string | null } =
        { id: 'g1', name: 'Ольга', status: 'yes', tableId: null }
      const other = { ...guest, id: 'g2', name: 'Марина' }
      const path = '/weddings/w1/guests/g1'
      const first = gate()
      const retry = gate()
      let attempts = 0
      let guests = [guest, other]
      const calls = serve(seating({
        '/weddings/w1/guests': () => guests,
        [path]: () => attempts++ === 0 ? first.reply : retry.reply,
      }))
      openSeating()

      const person = await screen.findByRole('button', { name: guest.name })
      const otherPerson = screen.getByRole('button', { name: other.name })
      const status = screen.getByRole('status')
      expect(status.textContent).toBe('')
      expect(screen.getByRole('button', { name: guest.name, pressed: false })).toBe(person)
      fireEvent.click(person)
      expect(screen.getByRole('button', { name: guest.name, pressed: true })).toBe(person)
      fireEvent.click(person)
      expect(screen.getByRole('button', { name: guest.name, pressed: false })).toBe(person)
      fireEvent.click(person)

      const destination = screen.getByRole('button', { name: `${seatAt} ${TABLE.name}` })
      const guestWrites = () => calls.filter(call => call.method === 'PATCH' && call.path.startsWith('/weddings/w1/guests/'))
        .map(({ path, body }) => ({ path, body }))
      const request = { path, body: { tableId: TABLE.id, expectedTableId: null } }
      destination.focus()
      fireEvent.click(destination, { detail: 0 })
      expect(guestWrites()).toEqual([request])
      expect(screen.getByRole('status')).toBe(status)
      expect(status.textContent).toBe(saving)
      expect(destination.getAttribute('aria-disabled')).toBe('true')
      expect(person.hasAttribute('disabled')).toBe(true)
      expect(otherPerson.hasAttribute('disabled')).toBe(true)
      fireEvent.click(otherPerson)
      expect(screen.getByRole('button', { name: guest.name, pressed: true })).toBe(person)
      expect(screen.getByRole('button', { name: other.name, pressed: false })).toBe(otherPerson)
      fireEvent.click(destination, { detail: 0 })
      expect(guestWrites()).toEqual([request])

      first.release(withStatus(409, 'table_full', 'За столом больше нет мест'))
      await waitFor(() => expect(alerts()).toContain(`${TABLE.name} · ${full}`))
      expect(screen.getByRole('status')).toBe(status)
      expect(status.textContent).toBe('')
      expect(document.activeElement).toBe(destination)
      expect(person.hasAttribute('disabled')).toBe(false)
      expect(otherPerson.hasAttribute('disabled')).toBe(false)
      expect(screen.getByRole('button', { name: guest.name, pressed: true })).toBe(person)

      fireEvent.click(destination, { detail: 0 })
      expect(guestWrites()).toEqual([request, request])
      expect(status.textContent).toBe(saving)
      const seated = { ...guest, tableId: TABLE.id }
      guests = [seated, other]
      retry.release(seated)
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByRole('heading', { name: TABLE.name }))
        expect(screen.queryByRole('button', { name: guest.name, pressed: false })).toBeNull()
        expect(screen.getByRole('button', { name: guest.name })).toBeTruthy()
        expect(screen.getByRole('button', { name: other.name, pressed: false }).hasAttribute('disabled')).toBe(false)
        expect(screen.getByRole('status').textContent).toBe('')
      })
    } finally {
      localStorage.removeItem('tt_lang')
      setI18nLang('ru')
    }
  })

  it.each([
    {
      lang: 'ru', autoSeatName: AUTO_SEAT_RU,
      refreshingWarning: 'Часть гостей уже рассажена. Список обновляется — проверьте места перед повтором.',
      retryWarning: 'Часть гостей уже рассажена. Проверьте места перед повтором.',
    },
    {
      lang: 'en', autoSeatName: /^(?:✨ )?Seat automatically$/,
      refreshingWarning: 'Some guests have already been seated. The list is refreshing — check placements before retrying.',
      retryWarning: 'Some guests have already been seated. Check placements before retrying.',
    },
  ] as const)('WP02 ($lang): после частичной автоматической рассадки перечитывает сервер перед повтором', async ({ lang, autoSeatName, refreshingWarning, retryWarning }) => {
    localStorage.setItem('tt_lang', lang)
    setI18nLang(lang)
    try {
      const olga: Guest = { id: 'g1', name: 'Ольга', status: 'yes', tableId: null }
      const marina: Guest = { id: 'g2', name: 'Марина', status: 'yes', tableId: null }
      let guests = [olga, marina]
      const guestRoute = '/weddings/w1/guests'
      const olgaRoute = `${guestRoute}/${olga.id}`
      const marinaRoute = `${guestRoute}/${marina.id}`
      const refresh = gate()
      let reads = 0
      let marinaAttempts = 0
      const calls = serve(seating({
        [guestRoute]: () => ++reads === 2 ? refresh.reply : guests,
        [olgaRoute]: () => {
          const seated = { ...olga, tableId: TABLE.id }
          guests = [seated, marina]
          return seated
        },
        [marinaRoute]: () => {
          if (++marinaAttempts === 1) return withStatus(409, 'table_full', 'Место занято')
          const seated = { ...marina, tableId: TABLE.id }
          guests = [guests[0]!, seated]
          return seated
        },
      }))
      const guestRequests = () => calls.filter(({ method, path }) =>
        (method === 'GET' && path === guestRoute) || (method === 'PATCH' && path.startsWith(`${guestRoute}/`)),
      ).map(({ method, path, body }) => ({ method, path, body }))
      const readGuests = { method: 'GET', path: guestRoute, body: null }
      const seatOlga = { method: 'PATCH', path: olgaRoute, body: { tableId: TABLE.id, expectedTableId: null } }
      const seatMarina = { method: 'PATCH', path: marinaRoute, body: { tableId: TABLE.id, expectedTableId: null } }
      const partialRequests = [readGuests, seatOlga, seatMarina, readGuests]

      openSeating()
      await screen.findByRole('button', { name: olga.name, pressed: false })
      expect(screen.getByRole('button', { name: marina.name, pressed: false })).toBeTruthy()
      const autoSeat = screen.getByRole<HTMLButtonElement>('button', { name: autoSeatName })
      expect(autoSeat.disabled).toBe(false)
      autoSeat.focus()
      fireEvent.click(autoSeat)

      await waitFor(() => expect(guestRequests()).toEqual(partialRequests))
      expect(alerts()).toContain(refreshingWarning)
      const pendingButton = screen.queryByRole<HTMLButtonElement>('button', { name: autoSeatName })
      expect(pendingButton?.disabled ?? true).toBe(true)
      if (pendingButton) fireEvent.click(pendingButton)
      expect(guestRequests()).toEqual(partialRequests)

      refresh.release(guests)
      const retry = await screen.findByRole<HTMLButtonElement>('button', { name: autoSeatName })
      expect(retry.disabled).toBe(false)
      expect(document.activeElement).toBe(retry)
      expect(alerts()).toContain(retryWarning)
      expect(screen.queryByRole('button', { name: olga.name, pressed: false })).toBeNull()
      expect(screen.getByRole('button', { name: olga.name })).toBeTruthy()
      expect(screen.getByRole('button', { name: marina.name, pressed: false })).toBeTruthy()
      expect(guestRequests()).toEqual(partialRequests)

      fireEvent.click(retry)
      await waitFor(() => expect(guestRequests()).toEqual([...partialRequests, seatMarina, readGuests]))
      await waitFor(() => {
        expect(screen.getByRole('button', { name: marina.name })).toBeTruthy()
        expect(screen.queryByRole('button', { name: marina.name, pressed: false })).toBeNull()
        expect(alerts()).not.toContain(retryWarning)
      })
    } finally {
      localStorage.removeItem('tt_lang')
      setI18nLang('ru')
    }
  })

  it('WP02: автоматическая рассадка недоступна, когда все столы заполнены', async () => {
    const calls = serve(seating({
      '/weddings/w1/guests': [
        { id: 'g1', name: 'Ольга', status: 'yes', tableId: TABLE.id },
        { id: 'g2', name: 'Марина', status: 'yes', tableId: null },
      ],
      '/weddings/w1/tables': [{ ...TABLE, capacity: 1 }],
    }))
    openSeating()

    await screen.findByRole('button', { name: 'Марина', pressed: false })
    const autoSeat = screen.getByRole<HTMLButtonElement>('button', { name: AUTO_SEAT_RU })
    expect(autoSeat.disabled).toBe(true)
    fireEvent.click(autoSeat)
    expect(calls.some(call => call.method === 'PATCH')).toBe(false)
  })

  it('WP02: успешное ручное назначение убирает предупреждение о частичной рассадке', async () => {
    const olga: Guest = { id: 'g1', name: 'Ольга', status: 'yes', tableId: null }
    const marina: Guest = { id: 'g2', name: 'Марина', status: 'yes', tableId: null }
    const guestRoute = '/weddings/w1/guests'
    const marinaRoute = `${guestRoute}/${marina.id}`
    const seatedOlga = { ...olga, tableId: TABLE.id }
    let guests = [olga, marina]
    let marinaAttempts = 0
    const calls = serve(seating({
      [guestRoute]: () => guests,
      [`${guestRoute}/${olga.id}`]: () => {
        guests = [seatedOlga, marina]
        return seatedOlga
      },
      [marinaRoute]: () => {
        if (++marinaAttempts === 1) return withStatus(409, 'table_full', 'Место занято')
        const seatedMarina = { ...marina, tableId: TABLE.id }
        guests = [seatedOlga, seatedMarina]
        return seatedMarina
      },
    }))
    openSeating()

    fireEvent.click(await screen.findByRole('button', { name: AUTO_SEAT_RU }))
    await waitFor(() => expect(alerts()).toContain('Часть гостей уже рассажена. Проверьте места перед повтором.'))
    fireEvent.click(screen.getByRole('button', { name: marina.name, pressed: false }))
    fireEvent.click(screen.getByRole('button', { name: `Посадить за стол ${TABLE.name}` }))

    expect(patches(calls, marinaRoute).map(({ body }) => body)).toEqual([{ tableId: TABLE.id, expectedTableId: null }, { tableId: TABLE.id, expectedTableId: null }])
    await waitFor(() => {
      expect(screen.getByRole('button', { name: marina.name })).toBeTruthy()
      expect(screen.queryByRole('button', { name: marina.name, pressed: false })).toBeNull()
      expect(alerts()).not.toContain('Часть гостей уже рассажена.')
    })
  })

  it.each(['смена свадьбы', 'отказ в доступе'] as const)(
    'WP02: %s во время первого PATCH останавливает автоматическую рассадку',
    async interruption => {
      const guestRoute = '/weddings/w1/guests'
      const olgaRoute = `${guestRoute}/g1`
      const olga = { id: 'g1', name: 'Ольга', status: 'yes', tableId: null }
      const marina = { id: 'g2', name: 'Марина', status: 'yes', tableId: null }
      const newWedding = { ...WEDDING, id: 'w2', title: 'Другая свадьба' }
      const first = gate()
      let denyAccess = false
      const calls = serve(seating({
        '/weddings': [{ ...WEDDING, role: 'couple' }, { ...newWedding, role: 'helper' }],
        '/weddings/w1/tables': () => denyAccess ? withStatus(403, 'seating_closed', 'Доступ к рассадке закрыт') : [TABLE],
        [guestRoute]: [olga, marina],
        [olgaRoute]: first.reply,
        '/weddings/w2': newWedding,
        '/weddings/w2/slots': [],
        '/weddings/w2/tables': [TABLE],
        '/weddings/w2/guests': [{ ...olga, id: 'g3', name: 'Светлана' }],
      }))
      const guestWrites = () => calls.filter(({ method, path }) => method === 'PATCH' && /\/guests\//.test(path))
        .map(({ path, body }) => ({ path, body }))
      const onlyFirst = [{ path: olgaRoute, body: { tableId: TABLE.id, expectedTableId: null } }]
      function SeatingWithSwitch() {
        const { setWeddingId } = useStore()
        return <>
          <button onClick={() => setWeddingId(newWedding.id)}>Открыть другую свадьбу</button>
          <Seating />
        </>
      }
      renderAt('/wedding/seating', <Route path="/wedding/seating" element={<SeatingWithSwitch />} />)
      fireEvent.click(await screen.findByRole('button', { name: AUTO_SEAT_RU }))
      expect(guestWrites()).toEqual(onlyFirst)

      if (interruption === 'смена свадьбы') {
        fireEvent.click(screen.getByRole('button', { name: 'Открыть другую свадьбу' }))
        await screen.findByRole('button', { name: 'Светлана' })
      } else {
        denyAccess = true
        await act(async () => {
          await expect(api.get(url('/weddings/{weddingId}/tables', { weddingId: WEDDING.id })))
            .rejects.toMatchObject({ status: 403 })
        })
        await screen.findByRole('alert')
        expect(alerts()).toContain('Доступ к рассадке закрыт')
      }

      // The first write may have persisted server-side before access changed.
      await act(async () => { first.release({ ...olga, tableId: TABLE.id }) })
      expect(guestWrites()).toEqual(onlyFirst)
      expect(screen.queryByRole('button', { name: marina.name })).toBeNull()
      if (interruption === 'отказ в доступе') {
        expect(screen.queryByRole('button', { name: AUTO_SEAT_RU })).toBeNull()
        expect(alerts()).toContain('Доступ к рассадке закрыт')
      }
    },
  )

  it('переименовать: ✎ → имя → «Сохранить» → PATCH {name, capacity}, после — столы перечитаны', async () => {
    let tables = 0
    const calls = serve(seating({ '/weddings/w1/tables': () => { tables++; return [TABLE] }, [T1]: { ...TABLE, name: 'Родители' } }))
    const r = openSeating()
    await waitFor(() => expect(text(r)).toContain('Стол №1'), { timeout: 4000 })
    fireEvent.click(screen.getByLabelText('Переименовать стол'))
    fireEvent.change(screen.getByLabelText('Название стола'), { target: { value: 'Родители' } })
    fireEvent.click(screen.getByText('Сохранить'))
    await waitFor(() => expect(patches(calls, T1).length).toBe(1))
    expect(patches(calls, T1)[0]!.body).toEqual({ name: 'Родители', capacity: 8 })
    await waitFor(() => expect(tables).toBe(2))
  })

  it('удалить: × → «Удалить?» → DELETE; до подтверждения запроса нет', async () => {
    const calls = serve(seating({ [T1]: { __status: 204, body: null, headers: {} } }))
    const r = openSeating()
    await waitFor(() => expect(text(r)).toContain('Стол №1'), { timeout: 4000 })
    fireEvent.click(screen.getByLabelText('Удалить стол'))
    await settle()
    expect(deletes(calls, T1).length, 'стол удалён без подтверждения').toBe(0)
    fireEvent.click(screen.getByText('Удалить?'))
    await waitFor(() => expect(deletes(calls, T1).length).toBe(1))
  })

  it('отмена подтверждения удаления оставляет стол и возвращает фокус без записи', async () => {
    const calls = serve(seating())
    openSeating()
    const trigger = await screen.findByRole('button', { name: 'Удалить стол' })
    expect(trigger.classList.contains('h-11')).toBe(true)
    expect(trigger.classList.contains('w-11')).toBe(true)
    expect(trigger.parentElement?.classList.contains('flex-wrap')).toBe(true)
    trigger.focus()
    fireEvent.click(trigger)
    const confirm = screen.getByRole('button', { name: 'Удалить?' })
    const cancel = screen.getByRole('button', { name: 'Отмена' })
    for (const button of [confirm, cancel]) {
      expect(button.classList.contains('min-h-11')).toBe(true)
      expect(button.classList.contains('min-w-11')).toBe(true)
    }
    expect(document.activeElement).toBe(cancel)
    expect((cancel as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(cancel)
    expect(screen.queryByRole('button', { name: 'Удалить?' })).toBeNull()
    expect(screen.getByRole('heading', { name: TABLE.name })).toBeTruthy()
    expect(calls.filter(c => c.method !== 'GET' && (c.path.startsWith('/weddings/w1/tables') || c.path.startsWith('/weddings/w1/guests')))).toHaveLength(0)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Удалить стол' }))
  })

  it('кнопки редактирования стола имеют увеличенную заданную область и отменяют черновик без записи', async () => {
    const calls = serve(seating())
    openSeating()
    const rename = await screen.findByRole('button', { name: 'Переименовать стол' })
    expect(rename.classList.contains('h-11')).toBe(true)
    expect(rename.classList.contains('w-11')).toBe(true)
    fireEvent.click(rename)
    const save = screen.getByRole('button', { name: 'Сохранить' })
    const cancel = screen.getByRole('button', { name: 'Отмена' })
    for (const button of [save, cancel]) {
      expect(button.classList.contains('min-h-11')).toBe(true)
      expect(button.classList.contains('min-w-11')).toBe(true)
      expect(button.parentElement?.classList.contains('flex-wrap')).toBe(true)
    }
    fireEvent.change(screen.getByLabelText('Название стола'), { target: { value: 'Черновик' } })
    fireEvent.click(cancel)
    expect(screen.getByRole('heading', { name: TABLE.name })).toBeTruthy()
    expect(calls.filter(c => c.method !== 'GET' && (c.path.startsWith('/weddings/w1/tables') || c.path.startsWith('/weddings/w1/guests')))).toHaveLength(0)
  })

  it('409 table_full на вместимость — текст сервера под «Сохранить», форма остаётся', async () => {
    serve(seating({ [T1]: withStatus(409, 'table_full', 'За столом уже сидят 6 человек — меньше нельзя') }))
    const r = openSeating()
    await waitFor(() => expect(text(r)).toContain('Стол №1'), { timeout: 4000 })
    fireEvent.click(screen.getByLabelText('Переименовать стол'))
    fireEvent.change(screen.getByLabelText('Мест за столом'), { target: { value: '2' } })
    fireEvent.click(screen.getByText('Сохранить'))
    await waitFor(() => expect(alerts()).toContain('За столом уже сидят 6 человек'), { timeout: 4000 })
    expect(screen.getByLabelText('Название стола')).toBeTruthy()
  })
})

/* ── T4: мастер договора без ?deal= — выбор сделки из мозаики ───────────── */

const bookedSlot = (id: string, dealId: string, name: string, state = 'booked') => ({
  id, categoryId: 'photo', label: 'Фотограф', tileState: 'booked',
  deal: { id: dealId, state, vendor: { id: `v-${id}`, name }, price: { amount: 5_000_000, currency: 'RUB' }, paid: { amount: 0, currency: 'RUB' } },
})

describe('T4: мастер договора без ?deal= предлагает выбрать сделку из мозаики', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const openWizard = () => renderAt('/wedding/documents/new', <Route path="/wedding/documents/new" element={<ContractWizard />} />)

  it('две забронированные — две кнопки, кандидат не предлагается; выбор подставляет исполнителя', async () => {
    const calls = serve(base({ '/weddings/w1/slots': [
      bookedSlot('s1', 'd1', 'Фото «Кадр»'),
      bookedSlot('s2', 'd2', 'Видео «Свет»', 'paid_deposit'),
      { id: 's3', categoryId: 'venue', label: 'Площадка', tileState: 'candidate', deal: { id: 'd3', state: 'candidate', vendor: { id: 'v3', name: 'Усадьба «Липки»' } } },
    ] }))
    const r = openWizard()
    await waitFor(() => expect(text(r)).toContain('Фото «Кадр»'), { timeout: 4000 })
    expect(text(r)).toContain('Видео «Свет»')
    expect(text(r), 'кандидат предложен для договора — сервер ответит 409 not_booked').not.toContain('Усадьба «Липки»')
    expect(text(r)).not.toContain('откройте мастер кнопкой «Договор»')
    const next = screen.getByRole<HTMLButtonElement>('button', { name: 'Далее' })
    expect(next.disabled).toBe(true)
    fireEvent.click(next)
    expect(screen.queryByPlaceholderText('ФИО или название исполнителя')).toBeNull()
    fireEvent.click(screen.getByText('Фото «Кадр»'))
    await waitFor(() => expect(screen.queryByText('Видео «Свет»')).toBeNull())
    const selectedNext = screen.getByRole<HTMLButtonElement>('button', { name: 'Далее' })
    await waitFor(() => expect(selectedNext.disabled).toBe(false))
    fireEvent.click(selectedNext)
    await waitFor(() => expect((screen.getByPlaceholderText('ФИО или название исполнителя') as HTMLInputElement).value).toBe('Фото «Кадр»'))
    expect(calls.filter(c => c.method !== 'GET')).toHaveLength(0)
  })

  it('объявляет активный шаблон договора и меняет только черновой выбор', async () => {
    const calls = serve(base({ '/weddings/w1/slots': [bookedSlot('s1', 'd1', 'Фото «Кадр»')] }))
    openWizard()
    const first = await screen.findByRole('button', { name: /Договор с фотографом/ })
    const next = screen.getByRole('button', { name: /Аренда площадки/ })
    expect(first.getAttribute('aria-pressed')).toBe('true')
    expect(next.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(next)
    expect(first.getAttribute('aria-pressed')).toBe('false')
    expect(next.getAttribute('aria-pressed')).toBe('true')
    expect(calls.filter(c => c.method !== 'GET')).toHaveLength(0)
  })

  it('сохраняет постоянные подписи полей черновика договора после ввода', async () => {
    const calls = serve(base({ '/weddings/w1/slots': [bookedSlot('s1', 'd1', 'Фото «Кадр»')] }))
    openWizard()
    fireEvent.click(await screen.findByText('Фото «Кадр»'))
    fireEvent.click(screen.getByText('Далее'))
    const customer = await screen.findByRole('textbox', { name: 'Заказчик *' })
    const performer = screen.getByRole('textbox', { name: 'Исполнитель *' })
    const passport = screen.getByRole('textbox', { name: 'Паспортные данные заказчика' })
    fireEvent.change(customer, { target: { value: 'Тестовый заказчик' } })
    fireEvent.change(performer, { target: { value: 'Тестовый исполнитель' } })
    fireEvent.change(passport, { target: { value: 'Тестовый черновик' } })
    for (const [field, label, value] of [[customer, 'Заказчик *', 'Тестовый заказчик'], [performer, 'Исполнитель *', 'Тестовый исполнитель'], [passport, 'Паспортные данные заказчика', 'Тестовый черновик']] as const) {
      expect(screen.getByRole('textbox', { name: label })).toBe(field)
      expect((field as HTMLInputElement).value).toBe(value)
      expect(field.classList.contains('outline-none')).toBe(false)
    }
    expect(calls.filter(c => c.method !== 'GET')).toHaveLength(0)
  })

  it('забронированных нет — честный текст, а не «недоступно»', async () => {
    const calls = serve(base({ '/weddings/w1/slots': [] }))
    const r = openWizard()
    await waitFor(() => expect(text(r)).toContain('Забронированных сделок пока нет'), { timeout: 4000 })
    expect(text(r)).not.toContain('откройте мастер кнопкой «Договор»')
    const next = screen.getByRole<HTMLButtonElement>('button', { name: 'Далее' })
    expect(next.disabled).toBe(true)
    fireEvent.click(next)
    expect(screen.queryByPlaceholderText('ФИО или название исполнителя')).toBeNull()
    expect(calls.filter(c => c.method !== 'GET')).toHaveLength(0)
  })
})

/* ── T5: чаты — Message.system, закрытый чат своего подрядчика ──────────── */

describe('T5: системная запись — по Message.system; закрытый чат своего подрядчика — без поля ввода и с пометкой в списке', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const msg = (n: number, senderId: string | null, text: string, over: Record<string, unknown> = {}) =>
    ({ id: `m${n}`, chatId: 'ch1', senderId, text, sentAt: `2026-09-01T10:00:0${n}.000Z`, ...over })
  const chat = (over: Record<string, unknown> = {}) => ({ id: 'ch1', kind: 'external', title: 'Фото «Кадр»', unread: 0, lastMessage: '', ...over })
  const openChat = () => renderAt('/us/chats/ch1', <Route path="/us/chats/:id" element={<Chat />} />)
  const MESSAGES = '/chats/ch1/messages'

  it('system: true у любого текста — системная запись, а не «Участник вышел»', async () => {
    serve(base({ '/chats': [chat({ kind: 'team', title: 'Команда свадьбы' })], [MESSAGES]: { items: [msg(2, null, 'Тайминг сдвинут на 15 минут', { system: true }), msg(1, 'u1', 'реплика 1')], nextCursor: null } }))
    const r = openChat()
    await waitFor(() => expect(text(r)).toContain('Тайминг сдвинут на 15 минут'), { timeout: 4000 })
    expect(screen.queryByText('Участник вышел'), 'системная запись нарисована репликой ушедшего участника').toBeNull()
    expect(text(r)).toContain('⚠ Тайминг сдвинут')
  })

  it('без system и без автора — реплика ушедшего участника (контроль)', async () => {
    serve(base({ '/chats': [chat({ kind: 'team', title: 'Команда свадьбы' })], [MESSAGES]: { items: [msg(2, null, 'Заеду за тортом в 12'), msg(1, 'u1', 'реплика 1')], nextCursor: null } }))
    const r = openChat()
    await waitFor(() => expect(text(r)).toContain('Заеду за тортом в 12'), { timeout: 4000 })
    expect(screen.getByText('Участник вышел')).toBeTruthy()
    expect(text(r)).not.toContain('⚠')
  })

  it('closed: true — подпись «подрядчик убран», поля ввода нет', async () => {
    serve(base({ '/chats': [chat({ closed: true })], [MESSAGES]: { items: [msg(1, 'u1', 'Договорились')], nextCursor: null } }))
    const r = openChat()
    await waitFor(() => expect(text(r)).toContain('Договорились'), { timeout: 4000 })
    expect(text(r), 'закрытый чат не назван закрытым').toContain('Подрядчик убран')
    expect(screen.queryByPlaceholderText('Сообщение…'), 'поле ввода открыто в закрытом чате — первое слово получит 409').toBeNull()
  })

  it('в списке чатов закрытый помечен «закрыт», открытый — нет', async () => {
    serve(base({ '/chats': [chat({ closed: true }), chat({ id: 'ch2', kind: 'team', title: 'Команда свадьбы' })] }))
    const r = renderAt('/us/chats', <Route path="/us/chats" element={<Chats />} />)
    await waitFor(() => expect(text(r)).toContain('Команда свадьбы'), { timeout: 4000 })
    expect(screen.getAllByText('закрыт')).toHaveLength(1)
    expect(screen.getByText('закрыт').closest('button')!.textContent).toContain('Фото «Кадр»')
  })

  it('список не знает о закрытии, а сервер ответил 409 chat_closed — текст сервера (контроль)', async () => {
    serve(base({ '/chats': [chat()], [MESSAGES]: (c: Call) => (c.method === 'POST' ? withStatus(409, 'chat_closed', 'Сделка отменена — писать некому') : { items: [msg(1, 'u1', 'Договорились')], nextCursor: null }) }))
    const r = openChat()
    await waitFor(() => expect(text(r)).toContain('Договорились'), { timeout: 4000 })
    fireEvent.change(screen.getByPlaceholderText('Сообщение…'), { target: { value: 'Привет' } })
    fireEvent.click(screen.getByLabelText('Отправить'))
    await waitFor(() => expect(text(r)).toContain('Сделка отменена — писать некому'), { timeout: 4000 })
  })
})

/* ── T7: кабинет — blocked, shortfall, packageName ──────────────────────── */

describe('T7: кабинет подрядчика — blocked без кнопки публикации, shortfall строкой, packageName на карточке сделки', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const PROFILE = { id: 'v1', name: 'Фотостудия Свет', city: 'Уфа', categoryId: 'photo', about: 'Снимаем свадьбы', phone: '+79990000001', published: false, verified: false, packages: [], gallery: [], rating: null, reviewsCount: 0 }
  const cabinet = (profile: Record<string, unknown> = PROFILE, over: Routes = {}): Routes => ({
    '/vendor/profile': profile, '/vendor/updates': [], '/vendor/leads': [], '/vendor/calendar': [], '/vendor/reviews': [],
    '/catalog/categories': [{ id: 'photo', title: 'Фотограф' }],
    '/weddings': [], '/me/favorites': [], '/users/me': ME,
    ...over,
  })

  it('дашборд: программы и отзывы имеют одинаковый декоративный индикатор перехода', async () => {
    signedIn()
    serve(cabinet())
    renderAt('/vendor-app', <Route path="/vendor-app" element={<VendorDashboard />} />)
    const programs = await screen.findByRole('button', { name: 'Программы свадеб' })
    const reviews = (await screen.findByText('Отзывы')).closest('button')!
    expect(programs.classList.contains('card')).toBe(true)
    expect(reviews.classList.contains('card')).toBe(true)
    expect(programs.querySelector('.lucide-chevron-right')?.getAttribute('aria-hidden')).toBe('true')
    expect(reviews.querySelector('.lucide-chevron-right')?.getAttribute('aria-hidden')).toBe('true')
    expect(programs.querySelector('.lucide-calendar-days')?.closest('[aria-hidden="true"]')).toBeTruthy()
  })

  it('дашборд: blocked — плашка «заблокирована модератором», а не «не опубликована»', async () => {
    signedIn()
    serve(cabinet({ ...PROFILE, blocked: true }))
    const r = renderAt('/vendor-app', <Route path="/vendor-app" element={<VendorDashboard />} />)
    await waitFor(() => expect(text(r)).toContain('Заполненность анкеты'), { timeout: 4000 })
    expect(text(r), 'блокировка не названа').toContain('Анкета заблокирована модератором')
    expect(text(r)).not.toContain('Анкета не опубликована')
  })

  it('новая анкета открывает поля имени и города без преждевременной ошибки и записи', async () => {
    signedIn()
    const savedProfile = { ...PROFILE, name: 'Фотограф для беты' }
    const calls = serve(cabinet(PROFILE, {
      '/vendor/profile': (call: Call) => call.method === 'GET'
        ? withStatus(404, 'not_found', 'Анкета пока не создана')
        : savedProfile,
    }))
    const writes = () => calls.filter(call => call.method === 'PUT' && call.path === '/vendor/profile')
    renderAt('/vendor-app/profile', <Route path="/vendor-app/profile" element={<VendorProfileWizard />} />)

    const category = await screen.findByRole('button', { name: 'Фотограф' })
    const next = screen.getByRole<HTMLButtonElement>('button', { name: 'Далее' })
    await waitFor(() => expect(next.disabled).toBe(false))
    fireEvent.click(next)
    expect(screen.getByRole('alert').textContent).toBe('Выберите категорию')
    expect(screen.queryByPlaceholderText('Как вас искать парам')).toBeNull()
    expect(writes()).toHaveLength(0)

    fireEvent.click(category)
    fireEvent.click(next)
    const name = await screen.findByPlaceholderText('Как вас искать парам')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(writes()).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Далее' }))
    expect(screen.getByRole('alert').textContent).toContain('Имя, категория и город обязательны')
    expect(writes()).toHaveLength(0)

    fireEvent.change(name, { target: { value: savedProfile.name } })
    fireEvent.click(screen.getByRole('button', { name: /Город работы/ }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Выбор города' }), { target: { value: 'Уфа' } })
    fireEvent.click(screen.getByRole('button', { name: /^Уфа/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }))
    expect(await screen.findByText('Шаг 3 из 5 · Услуги и цены')).toBeTruthy()
    expect(writes()).toHaveLength(1)
    expect(writes()[0]?.body).toMatchObject({
      name: savedProfile.name, categoryId: 'photo', city: { name: 'Уфа' },
    })
  })

  it('после потери ответа мастер повторяет исходную запись и сохраняет дальнейшие правки с полученным ID пакета', async () => {
    signedIn()
    const first = { ...PROFILE, profileRevision: '1'.repeat(64) }
    const confirmed = { ...PROFILE, profileRevision: '2'.repeat(64) }
    const pack = { id: 'saved-package', name: 'Полный день', price: { amount: 1500000, currency: 'RUB' }, includes: [] }
    const saved = { ...PROFILE, profileRevision: '3'.repeat(64), packages: [pack] }
    let attempt = 0
    const calls = serve(cabinet(first, {
      '/vendor/profile': (call: Call) => {
        if (call.method === 'GET') return first
        attempt += 1
        if (attempt <= 2) return confirmed
        if (attempt === 3) return DOWN
        return saved
      },
    }))
    const writes = () => calls.filter(call => call.method === 'PUT' && call.path === '/vendor/profile')
    const next = () => fireEvent.click(screen.getByRole('button', { name: 'Далее' }))
    renderAt('/vendor-app/profile', <Route path="/vendor-app/profile" element={<VendorProfileWizard />} />)
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Далее' }).disabled).toBe(false))
    next()
    await screen.findByPlaceholderText('Как вас искать парам')
    next()
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить пакет' }))
    fireEvent.change(screen.getByPlaceholderText('Название пакета'), { target: { value: pack.name } })
    fireEvent.change(screen.getByPlaceholderText('Цена, ₽'), { target: { value: '15000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }))
    expect(screen.getByRole('status').textContent).toContain('Изменения пакетов пока в форме')
    expect(writes()).toHaveLength(2)
    next()
    expect((await screen.findByRole('alert')).textContent).toContain('Сервер недоступен')
    fireEvent.click(screen.getByRole('button', { name: /Изменить пакет/ }))
    fireEvent.change(screen.getByPlaceholderText('Название пакета'), { target: { value: 'Полный день и вечер' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    next()
    expect((await screen.findByRole('alert')).textContent).toContain('Предыдущее сохранение подтверждено')
    expect(writes()[3]?.body).toEqual(writes()[2]?.body)
    expect(writes()[2]?.body).toMatchObject({ expectedRevision: confirmed.profileRevision, packages: [{ name: pack.name }] })
    next()
    expect(await screen.findByText('Шаг 4 из 5 · Портфолио')).toBeTruthy()
    expect(screen.queryByText(/Изменения пакетов пока в форме/)).toBeNull()
    expect(writes()[4]?.body).toMatchObject({ expectedRevision: saved.profileRevision, packages: [{ id: pack.id, name: 'Полный день и вечер' }] })
  })

  it('при конфликте мастер отдельно загружает сохранённую анкету без повторной записи', async () => {
    signedIn()
    const first = { ...PROFILE, profileRevision: '1'.repeat(64) }
    const newer = { ...PROFILE, profileRevision: '2'.repeat(64), name: 'Сохранено в другой вкладке' }
    let reads = 0
    let saves = 0
    const calls = serve(cabinet(first, {
      '/vendor/profile': (call: Call) => call.method === 'GET'
        ? (++reads === 1 ? first : reads === 2 ? DOWN : newer)
        : (++saves === 1 ? withStatus(409, 'vendor_profile_revision_conflict', 'Анкета изменилась') : newer),
    }))
    renderAt('/vendor-app/profile', <Route path="/vendor-app/profile" element={<VendorProfileWizard />} />)
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Далее' }).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }))
    expect((await screen.findByRole('alert')).textContent).toContain('несохранённые правки будут сброшены')
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить сохранённую анкету' }))
    expect(await screen.findByText('Сервер недоступен. Попробуйте позже')).toBeTruthy()
    expect(screen.getByText(/несохранённые правки будут сброшены/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить сохранённую анкету' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(reads).toBe(3)
    expect(calls.filter(call => call.method === 'PUT' && call.path === '/vendor/profile')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }))
    expect(await screen.findByDisplayValue(newer.name)).toBeTruthy()
    expect(calls.filter(call => call.method === 'PUT' && call.path === '/vendor/profile')[1]?.body)
      .toMatchObject({ expectedRevision: newer.profileRevision, name: newer.name })
  })

  it('после отказа на повторе мастер отправляет исправленный черновик', async () => {
    signedIn()
    const first = { ...PROFILE, profileRevision: '1'.repeat(64) }
    let saves = 0
    const calls = serve(cabinet(first, {
      '/catalog/categories': [{ id: 'photo', title: 'Фотограф' }, { id: 'venue', title: 'Площадка' }],
      '/vendor/profile': (call: Call) => {
        if (call.method === 'GET') return first
        saves += 1
        if (saves === 1) return DOWN
        if (saves === 2) return withStatus(422, 'city_ambiguous', 'Укажите регион')
        return { ...first, categoryId: 'venue', profileRevision: '2'.repeat(64) }
      },
    }))
    const next = () => fireEvent.click(screen.getByRole('button', { name: 'Далее' }))
    renderAt('/vendor-app/profile', <Route path="/vendor-app/profile" element={<VendorProfileWizard />} />)
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Далее' }).disabled).toBe(false))
    next()
    expect(await screen.findByText('Сервер недоступен. Попробуйте позже')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Площадка' }))
    next()
    expect(await screen.findByText('Укажите регион')).toBeTruthy()
    next()
    expect(await screen.findByPlaceholderText('Как вас искать парам')).toBeTruthy()
    const writes = calls.filter(call => call.method === 'PUT' && call.path === '/vendor/profile')
    expect(writes[1]?.body).toEqual(writes[0]?.body)
    expect(writes[2]?.body).toMatchObject({ categoryId: 'venue', expectedRevision: first.profileRevision })
  })

  it('мастер, шаг 5: blocked — кнопки «Опубликовать» нет, «Сохранить изменения» не шлёт publish', async () => {
    signedIn()
    const calls = serve(cabinet({ ...PROFILE, blocked: true, moderationReason: 'Старая причина' }, { '/vendor/profile/publish': withStatus(409, 'vendor_blocked', 'Анкета заблокирована') }))
    const r = renderAt('/vendor-app/profile', <Route path="/vendor-app/profile" element={<VendorProfileWizard />} />)
    await waitFor(() => expect(text(r)).toContain('Шаг 1 из 5'), { timeout: 4000 })
    for (let k = 1; k < 5; k++) {
      fireEvent.click(screen.getByText('Далее'))
      await waitFor(() => expect(text(r)).toContain(`Шаг ${k + 1} из 5`), { timeout: 4000 })
    }
    expect(screen.queryByText('Опубликовать анкету ✨'), 'кнопка публикации у заблокированной анкеты — заведомый 409').toBeNull()
    expect(text(r)).toContain('Анкета заблокирована модератором')
    expect(text(r)).not.toContain('Старая причина')
    fireEvent.click(screen.getByText('Сохранить изменения'))
    await waitFor(() => expect(text(r)).toContain('Изменения сохранены'), { timeout: 4000 })
    expect(posts(calls, '/vendor/profile/publish').length).toBe(0)
    expect(text(r)).toContain('остаётся заблокированной')
  })

  it('мастер показывает причину снятия и даёт вернуться к редактированию', async () => {
    signedIn()
    const reason = 'Замените фотографию без разрешения'
    const calls = serve(cabinet({ ...PROFILE, moderated: true, moderationReason: reason }))
    renderAt('/vendor-app/profile', <Route path="/vendor-app/profile" element={<VendorProfileWizard />} />)
    expect(await screen.findByText(reason)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Анкета снята с публикации' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Далее' })).toBeTruthy()
    expect(posts(calls, '/vendor/profile/publish')).toHaveLength(0)
  })

  it('сделки: shortfall в ответе — строка «недоплата по завершённым»; без поля строки нет', async () => {
    signedIn()
    serve(cabinet(PROFILE, { '/vendor/deals': { expected: { amount: 5_000_000, currency: 'RUB' }, shortfall: { amount: 1_500_000, currency: 'RUB' }, items: [] } }))
    const r = renderAt('/vendor-app/deals', <Route path="/vendor-app/deals" element={<VendorDeals />} />)
    await waitFor(() => expect(text(r)).toContain('ожидается по сделкам'), { timeout: 4000 })
    expect(text(r), 'недоплата не показана').toContain('недоплата по завершённым')
    expect(text(r)).toMatch(/15\D000 ₽/)
    cleanup(); vi.unstubAllGlobals()
    serve(cabinet(PROFILE, { '/vendor/deals': { expected: { amount: 5_000_000, currency: 'RUB' }, items: [] } }))
    const r2 = renderAt('/vendor-app/deals', <Route path="/vendor-app/deals" element={<VendorDeals />} />)
    await waitFor(() => expect(text(r2)).toContain('ожидается по сделкам'), { timeout: 4000 })
    expect(text(r2), 'без поля shortfall строка выдумана').not.toContain('недоплата по завершённым')
  })

  it('сделки кабинета: packageName у строки — «Пакет: …»; без него строки нет', async () => {
    signedIn()
    const deal = (id: string, packageName: string | null) => ({ id, coupleName: 'Аня ♥ Боря', weddingDate: '2027-06-14', price: { amount: 5_000_000, currency: 'RUB' }, packageName, state: 'booked', holdUntil: null })
    serve(cabinet(PROFILE, { '/vendor/deals': { expected: { amount: 5_000_000, currency: 'RUB' }, items: [deal('d1', 'Полный день'), deal('d2', null)] } }))
    const r = renderAt('/vendor-app/deals', <Route path="/vendor-app/deals" element={<VendorDeals />} />)
    await waitFor(() => expect(text(r)).toContain('ожидается по сделкам'), { timeout: 4000 })
    expect(text(r), 'пакет проданной брони не показан подрядчику').toContain('Пакет: Полный день')
    expect((text(r).match(/Пакет:/g) ?? []).length, 'у сделки без пакета строка выдумана').toBe(1)
  })

  it('карточка сделки пары: packageName показан; без него строки «Пакет:» нет', async () => {
    couple()
    const slot = bookedSlot('s1', 'd1', 'Фото «Кадр»')
    serve(base({ '/weddings/w1/slots': [{ ...slot, deal: { ...slot.deal, packageName: 'Полный день' } }] }))
    const r = renderAt('/deal/d1', <Route path="/deal/:id" element={<Deal />} />)
    await waitFor(() => expect(text(r)).toContain('Фото «Кадр»'), { timeout: 4000 })
    expect(text(r), 'пакет из брони не показан').toContain('Пакет: Полный день')
    cleanup(); vi.unstubAllGlobals()
    serve(base({ '/weddings/w1/slots': [{ ...slot, deal: { ...slot.deal, packageName: null } }] }))
    const r2 = renderAt('/deal/d1', <Route path="/deal/:id" element={<Deal />} />)
    await waitFor(() => expect(text(r2)).toContain('Фото «Кадр»'), { timeout: 4000 })
    expect(text(r2)).not.toContain('Пакет:')
  })
})

/* ── T8: настройки — push-подписки с сервера; 429 на «Получить код» ─────── */

describe('T8: настройки — список push-подписок из GET с «это устройство» и «снять на всех»; 429 на «Получить код» — таймер Retry-After', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const PUSH = '/users/me/push-subscriptions'
  const SUBS = [
    { id: 's1', endpointHost: 'fcm.googleapis.com', createdAt: '2026-09-01T10:00:00.000Z', mine: true },
    { id: 's2', endpointHost: 'web.push.apple.com', createdAt: '2026-08-20T08:00:00.000Z', mine: false },
  ]

  it('отменяет предварительный шаг снятия push без запроса и сохраняет список', async () => {
    couple()
    const calls = serve(base({ '/users/me/sessions': [], [PUSH]: SUBS }))
    const r = renderAt('/settings', <Route path="/settings" element={<Settings />} />)
    await waitFor(() => expect(text(r)).toContain('fcm.googleapis.com'), { timeout: 4000 })
    fireEvent.click(screen.getByRole('button', { name: 'Снять push на всех устройствах' }))
    const cancel = await screen.findByRole('button', { name: 'Отмена · Снять push на всех устройствах' })
    expect(document.activeElement).toBe(cancel)
    fireEvent.click(cancel)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Снять push на всех устройствах' }))
    expect(screen.queryByRole('button', { name: 'Снять на всех устройствах?' })).toBeNull()
    expect(deletes(calls, PUSH)).toHaveLength(0)
    expect(text(r)).toContain('fcm.googleapis.com')
  })

  it('список: хост и «это устройство»; «Снять на всех» → после подтверждения DELETE без endpoint, список перечитан', async () => {
    couple()
    let subs: unknown[] = SUBS
    const calls = serve(base({
      '/users/me/sessions': [],
      [PUSH]: (c: Call) => { if (c.method === 'DELETE') { subs = []; return { __status: 204, body: null, headers: {} } } return subs },
    }))
    const r = renderAt('/settings', <Route path="/settings" element={<Settings />} />)
    await waitFor(() => expect(text(r)).toContain('fcm.googleapis.com'), { timeout: 4000 })
    expect(text(r)).toContain('web.push.apple.com')
    expect(text(r), 'своя подписка не отмечена').toContain('это устройство')
    fireEvent.click(screen.getByText('Снять push на всех устройствах'))
    await settle()
    expect(deletes(calls, PUSH).length, 'снято без подтверждения').toBe(0)
    fireEvent.click(screen.getByText('Снять на всех устройствах?'))
    await waitFor(() => expect(deletes(calls, PUSH).length).toBe(1))
    expect(deletes(calls, PUSH)[0]!.url, 'DELETE с endpoint снял бы одну подписку, а не все').not.toContain('endpoint=')
    await waitFor(() => expect(text(r)).toContain('Push не включён ни на одном устройстве'), { timeout: 4000 })
  })

  it('429 на «Получить код»: текст сервера, кнопка закрыта и показывает срок из Retry-After', async () => {
    localStorage.clear(); sessionStorage.clear()
    serve({
      '/legal/policy': { policyVersion: LEGAL_TEXT_VERSION },
      '/auth/otp': withStatus(429, 'too_many_requests', 'Слишком часто — подождите', { 'retry-after': '120' }),
    })
    const r = renderAt('/auth', <Route path="/auth" element={<Auth />} />)
    const consentBox = () => screen.getByRole('checkbox', { name: /обработку персональных данных/ })
    await waitFor(() => expect(consentBox().hasAttribute('disabled')).toBe(false), { timeout: 4000 })
    fireEvent.change(screen.getByPlaceholderText('917 123-45-67'), { target: { value: '9171234567' } })
    fireEvent.click(consentBox())
    fireEvent.click(screen.getByRole('checkbox', { name: 'Мне есть 18 лет' }))
    fireEvent.click(button('Получить код'))
    await waitFor(() => expect(text(r)).toContain('Слишком часто — подождите'), { timeout: 4000 })
    expect(text(r), 'срок из Retry-After не показан на «Получить код»').toMatch(/Получить код · [12]:\d\d/)
    expect(screen.getByText(/Получить код · [12]:\d\d/).closest('button')!.hasAttribute('disabled'), 'кнопка открыта — повтор уйдёт в тот же 429').toBe(true)
  })
})

/* ── T9: квиз — 409 wedding_exists открывает свою свадьбу ───────────────── */

/** Короткий маршрут квиза через дату, город, имена и сводку. */
function walkQuiz() {
  fireEvent.click(screen.getByText('Ещё не решили'))
  fireEvent.click(screen.getByRole('button', { name: 'Далее' }))
  fireEvent.click(screen.getByText('Уфа'))
  fireEvent.click(screen.getByRole('button', { name: 'Продолжить к именам' }))
  fireEvent.change(screen.getByPlaceholderText('Ваше имя'), { target: { value: 'Аня' } })
  fireEvent.change(screen.getByPlaceholderText('Имя партнёра'), { target: { value: 'Тимур' } })
  fireEvent.click(screen.getByRole('button', { name: 'Проверьте ответы' }))
  fireEvent.click(screen.getByRole('button', { name: 'Создать мою свадьбу ✨' }))
}

describe('T9: квиз — 409 wedding_exists: переход по details.weddingId или проверка списка', () => {
  beforeEach(signedIn)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const quizRoutes = <><Route path="/quiz" element={<Quiz />} /><Route path="/home" element={<p>ГЛАВНАЯ</p>} /></>

  it('«Создать мою свадьбу» → 409 → weddingId из details записан, список свадеб перечитан, экран — главная', async () => {
    /* Телефон свадьбы не помнит, и GET /weddings до отказа её не показывает:
       так выглядит свадьба, заведённая партнёром с другого устройства. */
    let exists = false
    const calls = serve({
      '/weddings': (c: Call) => {
        if (c.method === 'POST') { exists = true; return withStatus(409, 'wedding_exists', 'Живая свадьба уже есть', {}, { weddingId: 'w-old' }) }
        return exists ? [{ ...WEDDING, id: 'w-old', role: 'couple' }] : []
      },
      '/weddings/w-old': { ...WEDDING, id: 'w-old' },
      '/weddings/w-old/slots': [],
      '/me/favorites': [],
      '/users/me': ME,
    })
    const r = renderAt('/quiz', quizRoutes)
    await waitFor(() => expect(text(r)).toContain('Когда ваша свадьба?'), { timeout: 4000 })
    walkQuiz()
    await waitFor(() => expect(posts(calls, '/weddings').length).toBe(1), { timeout: 4000 })
    await waitFor(() => expect(text(r)).toContain('ГЛАВНАЯ'), { timeout: 4000 })
    expect(localStorage.getItem('tt_wedding_id'), 'свадьба из details.weddingId не записана').toBe(JSON.stringify('w-old'))
    expect(gets(calls, '/weddings').length, 'список свадеб после 409 не перечитан').toBeGreaterThanOrEqual(2)
  })

  it('409 без details — квиз проверяет список перед новым созданием', async () => {
    const calls = serve({
      '/weddings': (c: Call) => (c.method === 'POST' ? withStatus(409, 'wedding_exists', 'Живая свадьба уже есть') : []),
      '/me/favorites': [], '/users/me': ME,
    })
    const r = renderAt('/quiz', quizRoutes)
    await waitFor(() => expect(text(r)).toContain('Когда ваша свадьба?'), { timeout: 4000 })
    walkQuiz()
    const check = await screen.findByRole('button', { name: 'Проверить, создана ли свадьба' })
    const writesBefore = calls.filter(c => c.method === 'POST' && c.path === '/weddings').length
    expect(writesBefore).toBe(1)
    fireEvent.click(check)
    await screen.findByText('Свадьба ещё не найдена. Теперь можно повторить создание.')
    expect(calls.filter(c => c.method === 'POST' && c.path === '/weddings')).toHaveLength(1)
    expect(gets(calls, '/weddings').length).toBeGreaterThanOrEqual(2)
    expect(text(r)).not.toContain('ГЛАВНАЯ')
    /* Стор пишет снятое значение строкой «null», а не удаляет ключ (инвариант 3). */
    expect(JSON.parse(localStorage.getItem('tt_wedding_id') ?? 'null')).toBeNull()
  })
})
