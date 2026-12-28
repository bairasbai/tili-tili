// @vitest-environment jsdom
/*
 * R-257, вторая половина прохода: шесть последних констант под `key()`.
 *
 * `contractTemplates`, `dressPalettes`, `inviteThemes`, `STORIES` (Discover),
 * `planBRisks` (Smart), `CONTRACT_TITLE` (Wedding). Форма та же, что у
 * audit50d: экран рисуется по-английски, и спрашиваются обе половины —
 * русского ключа нет И перевод виден. Одной первой мало: пустой экран её
 * проходит.
 *
 * Два места показа — не экран, а файл: заголовок договора в PDF и DOCX.
 * Словарный сторож их не видит так же, как и экранные, поэтому они здесь же.
 *
 * Харнесс — всё приложение под MemoryRouter, как в audit49c: мастер договора
 * доходит до «Черновик сохранён» только через настоящие маршруты и сделку.
 * Фикстуры латиницей — кириллица в них смешалась бы с проверяемыми ключами.
 */
import { render, cleanup, waitFor, fireEvent, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import App from '@/App'
import { setI18nLang } from '@/lib/i18n'

const pdf = vi.hoisted(() => ({ document: null as { title: string; body: string } | null }))
vi.mock('@/lib/localPdf', () => ({ downloadTextPdf: async (options: { title: string; body: string; isCurrent: () => boolean; beforeDownload?: () => Promise<unknown> }) => {
  await options.beforeDownload?.()
  if (options.isCurrent()) pdf.document = { title: options.title, body: options.body }
} }))

vi.mock('@/lib/api/chats', async (orig) => ({
  ...await orig<object>(),
  openChatSocket: () => () => undefined,
}))

type Call = { method: string }
type Routes = Record<string, unknown>

function serve(routes: Routes) {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = decodeURIComponent(String(input).replace(/^\/api/, '').split('?')[0] ?? '')
    if (!(path in routes)) return Promise.resolve(json({ error: { code: 'not_found', message: `no reply for ${path}` } }, 404))
    const stored = routes[path]
    return Promise.resolve(json(typeof stored === 'function' ? (stored as (c: Call) => unknown)({ method: init?.method ?? 'GET' }) : stored))
  }))
}

const WEDDING = { id: 'w1', title: 'A ♥ B', date: '2027-06-14', city: { name: 'Ufa' }, tz: 'Asia/Yekaterinburg', members: [{ user: { id: 'u1', name: 'Ann' }, role: 'couple' }] }
const ME = { id: 'u1', name: 'Ann', phone: '+79990000000', isStaff: false, push: {}, quietHours: null }
const VENDOR = {
  id: 'v1', name: 'Studio Peony', categoryId: 'photo', city: 'Ufa', verified: false, hasVideo: false,
  priceFrom: { amount: 4_000_000, currency: 'RUB' }, rating: null, reviewsCount: 0, packages: [],
}
const DEAL = { id: 'd1', state: 'booked', vendor: VENDOR, externalName: null, externalPhone: null, packageName: 'Full day', price: { amount: 9_000_000, currency: 'RUB' }, paid: { amount: 0, currency: 'RUB' }, paidAt: null }

const ROUTES: Routes = {
  '/weddings': [{ ...WEDDING, role: 'couple' }],
  '/weddings/w1': WEDDING,
  '/weddings/w1/slots': [{ id: 's-photo', categoryId: 'photo', label: 'Фотограф', deal: DEAL, tileState: 'booked' }],
  '/weddings/w1/budget': { total: { amount: 100_000_000, currency: 'RUB' }, spent: { amount: 0, currency: 'RUB' }, reserve: { amount: 10_000_000, currency: 'RUB' }, categories: [] },
  '/weddings/w1/tips': { items: [] },
  '/weddings/w1/tasks': [],
  '/weddings/w1/guests': [],
  '/weddings/w1/planb': { checklist: [], activatedAt: null },
  /* Три черновика: два кода сервера из CONTRACT_TITLE и один без кода —
     у него своя ветка, `key('Договор')`. */
  '/weddings/w1/documents': [
    { id: 'doc1', templateCode: 'photographer', status: 'draft', version: 1 },
    { id: 'doc2', templateCode: 'venue', status: 'draft', version: 1 },
    { id: 'doc3', templateCode: null, status: 'draft', version: 1 },
  ],
  '/inspiration/likes': { storyIds: [] },
  '/notifications': [],
  '/me/favorites': [],
  '/users/me': ME,
  '/catalog/categories': [{ id: 'photo', title: 'Photographer', icon: '📸', vendorsCount: 3 }],
  '/catalog/vendors': { items: [], nextCursor: null },
  '/deals/d1/contract': (c: Call) => (c.method === 'POST' ? { id: 'doc1', version: 1, status: 'draft', templateCode: 'photographer' } : null),
}

const text = () => document.body.textContent ?? ''

