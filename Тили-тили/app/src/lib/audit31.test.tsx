// @vitest-environment jsdom
/*
 * Ревью второго раунда фиксов (REVIEW-FIX-R3): R3-01…R3-04. Каждый тест
 * здесь был красным на коде до фикса — цитаты красного в отчёте `FIX-FE-E.md`.
 *
 * Классы дыр:
 *  — после своего действия экран перечитывает данные, а кнопки при старых
 *    данных снова живые: «+15 мин» и «Подтвердить» плана Б рассылали
 *    команде второе критическое уведомление (R3-01), редакторы «весь список
 *    одним PUT» откатывали предыдущее нажатие или стирали список (R3-02);
 *  — «без входа» и «вошёл, свадьба ещё не пришла» выглядели одинаково (R3-03);
 *  — включение push при устанавливающемся воркере отвечало «не
 *    зарегистрирован» (R3-04).
 *
 * Проверяется то, что ушло на сервер и что видно на экране, а не то, что
 * нарисовал обработчик (приём из `audit25`/`audit30`).
 */
import { act, render, cleanup, waitFor, fireEvent, screen, within } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { StoreProvider, useStore } from './store'
import { enableDevicePush } from '@/lib/push'
import { SlotDetail, Timeline } from '@/pages/Wedding'
import { Deal } from '@/pages/Tools'
import { DayX, PlanB } from '@/pages/Smart'
import { GiftPick, WishlistManage } from '@/pages/Wishlist'
import { saveGuestToken } from './api/guest'
import Catering from '@/pages/Catering'
import { shiftPreviewFixture } from '@/test/timelineShiftFixture'
import { planBPreviewFixture } from '@/test/planBPreviewFixture'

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

/**
 * Ответ, который придёт, когда тест его отпустит.
 *
 * Окно «свежий ответ в пути» держится ровно столько, сколько нужно: в нём
 * проверяем, что кнопки закрыты, а после `release` — что они открылись и
 * экран показывает пришедшее.
 */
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
    const version: Record<string, string> = /\/timeline(?:\/autogen)?$/.test(path) ? { etag: '"1"' } : {}
    if (isLater(reply)) return reply.__later.then(later => isStatus(later)
      ? json(later.body, later.__status, later.headers) : json(later, 200, version))
    if (isStatus(reply)) return Promise.resolve(json(reply.body, reply.__status, reply.headers))
    return Promise.resolve(json(reply, 200, version))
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

