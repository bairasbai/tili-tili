// @vitest-environment jsdom
/*
 * Ревью старого кода, домены Д4/Д5 (каталог, карточка подрядчика, сравнение,
 * день X, план Б, «после свадьбы», кабинет подрядчика, калькулятор, вдохновение).
 *
 * Классы дыр, ради которых написан файл:
 *  — «null» буквами: сервер прячет рейтинг до третьего отзыва, а экраны
 *    ветвились по числу отзывов и печатали «★ null (2)» (D5-02);
 *  — первая страница выдаётся за весь каталог: «30 рядом» при 2008 анкетах,
 *    «рекомендованные» при sort=rating, дочитать нельзя (D5-05, D5-26а);
 *  — кнопка, которая молча не делает ничего: «Написать» без catch (D5-15);
 *  — суммы в сто раз меньше: рубли напечатаны как копейки (D5-06, D5-07);
 *  — тексты-обещания: «гости получили новую точку сбора», «тайминг пересобран»,
 *    «у водителя в приложении», «отзывы — только от пар», «по Тилю» (D4-07,
 *    D5-18, D5-24);
 *  — экран, который не обновляется: день X со снятым один раз «сейчас» (D4-13);
 *  — форма, которую сервер отвергнет: отзыв вне окна 14 дней (D4-26);
 *  — своё среднее вместо серверного рейтинга в кабинете (D5-17); подписи денег
 *    кабинета под новую семантику сервера (D5-08); hex вместо токенов и
 *    компонент внутри компонента (D5-27, D4-22).
 *
 * Проверяется то, что ушло на сервер и что видно на экране, а не то, что
 * нарисовал обработчик.
 */
import { render, cleanup, waitFor, fireEvent, screen, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import App from '@/App'
import { saveGuestToken } from '@/lib/api/guest'
import { saveTokens } from '@/lib/api/client'
import { StoreProvider, useStore } from '@/lib/store'
import { projectFile } from '@/test/projectFiles'

type Routes = Record<string, unknown>
type Call = { method: string; path: string; url: string; body: unknown }

/* Сеть падает на этом адресе: `TypeError` — то, что бросает настоящий fetch. */
const DOWN = Symbol('down')

/** Ответ со своим кодом: отказ по правам, лимит частоты и прочие честные не-200. */
const withStatus = (status: number, code: string, message: string) =>
  ({ __status: status, body: { error: { code, message } } })

function isStatus(v: unknown): v is { __status: number; body: unknown } {
  return typeof v === 'object' && v !== null && '__status' in v
}

/*
 * Сеть по таблице плюс журнал вызовов (приём из `audit25.test.tsx`): ключ —
 * путь без `/api` и без строки запроса. Ответ может быть функцией от вызова —
 * так вторая страница отличается от первой по `cursor=` в адресе.
 */
function serve(routes: Routes): Call[] {
  const calls: Call[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const full = String(input).replace(/^\/api/, '')
    const path = full.split('?')[0] ?? ''
    let body: unknown = null
    try { body = init?.body ? JSON.parse(String(init.body)) : null } catch { body = init?.body }
    calls.push({ method: init?.method ?? 'GET', path, url: full, body })
    if (!(path in routes)) return Promise.resolve(json({ error: { code: 'not_found', message: `нет ответа для ${path}` } }, 404))
    const stored = routes[path]
    const reply = typeof stored === 'function' ? (stored as (c: Call) => unknown)(calls[calls.length - 1]!) : stored
    return Promise.resolve(reply).then(value => {
      if (value === DOWN) throw new TypeError('Failed to fetch')
      return isStatus(value) ? json(value.body, value.__status) : json(value)
    })
  }))
  return calls
}

async function open(route: string, settled: string) {
  const r = render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>)
  await waitFor(() => expect(r.container.querySelector('[data-testid="route-loading"]')).toBeNull(), { timeout: 4000 })
  await waitFor(() => expect(r.container.textContent ?? '').toContain(settled), { timeout: 4000 })
  return r
}

/** Intl разделяет разряды неразрывным пробелом — приводим к обычному. */
const NARROW = String.fromCharCode(160, 8239)
const plain = (s: string) => s.replace(new RegExp('[' + NARROW + ']', 'g'), ' ')

/** Пара с одной свадьбой: вошли, свадьба и дата выбраны, онбординг пройден. */
const couple = () => {
  localStorage.clear()
  localStorage.setItem('tt_onboarded', '1')
  localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'a', refreshToken: 'r' }))
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  localStorage.setItem('tt_wedding_date', JSON.stringify('2027-06-14'))
}

/** Подрядчик без свадьбы на устройстве: кабинет читает только свои пути. */
const vendorUser = () => {
  localStorage.clear()
  localStorage.setItem('tt_onboarded', '1')
  localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'a', refreshToken: 'r' }))
}

const WEDDING = { id: 'w1', title: 'Аня ♥ Боря', date: '2027-06-14', city: { name: 'Уфа' }, tz: 'Asia/Yekaterinburg' }
const ME = { id: 'u1', name: 'Аня', phone: '+79990000000', push: {}, quietHours: null }

const BASE: Routes = {
  '/weddings': [WEDDING],
  '/weddings/w1': WEDDING,
  '/weddings/w1/slots': [],
  '/notifications': [],
  '/me/favorites': [],
  '/users/me': ME,
}

const CATS = [{ id: 'photo', title: 'Фотограф', icon: '📷' }]

const vendor = (over: Record<string, unknown> = {}) => ({
  id: 'v1', name: 'Фотостудия Свет', categoryId: 'photo', city: 'Уфа', verified: false, hasVideo: false,
  priceFrom: { amount: 5_000_000, currency: 'RUB' }, rating: null as number | null, reviewsCount: 0,
  ...over,
})

const DETAIL = {
  ...vendor(), about: 'Снимаем свадьбы', phone: null,
  gallery: [], packages: [{ name: 'Базовый', price: { amount: 5_000_000, currency: 'RUB' }, includes: [] }],
}

/** Всё, что читает карточка подрядчика `v1`. */
const detailRoutes = (detail: Record<string, unknown> = DETAIL): Routes => ({
  ...BASE,
  '/catalog/categories': CATS,
  '/catalog/vendors/v1': detail,
  '/catalog/vendors/v1/availability': { busyDates: [] },
  '/catalog/vendors/v1/reviews': { items: [] },
  '/catalog/vendors': { items: [] },
})

/* ── D5-02. Рейтинг спрятан до третьего отзыва — на экране не «null» ────── */