/** Язык — в хранилище: `StoreProvider` при монтировании читает `tt_lang` и перебивает модульный. */
async function openEn(route: string, settled: string, routes = ROUTES) {
  localStorage.setItem('tt_onboarded', '1')
  localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'a', refreshToken: 'r' }))
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  localStorage.setItem('tt_wedding_date', JSON.stringify('2027-06-14'))
  localStorage.setItem('tt_lang', 'en')
  setI18nLang('en')
  serve(routes)
  const r = render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>)
  await waitFor(() => expect(r.container.querySelector('[data-testid="route-loading"]')).toBeNull(), { timeout: 4000 })
  await waitFor(() => expect(text()).toContain(settled), { timeout: 4000 })
  return r
}

/** Обе половины сразу: ключей нет, переводы есть. */
function expectTranslated(seen: string, keys: string[], english: string[]) {
  for (const ru of keys) {
    expect(seen, 'в EN остался русский ключ «' + ru + '»').not.toContain(ru)
  }
  for (const en of english) {
    expect(seen, 'перевода «' + en + '» нет — место показа могло просто ничего не нарисовать').toContain(en)
  }
}

const readBlob = (b: Blob) => new Promise<string>((res, rej) => {
  const fr = new FileReader()
  fr.onload = () => res(String(fr.result))
  fr.onerror = () => rej(fr.error)
  fr.readAsText(b)
})

const ownUrl = {
  create: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
  revoke: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
}
function restoreUrl() {
  for (const [name, d] of [['createObjectURL', ownUrl.create], ['revokeObjectURL', ownUrl.revoke]] as const) {
    if (d) Object.defineProperty(URL, name, d)
    else Reflect.deleteProperty(URL, name)
  }
}