/** Всё, что читают стор и экраны пары. */
const base = (over: Routes = {}): Routes => ({
  '/weddings': [{ ...WEDDING, role: 'couple' }],
  '/weddings/w1': WEDDING,
  '/weddings/w1/slots': [],
  '/weddings/w1/members': [{ user: ME, role: 'couple' }],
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
const puts = (calls: Call[], path: string) => calls.filter(c => c.method === 'PUT' && c.path === path)

/* ── R3-01: день X — кнопки закрыты, пока свежий ответ в пути ───────────── */

describe('R3-01: день X — «+15 мин» и план Б закрыты, пока свежие данные не пришли', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const CEREMONY = { id: 'e1', name: 'Церемония', startsAt: '2027-06-14T11:00:00.000Z' }
  const SHIFT = '/weddings/w1/timeline/shift'
  const ACTIVATE = '/weddings/w1/planb/activate'
  const PLANB_PREVIEW = '/weddings/w1/planb/preview'

  it('«+15 мин»: после POST кнопка закрыта до свежего GET /timeline, второй клик не даёт второго POST', async () => {
    let timelines = 0
    const fresh = gate()
    const calls = serve(base({
      '/weddings/w1/timeline': () => (++timelines === 1 ? [CEREMONY] : fresh.reply),
      '/weddings/w1/planb': { checklist: [], activatedAt: null },
      '/weddings/w1/events': [],
      [`${SHIFT}/preview`]: { __status: 200, body: shiftPreviewFixture(), headers: { etag: '"1"' } },
      [SHIFT]: { minutes: 15, shiftedBlocks: 1, guestsAffected: 15 },
    }))
    const r = renderAt('/dayx', <Route path="/dayx" element={<DayX />} />)
    await waitFor(() => expect(text(r)).toContain('Церемония'), { timeout: 4000 })
    await waitFor(() => expect(disabled('Сдвиг тайминга')).toBe(false))

    fireEvent.click(button('Сдвиг тайминга'))
    fireEvent.click(button('Предпросмотр сдвига'))
    await waitFor(() => expect(disabled('Подтвердить сдвиг')).toBe(false))
    expect(posts(calls, SHIFT)).toHaveLength(0)
    fireEvent.click(button('Подтвердить сдвиг'))
    await waitFor(() => expect(posts(calls, SHIFT).length).toBe(1))
    /* POST прошёл, `GET /timeline` ушёл и висит: на экране прежние часы. */
    await waitFor(() => expect(timelines).toBe(2))
    await waitFor(() => expect(screen.queryByText('Двигаем…')).toBeNull())
    expect(disabled('Подтвердить сдвиг'), 'повтор подтверждения доступен при старом тайминге').toBe(true)

    fireEvent.click(button('Подтвердить сдвиг'))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(posts(calls, SHIFT).length, 'второй POST /timeline/shift с новым ключом идемпотентности').toBe(1)

    /* Свежий тайминг пришёл — кнопка снова открыта, на экране то, что прислал сервер. */
    fresh.release([CEREMONY, { id: 'e2', name: 'Банкет', startsAt: '2027-06-14T13:00:00.000Z' }])
    await waitFor(() => expect(text(r)).toContain('Банкет'))
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    await waitFor(() => expect(disabled('Сдвиг тайминга')).toBe(false))
  })

  it('план Б: после «Подтвердить» кнопка закрыта и не в состоянии подтверждения, второй клик не даёт второго POST', async () => {
    let planbs = 0
    const fresh = gate()
    const calls = serve(base({
      '/weddings/w1/timeline': [CEREMONY],
      '/weddings/w1/events': { __status: 200, body: [], headers: { etag: '"1"' } },
      '/weddings/w1/planb': () => (++planbs === 1 ? { checklist: [], activatedAt: null, canActivate: true } : fresh.reply),
      [PLANB_PREVIEW]: planBPreviewFixture(),
      [ACTIVATE]: {},
    }))
    const r = renderAt('/dayx', <Route path="/dayx" element={<DayX />} />)
    await waitFor(() => expect(text(r)).toContain('Церемония'), { timeout: 4000 })
    await waitFor(() => expect(disabled('Предпросмотр Плана Б')).toBe(false))

    fireEvent.click(button('Предпросмотр Плана Б'))
    await waitFor(() => expect(disabled('Подтвердить')).toBe(false))
    expect(posts(calls, ACTIVATE)).toHaveLength(0)
    fireEvent.click(button('Подтвердить'))
    await waitFor(() => expect(posts(calls, ACTIVATE).length).toBe(1))
    await waitFor(() => expect(planbs).toBe(2))
    await waitFor(() => expect(screen.queryByText('Включаем…')).toBeNull())

    /* Ответ о плане Б ещё в пути: подтверждать нечего, а нажать нельзя. */
    expect(screen.queryByText('Подтвердить'), 'после активации кнопка осталась в состоянии «Подтвердить» — одно касание = вторая рассылка').toBeNull()
    const planB = screen.queryByRole('button', { name: 'Предпросмотр Плана Б' })
    expect(planB === null || planB.hasAttribute('disabled'), 'кнопка плана Б открыта при старом ответе «не включён»').toBe(true)
    if (planB) fireEvent.click(planB)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(posts(calls, ACTIVATE).length, 'второй POST /planb/activate').toBe(1)

    fresh.release({ checklist: [], activatedAt: '2027-06-14T08:00:00.000Z', scenario: 'rain' })
    await waitFor(() => expect(screen.getByText('Включён')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Предпросмотр Плана Б' })).toBeNull()
  })

  const planBSurfaces = [
    { path: '/dayx', Component: DayX },
    { path: '/wedding/planb', Component: PlanB },
  ]

  it.each(planBSurfaces)('$path скрывает список гостей при повторной проверке прав', async ({ path, Component }) => {
    let reads = 0
    const fresh = gate()
    const calls = serve(base({
      '/weddings/w1/timeline': [CEREMONY], '/weddings/w1/events': [],
      '/weddings/w1/planb': () => (++reads === 1
        ? { checklist: [], activatedAt: null, canActivate: true }
        : fresh.reply),
      [PLANB_PREVIEW]: planBPreviewFixture(),
      [ACTIVATE]: {},
    }))
    renderAt(path, <Route path={path} element={<Component />} />)
    if (Component === PlanB) {
      fireEvent.click(await screen.findByRole('button', { name: /Дождь или непогода/ }))
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Предпросмотр Плана Б' }))
    const preview = await screen.findByRole('region', { name: 'Предпросмотр Плана Б' })
    expect(within(preview).getByText('Денис')).toBeTruthy()

    fireEvent.focus(window)
    await waitFor(() => expect(reads).toBe(2))
    expect(screen.queryByRole('region', { name: 'Предпросмотр Плана Б' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Подтвердить' })).toBeNull()

    fresh.release({ checklist: [], activatedAt: null, canActivate: false })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Предпросмотр Плана Б' })).toBeNull())
    expect(screen.queryByText('Денис')).toBeNull()
    expect(posts(calls, ACTIVATE)).toHaveLength(0)
  })

  it.each(planBSurfaces)('$path закрывает предпросмотр после отказа подтвердить активацию', async ({ path, Component }) => {
    let reads = 0
    const fresh = gate()
    const restored = gate()
    const calls = serve(base({
      '/weddings/w1/timeline': [CEREMONY], '/weddings/w1/events': [],
      '/weddings/w1/planb': () => (++reads === 1
        ? { checklist: [], activatedAt: null, canActivate: true }
        : reads === 2 ? fresh.reply : restored.reply),
      [PLANB_PREVIEW]: planBPreviewFixture(),
      [ACTIVATE]: { __status: 403, body: { error: { code: 'forbidden', message: 'Доступ отозван' } } },
    }))
    renderAt(path, <Route path={path} element={<Component />} />)
    if (Component === PlanB) {
      fireEvent.click(await screen.findByRole('button', { name: /Дождь или непогода/ }))
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Предпросмотр Плана Б' }))
    expect(await screen.findByText('Денис')).toBeTruthy()
    fireEvent.click(button('Подтвердить'))

    await waitFor(() => expect(reads).toBe(2))
    expect(screen.queryByText('Денис')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Подтвердить' })).toBeNull()
    const action = screen.queryByRole('button', { name: 'Предпросмотр Плана Б' })
    expect(action === null || action.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText('Доступ отозван').getAttribute('role')).toBe('alert')

    fresh.release({ checklist: [], activatedAt: null, canActivate: false })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Предпросмотр Плана Б' })).toBeNull())
    expect(screen.getByText('Доступ отозван').getAttribute('role')).toBe('alert')

    fireEvent.focus(window)
    await waitFor(() => expect(reads).toBe(3))
    restored.release({ checklist: [], activatedAt: null, canActivate: true })
    await waitFor(() => expect(disabled('Предпросмотр Плана Б')).toBe(false))
    expect(screen.queryByText('Денис')).toBeNull()
    expect(posts(calls, ACTIVATE)).toHaveLength(1)
    fireEvent.click(button('Предпросмотр Плана Б'))
    await screen.findByText('Денис')
    expect(screen.queryByText('Доступ отозван')).toBeNull()
  })

  it('план Б запрашивает повторное подтверждение при изменении состава и сохраняет ключ при сетевом повторе', async () => {
    let previews = 0, activations = 0
    const calls = serve(base({
      '/weddings/w1/timeline': [CEREMONY], '/weddings/w1/events': [],
      '/weddings/w1/planb': { checklist: [], activatedAt: null, canActivate: true },
      [PLANB_PREVIEW]: () => (++previews === 1 ? planBPreviewFixture()
        : planBPreviewFixture({ previewToken: 'fresh-planb', manualGuests: ['Мария'] })),
      [ACTIVATE]: () => {
        activations++
        if (activations === 1) return { __status: 409, body: { error: { code: 'planb_preview_changed', message: 'Состав изменился' } } }
        if (activations === 2) return DOWN
        return { scenario: 'rain', guestsAffected: 1 }
      },
    }))
    renderAt('/dayx', <Route path="/dayx" element={<DayX />} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Предпросмотр Плана Б' }))
    const snapshot = await screen.findByRole('region', { name: 'Предпросмотр Плана Б' })
    expect(within(snapshot).getByText('Денис')).toBeTruthy()
    fireEvent.click(button('Подтвердить'))
    await screen.findByText('Предпросмотр обновлён. Проверьте список и подтвердите ещё раз.')
    expect(within(screen.getByRole('region', { name: 'Предпросмотр Плана Б' })).getByText('Мария')).toBeTruthy()
    expect(posts(calls, ACTIVATE)).toHaveLength(1)
    fireEvent.click(button('Подтвердить'))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    fireEvent.click(button('Подтвердить'))
    await waitFor(() => expect(posts(calls, ACTIVATE)).toHaveLength(3))
    const [first, second, third] = posts(calls, ACTIVATE)
    expect(second!.body).toEqual({ scenario: 'rain', previewToken: 'fresh-planb' })
    expect(third!.body).toEqual(second!.body)
    expect(second!.headers['idempotency-key']).not.toBe(first!.headers['idempotency-key'])
    expect(third!.headers['idempotency-key']).toBe(second!.headers['idempotency-key'])
  })
})

/* ── R3-02: редакторы «весь список одним PUT» ───────────────────────────── */

const A = { id: 'a', name: 'Сборы', startsAt: '2027-06-14T06:00:00.000Z' }
const B = { id: 'b', name: 'Церемония', startsAt: '2027-06-14T08:00:00.000Z' }
const TIMELINE = '/weddings/w1/timeline'
const names = (c: Call) => (c.body as { name: string }[]).map(e => e.name)

describe('R3-02: тайминг — крестики и «Добавить» закрыты, пока список перечитывается; следующий PUT не откатывает предыдущий', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const addEvent = (name: string, from: string) => {
    fireEvent.change(screen.getByPlaceholderText('Событие (например, «Первый танец»)'), { target: { value: name } })
    fireEvent.change(screen.getByLabelText('Начало'), { target: { value: from } })
    fireEvent.click(screen.getByText('Добавить в тайминг'))
  }

  it('постоянные подписи быстрого добавления блока не исчезают после чернового ввода', async () => {
    const calls = serve(base({ [TIMELINE]: [A, B] }))
    const r = renderAt('/wedding/timeline', <Route path="/wedding/timeline" element={<Timeline />} />)
    await waitFor(() => expect(text(r)).toContain('Церемония'))
    fireEvent.click(screen.getByText('Править'))
    const name = screen.getByLabelText('Название нового блока') as HTMLInputElement
    const start = screen.getByLabelText('Начало') as HTMLInputElement
    const end = screen.getByLabelText('Конец') as HTMLInputElement
    fireEvent.change(name, { target: { value: 'Тестовый блок' } })
    fireEvent.change(start, { target: { value: '10:00' } })
    fireEvent.change(end, { target: { value: '10:30' } })
    for (const [field, label, value] of [[name, 'Название нового блока', 'Тестовый блок'], [start, 'Начало', '10:00'], [end, 'Конец', '10:30']] as const) {
      expect(screen.getByLabelText(label)).toBe(field)
      expect(field.labels?.[0]?.textContent).toContain(label)
      expect(field.classList.contains('outline-none')).toBe(false)
      expect(field.value).toBe(value)
    }
    expect(calls.filter(c => c.method !== 'GET')).toHaveLength(0)
  })

  it('× у A → PUT [B] → пока свежий список в пути, × у B и «Добавить» закрыты, второго PUT нет; после ответа — открыты', async () => {
    let timelines = 0
    const fresh = gate()
    const calls = serve(base({
      [TIMELINE]: (c: Call) => (c.method === 'PUT' ? [B] : ++timelines === 1 ? [A, B] : fresh.reply),
    }))
    const r = renderAt('/wedding/timeline', <Route path="/wedding/timeline" element={<Timeline />} />)
    await waitFor(() => expect(text(r)).toContain('Церемония'), { timeout: 4000 })
    fireEvent.click(screen.getByText('Править'))

    fireEvent.click(screen.getAllByLabelText('Убрать из тайминга')[0]!)
    await waitFor(() => expect(puts(calls, TIMELINE).length).toBe(1))
    expect(names(puts(calls, TIMELINE)[0]!)).toEqual(['Церемония'])
    await waitFor(() => expect(timelines).toBe(2))
    await waitFor(() => expect(screen.queryByText('Сохраняем…')).toBeNull())

    /* Сервер принял [B], свежий список ещё едет, на экране всё ещё [A, B]. */
    const crosses = screen.getAllByLabelText('Убрать из тайминга')
    expect(crosses.length).toBe(2)
    expect(crosses[1]!.hasAttribute('disabled'), 'крестик у B открыт при старом списке — PUT [A] вернул бы убранный блок A').toBe(true)
    expect(disabled('Добавить в тайминг'), '«Добавить в тайминг» открыта при старом списке').toBe(true)
    fireEvent.click(crosses[1]!)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(puts(calls, TIMELINE).length, 'второй PUT со старого списка').toBe(1)

    fresh.release([B])
    await waitFor(() => expect(text(r)).not.toContain('Сборы'))
    await waitFor(() => expect(screen.getAllByLabelText('Убрать из тайминга')[0]!.hasAttribute('disabled')).toBe(false))
    expect(disabled('Добавить в тайминг')).toBe(false)
  })

  it('перечитывание после PUT сорвалось — следующий PUT строится из принятого сервером списка, а не из пустоты', async () => {
    let timelines = 0
    const calls = serve(base({
      [TIMELINE]: (c: Call) => (c.method === 'PUT' ? c.body : ++timelines === 1 ? [A, B] : DOWN),
    }))
    const r = renderAt('/wedding/timeline', <Route path="/wedding/timeline" element={<Timeline />} />)
    await waitFor(() => expect(text(r)).toContain('Церемония'), { timeout: 4000 })
    fireEvent.click(screen.getByText('Править'))
    addEvent('Торт', '19:00')
    await waitFor(() => expect(puts(calls, TIMELINE).length).toBe(1))
    expect(names(puts(calls, TIMELINE)[0]!)).toEqual(['Сборы', 'Церемония', 'Торт'])
    await waitFor(() => expect(timelines).toBe(2))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Сервер недоступен'), { timeout: 4000 })

    /* Список на экране пропал вместе с отказом; сервер при этом держит [A, B, Торт]. */
    fireEvent.click(screen.getByText('Править'))
    addEvent('Танец', '20:00')
    await waitFor(() => expect(puts(calls, TIMELINE).length).toBe(2))
    expect(names(puts(calls, TIMELINE)[1]!), 'PUT из пустого экрана стёр бы весь тайминг').toEqual(['Сборы', 'Церемония', 'Торт', 'Танец'])
  })
})

describe('DES-B2-01: время нового блока', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const submit = async (from: string, till: string) => {
    const calls = serve(base({ [TIMELINE]: (c: Call) => c.method === 'PUT' ? c.body : [A] }))
    renderAt('/wedding/timeline', <Route path="/wedding/timeline" element={<Timeline />} />)
    fireEvent.click(screen.getByText('Править'))
    fireEvent.change(screen.getByPlaceholderText('Событие (например, «Первый танец»)'), { target: { value: 'Новый блок' } })
    fireEvent.change(screen.getByLabelText('Начало'), { target: { value: from } })
    const end = screen.getByLabelText<HTMLInputElement>('Конец')
    fireEvent.change(end, { target: { value: till } })
    expect(end.value).toBe(till)
    await waitFor(() => expect(disabled('Добавить в тайминг')).toBe(false))
    fireEvent.click(screen.getByText('Добавить в тайминг'))
    return { calls, end }
  }

  it.each([
    ['', '09:30', 'Укажите дату и время начала блока'],
    ['09:00', '09:30:05', 'Время окончания блока недействительно'],
    ['23:30', '00:30', 'Окончание блока не может быть раньше начала'],
  ])('не отправляет неподходящее время %s → %s', async (from, till, message) => {
    const { calls, end } = await submit(from, till)
    expect(await screen.findByText(message)).toBeTruthy()
    expect(puts(calls, TIMELINE)).toHaveLength(0)
    expect(end.value).toBe(till)
  })

  const validTimes: [from: string, till: string, startsAt: string, endsAt: string | null][] = [
    ['', '', '', null],
    ['09:00', '', '2027-06-14T04:00:00.000Z', null],
    ['09:00', '09:00', '2027-06-14T04:00:00.000Z', '2027-06-14T04:00:00.000Z'],
    ['09:00', '09:30', '2027-06-14T04:00:00.000Z', '2027-06-14T04:30:00.000Z'],
  ]
  it.each(validTimes)('сохраняет допустимое время %s → %s в поясе свадьбы', async (from, till, startsAt, endsAt) => {
    const { calls } = await submit(from, till)
    await waitFor(() => expect(puts(calls, TIMELINE)).toHaveLength(1))
    expect(puts(calls, TIMELINE)[0]!.body).toEqual([
      expect.objectContaining({ id: 'a' }),
      { name: 'Новый блок', startsAt, ...(endsAt ? { endsAt } : {}), forGuests: true },
    ])
  })
})

const WISHLIST = '/weddings/w1/wishlist'
describe('WP03 planning editor: complete snapshot and stale form isolation', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })
  const planned = { ...A, endsAt: '2027-06-14T07:00:00.000Z', durationMinutes: 60, fixed: false,
    travelMinutes: 10, bufferMinutes: 5, dependsOn: ['b'], responsible: { kind: 'member', id: 'u1' }, participants: [{ kind: 'guest', id: 'g1' }] }
  const planningBase = (over: Routes = {}) => base({ '/weddings/w1/guests': [{ id: 'g1', name: 'Гость' }], ...over })
  it('увеличенные кнопки блока не отнимают отдельную колонку у редактора; отмена без изменения программы', async () => {
    const calls = serve(planningBase({ [TIMELINE]: [planned, B] }))
    renderAt('/wedding/timeline', <Route path="/wedding/timeline" element={<Timeline />} />)
    await waitFor(() => expect(screen.getByText('Церемония')).toBeTruthy())
    fireEvent.click(button('Править'))
    const edit = screen.getByLabelText('Изменить блок: Сборы')
    await waitFor(() => expect(edit.getAttribute('aria-disabled')).toBe('false'))
    expect(edit.classList.contains('h-11')).toBe(true)
    expect(edit.classList.contains('w-11')).toBe(true)
    const remove = within(edit.parentElement!).getByRole('button', { name: 'Убрать из тайминга' })
    expect(remove.classList.contains('h-11')).toBe(true)
    expect(remove.classList.contains('w-11')).toBe(true)
    expect(remove.parentElement?.parentElement).toBe(edit.parentElement)
    expect(remove.parentElement?.classList.contains('justify-end')).toBe(true)
    expect(Boolean(edit.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    const visibility = within(edit.parentElement!).getByRole('checkbox', { name: 'Показывать гостям' })
    expect(Boolean(visibility.compareDocumentPosition(edit) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(document.getElementById(remove.getAttribute('aria-describedby')!)).toBe(screen.getByText('Сборы'))
    expect((remove as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(edit)
    expect((remove as HTMLButtonElement).disabled).toBe(true)
    const editor = screen.getByRole('form', { name: 'Планирование блока' })
    expect(editor.parentElement).toBe(edit.parentElement)
    expect(Boolean(editor.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    fireEvent.change(within(editor).getByLabelText('Место блока'), { target: { value: 'Черновик места' } })
    fireEvent.click(within(editor).getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('form', { name: 'Планирование блока' })).toBeNull()
    expect(screen.getByText('Сборы')).toBeTruthy()
    expect(screen.getByText('Церемония')).toBeTruthy()
    expect(puts(calls, TIMELINE)).toHaveLength(0)
  })

  it('editing location/duration and an external contractor sends exact structured references and keeps the other block', async () => {
    const calls = serve(planningBase({
      '/weddings/w1/slots': [{ id: 's1', label: 'Ведущий', deal: { id: 'd1', state: 'booked', externalName: 'Иван' } }],
      [TIMELINE]: (c: Call) => c.method === 'PUT' ? c.body : [planned, B],
    }))
    renderAt('/wedding/timeline', <Route path="/wedding/timeline" element={<Timeline />} />)
    await waitFor(() => expect(screen.getByText('Церемония')).toBeTruthy())
    fireEvent.click(button('Править'))
    await waitFor(() => expect(screen.getByLabelText('Изменить блок: Сборы').hasAttribute('disabled')).toBe(false))
    fireEvent.click(screen.getByLabelText('Изменить блок: Сборы'))
    fireEvent.change(screen.getByLabelText('Место блока'), { target: { value: 'Новая площадка' } })
    fireEvent.change(screen.getByLabelText('Длительность, мин'), { target: { value: '90' } })
    fireEvent.click(screen.getByLabelText('Фиксированное начало'))
    const responsible = screen.getByLabelText('Ответственный') as HTMLSelectElement
    await waitFor(() => expect(responsible.disabled).toBe(false))
    fireEvent.change(responsible, { target: { value: 'deal:d1' } })
    fireEvent.click(button('Сохранить блок'))
    await waitFor(() => expect(puts(calls, TIMELINE)).toHaveLength(1))
    const request = puts(calls, TIMELINE)[0]!
    expect(request.headers['if-match']).toBe('"1"')
    expect(request.body).toEqual([expect.objectContaining({ id: 'a', location: 'Новая площадка', durationMinutes: 90, fixed: true,
      travelMinutes: 10, bufferMinutes: 5, responsible: { kind: 'deal', id: 'd1' }, participants: [{ kind: 'guest', id: 'g1' }], dependsOn: ['b'] }), expect.objectContaining(B)])
    expect((request.body as { endsAt?: string }[])[0]!.endsAt).toBeUndefined()
  })
  it('a stale form retains input and remains tied to the old version after refresh; cancellation is available', async () => {
    let fresh = false
    const calls = serve(planningBase({ [TIMELINE]: (c: Call) => c.method === 'PUT'
      ? { __status: 409, headers: {}, body: { error: { code: 'timeline_conflict', message: 'Программа уже изменена' } } }
      : { __status: 200, headers: { etag: fresh ? '"2"' : '"1"' }, body: [planned, B] },
    }))
    renderAt('/wedding/timeline', <Route path="/wedding/timeline" element={<Timeline />} />)
    await waitFor(() => expect(screen.getByText('Церемония')).toBeTruthy())
    fireEvent.click(button('Править'))
    await waitFor(() => expect(screen.getByLabelText('Изменить блок: Сборы').hasAttribute('disabled')).toBe(false))
    fireEvent.click(screen.getByLabelText('Изменить блок: Сборы'))
    fireEvent.change(screen.getByLabelText('Место блока'), { target: { value: 'Несохранённое место' } })
    fireEvent.click(button('Сохранить блок'))
    await waitFor(() => expect(within(screen.getByRole('form', { name: 'Планирование блока' })).getByRole('alert').textContent).toContain('Программа уже изменена'))
    expect((screen.getByLabelText('Место блока') as HTMLInputElement).value).toBe('Несохранённое место')
    fresh = true
    fireEvent.click(button('Обновить'))
    await waitFor(() => expect(screen.getByLabelText('Версия программы').textContent).toContain('2'))
    expect(button('Сохранить блок').getAttribute('aria-disabled')).toBe('true')
    expect(button('Отмена').hasAttribute('disabled')).toBe(false)
    fireEvent.click(button('Сохранить блок'))
    expect(puts(calls, TIMELINE)).toHaveLength(1)
    fireEvent.click(button('Отмена'))
    expect(screen.queryByRole('form', { name: 'Планирование блока' })).toBeNull()
  })
  it('guest visibility full-list writes retain all planning fields', async () => {
    const calls = serve(planningBase({ [TIMELINE]: (c: Call) => c.method === 'PUT' ? c.body : [planned, B] }))
    renderAt('/wedding/timeline', <Route path="/wedding/timeline" element={<Timeline />} />)
    await waitFor(() => expect(screen.getByText('Церемония')).toBeTruthy())
    fireEvent.click(button('Править'))
    await waitFor(() => expect(screen.getAllByLabelText('Показывать гостям')[1]!.hasAttribute('disabled')).toBe(false))
    fireEvent.click(screen.getAllByLabelText('Показывать гостям')[1]!)
    await waitFor(() => expect(puts(calls, TIMELINE)).toHaveLength(1))
    expect((puts(calls, TIMELINE)[0]!.body as unknown[])[0]).toMatchObject({ ...planned, forGuests: false })
  })
  it('planning validation fields appear next to the editor and do not erase the draft', async () => {
    serve(planningBase({ [TIMELINE]: (c: Call) => c.method === 'PUT'
      ? { __status: 422, headers: {}, body: { error: { code: 'validation_failed', message: 'Запрос не прошёл проверку', fields: { dependsOn: 'зависимости программы образуют цикл' } } } }
      : [planned, B],
    }))
    renderAt('/wedding/timeline', <Route path="/wedding/timeline" element={<Timeline />} />)
    await waitFor(() => expect(screen.getByText('Церемония')).toBeTruthy())
    fireEvent.click(button('Править'))
    await waitFor(() => expect(screen.getByLabelText('Изменить блок: Сборы').hasAttribute('disabled')).toBe(false))
    fireEvent.click(screen.getByLabelText('Изменить блок: Сборы'))
    fireEvent.change(screen.getByLabelText('Место блока'), { target: { value: 'Черновик места' } })
    fireEvent.click(button('Сохранить блок'))
    const editor = screen.getByRole('form', { name: 'Планирование блока' })
    await waitFor(() => expect(within(editor).getByRole('alert').textContent).toContain('зависимости программы образуют цикл'))
    expect(within(editor).getByRole('alert').closest('form')).toBe(editor)
    expect((screen.getByLabelText('Место блока') as HTMLInputElement).value).toBe('Черновик места')
    expect(button('Сохранить блок').getAttribute('aria-disabled')).toBe('false')
  })
})
const ANTI = '/weddings/w1/anti-gifts'

describe('Подарки по личной ссылке', () => {
  const path = '/gifts/guest-fixture'
  const money = (amount: number) => ({ amount, currency: 'RUB' })
  const sharedId = 'shared-id'
  const list = {
    gifts: [{ id: sharedId, name: 'Чайный набор', group: true, reserved: false, price: money(80000), funded: money(20000) }],
    funds: [{ id: sharedId, name: 'Путешествие', target: money(100000), collected: money(30000) }],
  }
  const view = () => render(<MemoryRouter initialEntries={['/gifts']}><GiftPick /></MemoryRouter>)
  const routes = { [path]: list, '/join/guest-fixture/team': { weddingId: 'w1', vendors: [] } }
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); saveGuestToken('guest-fixture') })
  afterEach(() => { cleanup(); saveGuestToken(null); sessionStorage.clear(); vi.unstubAllGlobals() })

  it('при совпадающих id открывает только выбранную цель, отменяет ввод без обещания', async () => {
    const calls = serve(routes)
    view()
    fireEvent.click(await screen.findByRole('button', { name: /Скинуться/ }))
    const gift = screen.getByRole('group', { name: 'Сбор на подарок · Чайный набор' })
    const input = screen.getByRole('textbox', { name: 'Сумма, ₽' })
    expect(document.activeElement).toBe(input)
    expect(gift.contains(input)).toBe(true)
    fireEvent.change(input, { target: { value: '250' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Назад' })[0]!)
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Обещаю внести' }))
    const fund = screen.getByRole('group', { name: 'Денежный фонд · Путешествие' })
    expect(fund.textContent).toContain('Деньги передадите паре самостоятельно.')
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Сумма, ₽' }).value).toBe('')
    fireEvent.click(within(fund).getByRole('button', { name: 'Отмена' }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Обещаю внести' }))
    expect(calls.filter(c => c.method !== 'GET')).toEqual([])
  })

  it('при потере ответа показывает цель и сумму, подтверждает только ручной повтор с одним ключом', async () => {
    const endpoint = path + '/funds/' + sharedId
    let attempts = 0
    const calls = serve({ ...routes, [endpoint]: () => ++attempts === 1 ? DOWN : list.funds[0] })
    view()
    fireEvent.click(await screen.findByRole('button', { name: 'Обещаю внести' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Сумма, ₽' }), { target: { value: '125' } })
    fireEvent.click(screen.getByRole('button', { name: 'Записать обещание' }))
    await screen.findByRole('alert')
    expect(screen.getByText('Денежный фонд · Путешествие · 125 ₽')).toBeTruthy()
    expect(screen.queryByText(/Вы обещали/)).toBeNull()
    expect(posts(calls, endpoint)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Повторить обещание' }))
    expect(await screen.findByText('Вы обещали · Денежный фонд · Путешествие · 125 ₽')).toBeTruthy()
    const writes = calls.filter(c => c.method === 'POST')
    expect(writes.map(c => c.path)).toEqual([endpoint, endpoint])
    expect(writes[0]!.headers['idempotency-key']).toBeTruthy()
    expect(writes[1]!.headers['idempotency-key']).toBe(writes[0]!.headers['idempotency-key'])
    expect(writes.map(c => c.body)).toEqual([{ amount: money(12500) }, { amount: money(12500) }])
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Повторить обещание' })).toBeNull()
  })

  it('не показывает «Вы обещали» при успешном ответе с другим id и не меняет завершение попытки', async () => {
    const endpoint = path + '/' + sharedId + '/fund'
    let reads = 0
    const calls = serve({ ...routes,
      [path]: () => ++reads === 1 ? list : { ...list, gifts: [{ ...list.gifts[0], name: 'Обновлённое название' }] },
      [endpoint]: { ...list.gifts[0], id: 'other-gift' },
    })
    view()
    fireEvent.click(await screen.findByRole('button', { name: /Скинуться/ }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Сумма, ₽' }), { target: { value: '125' } })
    fireEvent.click(screen.getByRole('button', { name: 'Записать обещание' }))
    await screen.findByText('Обновлённое название')
    expect(reads).toBe(2)
    expect(screen.queryByText(/Вы обещали/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Повторить обещание' })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(calls.filter(c => c.method === 'POST').map(c => c.path)).toEqual([endpoint])
  })

  it('после отказа резерва перечитывает доступные вещи, не раскрывает дарителя и не выбирает другую вещь', async () => {
    const reserve = path + '/gift-1/reserve'
    let taken = false
    const calls = serve({ ...routes, [path]: () => ({ gifts: [
      { id: 'gift-1', name: 'Книга', reserved: taken, mine: false },
      { id: 'gift-2', name: 'Ваза', reserved: false, price: money(20000) },
    ] }), [reserve]: () => {
      taken = true
      return { __status: 409, headers: {}, body: { error: { code: 'gift_reserved', message: 'Этот подарок уже выбрал другой гость' } } }
    } })
    view()
    await screen.findByText('Стоимость не указана')
    fireEvent.click(screen.getAllByRole('button', { name: 'Выбрать подарок' })[0]!)
    const confirm = screen.getByRole('group', { name: 'Зарезервировать «Книга»?' })
    expect(posts(calls, reserve)).toHaveLength(0)
    fireEvent.click(within(confirm).getByRole('button', { name: 'Подтвердить' }))
    await screen.findByText('Занято')
    expect(screen.getByRole('alert').textContent).toBe('Этот подарок уже выбрал другой гость')
    expect(screen.getAllByRole('button', { name: 'Выбрать подарок' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Снять резерв' })).toBeNull()
    expect(calls.filter(c => c.path === path && c.method === 'GET')).toHaveLength(2)
    expect(calls.filter(c => c.method === 'POST').map(c => c.path)).toEqual([reserve])
  })
})

describe('R3-02: анти-вишлист — «Добавить» и крестики закрыты, пока список перечитывается; Enter тоже', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const input = () => screen.getByPlaceholderText('Например: сервизы')
  const add = (value: string) => {
    fireEvent.change(input(), { target: { value } })
    fireEvent.click(screen.getByText('Добавить'))
  }

  it('добавили X → PUT [X] → пока свежий список в пути, кнопка закрыта и Enter не шлёт; после ответа Y уходит как [X, Y]', async () => {
    let wishlists = 0
    const fresh = gate()
    const calls = serve(base({
      [WISHLIST]: () => (++wishlists === 1 ? { gifts: [], funds: [], antiGifts: [] } : fresh.reply),
      [ANTI]: (c: Call) => c.body,
    }))
    const r = renderAt('/wedding/wishlist', <Route path="/wedding/wishlist" element={<WishlistManage />} />)
    await waitFor(() => expect(text(r)).toContain('Просим не дарить'), { timeout: 4000 })
    await waitFor(() => expect(disabled('Добавить')).toBe(false))

    add('сервизы')
    await waitFor(() => expect(puts(calls, ANTI).length).toBe(1))
    expect(puts(calls, ANTI)[0]!.body).toEqual(['сервизы'])
    await waitFor(() => expect(wishlists).toBe(2))
    await waitFor(() => expect(disabled('Добавить'), '«Добавить» открыта при старом списке — второй PUT [Y] стёр бы X').toBe(true))
    fireEvent.change(input(), { target: { value: 'вазы' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(puts(calls, ANTI).length, 'Enter отправил PUT в обход закрытой кнопки').toBe(1)

    fresh.release({ gifts: [], funds: [], antiGifts: ['сервизы'] })
    await waitFor(() => expect(text(r)).toContain('сервизы'))
    await waitFor(() => expect(disabled('Добавить')).toBe(false))
    expect(screen.getByLabelText('Удалить: сервизы').hasAttribute('disabled')).toBe(false)
    fireEvent.click(screen.getByText('Добавить'))
    await waitFor(() => expect(puts(calls, ANTI).length).toBe(2))
    expect(puts(calls, ANTI)[1]!.body).toEqual(['сервизы', 'вазы'])
  })

  it('перечитывание после PUT сорвалось — следующий PUT строится из принятого сервером списка', async () => {
    let wishlists = 0
    const calls = serve(base({
      [WISHLIST]: () => (++wishlists === 1 ? { gifts: [], funds: [], antiGifts: [] } : DOWN),
      [ANTI]: (c: Call) => c.body,
    }))
    const r = renderAt('/wedding/wishlist', <Route path="/wedding/wishlist" element={<WishlistManage />} />)
    await waitFor(() => expect(text(r)).toContain('Просим не дарить'), { timeout: 4000 })
    await waitFor(() => expect(disabled('Добавить')).toBe(false))
    add('сервизы')
    await waitFor(() => expect(puts(calls, ANTI).length).toBe(1))
    await waitFor(() => expect(wishlists).toBe(2))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Сервер недоступен'), { timeout: 4000 })
    await waitFor(() => expect(disabled('Добавить')).toBe(false))
    add('вазы')
    await waitFor(() => expect(puts(calls, ANTI).length).toBe(2))
    expect(puts(calls, ANTI)[1]!.body, 'PUT из пустого экрана стёр бы «сервизы»').toEqual(['сервизы', 'вазы'])
  })
})

const MENU = '/weddings/w1/menu-poll'
const POLL = { revision: 'a'.repeat(64), sentAt: null, question: 'Что на горячее?',
  options: [{ id: 'o1', name: 'Мясо', votes: 2 }], expectedPortions: 3 }
const UPDATED_MENU = 'b'.repeat(64)
const optionNames = (c: Call) => (c.body as { options: { name: string }[] }).options.map(o => o.name)

describe('R3-02: варианты меню — «Добавить» закрыта, пока опрос перечитывается; следующий PUT несёт все варианты', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  const openForm = () => fireEvent.click(screen.getByText('Добавить вариант блюда'))
  const typeOption = (value: string) => fireEvent.change(screen.getByPlaceholderText('Название блюда'), { target: { value } })

  it('отмена черновика блюда возвращает фокус и не изменяет меню', async () => {
    const calls = serve(base({ [MENU]: POLL, '/weddings/w1/guests': [] }))
    const r = renderAt('/wedding/catering', <Route path="/wedding/catering" element={<Catering />} />)
    await waitFor(() => expect(text(r)).toContain('Мясо'), { timeout: 4000 })
    screen.getByRole('button', { name: 'Добавить вариант блюда' }).focus()
    openForm()
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Название блюда'))
    typeOption('Рыба')
    const cancel = screen.getByRole('button', { name: 'Отмена' })
    cancel.focus()
    fireEvent.click(cancel)
    expect(screen.queryByPlaceholderText('Название блюда')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Добавить вариант блюда' }))
    expect(puts(calls, MENU)).toHaveLength(0)
    expect(text(r)).toContain('Мясо')
    openForm()
    expect((screen.getByPlaceholderText('Название блюда') as HTMLInputElement).value).toBe('')
    expect(puts(calls, MENU)).toHaveLength(0)
  })

  it('после возврата по истории приложения ждёт список гостей даже с уже полученным меню', async () => {
    function Back() {
      const navigate = useNavigate()
      return <button onClick={() => navigate(-1)}>Назад к меню</button>
    }
    const menuAfterBack = gate()
    const guestsAfterBack = gate()
    let returning = false
    const calls = serve(base({
      [MENU]: () => returning ? menuAfterBack.reply : POLL,
      '/weddings/w1/guests': () => returning ? guestsAfterBack.reply : [],
    }))
    renderAt('/wedding/catering', <>
      <Route path="/wedding/catering" element={<><Link to="/wedding/other">Другая страница</Link><Catering /></>} />
      <Route path="/wedding/other" element={<Back />} />
    </>)
    await screen.findByText('Мясо')
    fireEvent.click(screen.getByRole('link', { name: 'Другая страница' }))

    returning = true
    fireEvent.click(screen.getByRole('button', { name: 'Назад к меню' }))
    await waitFor(() => expect(calls.filter(c => c.path === MENU)).toHaveLength(2))
    await act(async () => menuAfterBack.release(POLL))
    expect(screen.queryByText('Мясо')).toBeNull()
    expect(screen.queryByText('Добавить вариант блюда')).toBeNull()
    guestsAfterBack.release([])
    await screen.findByText('Мясо')
  })

  it('скрывает меню без сети и возвращает его вместе с черновиком после двух свежих ответов', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    const freshMenu = gate()
    const freshGuests = gate()
    let rechecking = false
    serve(base({
      [MENU]: () => rechecking ? freshMenu.reply : POLL,
      '/weddings/w1/guests': () => rechecking ? freshGuests.reply : [],
    }))
    renderAt('/wedding/catering', <Route path="/wedding/catering" element={<Catering />} />)
    await screen.findByText('Мясо')
    openForm()
    typeOption('Суп')

    online.mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    expect(screen.queryByText('Мясо')).toBeNull()
    expect(screen.queryByPlaceholderText('Название блюда')).toBeNull()

    rechecking = true
    online.mockReturnValue(true)
    fireEvent(window, new Event('online'))
    expect(screen.queryByText('Мясо')).toBeNull()
    await act(async () => freshMenu.release({ ...POLL, options: [{ id: 'o2', name: 'Овощи' }] }))
    expect(screen.queryByText('Овощи')).toBeNull()
    freshGuests.release([])
    await screen.findByText('Овощи')
    expect(screen.getByDisplayValue('Суп')).toBeTruthy()
  })

  it('при возврате во вкладку скрывает меню и напоминание, если доступ к гостям отозван', async () => {
    let revoked = false
    const freshMenu = gate()
    const oldReminder = gate()
    const remindPath = `${MENU}/remind`
    const menuWithPending = { ...POLL, confirmedGuests: 3, unselectedGuests: 2 }
    const calls = serve(base({
      [MENU]: () => revoked ? freshMenu.reply : menuWithPending,
      [remindPath]: oldReminder.reply,
      '/weddings/w1/guests': () => revoked
        ? { __status: 403, body: { error: { code: 'forbidden', message: 'Участие отозвано' } }, headers: {} }
        : [],
    }))
    renderAt('/wedding/catering', <Route path="/wedding/catering" element={<Catering />} />)
    await screen.findByText('Мясо')
    fireEvent.click(screen.getByText('Напомнить команде'))
    await waitFor(() => expect(posts(calls, remindPath)).toHaveLength(1))
    revoked = true
    fireEvent(window, new Event('focus'))
    expect(screen.queryByText('Мясо')).toBeNull()
    await waitFor(() => expect(calls.filter(c => c.path === '/weddings/w1/guests')).toHaveLength(2))
    await act(async () => freshMenu.release(menuWithPending))
    expect(screen.getByText('Участие отозвано')).toBeTruthy()
    expect(screen.queryByText('Мясо')).toBeNull()
    expect(screen.queryByText('Добавить вариант блюда')).toBeNull()
    expect(screen.queryByText('Напомнить команде')).toBeNull()

    revoked = false
    fireEvent(window, new Event('focus'))
    await screen.findByText('Мясо')
    await act(async () => oldReminder.release({ notified: 1, recipients: 45 }))
    await waitFor(() => expect(disabled('Напомнить команде')).toBe(false))
    expect(screen.queryByText(/касается гостей: 45/)).toBeNull()
  })

  it('добавили «Рыба» → пока свежий опрос в пути, «Добавить» закрыта; после ответа «Суп» уходит вместе с «Мясо» и «Рыба»', async () => {
    let polls = 0
    const fresh = gate()
    const calls = serve(base({
      [MENU]: (c: Call) => (c.method === 'PUT' ? c.body : ++polls === 1 ? POLL : fresh.reply),
      '/weddings/w1/guests': [],
    }))
    const r = renderAt('/wedding/catering', <Route path="/wedding/catering" element={<Catering />} />)
    await waitFor(() => expect(text(r)).toContain('Мясо'), { timeout: 4000 })
    screen.getByRole('button', { name: 'Добавить вариант блюда' }).focus()
    openForm()
    const dish = screen.getByLabelText<HTMLInputElement>('Название блюда')
    expect(dish.labels?.[0]?.querySelector('span')?.textContent).toBe('Название блюда')
    expect(document.activeElement).toBe(dish)
    typeOption('Рыба')
    expect(screen.getByLabelText('Название блюда')).toBe(dish)
    expect(dish.value).toBe('Рыба')
    expect(puts(calls, MENU)).toHaveLength(0)
    screen.getByRole('button', { name: 'Добавить' }).focus()
    fireEvent.click(screen.getByText('Добавить'))
    await waitFor(() => expect(puts(calls, MENU).length).toBe(1))
    expect(optionNames(puts(calls, MENU)[0]!)).toEqual(['Мясо', 'Рыба'])
    await waitFor(() => expect(polls).toBe(2))
    await waitFor(() => expect(screen.getByText('Добавить вариант блюда')).toBeTruthy())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Добавить вариант блюда' }))

    openForm()
    typeOption('Суп')
    expect(disabled('Добавить'), '«Добавить» открыта при старом опросе — PUT без «Рыба» удалил бы её вместе с голосами').toBe(true)
    fireEvent.click(screen.getByText('Добавить'))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(puts(calls, MENU).length, 'второй PUT со старого опроса').toBe(1)

    fresh.release({ ...POLL, revision: UPDATED_MENU, options: [...POLL.options, { id: 'o2', name: 'Рыба', votes: 0 }] })
    await waitFor(() => expect(text(r)).toContain('Рыба'))
    await waitFor(() => expect(disabled('Добавить')).toBe(false))
    fireEvent.click(screen.getByText('Добавить'))
    await waitFor(() => expect(puts(calls, MENU).length).toBe(2))
    expect(optionNames(puts(calls, MENU)[1]!)).toEqual(['Мясо', 'Рыба', 'Суп'])
  })

  it('после сбоя перечитывания сохраняет выданные сервером идентификаторы блюд, значки и голоса', async () => {
    let polls = 0
    let nextId = 2
    let saved = [{ ...POLL.options[0]!, icon: '🍖' as string | undefined }]
    const initial = { ...POLL, options: saved }
    const calls = serve(base({
      [MENU]: (c: Call) => {
        if (c.method !== 'PUT') return ++polls === 1 ? initial : DOWN
        const body = c.body as { question: string; options: { id?: string; name: string; icon?: string }[] }
        saved = body.options.map(option => {
          const id = option.id ?? `o${nextId++}`
          return { id, name: option.name, icon: option.icon, votes: saved.find(dish => dish.id === id)?.votes ?? 0 }
        })
        return { ...POLL, revision: UPDATED_MENU, question: body.question, options: saved }
      },
      '/weddings/w1/guests': [],
    }))
    const r = renderAt('/wedding/catering', <Route path="/wedding/catering" element={<Catering />} />)
    await waitFor(() => expect(text(r)).toContain('Мясо'), { timeout: 4000 })
    openForm()
    typeOption('Рыба')
    fireEvent.click(screen.getByText('Добавить'))
    await waitFor(() => expect(puts(calls, MENU).length).toBe(1))
    await waitFor(() => expect(polls).toBe(2))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Сервер недоступен'), { timeout: 4000 })
    saved = saved.map(dish => dish.id === 'o2' ? { ...dish, votes: 1 } : dish)

    openForm()
    typeOption('Суп')
    await waitFor(() => expect(disabled('Добавить')).toBe(false))
    fireEvent.click(screen.getByText('Добавить'))
    await waitFor(() => expect(puts(calls, MENU).length).toBe(2))
    const second = puts(calls, MENU)[1]!.body
    expect(second).toMatchObject({ revision: UPDATED_MENU, question: POLL.question,
      options: [{ id: 'o1', name: 'Мясо', icon: '🍖' }, { id: 'o2', name: 'Рыба' }, { name: 'Суп' }],
    })
    expect(saved.find(dish => dish.id === 'o2')).toMatchObject({ name: 'Рыба', votes: 1 })
  })

  it('при конфликте перечитывает параллельную правку и сохраняет введённое блюдо в форме', async () => {
    let reads = 0
    let writes = 0
    const refreshed = gate()
    const parallel = { ...POLL, revision: UPDATED_MENU, options: [...POLL.options, { id: 'o2', name: 'Рыба', votes: 1 }] }
    const calls = serve(base({
      [MENU]: (c: Call) => {
        if (c.method !== 'PUT') return ++reads === 1 ? POLL : refreshed.reply
        if (++writes === 1) return { __status: 409, body: { error: {
          code: 'stale_menu_poll', message: 'Опрос меню уже изменён. Перечитайте его перед сохранением.',
        } } }
        return { ...parallel, revision: 'c'.repeat(64), options: [...parallel.options, { id: 'o3', name: 'Суп', votes: 0 }] }
      },
      '/weddings/w1/guests': [],
    }))
    const r = renderAt('/wedding/catering', <Route path="/wedding/catering" element={<Catering />} />)
    await waitFor(() => expect(text(r)).toContain('Мясо'))
    openForm()
    typeOption('Суп')
    fireEvent.click(screen.getByText('Добавить'))
    expect(await screen.findByText('Опрос меню уже изменён. Перечитайте его перед сохранением.')).toBeTruthy()
    expect(disabled('Добавить')).toBe(true)
    expect((screen.getByPlaceholderText('Название блюда') as HTMLInputElement).value).toBe('Суп')
    refreshed.release(parallel)
    await waitFor(() => expect(text(r)).toContain('Рыба'))
    expect(puts(calls, MENU)).toHaveLength(1)
    fireEvent.click(screen.getByText('Добавить'))
    await waitFor(() => expect(puts(calls, MENU)).toHaveLength(2))
    expect(puts(calls, MENU)[1]!.body).toMatchObject({ revision: UPDATED_MENU,
      options: [{ id: 'o1', name: 'Мясо' }, { id: 'o2', name: 'Рыба' }, { name: 'Суп' }],
    })
  })

  it('скрывает опрос и форму после отзыва доступа, даже если чтение меню завершилось сетевой ошибкой', async () => {
    let reads = 0
    let guestReads = 0
    const calls = serve(base({
      [MENU]: (c: Call) => c.method === 'PUT'
        ? { ...POLL, revision: UPDATED_MENU, options: [...POLL.options, { id: 'o2', name: 'Рыба', votes: 0 }] }
        : ++reads === 1 ? POLL : DOWN,
      '/weddings/w1/guests': () => ++guestReads === 1 ? [] : { __status: 404, body: { error: {
        code: 'not_found', message: 'Свадьба не найдена',
      } } },
    }))
    const r = renderAt('/wedding/catering', <Route path="/wedding/catering" element={<Catering />} />)
    await waitFor(() => expect(text(r)).toContain('Мясо'))
    openForm()
    typeOption('Рыба')
    fireEvent.click(screen.getByText('Добавить'))
    expect(await screen.findByText('Свадьба не найдена')).toBeTruthy()
    expect(text(r)).not.toContain('Мясо')
    expect(screen.queryByText('Добавить вариант блюда')).toBeNull()
    expect(screen.queryByPlaceholderText('Название блюда')).toBeNull()
    expect(puts(calls, MENU)).toHaveLength(1)
  })

  it('сообщает команде о подтвердившем госте, даже если другой проголосовал и отказался', async () => {
    const remindUrl = `${MENU}/remind`
    const calls = serve(base({
      [MENU]: {
        ...POLL, expectedPortions: 1, unselectedGuests: 1,
        options: [{ id: 'o1', name: 'Мясо', icon: null, votes: 1, confirmedVotes: 0 }],
      },
      '/weddings/w1/guests': [{ id: 'g1', status: 'yes' }, { id: 'g2', status: 'no', menuOptionId: 'o1' }],
      [remindUrl]: { broadcastId: 'one', recipients: 1, notified: 1, debounced: false },
    }))
    const r = renderAt('/wedding/catering', <Route path="/wedding/catering" element={<Catering />} />)
    expect(await screen.findByText(/0 из 1 подтвердивших выбрали блюдо/)).toBeTruthy()
    expect(within(screen.getByText('Мясо', { exact: true }).parentElement!).getByText('0', { exact: true })).toBeTruthy()
    expect(text(r)).toContain('1 гость ещё не выбрал блюдо')
    fireEvent.click(screen.getByRole('button', { name: 'Напомнить команде' }))
    await waitFor(() => expect(calls.filter(call => call.method === 'POST' && call.path === remindUrl)).toHaveLength(1))
  })
})

/* ── R3-02 (хвост): первая загрузка сорвалась — списка нет, писать нечего ── */

/*
 * Тот же класс, что R3-02, но с другого конца: список не пришёл ВООБЩЕ
 * (первый GET упал), принятой сервером копии тоже нет. Экран пуст не потому,
 * что тайминг пуст, а потому, что он его не знает (инвариант 13) — PUT из
 * одного нового элемента стёр бы на сервере всё. Кнопки записи закрыты.
 */
describe('R3-02 (хвост): первая загрузка списка сорвалась — запись закрыта, PUT не уходит', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('тайминг: GET упал → «Добавить в тайминг» закрыта, PUT нет', async () => {
    const calls = serve(base({ [TIMELINE]: DOWN }))
    renderAt('/wedding/timeline', <Route path="/wedding/timeline" element={<Timeline />} />)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Сервер недоступен'), { timeout: 4000 })
    fireEvent.click(screen.getByText('Править'))
    fireEvent.change(screen.getByPlaceholderText('Событие (например, «Первый танец»)'), { target: { value: 'Торт' } })
    fireEvent.change(screen.getByLabelText('Начало'), { target: { value: '19:00' } })
    expect(disabled('Добавить в тайминг'), '«Добавить» открыта при неизвестном списке — PUT [Торт] стёр бы весь тайминг').toBe(true)
    fireEvent.click(screen.getByText('Добавить в тайминг'))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(puts(calls, TIMELINE).length).toBe(0)
  })

  it('анти-вишлист: GET упал → «Добавить» закрыта и Enter не шлёт, PUT нет', async () => {
    const calls = serve(base({ [WISHLIST]: DOWN }))
    renderAt('/wishlist/manage', <Route path="/wishlist/manage" element={<WishlistManage />} />)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Сервер недоступен'), { timeout: 4000 })
    const input = screen.getByPlaceholderText('Например: сервизы')
    fireEvent.change(input, { target: { value: 'сервизы' } })
    expect(disabled('Добавить'), '«Добавить» открыта при неизвестном списке — PUT [сервизы] стёр бы анти-вишлист').toBe(true)
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.click(screen.getByText('Добавить'))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(puts(calls, ANTI).length).toBe(0)
  })

  it('варианты меню: при сбое первого GET редактор скрыт, повтор загружает опрос без PUT', async () => {
    let available = false
    const calls = serve(base({ [MENU]: () => available ? POLL : DOWN, '/weddings/w1/guests': [] }))
    renderAt('/wedding/catering', <Route path="/wedding/catering" element={<Catering />} />)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Сервер недоступен'), { timeout: 4000 })
    expect(screen.queryByText('Добавить вариант блюда')).toBeNull()
    expect(screen.queryByPlaceholderText('Название блюда')).toBeNull()

    available = true
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    await screen.findByText('Добавить вариант блюда')
    expect(puts(calls, MENU).length).toBe(0)
  })

  it('сбой опроса после фокуса сохраняет открытую сводку и ключ повтора отправки площадке', async () => {
    const event = { id: 'event', name: 'Банкет', date: '2027-06-16', timeZone: 'Europe/Moscow' }
    const recipient = { id: 'venue', name: 'Площадка' }
    const summary = { dishes: [{ id: 'fish', name: 'Рыба на банкет', portions: 1 }],
      confirmedGuests: 1, unselectedGuests: 0, guestsWithDietaryNotes: 0 }
    const agreementUrl = '/deals/booking/order/events/event/banquet-menu/agreement'
    const agreement = { role: 'couple', event, recipient, sendWindow: 'regular',
      approved: { id: 'approved', needsApproval: false }, pending: null, confirmed: null }
    const unavailable = { __status: 503, body: { error: { code: 'unavailable', message: 'Сбой' } }, headers: {} }
    let pollFailed = false
    const calls = serve(base({
      [MENU]: () => pollFailed ? unavailable : POLL,
      '/weddings/w1/guests': [],
      '/weddings/w1/tables': [],
      '/weddings/w1/banquet-menu-summary': summary,
      '/weddings/w1/banquet-menu-bookings': { bookings: [{ dealId: 'booking', event, recipient, isMain: true }] },
      '/deals/booking/order/events/event/banquet-menu/preview': { revision: 'latest', summary },
      [agreementUrl]: (call: Call) => call.method === 'POST' ? unavailable : agreement,
    }))

    renderAt('/wedding/catering', <Route path="/wedding/catering" element={<Catering />} />)
    await screen.findByText('Мясо', { exact: true })
    const disclosure = 'Сводка для ресторана'
    const send = 'Отправить площадке'
    fireEvent.click(screen.getByRole('button', { name: disclosure }))
    fireEvent.click(await screen.findByRole('button', { name: send }))
    await screen.findByRole('alert')
    await screen.findByRole('button', { name: send })

    pollFailed = true
    fireEvent(window, new Event('focus'))
    expect(screen.getByRole('button', { name: disclosure }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByRole('button', { name: send })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: send }))
    await waitFor(() => expect(posts(calls, agreementUrl)).toHaveLength(2))
    const keys = posts(calls, agreementUrl).map(call => call.headers['idempotency-key'])
    expect(keys[0]).toBeTruthy()
    expect(keys[1]).toBe(keys[0])
    expect(screen.queryByText('Мясо', { exact: true })).toBeNull()
  })

  it('скрывает сводку, если запоздавший ответ гостей подтвердил отзыв доступа', async () => {
    const revokedGuests = gate()
    const restoredGuests = gate()
    const summary = { dishes: [{ id: 'fish', name: 'Рыба на банкет', portions: 1 }],
      confirmedGuests: 1, unselectedGuests: 0, guestsWithDietaryNotes: 0 }
    let phase: 'initial' | 'revoked' | 'restored' = 'initial'
    const refused = { __status: 404, body: { error: { code: 'not_found', message: 'Свадьба не найдена' } }, headers: {} }
    serve(base({
      [MENU]: POLL,
      '/weddings/w1/guests': () => phase === 'revoked' ? revokedGuests.reply : phase === 'restored' ? restoredGuests.reply : [],
      '/weddings/w1/tables': [],
      '/weddings/w1/banquet-menu-summary': summary,
      '/weddings/w1/banquet-menu-bookings': { bookings: [] },
    }))

    renderAt('/wedding/catering', <Route path="/wedding/catering" element={<Catering />} />)
    await screen.findByText('Мясо', { exact: true })
    const disclosure = 'Сводка для ресторана'
    fireEvent.click(screen.getByRole('button', { name: disclosure }))
    await screen.findByText('Рыба на банкет')

    phase = 'revoked'
    fireEvent(window, new Event('focus'))
    expect(screen.queryByText('Рыба на банкет')).toBeNull()
    expect(await screen.findByText('Рыба на банкет')).toBeTruthy()
    await act(async () => revokedGuests.release(refused))
    await screen.findByText('Свадьба не найдена')
    expect(screen.queryByText('Рыба на банкет')).toBeNull()
    expect(screen.queryByRole('button', { name: disclosure })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Скачать PDF для ресторана' })).toBeNull()

    phase = 'restored'
    fireEvent(window, new Event('focus'))
    expect(screen.queryByRole('button', { name: disclosure })).toBeNull()
    await act(async () => restoredGuests.release([]))
    expect((await screen.findByRole('button', { name: disclosure })).getAttribute('aria-expanded')).toBe('true')
    expect(await screen.findByText('Рыба на банкет')).toBeTruthy()
  })
})

/* ── R3-03: слот и сделка — «Войдите» только без входа ─────────────────── */

describe('R3-03: экраны слота и сделки различают «без входа», «список свадеб едет» и «свадьбы нет»', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const dealRoute = <Route path="/deal/:id" element={<Deal />} />
  const slotRoute = <Route path="/wedding/slot/:id" element={<SlotDetail />} />

  it('вошёл, свадьба на устройстве не записана, GET /weddings висит — «Загружаем…», а не «Войдите»', async () => {
    signedIn()
    serve(base({ '/weddings': PENDING }))
    const r = renderAt('/deal/d1', dealRoute)
    await waitFor(() => expect(text(r)).toContain('Загружаем…'), { timeout: 4000 })
    expect(text(r), 'вошедшему человеку предложено войти').not.toContain('Войдите, чтобы увидеть свою свадьбу')
  })

  it('то же на экране слота', async () => {
    signedIn()
    serve(base({ '/weddings': PENDING }))
    const r = renderAt('/wedding/slot/s1', slotRoute)
    await waitFor(() => expect(text(r)).toContain('Загружаем…'), { timeout: 4000 })
    expect(text(r)).not.toContain('Войдите, чтобы увидеть свою свадьбу')
  })

  it('вошёл, список свадеб пришёл пустым — «Свадьбы пока нет»', async () => {
    signedIn()
    serve(base({ '/weddings': [] }))
    const r = renderAt('/deal/d1', dealRoute)
    await waitFor(() => expect(text(r)).toContain('Свадьбы пока нет'), { timeout: 4000 })
    expect(text(r)).not.toContain('Войдите, чтобы увидеть свою свадьбу')
  })

  it('вошёл, список свадеб не пришёл — «Сервер недоступен», а не «Войдите» и не «свадьбы нет»', async () => {
    signedIn()
    serve(base({ '/weddings': DOWN }))
    const r = renderAt('/wedding/slot/s1', slotRoute)
    await waitFor(() => expect(text(r)).toContain('Сервер недоступен. Попробуйте позже'), { timeout: 4000 })
    expect(text(r)).not.toContain('Войдите, чтобы увидеть свою свадьбу')
    expect(text(r)).not.toContain('Свадьбы пока нет')
  })

  it('без входа — по-прежнему «Войдите» (контроль)', async () => {
    localStorage.clear()
    localStorage.setItem('tt_onboarded', '1')
    serve({})
    const r = renderAt('/deal/d1', dealRoute)
    await waitFor(() => expect(text(r)).toContain('Войдите, чтобы увидеть свою свадьбу'), { timeout: 4000 })
    expect(text(r)).not.toContain('Загружаем…')
  })
})

/* ── R3-03 (хвост): повторный вход после выхода — сверка заново ─────────── */

/*
 * Выход сбрасывает сверку в `idle`, а эффект сверки — один на запуск: после
 * повторного входа без свадьбы стор оставался в `idle` навсегда, и экраны
 * слота, сделки и главная обещали «Загружаем…» без запроса в пути (FIX-FE-E
 * §4 п. 3). Вход отдаёт стору принятый список — сверка закрывается им.
 */
function SessionProbe() {
  const store = useStore()
  return (
    <>
      <button onClick={() => { localStorage.removeItem('tt_auth'); store.forgetSession() }}>выйти</button>
      <button onClick={() => { localStorage.setItem('tt_auth', JSON.stringify(TOKENS)); store.adoptWeddings([]) }}>войти без свадьбы</button>
    </>
  )
}

describe('R3-03 (хвост): после выхода и повторного входа без свадьбы экран сделки говорит «Свадьбы пока нет», а не «Загружаем…»', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('выйти → войти (список пуст) → «Свадьбы пока нет»', async () => {
    couple()
    serve(base({ '/deals/d1': { __status: 404, body: { code: 'not_found', message: 'нет' }, headers: {} } }))
    const r = renderAt('/deal/d1', <Route path="/deal/:id" element={<><SessionProbe /><Deal /></>} />)
    await waitFor(() => expect(text(r)).not.toContain('Загружаем…'), { timeout: 4000 })
    fireEvent.click(screen.getByText('выйти'))
    await waitFor(() => expect(text(r)).toContain('Войдите, чтобы увидеть свою свадьбу'), { timeout: 4000 })
    fireEvent.click(screen.getByText('войти без свадьбы'))
    await waitFor(() => expect(text(r)).toContain('Свадьбы пока нет'), { timeout: 4000 })
    expect(text(r), 'вошёл заново, список принят пустым — а экран ждёт сверку, которой не будет').not.toContain('Загружаем…')
  })
})

/* ── R3-04: включение push при устанавливающемся воркере ───────────────── */

describe('R3-04: включение push, когда service worker зарегистрирован, но ещё ставится', () => {
  beforeEach(() => {
    signedIn()
    vi.stubEnv('VITE_VAPID_PUBLIC_KEY', 'BAbc123_-key')
    vi.useFakeTimers()
    vi.stubGlobal('PushManager', function PushManager() { /* признак поддержки */ })
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: async () => 'granted' })
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); Reflect.deleteProperty(navigator, 'serviceWorker') })

  const subscription = {
    endpoint: 'https://push.example/abc',
    toJSON: () => ({ endpoint: 'https://push.example/abc', keys: { p256dh: 'p256', auth: 'auth' } }),
    unsubscribe: async () => true,
  }
  const pushManager = { getSubscription: async () => null, subscribe: async () => subscription }
  const INSTALLING = 'Приложение ещё устанавливается — попробуйте через несколько секунд'

  it('воркер активируется через 100 мс — подписка проходит и уходит на сервер', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        ready: new Promise(resolve => setTimeout(() => resolve({ active: {}, pushManager }), 100)),
        getRegistration: async () => ({ active: null, installing: {}, pushManager }),
      },
      configurable: true,
    })
    const calls = serve(base({ '/users/me/push-subscriptions': {} }))
    const outcome = enableDevicePush('AQID').then(() => 'ok', (e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(100)
    expect(await outcome, 'регистрация есть, воркер ставится — а ответ «не зарегистрирован»').toBe('ok')
    expect(posts(calls, '/users/me/push-subscriptions').length).toBe(1)
  })

  it('воркер так и не активировался — за 3 с ответ «ещё устанавливается», а не «не зарегистрирован»', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        ready: new Promise(() => {}),
        getRegistration: async () => ({ active: null, installing: {}, pushManager }),
      },
      configurable: true,
    })
    const calls = serve(base())
    const outcome = enableDevicePush('AQID').then(() => 'ok', (e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(3000)
    expect(await outcome).toBe(INSTALLING)
    expect(posts(calls, '/users/me/push-subscriptions').length).toBe(0)
  })
})