describe('избранное и выбор анкет для сравнения', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const first = vendor()
  const second = vendor({ id: 'v2', name: 'Второй фотограф' })

  it('один DELETE сразу обновляет счётчик, после повторного входа показывает серверный список', async () => {
    let rows = [first, second]
    let settle!: (value: unknown) => void
    const pending = new Promise(resolve => { settle = resolve })
    const calls = serve({
      ...BASE, '/catalog/categories': CATS, '/me/favorites': () => rows,
      '/me/favorites/v1': () => pending,
    })
    const view = await open('/favorites', second.name)
    expect(screen.getByText('Сохранено: 2')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Выбрать для сравнения' }).getAttribute('href')).toBe('/compare')
    const remove = screen.getByRole('button', { name: 'Убрать из избранного', description: first.name })
    remove.focus()
    fireEvent.click(remove)
    expect(screen.queryByText(first.name)).toBeNull()
    expect(screen.getByText('Сохранено: 1')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Избранное' }))
    expect(calls.filter(call => call.path === '/me/favorites/v1').map(call => call.method)).toEqual(['DELETE'])
    rows = [second]
    await act(async () => { settle({}) })
    await screen.findByText('Сохранено: 1')
    view.unmount()
    await open('/favorites', second.name)
    expect(screen.queryByText(first.name)).toBeNull()
    expect(screen.getByRole('link', { name: 'Найти ещё специалиста' }).getAttribute('href')).toBe('/search/photo')
  })

  it('при отказе возвращает строку и объясняет исход без повторной записи', async () => {
    const calls = serve({
      ...BASE, '/catalog/categories': CATS, '/me/favorites': [first],
      '/me/favorites/v1': withStatus(503, 'unavailable', 'Учебный отказ'),
    })
    await open('/favorites', first.name)
    fireEvent.click(screen.getByRole('button', { name: 'Убрать из избранного' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось убрать из избранного')
    expect(screen.getByText(first.name)).toBeTruthy()
    expect(screen.getByText('Сохранено: 1')).toBeTruthy()
    expect(calls.filter(call => call.path === '/me/favorites/v1').map(call => call.method)).toEqual(['DELETE'])
  })

  it('результат удаления старого аккаунта не меняет экран нового', async () => {
    let rows = [first]
    let settle!: (value: unknown) => void
    const pending = new Promise(resolve => { settle = resolve })
    const calls = serve({
      ...BASE, '/catalog/categories': CATS, '/me/favorites': () => rows,
      '/me/favorites/v1': () => pending,
    })
    await open('/favorites', first.name)
    fireEvent.click(screen.getByRole('button', { name: 'Убрать из избранного' }))
    rows = [second]
    await act(async () => { saveTokens({ accessToken: 'b', refreshToken: 'other-refresh' }) })
    await screen.findByText(second.name)
    await act(async () => { settle(withStatus(503, 'unavailable', 'Старый запрос')) })
    expect(screen.queryByText(first.name)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText(second.name)).toBeTruthy()
    expect(calls.filter(call => call.path === '/me/favorites/v1').map(call => call.method)).toEqual(['DELETE'])
  })

  it('поздняя начальная загрузка не возвращает удалённую отметку в общий кэш', async () => {
    localStorage.setItem('tt_fav', JSON.stringify(['v1']))
    let settle!: (value: unknown) => void
    const startup = new Promise(resolve => { settle = resolve })
    const calls = serve({ ...BASE, '/me/favorites': () => startup, '/me/favorites/v1': {} })
    function FavoriteProbe() {
      const store = useStore()
      return <>
        <output data-testid="favorite-cache">{store.favorites.join(',')}</output>
        <button onClick={() => { void store.toggleFav('v1', true) }}>Проверить снятие</button>
      </>
    }
    render(<StoreProvider><FavoriteProbe /></StoreProvider>)
    await waitFor(() => expect(calls.some(call => call.path === '/me/favorites')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Проверить снятие' }))
    expect(screen.getByTestId('favorite-cache').textContent).toBe('')
    await act(async () => { settle([first, second]) })
    expect(screen.getByTestId('favorite-cache').textContent).toBe('v2')
    expect(calls.filter(call => call.path === '/me/favorites/v1').map(call => call.method)).toEqual(['DELETE'])
  })

  it('с одной анкетой предлагает вернуться в ту же категорию вместо пустой таблицы', async () => {
    const calls = serve({ ...BASE, '/catalog/categories': CATS, '/me/favorites': [first] })
    await open('/compare?cat=photo', first.name)
    expect(screen.getByRole('link', { name: 'Найти ещё специалиста' }).getAttribute('href')).toBe('/search/photo')
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
    expect(calls.some(call => call.path === '/catalog/vendors/v1')).toBe(false)
  })

  it('с пустой категорией оставляет путь в каталог', async () => {
    serve({ ...BASE, '/catalog/categories': CATS })
    await open('/compare?cat=photo', 'В этой категории пока некого сравнивать')
    expect(screen.getByRole('link', { name: 'Открыть каталог' }).getAttribute('href')).toBe('/search/photo')
  })
})

describe('первый поиск категорий и анкет', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('одна буква фильтрует категории и объясняет порог поиска по имени', async () => {
    const calls = serve({ ...BASE, '/catalog/categories': [...CATS, { id: 'cake', title: 'Торт' }] })
    await open('/search', 'Фотограф')
    const field = screen.getByRole('searchbox', { name: 'Поиск специалистов' })
    fireEvent.change(field, { target: { value: ' ф ' } })
    expect(screen.getByRole('button', { name: 'Фотограф' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Торт' })).toBeNull()
    expect(screen.getByText('Для поиска по имени введите ещё один символ.')).toBeTruthy()
    expect(calls.filter(call => call.path === '/catalog/vendors')).toHaveLength(0)
  })

  it('различает задержку, сбой и пустой ответ; очистка не возвращает прежнюю выдачу', async () => {
    let complete!: (value: unknown) => void
    const old = new Promise(resolve => { complete = resolve })
    let retry = 0
    const calls = serve({
      ...BASE, '/catalog/categories': CATS,
      '/catalog/vendors': ({ url }: Call) => {
        const query = new URL(url, 'https://fixture.invalid').searchParams
        if (query.get('q') === 'старый') return old
        if (++retry === 1) return DOWN
        return { items: [] }
      },
    })
    await open('/search', 'Фотограф')
    const field = screen.getByRole('searchbox', { name: 'Поиск специалистов' })
    fireEvent.change(field, { target: { value: 'старый' } })
    await screen.findByText('Ищем подрядчиков…')
    expect(screen.queryByText('Ничего не нашлось')).toBeNull()
    const first = calls.find(call => call.path === '/catalog/vendors')!
    const filters = new URL(first.url, 'https://fixture.invalid').searchParams
    expect(filters.get('q')).toBe('старый')
    expect(filters.get('date')).toBe(WEDDING.date)
    expect(filters.get('limit')).toBe('5')
    fireEvent.click(screen.getByRole('button', { name: 'Очистить поиск' }))
    await act(async () => { complete({ items: [vendor({ name: 'Старая студия' })] }) })
    expect(screen.queryByText('Старая студия')).toBeNull()
    expect(screen.getByRole('button', { name: 'Фотограф' })).toBeTruthy()
    fireEvent.change(field, { target: { value: 'новый' } })
    expect((await screen.findByRole('alert')).textContent).toContain('Сервер недоступен')
    expect(screen.queryByText('Ничего не нашлось')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    await screen.findByText('Ничего не нашлось')
    expect(retry).toBe(2)
  })

  it('возвращает прежний запрос и фокус анкеты после свежей выдачи', async () => {
    const calls = serve({ ...detailRoutes(), '/catalog/vendors': { items: [vendor()] } })
    await open('/search', 'Фотограф')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск специалистов' }), { target: { value: 'Свет' } })
    const vendorButton = () => screen.getByRole('button', { name: /^Фотостудия Свет/ })
    fireEvent.click(await screen.findByRole('button', { name: /^Фотостудия Свет/ }))
    await screen.findByText('Снимаем свадьбы')
    const priorHistory = window.history.state
    window.history.replaceState({ idx: 1 }, '')
    try { fireEvent.click(screen.getByRole('button', { name: 'Назад' })) }
    finally { window.history.replaceState(priorHistory, '') }
    await waitFor(() => expect(document.activeElement).toBe(vendorButton()))
    expect((screen.getByRole('searchbox', { name: 'Поиск специалистов' }) as HTMLInputElement).value).toBe('Свет')
    const searches = calls.filter(call => call.path === '/catalog/vendors' && new URL(call.url, 'https://fixture.invalid').searchParams.get('q') === 'Свет')
    expect(searches).toHaveLength(2)
  })

  it('после смены аккаунта не восстанавливает прежний запрос из истории', async () => {
    serve({ ...detailRoutes(), '/catalog/vendors': { items: [vendor()] } })
    await open('/search', 'Фотограф')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск специалистов' }), { target: { value: 'Свет' } })
    fireEvent.click(await screen.findByRole('button', { name: /^Фотостудия Свет/ }))
    await screen.findByText('Снимаем свадьбы')
    await act(async () => { saveTokens({ accessToken: 'b', refreshToken: 'another-search-session' }) })
    const priorHistory = window.history.state
    window.history.replaceState({ idx: 1 }, '')
    try { fireEvent.click(screen.getByRole('button', { name: 'Назад' })) }
    finally { window.history.replaceState(priorHistory, '') }
    const field = await screen.findByRole('searchbox', { name: 'Поиск специалистов' }) as HTMLInputElement
    expect(field.value).toBe('')
    expect(screen.queryByText('Фотостудия Свет')).toBeNull()
  })

  it('составной ввод не отправляет промежуточное слово', async () => {
    const calls = serve({ ...BASE, '/catalog/categories': CATS, '/catalog/vendors': { items: [] } })
    await open('/search', 'Фотограф')
    const field = screen.getByRole('searchbox', { name: 'Поиск специалистов' })
    fireEvent.compositionStart(field)
    fireEvent.change(field, { target: { value: 'po' } })
    expect(calls.filter(call => call.path === '/catalog/vendors')).toHaveLength(0)
    fireEvent.change(field, { target: { value: '写真' } })
    fireEvent.compositionEnd(field, { data: '写真' })
    await waitFor(() => expect(calls.filter(call => call.path === '/catalog/vendors')).toHaveLength(1))
    const query = new URL(calls.find(call => call.path === '/catalog/vendors')!.url, 'https://fixture.invalid').searchParams
    expect(query.get('q')).toBe('写真')
  })
})

describe('рейтинг null при отзывах: слова, а не «null»', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('карточка в выдаче: «2 отзыва · оценка с третьего»', async () => {
    serve({ ...BASE, '/catalog/categories': CATS, '/catalog/vendors': { items: [vendor({ rating: null, reviewsCount: 2 })] } })
    const r = await open('/search/photo', 'Фотостудия Свет')
    const text = r.container.textContent ?? ''
    expect(text).not.toMatch(/null/)
    expect(text).toContain('2 отзыва · оценка с третьего')
    expect(text).not.toContain('Новый на платформе')
  })

  it('карточка в выдаче: рейтинг пришёл — звезда и число (контроль)', async () => {
    serve({ ...BASE, '/catalog/categories': CATS, '/catalog/vendors': { items: [vendor({ rating: 4.9, reviewsCount: 47 })] } })
    const r = await open('/search/photo', 'Фотостудия Свет')
    expect(r.container.textContent ?? '').toContain('★ 4.9 (47)')
  })

  it('анкета: «2 отзыва · оценка с третьего», без пустой звезды', async () => {
    serve(detailRoutes({ ...DETAIL, rating: null, reviewsCount: 2 }))
    const r = await open('/vendor/v1', 'Снимаем свадьбы')
    const text = r.container.textContent ?? ''
    expect(text).not.toMatch(/null/)
    expect(text).toContain('2 отзыва · оценка с третьего')
    expect(text).not.toContain('★  ·')
  })

  it('анкета: 21 отзыв склоняется (контроль)', async () => {
    serve(detailRoutes({ ...DETAIL, rating: 4.7, reviewsCount: 21 }))
    const r = await open('/vendor/v1', 'Снимаем свадьбы')
    expect(r.container.textContent ?? '').toContain('★ 4.7 · 21 отзыв')
    expect(r.container.textContent ?? '').not.toContain('21 отзывов')
  })

  it('сравнение: клетка рейтинга без «null»', async () => {
    const second = vendor({ id: 'v2', name: 'Второй фотограф', rating: 4.8, reviewsCount: 5 })
    serve({
      ...BASE,
      '/me/favorites': [vendor({ rating: null, reviewsCount: 2 }), second],
      '/catalog/categories': CATS,
      '/catalog/vendors/v1': { ...DETAIL, rating: null, reviewsCount: 2 },
      '/catalog/vendors/v2': { ...DETAIL, ...second, packages: [] },
    })
    const r = await open('/compare?cat=photo', 'Выберите двух или трёх подрядчиков из избранного')
    fireEvent.click(screen.getByLabelText('Фотостудия Свет'))
    fireEvent.click(screen.getByLabelText('Второй фотограф'))
    await waitFor(() => expect(screen.getAllByText('Фотостудия Свет').length).toBe(2))
    const text = r.container.textContent ?? ''
    expect(text).not.toMatch(/null/)
    expect(text).toContain('2 отзыва')
  })

  it('сравнение показывает ставку за час и за смену отдельно от цены пакета', async () => {
    const second = vendor({ id: 'v2', name: 'Второй фотограф' })
    const packagePrice = { amount: 2_400_000, currency: 'RUB' }
    serve({
      ...BASE,
      '/me/favorites': [vendor(), second],
      '/catalog/categories': CATS,
      '/catalog/vendors/v1': { ...DETAIL, packages: [{
        id: 'p1', name: 'Пакет со ставкой за час', price: packagePrice, includes: [],
        comparisonRate: { amount: 300_000, currency: 'RUB', unit: 'hour' },
      }] },
      '/catalog/vendors/v2': { ...DETAIL, ...second, packages: [{
        id: 'p2', name: 'Пакет со ставкой за смену', price: packagePrice, includes: [],
        comparisonRate: { amount: 1_800_000, currency: 'RUB', unit: 'shift' },
      }] },
    })
    await open('/compare?cat=photo', 'Выберите двух или трёх подрядчиков из избранного')
    fireEvent.click(screen.getByLabelText('Фотостудия Свет'))
    fireEvent.click(screen.getByLabelText('Второй фотограф'))
    await screen.findByText(/3\s*000\s*₽ за час/)
    expect(screen.getByText(/18\s*000\s*₽ за смену/)).toBeTruthy()
    expect(screen.getAllByText(/24\s*000\s*₽ за пакет/)).toHaveLength(2)
  })
})

/* ── D5-05. Список категории дочитывается по курсору, подзаголовок честный ── */

const page = (n: number, from: number) =>
  Array.from({ length: n }, (_, i) => vendor({ id: `v${from + i}`, name: `Анкета ${from + i}` }))

describe('список категории: «Показать ещё» по курсору', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const paged = (c: Call) => c.url.includes('cursor=c2')
    ? { items: page(5, 31), nextCursor: null }
    : { items: page(30, 1), nextCursor: 'c2' }

  it('первая страница не выдаётся за весь каталог; кнопка дочитывает по nextCursor', async () => {
    const calls = serve({ ...BASE, '/catalog/categories': CATS, '/catalog/vendors': paged })
    const r = await open('/search/photo', 'Анкета 30')
    let text = r.container.textContent ?? ''
    expect(text).not.toContain('30 рядом')
    expect(text).not.toContain('рекомендованные')
    expect(text).toContain('первые 30')
    /* Подпись сортировки — по фактическому параметру запроса. */
    expect(text).toContain('сортировка: по рейтингу')
    expect(calls.some(c => c.path === '/catalog/vendors' && c.url.includes('sort=rating'))).toBe(true)

    fireEvent.click(screen.getByText('Показать ещё'))
    await waitFor(() => expect(r.container.textContent ?? '').toContain('Анкета 35'))
    expect(calls.some(c => c.path === '/catalog/vendors' && c.url.includes('cursor=c2'))).toBe(true)
    text = r.container.textContent ?? ''
    /* Все 35 на экране, курсора больше нет — теперь число честное. */
    expect(text).toContain('Анкета 1')
    expect(text).toContain('35 рядом')
    expect(screen.queryByText('Показать ещё')).toBeNull()
  })

  it('чип «до 100 тыс ₽» — сортировка подписана «сначала дешевле»', async () => {
    const calls = serve({ ...BASE, '/catalog/categories': CATS, '/catalog/vendors': paged })
    const r = await open('/search/photo', 'Анкета 30')
    fireEvent.click(screen.getByText('до 100 тыс ₽'))
    await waitFor(() => expect(calls.some(c => c.path === '/catalog/vendors' && c.url.includes('sort=price_asc'))).toBe(true))
    await waitFor(() => expect(r.container.textContent ?? '').toContain('сортировка: сначала дешевле'))
    expect(r.container.textContent ?? '').not.toContain('рекомендованные')
  })

  it('includes the date, budget and rating in one catalogue request', async () => {
    const calls = serve({ ...BASE, '/catalog/categories': CATS, '/catalog/vendors': paged })
    await open('/search/photo', 'Анкета 30')
    const latest = () => new URL(calls.filter(call => call.path === '/catalog/vendors').at(-1)!.url, 'http://fixture.invalid').searchParams
    fireEvent.click(screen.getByRole('button', { name: 'до 100 тыс ₽' }))
    await waitFor(() => expect(latest().get('priceMax')).toBe('10000000'))
    fireEvent.click(screen.getByRole('button', { name: 'Рейтинг 4.8+' }))
    await waitFor(() => expect([...latest().entries()]).toEqual(expect.arrayContaining([
      ['date', WEDDING.date], ['priceMax', '10000000'], ['ratingMin', '4.8'],
    ])))
    const threeFilters = () => ['date', 'priceMax', 'ratingMin'].map(key => latest().get(key))
    fireEvent.click(screen.getByRole('button', { name: /^На дату/ }))
    await waitFor(() => expect(threeFilters()).toEqual([null, '10000000', '4.8']))
    fireEvent.click(screen.getByRole('button', { name: /^На дату/ }))
    await waitFor(() => expect(threeFilters()).toEqual([WEDDING.date, '10000000', '4.8']))
    fireEvent.click(screen.getByRole('button', { name: 'до 100 тыс ₽' }))
    await waitFor(() => expect(threeFilters()).toEqual([WEDDING.date, null, '4.8']))
    fireEvent.click(screen.getByRole('button', { name: 'Рейтинг 4.8+' }))
    await waitFor(() => expect(threeFilters()).toEqual([WEDDING.date, null, null]))
  })

  it('restores the same combined query on returning from a vendor profile', async () => {
    const calls = serve({ ...detailRoutes(), '/catalog/vendors': paged })
    await open('/search/photo', 'Анкета 30')
    fireEvent.click(screen.getByRole('button', { name: 'до 100 тыс ₽' }))
    fireEvent.click(screen.getByRole('button', { name: 'Рейтинг 4.8+' }))
    const latestList = () => calls.filter(call => call.path === '/catalog/vendors').at(-1)!.url
    await waitFor(() => expect(latestList()).toContain('ratingMin=4.8'))
    const selectedQuery = latestList()
    expect(selectedQuery).toContain('priceMax=10000000')
    expect(selectedQuery).toContain(`date=${WEDDING.date}`)
    fireEvent.click(await screen.findByText('Анкета 1'))
    await screen.findByText('Снимаем свадьбы')
    const state = vi.spyOn(window.history, 'state', 'get').mockReturnValue({ idx: 1 })
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
    } finally {
      state.mockRestore()
    }
    await screen.findByText('Анкета 1')
    expect(latestList()).toBe(selectedQuery)
    for (const name of [/^На дату/, 'до 100 тыс ₽', 'Рейтинг 4.8+']) {
      expect(screen.getByRole('button', { name }).getAttribute('aria-pressed')).toBe('true')
    }
  })



  it('показывает только полученное фото анкеты и сохраняет данные строки при недоступном изображении', async () => {
    const cover = '/proof/authorized-portfolio.webp'
    serve({
      ...BASE,
      '/catalog/categories': CATS,
      '/catalog/vendors': { items: [
        vendor({ id: 'v-photo', name: 'Анкета с фото', photoUrl: cover }),
        vendor({ id: 'v-text', name: 'Анкета без фото', photoUrl: null, city: 'Казань' }),
      ], nextCursor: null },
    })
    const { container } = await open('/search/photo', 'Анкета с фото')
    const images = container.querySelectorAll<HTMLImageElement>('img[src]')
    expect(Array.from(images).map(image => image.getAttribute('src'))).toEqual([cover])
    const plainRow = screen.getByRole('button', { name: /^Анкета без фото/ })
    expect(plainRow.textContent).toContain('Казань')
    fireEvent.error(images[0]!)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('button', { name: /^Анкета с фото/ })).toBeTruthy()
  })

  it('показывает согласованные с запросом город, дату и условия при свёрнутых фильтрах', async () => {
    const calls = serve({ ...BASE, '/catalog/categories': CATS, '/catalog/vendors': paged })
    await open('/search/photo', 'Анкета 30')
    fireEvent.click(screen.getByRole('button', { name: 'С видео' }))
    fireEvent.click(screen.getByRole('button', { name: 'до 100 тыс ₽' }))
    fireEvent.click(screen.getByRole('button', { name: 'Фильтры' }))
    const summary = screen.getByRole('region', { name: 'Условия поиска' })
    const latest = calls.filter(call => call.path === '/catalog/vendors').at(-1)!
    const actual = new URL(latest.url, 'http://fixture.invalid').searchParams
    expect(actual.get('city')).toBe('Уфа')
    expect(actual.get('date')).toBe(WEDDING.date)
    expect(actual.get('hasVideo')).toBe('true')
    expect(actual.get('priceMax')).toBe('10000000')
    expect(summary.textContent).toMatch(/Уфа.*14 июня/)
    expect(summary.textContent).toContain('С видео')
    expect(summary.textContent).toContain('до 100 тыс ₽')
    expect(screen.queryByRole('button', { name: 'С видео' })).toBeNull()
  })

  it.each([true, false])('восстанавливает место после свежего чтения второй страницы, исходная анкета ещё есть: %s', async stays => {
    let firstLoads = 0
    const selected = page(1, 31)[0]!
    const replacement = page(1, 32)[0]!
    const calls = serve({
      ...detailRoutes(),
      '/catalog/vendors/v31': { ...DETAIL, ...selected },
      '/catalog/vendors': (call: Call) => {
        const query = new URL(call.url, 'http://fixture.invalid').searchParams
        if (query.get('hasVideo') !== 'true') return { items: [], nextCursor: null }
        const cursor = query.get('cursor')
        if (cursor === 'original-tail') return { items: [selected], nextCursor: null }
        if (cursor === 'fresh-tail') return { items: stays ? [selected] : [replacement], nextCursor: null }
        return { items: page(2, 1), nextCursor: ++firstLoads === 1 ? 'original-tail' : 'fresh-tail' }
      },
    })
    await open('/search/photo?video=1', 'Анкета 2')
    fireEvent.click(screen.getByRole('button', { name: 'Фильтры' }))
    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }))
    fireEvent.click(await screen.findByText('Анкета 31'))
    await screen.findByText('Снимаем свадьбы')
    const historyState = vi.spyOn(window.history, 'state', 'get').mockReturnValue({ idx: 1 })
    try { fireEvent.click(screen.getByRole('button', { name: 'Назад' })) }
    finally { historyState.mockRestore() }
    await screen.findByText(stays ? 'Анкета 31' : 'Анкета 32')
    const target = stays ? screen.getByRole('button', { name: /^Анкета 31/ })
      : screen.getByRole('region', { name: 'Результаты поиска' })
    await waitFor(() => expect(document.activeElement).toBe(target))
    const listQueries = calls.filter(call => call.path === '/catalog/vendors').map(call =>
      new URL(call.url, 'http://fixture.invalid').searchParams).filter(query => query.get('hasVideo') === 'true')
    expect(listQueries.map(query => query.get('cursor'))).toEqual([null, 'original-tail', null, 'fresh-tail'])
    expect(screen.queryByRole('button', { name: 'С видео' })).toBeNull()
  })

  it('recovers an empty combined search with one reset including radius and video', async () => {
    const calls = serve({ ...BASE, '/catalog/categories': CATS, '/catalog/vendors': (call: Call) => {
      const query = new URL(call.url, 'http://fixture.invalid').searchParams
      return { items: query.has('priceMax') && query.has('ratingMin') ? [] : page(1, 1), nextCursor: null }
    } })
    await open('/search/photo', 'Анкета 1')
    fireEvent.change(screen.getByRole('combobox', { name: 'Радиус поиска' }), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'С видео' }))
    fireEvent.click(screen.getByRole('button', { name: 'до 100 тыс ₽' }))
    fireEvent.click(screen.getByRole('button', { name: 'Рейтинг 4.8+' }))
    await screen.findByText('Под фильтр никто не подходит')
    expect(screen.queryByText('Анкета 1')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Фильтры' }))
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    await screen.findByText('Анкета 1')
    const final = new URL(calls.filter(call => call.path === '/catalog/vendors').at(-1)!.url, 'http://fixture.invalid').searchParams
    expect(['date', 'priceMax', 'ratingMin', 'hasVideo', 'cursor'].map(key => final.get(key))).toEqual([null, null, null, null, null])
    expect(final.get('sort')).toBe('rating')
    expect(final.get('radiusKm')).toBe('100')
  })

  it('keeps the Plan B date and city when resetting its optional filters', async () => {
    const calls = serve({ ...BASE, '/catalog/categories': CATS, '/catalog/vendors': paged })
    await open('/search/photo?replacementDate=2027-07-16&replacementCity=Казань&budget=1&rating=1&radius=50', 'Анкета 30')
    const date = screen.getByRole('button', { name: /^На дату/ }) as HTMLButtonElement
    expect(date.disabled).toBe(true)
    expect(date.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    await waitFor(() => {
      const final = new URL(calls.filter(call => call.path === '/catalog/vendors').at(-1)!.url, 'http://fixture.invalid').searchParams
      expect(['date', 'city', 'priceMax', 'ratingMin', 'radiusKm'].map(key => final.get(key))).toEqual(['2027-07-16', 'Казань', null, null, '100'])
    })
  })

  it('без второй страницы — число рядом и никакой кнопки (контроль)', async () => {
    serve({ ...BASE, '/catalog/categories': CATS, '/catalog/vendors': { items: page(3, 1), nextCursor: null } })
    const r = await open('/search/photo', 'Анкета 3')
    expect(r.container.textContent ?? '').toContain('3 рядом')
    expect(screen.queryByText('Показать ещё')).toBeNull()
  })

  it('отказ на второй странице — словами под кнопкой, первая страница остаётся', async () => {
    serve({
      ...BASE, '/catalog/categories': CATS,
      '/catalog/vendors': (c: Call) => c.url.includes('cursor=') ? withStatus(429, 'rate_limited', 'Слишком часто — подождите минуту') : { items: page(30, 1), nextCursor: 'c2' },
    })
    const r = await open('/search/photo', 'Анкета 30')
    fireEvent.click(screen.getByText('Показать ещё'))
    expect(await screen.findByText('Слишком часто — подождите минуту')).toBeTruthy()
    expect(r.container.textContent ?? '').toContain('Анкета 30')
    expect(screen.getByText('Показать ещё')).toBeTruthy()
  })

  it('при смене жанра и возврате к нему не добавляет запоздавшую страницу прежней выдачи', async () => {
    let finishOldPage!: (data: unknown) => void
    const oldPage = new Promise(resolve => { finishOldPage = resolve })
    let vocalReads = 0
    const artist = (name: string, artistGenre: string) => vendor({ id: 'artist-' + name, name, categoryId: 'show', artistGenre })
    const calls = serve({
      ...BASE, '/catalog/categories': [{ id: 'show', title: 'Шоу-программа / Артисты' }],
      '/catalog/vendors': (call: Call) => {
        const filters = new URL(call.url, 'http://test').searchParams
        const genre = filters.get('artistGenre')
        const cursor = filters.get('cursor')
        if (cursor === 'previous-vocal') return oldPage
        if (cursor === 'new-vocal') return { items: [artist('Свежая следующая страница', 'vocal')] }
        if (genre === 'vocal') return ++vocalReads === 1
          ? { items: [artist('Первый список вокала', 'vocal')], nextCursor: 'previous-vocal' }
          : { items: [artist('Обновлённый вокал', 'vocal')], nextCursor: 'new-vocal' }
        if (genre === 'folk') return { items: [artist('Народный ансамбль из выдачи', 'folk')] }
        return { items: [artist('Все опубликованные артисты', 'vocal')] }
      },
    })
    const r = await open('/search/show', 'Все опубликованные артисты')
    const genre = screen.getByLabelText('Жанр')
    fireEvent.change(genre, { target: { value: 'vocal' } })
    expect(await screen.findByText('Первый список вокала')).toBeTruthy()
    fireEvent.click(screen.getByText('Показать ещё'))
    expect(calls.some(call => call.url.includes('artistGenre=vocal') && call.url.includes('cursor=previous-vocal'))).toBe(true)

    fireEvent.change(genre, { target: { value: 'folk' } })
    expect(screen.queryByText('Показать ещё')).toBeNull()
    expect(await screen.findByText('Народный ансамбль из выдачи')).toBeTruthy()
    fireEvent.change(genre, { target: { value: 'vocal' } })
    expect(await screen.findByText('Обновлённый вокал')).toBeTruthy()
    await act(async () => { finishOldPage({ items: [artist('Устаревший хвост выдачи', 'vocal')] }) })
    expect(r.container.textContent).not.toContain('Устаревший хвост выдачи')
    fireEvent.click(screen.getByText('Показать ещё'))
    expect(await screen.findByText('Свежая следующая страница')).toBeTruthy()
  })
})

/* ── D5-15, D5-18, D5-26а. Карточка подрядчика ───────────────────────────── */

describe('карточка подрядчика: «Написать» с ошибкой словами, отзывы по курсору, честная карточка проверки', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('«Написать»: отказ сервера показывается под кнопкой, а не глотается', async () => {
    serve({ ...detailRoutes(), '/weddings': [{ ...WEDDING, role: 'couple' }], '/chats/vendor/v1': withStatus(429, 'rate_limited', 'Слишком часто — подождите минуту') })
    await open('/vendor/v1', 'Снимаем свадьбы')
    fireEvent.click(screen.getByText('Написать'))
    expect(await screen.findByText('Слишком часто — подождите минуту')).toBeTruthy()
  })

  it('«Проверен» не обещает «отзывы только от пар» — гости тоже пишут', async () => {
    serve(detailRoutes({ ...DETAIL, verified: true }))
    const r = await open('/vendor/v1', 'Проверен «Тили-тили»')
    const text = r.container.textContent ?? ''
    expect(text).not.toContain('Отзывы — только от пар после реальной сделки')
    expect(text).toContain('Отзывы пар — только после сделки; отзывы гостей отмечены отдельно')
  })

  const review = (i: number) =>
    ({ id: `r${i}`, source: 'couple', authorName: `Пара ${i}`, rating: 5, text: 'Всё отлично', createdAt: '2026-05-01T10:00:00.000Z', reply: null })
  const reviewsPaged = (c: Call) => c.url.includes('cursor=r2')
    ? { items: [11, 12, 13].map(review), nextCursor: null }
    : { items: Array.from({ length: 10 }, (_, i) => review(i + 1)), nextCursor: 'r2' }

  it('DES-B3-05: выбранный пакет и оценка отзыва доступны без действий бронирования', async () => {
    const second = { name: 'Расширенный', price: null, includes: [] }
    const calls = serve({ ...detailRoutes({ ...DETAIL, packages: [...DETAIL.packages, second] }), '/catalog/vendors/v1/reviews': { items: [review(1)], nextCursor: null } })
    await open('/vendor/v1', 'Пара 1')
    const first = screen.getByRole('button', { name: /Базовый/ })
    const next = screen.getByRole('button', { name: /Расширенный/ })
    expect(first.getAttribute('aria-pressed')).toBe('true')
    expect(next.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(next)
    expect(first.getAttribute('aria-pressed')).toBe('false')
    expect(next.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('img', { name: 'Рейтинг: 5/5' }).textContent).toBe('★★★★★')
    expect(calls.filter(c => c.method !== 'GET')).toHaveLength(0)
  })

  it('«47 отзывов» не обрывается на десяти: «Показать ещё отзывы» дочитывает по курсору', async () => {
    const calls = serve({ ...detailRoutes({ ...DETAIL, rating: 4.9, reviewsCount: 13 }), '/catalog/vendors/v1/reviews': reviewsPaged })
    const r = await open('/vendor/v1', 'Пара 10')
    expect(r.container.textContent ?? '').not.toContain('Пара 13')
    fireEvent.click(screen.getByText('Показать ещё отзывы'))
    await waitFor(() => expect(r.container.textContent ?? '').toContain('Пара 13'))
    expect(calls.some(c => c.path === '/catalog/vendors/v1/reviews' && c.url.includes('cursor=r2'))).toBe(true)
    expect(screen.queryByText('Показать ещё отзывы')).toBeNull()
  })
})

/* ── D5-19. Сравнение: только ручной выбор, без первых трёх и календаря ─── */

describe('сравнение по категории', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('категория фильтрует избранное, а таблица содержит ровно отмеченных', async () => {
    const first = vendor({ id: 'v1', name: 'Первый' })
    const second = vendor({ id: 'v2', name: 'Второй' })
    const third = vendor({ id: 'v3', name: 'Третий' })
    const calls = serve({
      ...BASE,
      '/me/favorites': [first, second, third],
      '/catalog/categories': CATS,
      '/catalog/vendors/v1': { ...DETAIL, ...first },
      '/catalog/vendors/v3': { ...DETAIL, ...third },
    })
    const r = await open('/compare?cat=photo', 'Выберите двух или трёх подрядчиков из избранного')
    expect(screen.queryAllByText('Открыть анкету')).toHaveLength(0)
    fireEvent.click(screen.getByLabelText('Третий'))
    fireEvent.click(screen.getByLabelText('Первый'))
    await waitFor(() => expect(screen.getAllByText('Открыть анкету')).toHaveLength(2))
    expect(screen.getAllByText('Первый')).toHaveLength(2)
    expect(screen.getAllByText('Второй')).toHaveLength(1)
    expect(screen.getAllByText('Третий')).toHaveLength(2)
    expect(r.container.textContent ?? '').not.toContain('первые 3 в выдаче')
    expect(calls.some(c => c.path.endsWith('/availability'))).toBe(false)
  })
})

/* ── D4-07. План Б — правда о том, что делает активация ───────────────────── */

const STRINGS = (src: string) => [...src.matchAll(/\bt\('((?:[^'\\]|\\.)*)'\)/g)].map(m => m[1]!)

describe('план Б говорит правду', () => {
  it('в строках Smart.tsx нет обещаний за код, которого нет', () => {
    const bad = ['пересобир', 'получили новую точку', 'получат новую точку', 'у водителя в приложении', 'Гости получают уведомление']
    const hits = STRINGS(projectFile('src/pages/Smart.tsx'))
      .flatMap(s => bad.filter(b => s.includes(b)).map(b => `«${b}» в «${s.slice(0, 60)}»`))
    expect(hits).toEqual([])
  })

  describe('экран после активации', () => {
    beforeEach(couple)
    afterEach(() => { cleanup(); vi.unstubAllGlobals() })

    it('показывает запись активации, очередь команды и ручной канал для гостей', async () => {
      serve({ ...BASE, '/weddings/w1/planb': {
        checklist: [], activatedAt: '2027-06-14T08:00:00.000Z', scenario: 'rain',
        delivery: { activationId: '11111111-1111-4111-8111-111111111111', guestsAffected: 2, inApp: 1,
          queued: 1, providerAccepted: 0, confirmedDelivered: null, read: 0 },
      } })
      const r = await open('/wedding/planb', 'План Б активирован')
      const text = r.container.textContent ?? ''
      expect(text).toContain('Ожидают Web Push')
      expect(text).toContain('Гостям сообщите сами')
      expect(text).toContain('Нет подтверждения')
      expect(text).not.toContain('пересобран')
      expect(text).not.toContain('гости получили')
    })
  })
})

/* ── D4-13. День X обновляется сам ───────────────────────────────────────── */

describe('день X: «сейчас» и тайминг перечитываются раз в минуту', () => {
  beforeEach(() => {
    couple()
    /* Таймеры и часы поддельные, но идут в реальном темпе: `waitFor` и ответы
       сети работают как обычно, а минуту можно перемотать одним вызовом. */
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2027-06-14T12:00:00.000Z'))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

  it('через 60 с блок «СЕЙЧАС» переходит к следующему событию, тайминг спрошен заново', async () => {
    const events = [
      { id: 'e1', name: 'Сборы', startsAt: '2027-06-14T11:00:00.000Z', endsAt: '2027-06-14T12:00:30.000Z' },
      { id: 'e2', name: 'Церемония', startsAt: '2027-06-14T12:00:30.000Z', endsAt: '2027-06-14T13:00:00.000Z' },
    ]
    const calls = serve({ ...BASE, '/weddings/w1/timeline': events, '/weddings/w1/planb': { checklist: [], activatedAt: null } })
    const setSpy = vi.spyOn(globalThis, 'setInterval')
    const clearSpy = vi.spyOn(globalThis, 'clearInterval')
    const r = await open('/dayx', 'Церемония')
    expect(r.container.textContent ?? '').toContain('СЕЙЧАССборы')
    const before = calls.filter(c => c.path === '/weddings/w1/timeline').length

    await act(async () => { vi.advanceTimersByTime(60_000) })

    await waitFor(() => expect(r.container.textContent ?? '').toContain('СЕЙЧАСЦеремония'))
    expect(calls.filter(c => c.path === '/weddings/w1/timeline').length).toBeGreaterThan(before)

    /* Ушли с экрана — минутный интервал снят: закрытый день X не должен жить
       в памяти и дёргать сервер до конца сессии. Ищем именно его — по шагу в
       минуту — и ждём, что при размонтировании снимут ровно этот номер. */
    const minute = setSpy.mock.calls.findIndex(c => c[1] === 60_000)
    expect(minute).toBeGreaterThanOrEqual(0)
    const id: unknown = setSpy.mock.results[minute]!.value
    cleanup()
    expect(clearSpy).toHaveBeenCalledWith(id)
    const after = calls.filter(c => c.path === '/weddings/w1/timeline').length
    await act(async () => { vi.advanceTimersByTime(120_000) })
    expect(calls.filter(c => c.path === '/weddings/w1/timeline').length).toBe(after)
    setSpy.mockRestore()
    clearSpy.mockRestore()
  })
})

/* ── D4-26. Отзыв пары — только в окне 14 дней от завершения сделки ──────── */

describe('гостевой альбом', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })


  it('после первого скана объясняет личное приглашение и открывает альбом только для верной пары', async () => {
    localStorage.clear()
    const card = 'A'.repeat(43)
    const allowedAlbum = '/join/synthetic-album/album'
    const wrongAlbum = '/join/another-wedding/album'
    const calls = serve({
      [allowedAlbum]: { uploadEnabled: true, photos: [] },
      [wrongAlbum]: withStatus(404, 'not_found', 'Карточка не найдена'),
    })
    await open('/invite/album#album=' + card, 'Фотоальбом гостей')
    const instruction = 'Откройте в этом браузере ссылку, которую прислала пара.'
    expect(screen.getByText(instruction)).toBeTruthy()
    expect(screen.getByText('В приглашении нажмите «Фотоальбом гостей» или отсканируйте QR ещё раз.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'К приглашению' })).toBeNull()
    expect(calls.filter(call => call.path.endsWith('/album'))).toHaveLength(0)

    act(() => saveGuestToken('another-wedding'))
    await waitFor(() => expect(calls.filter(call => call.path === wrongAlbum)).toHaveLength(1))
    expect(await screen.findByText(instruction)).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'К приглашению' })).toBeNull()
    expect(screen.queryByLabelText(/Выбрать фото для альбома/)).toBeNull()

    act(() => saveGuestToken('synthetic-album'))
    expect(await screen.findByLabelText(/Выбрать фото для альбома/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'К приглашению' }).getAttribute('href')).toBe('/invite')
    expect(calls.filter(call => call.path.endsWith('/album')).map(call => [
      call.path, new URLSearchParams(call.url.split('?')[1]).get('card'),
    ])).toEqual([[wrongAlbum, card], [allowedAlbum, card]])
    expect(screen.queryByText(instruction)).toBeNull()
  })

  it('объясняет нечитаемый QR отдельно и не запрашивает альбом даже с действующим приглашением', async () => {
    localStorage.clear()
    localStorage.setItem('tt_guest_token', 'synthetic-album')
    const calls = serve({ '/join/synthetic-album/album': { uploadEnabled: true, photos: [] } })
    await open('/invite/album#album=short', 'Фотоальбом гостей')
    expect(screen.getByRole('status').textContent).toContain('QR не удалось прочитать')
    expect(screen.queryByRole('link', { name: 'К приглашению' })).toBeNull()
    expect(screen.queryByLabelText(/Выбрать фото для альбома/)).toBeNull()
    expect(calls.filter(call => call.path.endsWith('/album'))).toHaveLength(0)
  })

  it('показывает форматы до выбора, а HEIC не отправляет на загрузку', async () => {
    localStorage.clear()
    localStorage.setItem('tt_guest_token', 'synthetic-album')
    const path = '/join/synthetic-album/album'
    const calls = serve({ [path]: { uploadEnabled: true, photos: [] } })
    await open('/invite/album', 'Фотоальбом гостей')
    const input = await screen.findByLabelText(/Выбрать фото для альбома/)
    const description = document.getElementById(input.getAttribute('aria-describedby') ?? '')
    expect(description?.textContent).toMatch(/JPEG, PNG или WebP до 10 МиБ/)

    fireEvent.change(input, { target: { files: [new File(['heic'], 'photo.HEIC', { type: 'image/heic' })] } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Согласен на публикацию/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Отправить фото' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/JPEG, PNG или WebP/)
    expect(calls.filter(call => call.path === path + '/uploads')).toHaveLength(0)
  })

  it('после перезагрузки показывает статус своих кадров от сервера и обновляет его', async () => {
    localStorage.clear()
    localStorage.setItem('tt_guest_token', 'synthetic-album')
    let pending = 2
    serve({ '/join/synthetic-album/album': () => ({ uploadEnabled: false, photos: [], unreviewedOwnPhotoCount: pending }) })
    const first = await open('/invite/album', 'Фотоальбом гостей')
    expect((await screen.findByText('Ваши фото пока не опубликованы')).parentElement?.textContent).toMatch(/2/)
    first.unmount()

    await open('/invite/album', 'Фотоальбом гостей')
    expect((await screen.findByText('Ваши фото пока не опубликованы')).parentElement?.textContent).toMatch(/2/)
    expect(screen.queryByAltText('Фотография из альбома')).toBeNull()
    expect(screen.getByText('Одобренных кадров пока нет')).toBeTruthy()
    pending = 0
    fireEvent(window, new Event('focus'))
    expect(await screen.findByText('Кадров пока нет')).toBeTruthy()
    expect(screen.queryByText('Ваши фото пока не опубликованы')).toBeNull()
  })

  it('отбрасывает запоздавший счётчик после смены гостевого приглашения', async () => {
    localStorage.clear()
    localStorage.setItem('tt_guest_token', 'synthetic-album')
    let release!: (value: unknown) => void
    const delayed = new Promise<unknown>(resolve => { release = resolve })
    const previousAlbum = '/join/synthetic-album/album'
    const calls = serve({
      [previousAlbum]: delayed,
      '/join/other-album/album': { uploadEnabled: true, photos: [] },
    })
    await open('/invite/album', 'Фотоальбом гостей')
    await waitFor(() => expect(calls.some(call => call.path === previousAlbum)).toBe(true))
    act(() => saveGuestToken('other-album'))
    expect(await screen.findByText('Кадров пока нет')).toBeTruthy()

    await act(async () => release({ uploadEnabled: true, photos: [], unreviewedOwnPhotoCount: 3 }))
    expect(screen.queryByText('Ваши фото пока не опубликованы')).toBeNull()
    expect(screen.getByText('Кадров пока нет')).toBeTruthy()
  })

  it.each([false, true])('скрывает старые кадры из истории и перечитывает альбом, по QR=%s', async isCard => {
    localStorage.clear()
    localStorage.setItem('tt_guest_token', 'synthetic-album')
    const card = 'A'.repeat(43)
    const path = '/join/synthetic-album/album'
    const route = isCard ? '/invite/album#album=' + card : '/invite/album'
    const oldUrl = 'https://example.test/old.webp'
    const currentUrl = 'https://example.test/current.webp'
    const current = { uploadEnabled: false, photos: [{ id: 'current', approved: true, url: currentUrl }] }
    let release!: (data: unknown) => void
    const response = new Promise<unknown>(resolve => { release = resolve })
    let reads = 0
    const calls = serve({ [path]: () => ++reads === 1
      ? { uploadEnabled: true, photos: [{ id: 'old', approved: true, url: oldUrl }] } : response })
    const title = 'Фотография из альбома'
    await open(route, 'Фотоальбом гостей')
    expect((await screen.findByRole('img', { name: title })).getAttribute('src')).toBe(oldUrl)
    expect(screen.getByRole('button', { name: 'Отправить фото' })).toBeTruthy()

    fireEvent(window, new Event('pagehide'))
    expect(screen.queryByRole('img', { name: title })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Отправить фото' })).toBeNull()
    const restored = new Event('pageshow')
    Object.defineProperty(restored, 'persisted', { value: true })
    fireEvent(window, restored)
    await waitFor(() => expect(calls.filter(call => call.path === path)).toHaveLength(2))
    expect(calls.filter(call => call.path === path).every(call =>
      isCard ? new URLSearchParams(call.url.split('?')[1]).get('card') === card : !call.url.includes('?'))).toBe(true)
    expect(screen.queryByRole('img', { name: title })).toBeNull()

    if (isCard) {
      await act(async () => release(withStatus(401, 'invalid_guest_token', 'Приглашение отозвано')))
      expect(await screen.findByText('Откройте в этом браузере ссылку, которую прислала пара.')).toBeTruthy()
      expect(screen.queryByRole('img', { name: title })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Отправить фото' })).toBeNull()
    } else {
      await act(async () => release(current))
      expect((await screen.findByRole('img', { name: title })).getAttribute('src')).toBe(currentUrl)
    }
  })

  it('сразу при возврате блокирует отправку из прежней формы', async () => {
    localStorage.clear()
    localStorage.setItem('tt_guest_token', 'synthetic-album')
    const path = '/join/synthetic-album/album'
    let reads = 0
    let release!: (data: unknown) => void
    const pending = new Promise<unknown>(resolve => { release = resolve })
    const calls = serve({
      [path]: () => ++reads === 1 ? { uploadEnabled: true, photos: [] } : pending,
      [path + '/uploads']: withStatus(401, 'invalid_guest_token', 'Приглашение отозвано'),
    })
    await open('/invite/album', 'Фотоальбом гостей')
    const form = (await screen.findByRole('button', { name: 'Отправить фото' })).closest('form')!
    fireEvent.change(screen.getByLabelText(/Выбрать фото для альбома/), {
      target: { files: [new File(['example'], 'sample.png', { type: 'image/png' })] },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /Согласен на публикацию/ }))
    act(() => {
      window.dispatchEvent(new Event('focus'))
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(calls.filter(call => call.method === 'POST' && call.path === path + '/uploads')).toHaveLength(0)
    await act(async () => release(withStatus(401, 'invalid_guest_token', 'Приглашение отозвано')))
    expect(await screen.findByText('Приглашение отозвано')).toBeTruthy()
  })

  it.each(['none', 'error', 'success'] as const)('не передаёт задержанный файл после реального отказа, второй ответ=%s', async overlapping => {
    localStorage.clear()
    localStorage.setItem('tt_guest_token', 'synthetic-album')
    const path = '/join/synthetic-album/album'
    const storage = 'https://objects.example.test/album'
    let reads = 0
    let rejectAccess!: (reply: unknown) => void
    let unavailable!: (reply: unknown) => void
    const denied = new Promise<unknown>(resolve => { rejectAccess = resolve })
    const later = new Promise<unknown>(resolve => { unavailable = resolve })
    let release!: (grant: unknown) => void
    const delayed = new Promise<unknown>(resolve => { release = resolve })
    const calls = serve({
      [path]: () => {
        reads++
        if (reads === 1) return { uploadEnabled: true, photos: [] }
        return reads === 2 ? denied : later
      },
      [path + '/uploads']: delayed,
      [storage]: {},
      [path + '/uploads/synthetic-id/complete']: withStatus(401, 'invalid_guest_token', 'Приглашение отозвано'),
    })
    await open('/invite/album', 'Фотоальбом гостей')
    const send = await screen.findByRole('button', { name: 'Отправить фото' })
    fireEvent.change(screen.getByLabelText(/Выбрать фото для альбома/), {
      target: { files: [new File(['photo'], 'sample.png', { type: 'image/png' })] },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /Согласен на публикацию/ }))
    fireEvent.click(send)
    await waitFor(() => expect(calls.filter(call => call.path === path + '/uploads')).toHaveLength(1))
    fireEvent(window, new Event('focus'))
    await waitFor(() => expect(reads).toBe(2))
    if (overlapping !== 'none') {
      fireEvent(window, new Event('focus'))
      await waitFor(() => expect(reads).toBe(3))
    }
    if (overlapping === 'success') await act(async () => unavailable({ uploadEnabled: true, photos: [] }))
    await act(async () => rejectAccess(withStatus(401, 'unauthorized', 'Ссылка недействительна')))
    if (overlapping === 'error') await act(async () => unavailable(withStatus(503, 'temporary', 'Сервер временно недоступен')))
    await act(async () => release({
      uploadId: 'synthetic-id', method: 'POST', uploadUrl: storage, fields: { key: 'synthetic-only' },
      expiresAt: '2028-01-01T00:00:00Z',
    }))
    expect(calls.filter(call => call.path === storage || call.path.endsWith('/complete'))).toHaveLength(0)
    expect(await screen.findByText('Ссылка недействительна')).toBeTruthy()
  })

  it('после временного сбоя возвращает то же поле с выбранным файлом', async () => {
    localStorage.clear()
    localStorage.setItem('tt_guest_token', 'synthetic-album')
    const path = '/join/synthetic-album/album'
    let reads = 0
    serve({ [path]: () => ++reads === 2 ? withStatus(503, 'temporary', 'Сервер временно недоступен') : { uploadEnabled: true, photos: [] } })
    await open('/invite/album', 'Фотоальбом гостей')
    const field = await screen.findByLabelText(/Выбрать фото для альбома/) as HTMLInputElement
    const photo = new File(['photo'], 'sample.png', { type: 'image/png' })
    fireEvent.change(field, { target: { files: [photo] } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Согласен на публикацию/ }))
    fireEvent(window, new Event('focus'))
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('button', { name: 'Отправить фото' })).toBeTruthy()
    expect(screen.getByLabelText(/Выбрать фото для альбома/)).toBe(field)
    expect(field.files?.[0]).toBe(photo)
  })

  it('скрывает фото офлайн и перечитывает доступ после возвращения связи', async () => {
    localStorage.clear()
    localStorage.setItem('tt_guest_token', 'synthetic-album')
    let revoked = false
    const path = '/join/synthetic-album/album'
    const calls = serve({ [path]: () => revoked
      ? withStatus(401, 'invalid_guest_token', 'Приглашение отозвано')
      : { uploadEnabled: false, photos: [{ id: 'p1', approved: true, url: 'https://example.test/photo.webp' }] } })
    await open('/invite/album', 'Фотоальбом гостей')
    expect(await screen.findByRole('img', { name: 'Фотография из альбома' })).toBeTruthy()
    act(() => window.dispatchEvent(new Event('offline')))
    expect(screen.queryByRole('img', { name: 'Фотография из альбома' })).toBeNull()
    expect(screen.getByText('Фото доступны при подключении к интернету')).toBeTruthy()
    revoked = true
    act(() => window.dispatchEvent(new Event('online')))
    expect(await screen.findByText('Приглашение отозвано')).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Фотография из альбома' })).toBeNull()
    expect(calls.filter(call => call.path === path)).toHaveLength(2)
  })
})