describe('R-257: английский интерфейс без русских ключей — шесть последних констант', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    restoreUrl()
    localStorage.clear()
    setI18nLang('ru')
  })

  it('Вдохновение (STORIES): карточки и разбор бюджета переведены', async () => {
    await openEn('/inspiration', 'Inspiration')
    const keys = ['Дина и Руслан', 'Шатёр у реки · Стерлитамак', 'Август 2025', 'Бохо', 'Рустик',
      'Сэкономили на площадке — вложились в декор и живую музыку']
    expectTranslated(text(), keys,
      ['Dina and Ruslan', 'Riverside tent · Sterlitamak', 'August 2025', '🌾 Boho',
        'Saved on the venue — invested in decor and live music'])

    /* Разбор бюджета — отдельный лист со своими местами показа: пара, место,
       сезон, стиль, доли и совет рисуются там заново. */
    fireEvent.click(screen.getAllByRole('button', { name: /Budget breakdown/ })[0]!)
    await waitFor(() => expect(text()).toContain('Where the budget went'), { timeout: 4000 })
    expectTranslated(text(), [...keys, 'Площадка и кейтеринг', 'Декор и флористика'],
      ['Venue and catering', 'Decor and floristry'])
  })

  it('План Б (planBRisks): сценарии и развёрнутое решение переведены', async () => {
    await openEn('/wedding/planb', 'Plan B')
    expectTranslated(text(),
      ['Подрядчик не приехал или отменил в последний день', 'Дождь или непогода на выездной церемонии', 'Забыли кольца или паспорта'],
      ['A vendor didn’t show up or cancelled at the last minute', 'Rain or bad weather at the outdoor ceremony', 'Rings or passports forgotten'])

    fireEvent.click(screen.getByRole('button', { name: /A vendor didn’t show up/ }))
    await waitFor(() => expect(text()).toContain('The catalogue excludes vendors marked busy that day.'), { timeout: 4000 })
    expect(text()).not.toContain('Горячая замена')
  })

  it('План Б отправляет выбранные дату и город в каталог даже после смены сортировки', async () => {
    const vendor = { ...VENDOR, id: 'v2', name: 'Studio Iris', city: 'Казань' }
    await openEn('/wedding/planb', 'Plan B', {
      ...ROUTES,
      '/weddings/w1/slots': [{ id: 's-photo', categoryId: 'photo', label: 'Photographer', deal: null, tileState: 'empty' }],
      '/weddings/w1/slots/s-photo/shortlist': [],
      '/catalog/vendors': { items: [vendor], nextCursor: null },
      '/catalog/vendors/v2': vendor,
      '/catalog/vendors/v2/availability': { busyDates: [], holdDates: [] },
      '/vendors/v2/booking-policy': { mode: 'legacy_day', revision: '1' },
    })
    fireEvent.click(screen.getByRole('button', { name: /A vendor didn’t show up/ }))
    await screen.findByRole('option', { name: 'Photographer' })
    fireEvent.change(await screen.findByRole('combobox', { name: 'Category' }), { target: { value: 'photo' } })
    fireEvent.click(screen.getByRole('button', { name: /^City ·/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Казань' }))
    fireEvent.change(screen.getByLabelText('Replacement date'), { target: { value: '2027-07-16' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find a replacement' }))
    const queries = () => vi.mocked(fetch).mock.calls
      .map(([url]) => new URL(String(url), 'http://fixture.invalid'))
      .filter(url => url.pathname === '/api/catalog/vendors')
      .map(url => Object.fromEntries(url.searchParams))
    await waitFor(() => expect(queries()).toContainEqual(expect.objectContaining({
      categoryId: 'photo', city: 'Казань', date: '2027-07-16',
    })))
    expect(await screen.findByText(/Confirm the time with the vendor before booking/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /under 100k/ }))
    await waitFor(() => expect(queries()).toContainEqual(expect.objectContaining({
      city: 'Казань', date: '2027-07-16', sort: 'price_asc',
    })))
    fireEvent.click(await screen.findByText('Studio Iris'))
    const book = await screen.findByRole('button', { name: /Book now.*14 June/ }) as HTMLButtonElement
    expect(await screen.findByText('Confirm the time with the vendor before booking.')).toBeTruthy()
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/v2/availability?month=2027-07'))).toBe(true)
    await waitFor(() => expect(book.disabled).toBe(false))
    fireEvent.click(book)
    const confirmation = await screen.findByRole('alertdialog', { name: 'Book now' })
    expect(within(confirmation).getByText('Service date')).toBeTruthy()
    expect(within(confirmation).getByText('14 June 2027')).toBeTruthy()
    expect(within(confirmation).getByRole('button', { name: 'Confirm' })).toBeTruthy()
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) =>
      String(url).endsWith('/book') && init?.method === 'POST')).toBe(false)
  })

  it('Мастер договора (contractTemplates): шаблоны, «Черновик сохранён», заголовок PDF и DOCX переведены', async () => {
    pdf.document = null
    const written: string[] = []
    vi.stubGlobal('open', vi.fn(() => ({ document: { write: (s: string) => { written.push(s) }, close: () => undefined } })))
    let blob: Blob | null = null
    Object.defineProperty(URL, 'createObjectURL', { value: vi.fn((b: Blob) => { blob = b; return 'blob:x' }), configurable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true })

    await openEn('/wedding/documents/new?deal=d1', 'New contract')
    expectTranslated(text(),
      ['Договор с фотографом', 'Услуги фотосъёмки, сроки отдачи, права на фото', 'Универсальный договор услуг'],
      ['Contract with the photographer', 'Photography services, delivery terms, photo rights', 'Universal service contract'])

    const next = screen.getByRole<HTMLButtonElement>('button', { name: /^Next$/ })
    await waitFor(() => expect(next.disabled).toBe(false))
    fireEvent.click(next)
    fireEvent.change(screen.getByRole('textbox', { name: 'Customer *' }), { target: { value: 'Sample customer' } })
    fireEvent.click(await screen.findByRole('button', { name: /Create contract draft/ }))
    await waitFor(() => expect(text()).toContain('Draft saved'), { timeout: 4000 })
    expectTranslated(text(), ['Договор с фотографом'], ['«Contract with the photographer»'])

    fireEvent.click(screen.getByRole('button', { name: /PDF/ }))
    await waitFor(() => expect(pdf.document).not.toBeNull())
    expect(written).toHaveLength(0)
    expect(pdf.document!.title).toBe('Contract with the photographer')
    expectTranslated(pdf.document!.body, ['Заказчик:', 'Исполнитель:'], ['Customer:', 'Contractor:'])

    fireEvent.click(screen.getByRole('button', { name: /Word \(\.doc\)/ }))
    await waitFor(() => expect(blob).not.toBeNull())
    expectTranslated(await readBlob(blob!), ['Договор с фотографом'], ['<h1>Contract with the photographer</h1>'])
  })

  it('Документы (CONTRACT_TITLE и contractTemplates): черновики и шаблоны переведены', async () => {
    await openEn('/wedding/documents', 'Contract versions')
    /* Названия шаблонов стоят на экране дважды — в черновиках и в списке
       шаблонов, поэтому черновики сверяются построчно, отдельно от списка. */
    const drafts = screen.getByText('Contract versions').parentElement!
    expect(Array.from(drafts.querySelectorAll('b'), b => b.textContent)).toEqual(
      ['Contract with the photographer', 'Venue rent', 'Contract'])
    expectTranslated(text(),
      ['Договор с фотографом', 'Аренда площадки', 'Договор с ведущим', 'Услуги фотосъёмки, сроки отдачи, права на фото'],
      ['Contract with the host', 'Photography services, delivery terms, photo rights'])
  })

  it('Приглашения (inviteThemes и dressPalettes): сценарии и палитры переведены', async () => {
    await openEn('/wedding/invites', 'Invitation design')
    expectTranslated(text(),
      ['Театро', 'Бархатный занавес и премьера вашей истории', 'Шалфей', 'Маджестик',
        'Пудровая классика', 'Лавандовый вечер', 'Медовый закат'],
      ['«Teatro»', 'Velvet curtain and the premiere of your story', '«Sage»',
        'Powdery classics', 'Sage and cream', 'Lavender evening'])
  })
})