describe('после свадьбы: форма отзыва только в окне 14 дней', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const doneSlot = (doneAt: string | null) => [{
    id: 's2', categoryId: 'photo', label: 'Фотограф', tileState: 'paid',
    deal: { id: 'd1', state: 'done', vendor: { id: 'v1', name: 'Фотостудия Свет' }, price: { amount: 5_000_000, currency: 'RUB' }, doneAt },
  }]
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()
  const completion = { title: 'Аня ♥ Боря', state: 'ready', lastEventDate: '2027-06-15',
    timeZone: 'Asia/Yekaterinburg', completionAt: '2027-06-15T19:00:00Z', canManage: true }
  const afterRoutes = (doneAt: string | null): Routes => ({
    ...BASE, '/weddings/w1/slots': doneSlot(doneAt),
    '/weddings/w1/guests': [], '/weddings/w1/album': [], '/weddings/w1/guest-reviews': [],
    '/weddings/w1/completion': completion,
  })


  it('отзыв из завершённого заказа ждёт подтверждения и фиксирует именно этот заказ до открытия итогов', async () => {
    let grant!: (reply: unknown) => void
    const eligible = new Promise<unknown>(resolve => { grant = resolve })
    const target = '/deals/d1/review-eligibility'
    const command = '/catalog/vendors/v1/reviews'
    const calls = serve({
      ...afterRoutes(daysAgo(2)),
      '/weddings/w1/completion': { ...completion, state: 'waiting' },
      [target]: eligible,
      [command]: { vendorId: 'v1', rating: 5 },
    })
    await open('/deal/d1', 'Фотостудия Свет')
    expect(screen.queryByRole('button', { name: 'Оставить отзыв' })).toBeNull()
    await act(async () => grant({ status: 'available', deadline: '2027-06-18T12:00:00Z' }))
    const launch = await screen.findByRole('button', { name: 'Оставить отзыв' })
    launch.focus()
    fireEvent.click(launch)
    await screen.findByRole('form', { name: 'Отзыв об исполнителе' })
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    await waitFor(() => expect(document.activeElement).toBe(launch))

    fireEvent.click(launch)
    fireEvent.click(await screen.findByRole('button', { name: '5 из 5' }))
    const review = 'Всё прошло по учебному плану'
    fireEvent.change(screen.getByLabelText('Что получилось, а что нет'), { target: { value: review } })
    const send = screen.getByRole('button', { name: 'Отправить отзыв' })
    fireEvent.click(send)
    fireEvent.click(send)
    expect(await screen.findByText('Отзыв отправлен')).toBeTruthy()
    const posted = calls.filter(call => call.path === command && call.method === 'POST')
    expect(posted.map(call => call.body)).toEqual([{ dealId: 'd1', rating: 5, text: review }])
    expect(screen.queryByRole('form', { name: 'Отзыв об исполнителе' })).toBeNull()
  })

  it('отзыв из завершённого заказа после смены доступности перечитывает разрешение, без записи по другому заказу', async () => {
    let available = true
    const target = '/deals/d1/review-eligibility'
    const command = '/catalog/vendors/v1/reviews'
    const calls = serve({
      ...afterRoutes(daysAgo(2)),
      [target]: () => available ? { status: 'available', deadline: '2027-06-18T12:00:00Z' }
        : { status: 'unavailable', deadline: null },
      [command]: () => {
        available = false
        return withStatus(409, 'review_eligibility_changed', 'Доступность отзыва изменилась. Проверьте заказ ещё раз.')
      },
    })
    await open('/deal/d1', 'Фотостудия Свет')
    fireEvent.click(await screen.findByRole('button', { name: 'Оставить отзыв' }))
    fireEvent.click(await screen.findByRole('button', { name: '5 из 5' }))
    fireEvent.change(screen.getByLabelText('Что получилось, а что нет'), { target: { value: 'Учебный отзыв' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отправить отзыв' }))
    await waitFor(() => expect(calls.filter(call => call.method === 'GET' && call.path === target)).toHaveLength(2))
    expect(await screen.findByText('Доступность отзыва изменилась. Проверьте заказ ещё раз.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Оставить отзыв' })).toBeNull()
    expect(calls.filter(call => call.method === 'POST' && call.path === command)).toHaveLength(1)
  })

  it('keeps honeymoon plans private to the confirmed couple and persists packing changes locally', async () => {
    const token = `e30.${btoa(JSON.stringify({ sub: 'owner', sid: 'trip-session', exp: 1999999999 }))}.fixture`
    localStorage.setItem('tt_auth', JSON.stringify({ accessToken: token, refreshToken: 'r' }))
    let permission = false
    let pending: Promise<void> | null = null
    const calls = serve({ ...afterRoutes(null), '/weddings/w1/completion': async () => {
      await pending
      return { ...completion, canManage: permission }
    } })
    const mounted = await open('/after', 'План завершения')
    expect(screen.queryByText('Медовый месяц', { exact: true })).toBeNull()
    permission = true
    act(() => window.dispatchEvent(new Event('focus')))
    const summary = await screen.findByText('Медовый месяц', { exact: true })
    act(() => { summary.parentElement!.setAttribute('open', '') })
    fireEvent.change(screen.getByLabelText('Куда поедете'), { target: { value: 'Казань' } })
    fireEvent.change(screen.getByLabelText('Дата отъезда'), { target: { value: '2027-06-19' } })
    fireEvent.change(screen.getByLabelText('Бюджет поездки, ₽'), { target: { value: '-100' } })
    expect(screen.getByLabelText('Бюджет поездки, ₽').getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(screen.getByLabelText('Бюджет поездки, ₽'), { target: { value: '15 000' } })
    expect(screen.getByLabelText('Бюджет поездки, ₽').getAttribute('aria-invalid')).toBe('false')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Зарядки и переходники' }))
    expect(screen.getByText('Вещей собрано 1 / 8')).toBeTruthy()
    expect(calls.some(call => call.method !== 'GET')).toBe(false)
    let complete!: () => void
    pending = new Promise<void>(resolve => { complete = resolve })
    const destination = screen.getByLabelText('Куда поедете')
    destination.focus()
    act(() => window.dispatchEvent(new Event('focus')))
    expect(document.activeElement?.getAttribute('aria-label')).toBe('После свадьбы')
    expect(summary.closest('[inert]')).not.toBeNull()
    await act(async () => complete())
    await waitFor(() => expect(document.activeElement).toBe(destination))
    mounted.unmount()
    await open('/after', 'Медовый месяц')
    expect((screen.getByLabelText('Куда поедете') as HTMLInputElement).value).toBe('Казань')
    expect((screen.getByLabelText('Дата отъезда') as HTMLInputElement).value).toBe('2027-06-19')
    expect((screen.getByLabelText('Зарядки и переходники') as HTMLInputElement).checked).toBe(true)
    permission = false
    act(() => window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(screen.queryByText('Медовый месяц', { exact: true })).toBeNull())
  })

  it('restores the gift draft field only after both access checks succeed', async () => {
    const emptyGifts = { items: [], cash: null, knownCashCount: 0, activeCount: 0, thankedCount: 0 }
    let finishCompletion: (() => void) | undefined
    let finishList: (() => void) | undefined
    const pending: { completion?: Promise<void>; gifts?: Promise<void> } = {}
    let canManage = true
    serve({
      ...afterRoutes(null),
      '/weddings/w1/completion': async () => { await pending.completion; return { ...completion, canManage } },
      '/weddings/w1/received-gifts': async () => { await pending.gifts; return emptyGifts },
    })
    await open('/after', 'План завершения')
    fireEvent.click(await screen.findByRole('button', { name: 'Полученные подарки' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Записать подарок' }))
    const draft = screen.getByRole('textbox', { name: 'Что подарили' })
    fireEvent.change(draft, { target: { value: 'Книга' } })
    draft.focus()

    pending.completion = new Promise<void>(resolve => { finishCompletion = resolve })
    pending.gifts = new Promise<void>(resolve => { finishList = resolve })
    act(() => window.dispatchEvent(new Event('focus')))
    expect(document.activeElement?.getAttribute('aria-label')).toBe('После свадьбы')
    expect(screen.queryByRole('textbox', { name: 'Что подарили' })).toBeNull()
    await act(async () => finishCompletion?.())
    expect(screen.queryByRole('textbox', { name: 'Что подарили' })).toBeNull()
    await act(async () => finishList?.())
    const restored = await screen.findByRole('textbox', { name: 'Что подарили' }) as HTMLInputElement
    expect(restored.value).toBe('Книга')
    expect(document.activeElement).toBe(restored)

    pending.completion = new Promise<void>(resolve => { finishCompletion = resolve })
    act(() => window.dispatchEvent(new Event('focus')))
    const heading = document.activeElement as HTMLElement
    const back = screen.getByRole('button', { name: 'Назад' })
    back.focus()
    heading.focus()
    await act(async () => finishCompletion?.())
    const draftAfterMove = await screen.findByRole('textbox', { name: 'Что подарили' })
    expect(document.activeElement).toBe(heading)

    canManage = false
    draftAfterMove.focus()
    act(() => window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Полученные подарки' })).toBeNull())
    expect(document.activeElement?.getAttribute('aria-label')).toBe('После свадьбы')
  })

  it('waits for the server to finish the final event before opening the wrap-up plan', async () => {
    let ready = false
    const calls = serve({
      ...afterRoutes(daysAgo(3)),
      '/weddings/w1/completion': () => ({ ...completion, state: ready ? 'ready' : 'waiting', canManage: ready }),
    })
    await open('/after', 'Итоги откроются после последнего мероприятия.')
    expect(screen.getByText(/Плановое окончание программы/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Открыть мероприятия' }).getAttribute('href')).toBe('/wedding/events')
    expect(screen.queryByRole('button', { name: 'Оставить отзывы команде' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Платежи и возвраты' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Выгрузить мои данные' })).toBeNull()
    expect(calls.some(call => call.path === '/weddings/w1/guest-reviews')).toBe(false)
    ready = true
    act(() => window.dispatchEvent(new Event('focus')))
    expect((await screen.findByRole('link', { name: 'Платежи и возвраты' })).getAttribute('href')).toBe('/wedding/payments')
    expect(screen.getByRole('button', { name: 'Выгрузить мои данные' })).toBeTruthy()
    expect(calls.some(call => call.path === '/users/me/export')).toBe(false)
    expect((await screen.findByRole('link', { name: 'Фотостудия Свет' })).getAttribute('href')).toBe('/deal/d1')
    expect(screen.getByRole('button', { name: 'Оставить отзывы команде' })).toBeTruthy()
  })

  it('keeps money and private reviews out of the coordinator wrap-up', async () => {
    const calls = serve({ ...afterRoutes(daysAgo(3)), '/weddings/w1/completion': { ...completion, canManage: false } })
    await open('/after', 'План завершения')
    expect(screen.getByRole('link', { name: 'Гостевой альбом' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Выгрузить мои данные' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Платежи и возвраты' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Оставить отзывы команде' })).toBeNull()
    expect(calls.some(call => call.path === '/weddings/w1/guest-reviews')).toBe(false)
  })

  it('hides the wrap-up title and reviews until a new access check returns', async () => {
    const path = '/weddings/w1/completion'
    let checking = false
    let release!: (value: unknown) => void
    const held = new Promise(resolve => { release = resolve })
    const calls = serve({
      ...afterRoutes(daysAgo(3)),
      [path]: () => checking ? held : completion,
      '/weddings/w1/guest-reviews': [{ id: 'review', vendorName: 'Фото', rating: 5, text: 'Скрытый отзыв' }],
    })
    await open('/after', 'План завершения')
    await screen.findByText('Скрытый отзыв')
    checking = true
    fireEvent.focus(window)
    await waitFor(() => expect(calls.filter(call => call.path === path)).toHaveLength(2))
    expect(screen.getByText('Проверяем доступ…')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: completion.title })).toBeNull()
    expect(screen.queryByRole('region', { name: 'План завершения' })).toBeNull()
    expect(screen.getByText('Скрытый отзыв').closest('[hidden]')).toBeTruthy()
    await act(async () => release(withStatus(403, 'forbidden', 'Доступ к итогам отозван')))
    expect(await screen.findByText('Доступ к итогам отозван')).toBeTruthy()
    expect(screen.queryByText('Скрытый отзыв')).toBeNull()
  })

  it('FR-066: an open completion screen follows a postponed and then corrected final event', async () => {
    const path = '/weddings/w1/completion'
    let status = completion
    const calls = serve({ ...afterRoutes(daysAgo(3)), [path]: () => status })
    const intervals = vi.spyOn(window, 'setInterval')
    try {
      await open('/after', 'План завершения')
      expect(screen.getByRole('link', { name: 'Платежи и возвраты' })).toBeTruthy()
      const tick = intervals.mock.calls.find(([, delay]) => delay === 60_000)?.[0]
      expect(typeof tick).toBe('function')
      if (typeof tick !== 'function') throw new Error('Missing completion refresh')
      const reload = async () => { await act(async () => { tick() }) }

      status = { ...completion, state: 'waiting', canManage: false, completionAt: '2027-06-16T19:00:00Z' }
      await reload()
      expect(await screen.findByText('Итоги откроются после последнего мероприятия.')).toBeTruthy()
      expect(screen.queryByRole('link', { name: 'Платежи и возвраты' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Оставить отзывы команде' })).toBeNull()

      status = { ...completion, state: 'schedule_incomplete', canManage: false }
      await reload()
      expect(await screen.findByText('Уточните даты, часовые пояса и время окончания программы.')).toBeTruthy()
      expect(screen.queryByRole('region', { name: 'План завершения' })).toBeNull()

      status = completion
      await reload()
      expect(await screen.findByRole('link', { name: 'Платежи и возвраты' })).toBeTruthy()
      expect(calls.filter(call => call.path === path)).toHaveLength(4)
    } finally {
      intervals.mockRestore()
    }
  })

  it('FR-066: hides completion actions offline and rechecks them on reconnect', async () => {
    const path = '/weddings/w1/completion'
    let status = completion
    const calls = serve({ ...afterRoutes(daysAgo(3)), [path]: () => status })
    await open('/after', 'План завершения')
    act(() => window.dispatchEvent(new Event('offline')))
    expect(screen.getByText('Нет связи с сервером')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'План завершения' })).toBeNull()
    status = { ...completion, state: 'waiting', canManage: false }
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(await screen.findByText('Итоги откроются после последнего мероприятия.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Платежи и возвраты' })).toBeNull()
    expect(calls.filter(call => call.path === path)).toHaveLength(2)
  })

  it('сделка завершена 40 дней назад — формы нет, окно названо закрытым', async () => {
    serve(afterRoutes(daysAgo(40)))
    const r = await open('/after', 'Оставить отзывы команде')
    fireEvent.click(screen.getByText('Оставить отзывы команде'))
    await waitFor(() => expect(r.container.textContent ?? '').toContain('Фотостудия Свет'))
    expect(r.container.textContent ?? '').toContain('Окно для отзыва закрылось')
    expect(screen.queryByText('Отправить отзыв')).toBeNull()
  })

  it('сделка завершена 3 дня назад — форма есть и срок назван (контроль)', async () => {
    serve(afterRoutes(daysAgo(3)))
    const r = await open('/after', 'Оставить отзывы команде')
    fireEvent.click(screen.getByText('Оставить отзывы команде'))
    await waitFor(() => expect(screen.getByText('Отправить отзыв')).toBeTruthy())
    expect(r.container.textContent ?? '').toContain('Отзыв принимается до')
    expect(r.container.textContent ?? '').not.toContain('Окно для отзыва закрылось')
  })

  it('звёзды имеют имя со шкалой, выбранное значение и поле отзыва имеет имя', async () => {
    const calls = serve(afterRoutes(daysAgo(3)))
    await open('/after', 'Оставить отзывы команде')
    fireEvent.click(screen.getByText('Оставить отзывы команде'))
    const submit = await screen.findByRole('button', { name: 'Отправить отзыв' }) as HTMLButtonElement
    const stars = [1, 2, 3, 4, 5].map(n => screen.getByRole('button', { name: `${n} из 5` }))
    const field = screen.getByRole('textbox', { name: 'Что получилось, а что нет' })
    expect(stars.every(star => star.getAttribute('aria-pressed') === 'false')).toBe(true)
    expect(submit.disabled).toBe(true)
    fireEvent.click(stars[2]!)
    expect(stars.map(star => star.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true', 'false', 'false'])
    expect(submit.disabled).toBe(true)
    fireEvent.change(field, { target: { value: 'Спасибо за работу' } })
    expect(submit.disabled).toBe(false)
    fireEvent.click(stars[4]!)
    expect(stars.map(star => star.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'false', 'true'])
    expect(calls.filter(call => call.method === 'POST' && call.path.endsWith('/reviews'))).toHaveLength(0)
  })

  it('дата завершения не пришла — форма открыта, а срок не выдумывается', async () => {
    serve(afterRoutes(null))
    const r = await open('/after', 'Оставить отзывы команде')
    fireEvent.click(screen.getByText('Оставить отзывы команде'))
    await waitFor(() => expect(screen.getByText('Отправить отзыв')).toBeTruthy())
    expect(r.container.textContent ?? '').not.toContain('Отзыв принимается до')
    expect(r.container.textContent ?? '').not.toContain('Окно для отзыва закрылось')
  })
})

/* ── D4-22, D5-27. Чистота рендера и токены ──────────────────────────────── */

describe('токены и чистота рендера', () => {
  it('Smart.tsx: цвета только токенами, без hex', () => {
    expect(projectFile('src/pages/Smart.tsx')).not.toMatch(/#[0-9A-Fa-f]{6}\b/)
  })

  it('Smart.tsx: new Date() без аргумента — только в useState или в обработчике интервала', () => {
    const src = projectFile('src/pages/Smart.tsx')
    const bad: string[] = []
    for (const m of src.matchAll(/new Date\(\)/g)) {
      const before = src.slice(Math.max(0, m.index! - 40), m.index)
      if (!/useState\(\(\) =>\s*$/.test(before) && !/setNow\(\s*$/.test(before)) bad.push(before.trim())
    }
    expect(bad).toEqual([])
  })

  it('плитки категорий — токены палитры, не hex', () => {
    expect(projectFile('src/lib/categoryTiles.ts')).not.toMatch(/#[0-9A-Fa-f]{6}/)
  })

  it('CityPicker: строка списка объявлена на уровне модуля', () => {
    expect(projectFile('src/components/CityPicker.tsx')).toMatch(/^(function|const) Row\b/m)
  })
})

/* ── D5-06, D5-24. Калькулятор алкоголя ──────────────────────────────────── */

describe('калькулятор алкоголя', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('ориентир по бюджету — рубли на гостя, не копейки: 80 гостей → 60 000 ₽', async () => {
    serve(BASE)
    await open('/tools/alcohol', 'Ориентир по выбранным настройкам')
    expect(screen.getByText('60 000 ₽')).toBeTruthy()
    expect(screen.queryByText('600 ₽')).toBeNull()
  })

  it('нормы не приписаны Тилю: у координатора нет модели', async () => {
    serve(BASE)
    const r = await open('/tools/alcohol', 'Калькулятор алкоголя')
    expect(screen.getByText('Нормы банкетного формата')).toBeTruthy()
    const text = r.container.textContent ?? ''
    expect(text).not.toContain('Тилю')
    expect(text).not.toContain('Тиля')
  })
})

/* ── D5-07. Вдохновение: бюджеты историй в рублях ────────────────────────── */

describe('вдохновение', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('бюджеты историй — «950 000 ₽», а не «9 500 ₽»', async () => {
    serve({ ...BASE, '/inspiration/likes': { storyIds: [] } })
    const r = await open('/inspiration', 'Дина и Руслан')
    const text = plain(r.container.textContent ?? '')
    expect(text).toContain('950 000 ₽')
    expect(text).toContain('1 800 000 ₽')
    expect(text).not.toContain('9 500 ₽')
  })

  it('разбор бюджета делит настоящую сумму', async () => {
    serve({ ...BASE, '/inspiration/likes': { storyIds: [] } })
    await open('/inspiration', 'Дина и Руслан')
    fireEvent.click(screen.getAllByText('Разбор бюджета')[0]!)
    await waitFor(() => expect(plain(document.body.textContent ?? '')).toContain('42% · 399 000 ₽'))
  })

  it('фильтр «до 700 тыс» оставляет истории до 700 тысяч рублей', async () => {
    serve({ ...BASE, '/inspiration/likes': { storyIds: [] } })
    const r = await open('/inspiration', 'Дина и Руслан')
    fireEvent.click(screen.getByText('до 700 тыс'))
    await waitFor(() => expect(r.container.textContent ?? '').toContain('Найдено историй:2'))
    expect(r.container.textContent ?? '').toContain('Алсу и Марат')
    expect(r.container.textContent ?? '').not.toContain('Дина и Руслан')
  })
})

/* ── D5-17, D5-08. Кабинет подрядчика ────────────────────────────────────── */

const PROFILE = {
  id: 'v1', name: 'Фотостудия Свет', city: 'Уфа', categoryId: 'photo', about: 'Снимаем свадьбы', phone: '+79990000001',
  published: true, verified: false, packages: [], gallery: [], rating: null as number | null, reviewsCount: 1,
}
const GUEST_REVIEW = { id: 'r1', source: 'guest', authorName: 'Гость', rating: 5, text: 'Супер', createdAt: '2026-05-01T10:00:00.000Z', reply: null }

const cabinet = (profile: Record<string, unknown> = PROFILE): Routes => ({
  '/vendor/profile': profile, '/vendor/updates': [], '/vendor/leads': [], '/vendor/calendar': [],
  '/vendor/reviews': [GUEST_REVIEW],
  '/weddings': [], '/me/favorites': [], '/notifications': [],
})

describe('кабинет подрядчика: рейтинг — серверный', () => {
  beforeEach(vendorUser)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('дашборд: один гостевой отзыв 5★ и rating null — «—», а не «5»', async () => {
    serve(cabinet())
    const r = await open('/vendor-app', 'Заполненность анкеты')
    const text = r.container.textContent ?? ''
    expect(text).toContain('—оценка в каталоге')
    expect(text).not.toContain('5оценка')
    expect(text).not.toContain('средняя оценка')
  })

  it('дашборд: рейтинг пришёл — он и показан (контроль)', async () => {
    serve(cabinet({ ...PROFILE, rating: 4.7, reviewsCount: 12 }))
    const r = await open('/vendor-app', 'Заполненность анкеты')
    expect(r.container.textContent ?? '').toContain('4.7оценка в каталоге')
  })

  it('экран отзывов: своё среднее не считается — серверный «—»', async () => {
    serve(cabinet())
    const r = await open('/vendor-app/reviews', 'Отвечено на')
    expect(r.container.textContent ?? '').toContain('—оценка в каталоге')
  })
})

describe('кабинет подрядчика: подписи денег под семантику сервера', () => {
  beforeEach(vendorUser)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('сделки: «ожидается» объяснено как остаток к оплате', async () => {
    serve({ ...cabinet(), '/vendor/deals': { expected: { amount: 5_000_000, currency: 'RUB' }, items: [] } })
    const r = await open('/vendor-app/deals', 'ожидается по сделкам')
    expect(r.container.textContent ?? '').toContain('остаток к оплате')
  })

  it('аналитика: «доход» объяснён как поступившие платежи за период', async () => {
    serve({
      ...cabinet(),
      '/vendor/analytics': { period: 'season', revenue: { amount: 0, currency: 'RUB' }, revenueDeltaPct: null, funnel: { views: 0, contacts: 0, leads: 0, deals: 0 } },
    })
    const r = await open('/vendor-app/analytics', 'Доход')
    expect(r.container.textContent ?? '').toContain('поступившие платежи за период')
  })
})
