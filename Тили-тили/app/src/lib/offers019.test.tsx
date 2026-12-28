// @vitest-environment jsdom
/* T030 / T026–T029 — экранные приёмки запросов и предложений 019. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useParams } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StoreProvider } from '@/lib/store'
import { SlotDetail } from '@/pages/Wedding'
import { VendorDetail } from '@/pages/Search'
import { Compare } from '@/pages/Smart'
import { VendorOfferRequests } from '@/pages/VendorExtras'
import { Notifications } from '@/pages/Account'
import { notificationRoute } from '@/lib/api/notifications'
import { setI18nLang } from '@/lib/i18n'

type Reply = unknown | Response | { __status: number; body: unknown }
type Call = { method: string; path: string; body: unknown; key: string | null }
type RouteTable = Record<string, Reply | ((call: Call) => Reply | Promise<Reply>)>

const WEDDING = {
  id: 'w1', title: 'Аня ♥ Боря', date: '2027-06-14', city: { name: 'Уфа' }, tz: 'Asia/Yekaterinburg',
  members: [{ user: { id: 'u1', name: 'Аня' }, role: 'couple' }],
}
const SLOT = { id: 's1', categoryId: 'photo', label: 'Фотограф', tileState: 'empty', deal: null }
const PROFILE = {
  id: 'v1', name: 'Анна Фотограф', categoryId: 'photo', city: 'Уфа', about: 'Снимаю свадьбы',
  priceFrom: { amount: 250000, currency: 'RUB' }, rating: 4.9, reviewsCount: 7,
  photoUrl: null, verified: true, hasVideo: false, published: true, blocked: false,
  gallery: [], media: [],
  packages: [{ id: 'p1', name: 'День целиком', price: { amount: 250000, currency: 'RUB' }, includes: ['8 часов', 'Готовые фото'] }],
}

function entry(id: string, vendorId: string, name: string, position: number, patch: Record<string, unknown> = {}) {
  return {
    id, slotId: 's1', position, createdAt: '2026-09-27T10:00:00.000Z', available: true,
    occupancy: 'free' as const,
    vendor: {
      id: vendorId, name, categoryId: 'photo', city: 'Уфа', priceFrom: { amount: 250000, currency: 'RUB' },
      rating: 4.8, reviewsCount: 5, photoUrl: null, verified: true, hasVideo: false,
      packages: [{ id: `p-${id}`, name: `Пакет ${name}`, price: { amount: 250000, currency: 'RUB' }, includes: ['8 часов'] }],
    },
    ...patch,
  }
}

const E1 = entry('e1', 'v1', 'Анна Фотограф', 1)
const E2 = entry('e2', 'v2', 'Борис Фото', 2)
const REQUEST = {
  id: 'r1', status: 'open' as const, weddingDate: '2027-06-14', guests: 60, city: 'Уфа', wishes: 'Нужен репортаж',
  createdAt: '2026-09-27T10:00:00.000Z', budgetHint: { amount: 300000, currency: 'RUB' as const },
}
const OFFER = {
  id: 'o1', requestId: 'r1', kind: 'offer' as const, packageId: 'p1', title: 'День целиком',
  price: { amount: 250000, currency: 'RUB' as const }, includes: ['8 часов'], message: 'Буду рад!', validUntil: '2027-06-20',
}
type RequestFixture = typeof REQUEST & { offer?: typeof OFFER }

const withStatus = (status: number, body: unknown): Reply => ({ __status: status, body })
const isStatus = (value: unknown): value is { __status: number; body: unknown } =>
  typeof value === 'object' && value !== null && '__status' in value
const json = (body: unknown, status = 200) => new Response(
  status === 204 ? null : JSON.stringify(body),
  { status, headers: { 'content-type': 'application/json' } },
)

function serve(routes: RouteTable) {
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = decodeURIComponent(String(input).replace(/^\/api/, '').split('?')[0] ?? '')
    let body: unknown = null
    try { body = init?.body ? JSON.parse(String(init.body)) : null } catch { body = init?.body }
    const headers = new Headers(init?.headers)
    const call = { method: init?.method ?? 'GET', path, body, key: headers.get('Idempotency-Key') }
    calls.push(call)
    const route = routes[`${call.method} ${path}`] ?? routes[path]
    if (route === undefined) return Promise.resolve(json({ error: { code: 'not_found', message: `UNEXPECTED ${call.method} ${path}` } }, 404))
    let reply: Reply | Promise<Reply>
    try { reply = typeof route === 'function' ? route(call) : route } catch (error) { return Promise.reject(error) }
    return Promise.resolve(reply).then(value => value instanceof Response ? value : isStatus(value) ? json(value.body, value.__status) : json(value))
  }))
  return calls
}

function baseRoutes(overrides: RouteTable = {}): RouteTable {
  return {
    '/weddings': [{ ...WEDDING, role: 'couple' }],
    '/weddings/w1': WEDDING,
    '/weddings/w1/slots': [SLOT],
    '/weddings/w1/slots/s1/shortlist': [],
    '/catalog/categories': [{ id: 'photo', title: 'Фотограф', icon: '📷' }],
    '/catalog/vendors/v1': PROFILE,
    '/catalog/vendors/v1/availability': { busyDates: [], holdDates: [] },
    '/catalog/vendors/v1/reviews': { items: [], nextCursor: null },
    '/catalog/vendors': { items: [], nextCursor: null },
    '/vendor/profile': PROFILE,
    '/vendor/offer-requests': [],
    '/notifications': [],
    ...overrides,
  }
}

function signedIn() {
  localStorage.clear()
  localStorage.setItem('tt_onboarded', '1')
  localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'a', refreshToken: 'r' }))
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  localStorage.setItem('tt_wedding_date', JSON.stringify('2027-06-14'))
  setI18nLang('ru')
}

function ResourceDealDestination() {
  const { id } = useParams()
  return <h1>Согласование заказа {id}</h1>
}

function mount(route: string, routes: RouteTable) {
  const calls = serve(baseRoutes(routes))
  const view = render(
    <MemoryRouter initialEntries={[route]}>
      <StoreProvider>
        <Routes>
          <Route path="/wedding/slot/:id" element={<SlotDetail />} />
          <Route path="/vendor/:id" element={<VendorDetail />} />
          <Route path="/compare" element={<Compare />} />
          <Route path="/deal/:id" element={<ResourceDealDestination />} />
          <Route path="/vendor-app/offer-requests" element={<VendorOfferRequests />} />
          <Route path="/notifications" element={<Notifications />} />
        </Routes>
      </StoreProvider>
    </MemoryRouter>,
  )
  return { ...view, calls }
}

beforeEach(signedIn)
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setI18nLang('ru') })

describe('offers019 · запрос пары', () => {
  it('показывает дату выступления и отправляет приглашение ровно одному выбранному артисту после подтверждения', async () => {
    const artist = { ...PROFILE, name: 'Анна и ансамбль', categoryId: 'show', published: undefined, blocked: undefined }
    const candidate = { ...E1, vendor: { ...E1.vendor, name: artist.name, categoryId: 'show' } }
    const endpoint = '/weddings/w1/slots/s1/offer-requests'
    let requested = false
    const view = mount('/vendor/v1?slotId=s1', {
      '/catalog/vendors/v1': artist,
      '/weddings/w1/slots': [{ ...SLOT, categoryId: 'show' }],
      '/weddings/w1/slots/s1/shortlist': () => [requested ? { ...candidate, request: REQUEST } : candidate],
      ['POST ' + endpoint]: () => {
        requested = true
        return { results: [{ entryId: 'e1', status: 'sent', requestId: 'r1' }] }
      },
    })
    const sends = () => view.calls.filter(call => call.method === 'POST' && call.path === endpoint)
    fireEvent.click(await screen.findByRole('button', { name: 'Пригласить артиста' }))
    expect(screen.getByText(/^Дата выступления · 14 июня 2027/)).toBeTruthy()
    expect(sends()).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(sends()).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Пригласить артиста' }))
    fireEvent.change(screen.getByPlaceholderText('Пожелания к предложению (необязательно)'), { target: { value: 'Два сета после ужина' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отправить запрос' }))
    expect(await screen.findByText('Ждём ответ')).toBeTruthy()
    expect(sends()).toHaveLength(1)
    expect(sends()[0]).toMatchObject({ body: { entryIds: ['e1'], wishes: 'Два сета после ужина' }, key: expect.any(String) })
  })

  it('T1: один batch даёт итог по каждому кандидату, пустой бюджет не подставляется', async () => {
    const current = [E1, E2]
    const view = mount('/wedding/slot/s1', {
      '/weddings/w1/slots/s1/shortlist': () => current,
      'POST /weddings/w1/slots/s1/offer-requests': (call: Call) => {
        expect(call.body).toEqual({ entryIds: ['e1', 'e2'], wishes: 'Нужен живой репортаж' })
        expect(call.key).toBeTruthy()
        return { results: [{ entryId: 'e1', status: 'sent', requestId: 'r1' }, { entryId: 'e2', status: 'busy' }] }
      },
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Запросить предложение (2)' }))
    fireEvent.change(screen.getByPlaceholderText('Пожелания к предложению (необязательно)'), { target: { value: 'Нужен живой репортаж' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отправить запрос' }))
    expect(await screen.findByText(/Анна Фотограф:/)).toBeTruthy()
    expect(screen.getByText(/Борис Фото:/)).toBeTruthy()
    expect(view.container.textContent).toContain('Запрос отправлен')
    expect(view.container.textContent).toContain('Дата занята')
  })

  it('T2: route-specific 409 показывает причины по всем кандидатам', async () => {
    const view = mount('/wedding/slot/s1', {
      '/weddings/w1/slots/s1/shortlist': [E1, E2],
      'POST /weddings/w1/slots/s1/offer-requests': withStatus(409, {
        error: { code: 'no_request_sent', message: 'Ни один запрос не отправлен', details: { results: [
          { entryId: 'e1', status: 'already_open' }, { entryId: 'e2', status: 'unavailable' },
        ] } },
      }),
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Запросить предложение (2)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Отправить запрос' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Ни одному кандидату запрос не отправлен')
    expect(view.container.textContent).toContain('Запрос уже открыт')
    expect(view.container.textContent).toContain('Анкета недоступна')
  })

  it('T3: место и сравнение различают предложение, отказ, истёкший срок и прежнюю дату', async () => {
    const offerEntry = entry('e1', 'v1', 'Анна Фотограф', 1, { request: { ...REQUEST, offer: { ...OFFER, validUntil: '2020-01-01' } } })
    const declineEntry = entry('e2', 'v2', 'Борис Фото', 2, { request: { ...REQUEST, id: 'r2', offer: { id: 'o2', requestId: 'r2', kind: 'decline', packageId: null, title: null, price: null, includes: [], message: 'Дата не подходит', validUntil: null } } })
    const oldEntry = entry('e3', 'v3', 'Вера Фото', 3, { request: { ...REQUEST, id: 'r3', weddingDate: '2027-05-01' } })
    const view = mount('/compare?slot=s1&entries=e1,e2,e3', { '/weddings/w1/slots/s1/shortlist': [offerEntry, declineEntry, oldEntry] })
    await screen.findByRole('table')
    expect(view.container.textContent).toContain('Срок предложения истёк')
    expect(view.container.textContent).toContain('День целиком')
    expect(view.container.textContent).toContain('Подрядчик отказался')
    expect(view.container.textContent).toContain('Дата не подходит')
    expect(view.container.textContent).toContain('На прежнюю дату — запросите заново')
  })

  it('SC-003 показывает названия неизвестных доплат рядом с известной суммой без раскрытия деталей', async () => {
    const breakdown = {
      quotedPrice: OFFER.price, knownTotal: { ...OFFER.price, amount: 262500 },
      components: [{ kind: 'printing', status: 'separate', amount: { ...OFFER.price, amount: 12500 } }],
      unknownKinds: ['transfer', 'packaging'],
    }
    const first = { ...E1, request: { ...REQUEST, offer: { ...OFFER, priceBreakdown: breakdown } } }
    const second = { ...E2, request: { ...REQUEST, id: 'r2', offer: { ...OFFER, id: 'o2', requestId: 'r2' } } }
    const view = mount('/compare?slot=s1&entries=e1,e2', { '/weddings/w1/slots/s1/shortlist': [first, second] })
    const row = (await screen.findByRole('rowheader', { name: 'Предложение' })).closest('tr')!
    const [priced, legacy] = within(row).getAllByRole('cell')
    const names = within(priced!).getByText('Не уточнено: Трансфер, Упаковка')
    expect(names.closest('details')).toBeNull()
    expect(within(priced!).getByText('Известная оценка предложения').parentElement?.textContent).toMatch(/2\s625\s₽/)
    expect(within(legacy!).getByText('Доплаты по составляющим пока не уточнены')).toBeTruthy()
    expect(within(legacy!).queryByText(/Не уточнено:/)).toBeNull()
    expect(view.calls.every(call => call.method === 'GET')).toBe(true)
  })

  it('T4: в анкете запрос появляется только после добавления в кандидаты', async () => {
    const current: ReturnType<typeof entry>[] = []
    const added = entry('e1', 'v1', 'Анна Фотограф', 1)
    const view = mount('/vendor/v1', {
      '/vendor/profile': withStatus(404, { error: { code: 'not_found', message: 'Анкета не найдена' } }),
      '/catalog/vendors/v1': { ...PROFILE, published: undefined, blocked: undefined },
      '/weddings/w1/slots/s1/shortlist': () => current,
      'PUT /weddings/w1/shortlist/v1': () => { current.push(added); return added },
    })
    expect(await screen.findByRole('button', { name: 'В кандидаты' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Запросить предложение' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'В кандидаты' }))
    expect(await screen.findByRole('button', { name: 'Запросить предложение' })).toBeTruthy()
    expect(view.calls.filter(call => call.method === 'PUT' && call.path === '/weddings/w1/shortlist/v1')).toHaveLength(1)
  })
})

describe('offers019 · кабинет подрядчика', () => {
  it('T5: пакет отправляется с ценой и ключом попытки', async () => {
    let requests: RequestFixture[] = [{ ...REQUEST }]
    const view = mount('/vendor-app/offer-requests', {
      '/vendor/offer-requests': () => requests,
      'POST /vendor/offer-requests/r1/offers': (call: Call) => {
        expect(call.body).toEqual({ kind: 'offer', baseOfferId: null, packageId: 'p1', price: { amount: 250000, currency: 'RUB' } })
        expect(call.key).toBeTruthy()
        requests = [{ ...REQUEST, offer: OFFER }]
        return OFFER
      },
    })
    expect(screen.queryByRole('button', { name: 'Отправить предложение' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Ответить' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Отправить предложение' }))
    await waitFor(() => expect(view.calls.filter(call => call.method === 'POST')).toHaveLength(1))
    expect(await screen.findByRole('button', { name: 'Изменить ответ' })).toBeTruthy()
  })

  it('T6: после сетевого обрыва повтор той же формы использует тот же Idempotency-Key', async () => {
    let attempt = 0
    let requests: RequestFixture[] = [{ ...REQUEST }]
    const view = mount('/vendor-app/offer-requests', {
      '/vendor/offer-requests': () => requests,
      'POST /vendor/offer-requests/r1/offers': () => {
        attempt += 1
        if (attempt === 1) return Promise.reject(new TypeError('offline'))
        requests = [{ ...REQUEST, offer: OFFER }]
        return OFFER
      },
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Ответить' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Отправить предложение' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Сервер недоступен. Попробуйте позже')
    fireEvent.click(screen.getByRole('button', { name: 'Отправить предложение' }))
    await waitFor(() => expect(view.calls.filter(call => call.method === 'POST')).toHaveLength(2))
    const [first, retry] = posts(view.calls)
    expect(first.key).toBeTruthy()
    expect(first.body).toEqual({ kind: 'offer', baseOfferId: null, packageId: 'p1', price: { amount: 250000, currency: 'RUB' } })
    expect(retry).toEqual(first)
  })

  it('T7: первый отказ требует причину, а после сетевого обрыва и конфликта сохраняет черновик', async () => {
    const reason = 'Уже занят на эту дату'
    const competingReply = { ...OFFER, id: 'o2', message: 'Ответ из другой вкладки' }
    let request: RequestFixture = { ...REQUEST }
    let attempt = 0
    const view = mount('/vendor-app/offer-requests', {
      '/vendor/offer-requests': () => [request],
      'POST /vendor/offer-requests/r1/offers': () => {
        if (++attempt === 1) {
          request = { ...REQUEST, offer: competingReply }
          throw new TypeError('lost response')
        }
        return withStatus(409, { error: { code: 'offer_superseded', message: 'Старая версия' } })
      },
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Ответить' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Отказ' }))
    const send = screen.getByRole('button', { name: 'Отправить отказ' })
    fireEvent.click(send)
    expect((await screen.findByRole('alert')).textContent).toBe('Напишите причину отказа')
    expect(posts(view.calls)).toHaveLength(0)
    fireEvent.change(screen.getByLabelText('Причина отказа'), { target: { value: reason } })
    fireEvent.click(send)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Сервер недоступен. Попробуйте позже'))
    fireEvent.click(send)
    const reload = await screen.findByRole('button', { name: 'Перечитать — несохранённые правки заменятся' })
    const [first, retry] = posts(view.calls)
    expect(first.key).toBeTruthy()
    expect(first.body).toEqual({ kind: 'decline', baseOfferId: null, message: reason })
    expect(retry).toEqual(first)
    expect((screen.getByLabelText('Причина отказа') as HTMLTextAreaElement).value).toBe(reason)
    fireEvent.click(reload)
    expect(await screen.findByText(competingReply.message)).toBeTruthy()
  })

  const messageLabel = 'Сообщение паре (необязательно)'
  const editAnswer = () => screen.findByRole('button', { name: 'Изменить ответ' })
  const sendOffer = () => fireEvent.click(screen.getByRole('button', { name: 'Отправить предложение' }))
  const sentSecond = {
    ...OFFER, packageId: 'p2', title: 'Второй пакет при отправке', price: { amount: 437549, currency: 'RUB' },
    includes: ['Первый пункт с переносом\nподробности', 'Приватная галерея'], validUntil: '2027-06-19',
    comparisonTerms: { hours: 'Десять часов', delivery: 'Через 14 дней' },
    priceBreakdown: {
      base: { amount: 437549, currency: 'RUB' }, knownTotal: { amount: 450000, currency: 'RUB' },
      unknownKinds: [], components: [{ kind: 'delivery', status: 'separate', amount: { amount: 12451, currency: 'RUB' } }],
    },
  }
  const liveSecond = { id: 'p2', name: 'Второй пакет после правки', price: { amount: 900001, currency: 'RUB' }, includes: ['Другой состав'] }
  const posts = (calls: Call[]) => calls.filter(call => call.method === 'POST')

  it.each([
    { kind: 'изменённый', id: 'p2', packages: [...PROFILE.packages, liveSecond] },
    { kind: 'удалённый', id: null, packages: [] },
  ])('показывает отправленный $kind пакет и меняет только цену', async ({ id, packages }) => {
    const offer = { ...sentSecond, packageId: id }
    const view = mount('/vendor-app/offer-requests', {
      '/vendor/profile': { ...PROFILE, packages },
      '/vendor/offer-requests': [{ ...REQUEST, offer, offerHasPackageSnapshot: true }],
      'POST /vendor/offer-requests/r1/offers': offer,
    })
    const trigger = await editAnswer()
    trigger.focus()
    fireEvent.click(trigger)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Пакет', pressed: true }))
    const selector = screen.getByRole('combobox', { name: 'Пакет' })
    expect(within(selector).getByRole('option', { selected: true }).textContent).toBe('Отправленный пакет: Второй пакет при отправке')
    expect(within(screen.getByRole('list', { name: 'Состав отправленного пакета' })).getAllByRole('listitem').map(item => item.textContent)).toEqual(sentSecond.includes)
    expect((screen.getByLabelText('Цена предложения, ₽') as HTMLInputElement).value).toBe('4375.49')
    expect((screen.getByLabelText('Действует до') as HTMLInputElement).value).toBe(offer.validUntil)
    expect((screen.getByLabelText(messageLabel) as HTMLTextAreaElement).value).toBe(offer.message)
    expect((screen.getByLabelText('Срок сдачи результата') as HTMLTextAreaElement).value).toBe('Через 14 дней')
    expect((screen.getByLabelText('Сумма доплаты за «Доставка», ₽') as HTMLInputElement).value).toBe('124.51')

    fireEvent.change(screen.getByLabelText('Цена предложения, ₽'), { target: { value: '4380,06' } })
    sendOffer()
    await waitFor(() => expect(posts(view.calls).map(call => call.body)).toEqual([
      { kind: 'offer', baseOfferId: offer.id, changes: { price: { amount: 438006, currency: 'RUB' } } },
    ]))
  })

  it('пакет сохраняет цену после переключения через отказ и применяет цену явно выбранного пакета', async () => {
    const view = mount('/vendor-app/offer-requests', {
      '/vendor/profile': { ...PROFILE, packages: [...PROFILE.packages, liveSecond] },
      '/vendor/offer-requests': [{ ...REQUEST, offer: sentSecond, offerHasPackageSnapshot: true }],
      'POST /vendor/offer-requests/r1/offers': sentSecond,
    })
    fireEvent.click(await editAnswer())
    fireEvent.change(screen.getByLabelText('Цена предложения, ₽'), { target: { value: '4375.56' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отказ' }))
    fireEvent.click(screen.getByRole('button', { name: 'Пакет' }))
    const selector = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Пакет' })
    const originalSelection = selector.value
    const price = screen.getByLabelText<HTMLInputElement>('Цена предложения, ₽')
    expect(price.value).toBe('4375.56')
    fireEvent.change(selector, { target: { value: liveSecond.id } })
    expect(price.value).toBe('9000.01')
    expect(screen.queryByRole('list', { name: 'Состав отправленного пакета' })).toBeNull()
    fireEvent.change(selector, { target: { value: originalSelection } })
    expect(price.value).toBe('4375.49')
    fireEvent.change(selector, { target: { value: liveSecond.id } })
    sendOffer()
    await waitFor(() => expect(posts(view.calls)[0]?.body).toMatchObject({
      kind: 'offer', baseOfferId: sentSecond.id, packageId: liveSecond.id, price: liveSecond.price,
      validUntil: sentSecond.validUntil, message: sentSecond.message,
    }))
  })

  it('переход к единственному пакету применяет цену каталога, своё предложение сохраняет введённую цену', async () => {
    const offer = { ...sentSecond, packageId: null, includes: ['Фотосъёмка в ЗАГСе'] }
    const view = mount('/vendor-app/offer-requests', {
      '/vendor/offer-requests': [{ ...REQUEST, offer }],
      'POST /vendor/offer-requests/r1/offers': offer,
    })
    fireEvent.click(await editAnswer())
    expect(screen.getByLabelText<HTMLTextAreaElement>('Что входит — по пункту в строке').value).toBe(offer.includes[0])
    const price = () => screen.getByLabelText<HTMLInputElement>('Цена предложения, ₽')
    const packageMode = () => fireEvent.click(screen.getByRole('button', { name: 'Пакет' }))
    expect(price().value).toBe('4375.49')
    fireEvent.change(price(), { target: { value: '4375.56' } })
    packageMode()
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Пакет' }).value).toBe('p1')
    expect(price().value).toBe('2500.00')
    fireEvent.click(screen.getByRole('button', { name: 'Своё предложение' }))
    expect(price().value).toBe('4375.56')
    packageMode()
    sendOffer()
    await waitFor(() => expect(posts(view.calls)[0]?.body).toMatchObject({
      kind: 'offer', baseOfferId: offer.id, packageId: 'p1', price: { amount: 250000, currency: 'RUB' },
    }))
  })

  it('переносит состав отправленного пакета в своё предложение с сохранением отдельных пунктов', async () => {
    const offer = { ...sentSecond, includes: ['ЗАГС\nи прогулка', 'Приватная галерея'] }
    const view = mount('/vendor-app/offer-requests', {
      '/vendor/offer-requests': [{ ...REQUEST, offer, offerHasPackageSnapshot: true }],
      'POST /vendor/offer-requests/r1/offers': offer,
    })
    fireEvent.click(await editAnswer())
    fireEvent.click(screen.getByRole('button', { name: 'Своё предложение' }))
    expect(screen.getByLabelText<HTMLTextAreaElement>('Пункт состава 1').value).toBe('ЗАГС\nи прогулка')
    expect(screen.getByLabelText<HTMLTextAreaElement>('Пункт состава 2').value).toBe('Приватная галерея')
    sendOffer()
    await waitFor(() => expect(posts(view.calls)[0]?.body).toMatchObject({
      kind: 'offer', baseOfferId: offer.id, title: offer.title, includes: offer.includes, price: offer.price,
    }))
  })

  it('редактирует, добавляет и удаляет пункты без разбиения остальных многострочных пунктов', async () => {
    const offer = { ...sentSecond, packageId: null, includes: ['ЗАГС\nи прогулка', 'Приватная галерея', 'Третий пункт'] }
    const view = mount('/vendor-app/offer-requests', {
      '/vendor/offer-requests': [{ ...REQUEST, offer }],
      'POST /vendor/offer-requests/r1/offers': offer,
    })
    fireEvent.click(await editAnswer())
    const item = (number: number) => screen.getByLabelText<HTMLTextAreaElement>(`Пункт состава ${number}`)
    expect(item(1).value).toBe('ЗАГС\nи прогулка')
    fireEvent.change(item(2), { target: { value: 'Готовые фотографии' } })
    fireEvent.click(screen.getByRole('button', { name: 'Добавить пункт' }))
    expect(document.activeElement).toBe(item(4))
    fireEvent.change(item(4), { target: { value: 'Слайд-шоу\nна банкете' } })
    fireEvent.click(screen.getByRole('button', { name: 'Удалить пункт 3' }))
    expect(document.activeElement).toBe(item(3))
    expect(item(1).value).toBe('ЗАГС\nи прогулка')
    sendOffer()
    await waitFor(() => expect(posts(view.calls)[0]?.body).toEqual({
      kind: 'offer', baseOfferId: offer.id, changes: { includes: ['ЗАГС\nи прогулка', 'Готовые фотографии', 'Слайд-шоу\nна банкете'] },
    }))
  })

  it('отмена возвращает фокус и исходный текст, очистка срока и сообщения сохраняет многострочный состав', async () => {
    const offer = { ...sentSecond, packageId: null, title: 'Своё название' }
    const view = mount('/vendor-app/offer-requests', {
      '/vendor/offer-requests': [{ ...REQUEST, offer, offerHasPackageSnapshot: false }],
      'POST /vendor/offer-requests/r1/offers': offer,
    })
    fireEvent.click(await editAnswer())
    expect(screen.getByRole('button', { name: 'Своё предложение', pressed: true })).toBeTruthy()
    expect((screen.getByLabelText('Название предложения') as HTMLInputElement).value).toBe(offer.title)
    expect(screen.getByLabelText<HTMLTextAreaElement>('Пункт состава 1').value).toBe(offer.includes[0])
    expect(screen.getByLabelText<HTMLTextAreaElement>('Пункт состава 2').value).toBe(offer.includes[1])
    fireEvent.change(screen.getByLabelText(messageLabel), { target: { value: 'Отменяемый черновик' } })
    const cancel = screen.getByRole('button', { name: 'Отмена' })
    cancel.focus()
    fireEvent.click(cancel)
    const trigger = await editAnswer()
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    expect((screen.getByLabelText(messageLabel) as HTMLTextAreaElement).value).toBe(offer.message)
    sendOffer()
    expect(screen.getByRole('alert').textContent).toBe('В ответе нет изменений')
    expect(posts(view.calls)).toHaveLength(0)

    fireEvent.change(screen.getByLabelText('Действует до'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText(messageLabel), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Срок сдачи результата'), { target: { value: 'Через 21 день' } })
    sendOffer()
    await waitFor(() => expect(posts(view.calls)[0]?.body).toEqual({
      kind: 'offer', baseOfferId: offer.id, changes: {
        message: '', validUntil: null, comparisonTerms: {
          hours: 'Десять часов', delivery: 'Через 21 день', team: null, result: null, extras: null, cancellation: null, reschedule: null,
        },
      },
    }))
  })

  it('после потери ответа повторяет правку тем же ключом, а конфликт требует явного перечитывания', async () => {
    let request = { ...REQUEST, offer: sentSecond, offerHasPackageSnapshot: true }
    const view = mount('/vendor-app/offer-requests', {
      '/vendor/offer-requests': () => [request],
      'POST /vendor/offer-requests/r1/offers': () => {
        if (request.offer.id === sentSecond.id) {
          request = { ...request, offer: { ...sentSecond, id: 'o2', message: 'Ответ из другой вкладки' } }
          throw new TypeError('lost response')
        }
        return withStatus(409, { error: { code: 'offer_superseded', message: 'Старая версия' } })
      },
    })
    fireEvent.click(await editAnswer())
    fireEvent.change(screen.getByLabelText(messageLabel), { target: { value: 'Локальная правка' } })
    sendOffer()
    expect((await screen.findByRole('alert')).textContent).toBe('Сервер недоступен. Попробуйте позже')
    expect((screen.getByLabelText(messageLabel) as HTMLTextAreaElement).value).toBe('Локальная правка')
    sendOffer()
    const reload = await screen.findByRole('button', { name: 'Перечитать — несохранённые правки заменятся' })
    const [first, retry] = posts(view.calls)
    expect(first.key).toBeTruthy()
    expect(retry).toEqual(first)
    expect(first.body).toEqual({ kind: 'offer', baseOfferId: sentSecond.id, changes: { message: 'Локальная правка' } })
    expect(screen.getByRole('alert').textContent).toBe('Ответ уже изменён. Перечитайте последнюю версию перед сохранением.')
    expect((screen.getByLabelText(messageLabel) as HTMLTextAreaElement).value).toBe('Локальная правка')
    expect(view.calls.filter(call => call.path === '/vendor/offer-requests')).toHaveLength(1)
    sendOffer()
    expect(posts(view.calls)).toHaveLength(2)

    fireEvent.click(reload)
    await screen.findByText('Ответ из другой вкладки')
    fireEvent.click(await editAnswer())
    expect((screen.getByLabelText(messageLabel) as HTMLTextAreaElement).value).toBe('Ответ из другой вкладки')
    expect(view.calls.filter(call => call.path === '/vendor/offer-requests')).toHaveLength(2)
  })

  it('редактирует отказ с указанием сохранённой версии', async () => {
    const offer = { ...OFFER, kind: 'decline', packageId: null, title: null, price: null, includes: [], message: 'Занята вечером', validUntil: null }
    const view = mount('/vendor-app/offer-requests', {
      '/vendor/offer-requests': [{ ...REQUEST, offer }],
      'POST /vendor/offer-requests/r1/offers': offer,
    })
    fireEvent.click(await editAnswer())
    expect(screen.getByRole('button', { name: 'Отказ', pressed: true })).toBeTruthy()
    expect((screen.getByLabelText('Причина отказа') as HTMLTextAreaElement).value).toBe(offer.message)
    fireEvent.change(screen.getByLabelText('Причина отказа'), { target: { value: 'Занята весь день' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отправить отказ' }))
    await waitFor(() => expect(posts(view.calls)[0]?.body).toEqual({ kind: 'decline', baseOfferId: offer.id, message: 'Занята весь день' }))
  })
})

describe('offers019 · уведомления', () => {
  it('T8: постоянные строки переводятся, реплика чата остаётся авторской, ссылки ведут в нужную роль', async () => {
    setI18nLang('en')
    serve(baseRoutes({
      '/vendor/profile': withStatus(404, { error: { code: 'not_found', message: 'Анкета не найдена' } }),
      '/notifications': [
        { id: 'n1', kind: 'deal', title: 'Новое предложение', body: 'Подрядчик прислал предложение.', link: '/wedding/slot/s1', read: false, createdAt: '2026-09-27T10:00:00.000Z' },
        { id: 'n2', kind: 'chat', title: 'Марина', body: 'Да, конечно', link: null, read: true, createdAt: '2026-09-27T09:00:00.000Z' },
      ],
    }))
    render(<MemoryRouter initialEntries={['/notifications']}><Routes><Route path="/notifications" element={<Notifications />} /></Routes></MemoryRouter>)
    expect(await screen.findByText('New offer')).toBeTruthy()
    expect(screen.getByText('A vendor sent an offer.')).toBeTruthy()
    expect(screen.getByText('Марина')).toBeTruthy()
    expect(screen.getByText('Да, конечно')).toBeTruthy()
    expect(notificationRoute('/wedding/slot/s1')).toBe('/wedding/slot/s1')
    expect(notificationRoute('/wedding/slot/s1', { vendor: true })).toBe('/wedding/slot/s1')
    expect(notificationRoute('/vendor/offer-requests', { vendor: true })).toBe('/vendor-app/offer-requests')
    expect(notificationRoute('/vendor/offer-requests')).toBeNull()
  })
})

describe('offers019 · принятие и бронь (US3)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-09-27T10:00:00Z')) })
  afterEach(() => vi.useRealTimers())
  const acceptPath = 'POST /weddings/w1/offers/o1/accept'
  const resourceOrderPath = 'POST /weddings/w1/offers/o1/resource-order'
  const offered = () => entry('e1', 'v1', 'Анна Фотограф', 1, { request: { ...REQUEST, offer: OFFER } })
  const booked = { ...SLOT, tileState: 'booked', deal: {
    id: 'deal1', state: 'booked', vendor: { id: 'v1', name: 'Анна Фотограф' },
    price: OFFER.price, paid: { amount: 0, currency: 'RUB' }, packageName: OFFER.title, packageIncludes: OFFER.includes,
  } }

  it.each(['/wedding/slot/s1', '/compare?slot=s1&entries=e1,e2'])('%s: accepts the stored offer, then reloads the slot and requests', async route => {
    let current = [offered(), E2]
    let isBooked = false
    const view = mount(route, {
      '/weddings/w1/slots': () => [isBooked ? booked : SLOT],
      '/weddings/w1/slots/s1/shortlist': () => current,
      [acceptPath]: (call: Call) => {
        expect(call.body).toEqual({}) // No client-controlled price, package or conditions.
        expect(call.key).toBeTruthy()
        isBooked = true
        current = [entry('e1', 'v1', 'Анна Фотограф', 1, { request: { ...REQUEST, status: 'closed', closeReason: 'booked', offer: OFFER } }), E2]
        return booked
      },
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Принять предложение: День целиком' }))
    await screen.findByText('Предложение выбрано')
    expect(screen.queryByRole('button', { name: 'Принять предложение: День целиком' })).toBeNull()
    expect(view.calls.filter(call => `${call.method} ${call.path}` === acceptPath)).toHaveLength(1)
    expect(view.calls.filter(call => call.path === '/weddings/w1/slots').length).toBeGreaterThan(1)
    expect(view.calls.filter(call => call.path === '/weddings/w1/slots/s1/shortlist').length).toBeGreaterThan(1)
  })

  it.each([
    { route: '/wedding/slot/s1', lostResponse: false },
    { route: '/compare?slot=s1&entries=e1,e2', lostResponse: false },
    { route: '/wedding/slot/s1', lostResponse: true },
  ])('$route opens a resource order (lost response: $lostResponse)', async ({ route, lostResponse }) => {
    const existingOffer = offered()
    const resourceOrder = { ...booked, tileState: 'candidate', deal: { ...booked.deal, id: 'resource-deal', state: 'candidate' } }
    let requestCount = 0
    const view = mount(route, {
      '/weddings/w1/slots/s1/shortlist': [
        { ...existingOffer, occupancy: 'busy', vendor: { ...existingOffer.vendor, bookingMode: 'resources' } },
        E2,
      ],
      [resourceOrderPath]: () => {
        requestCount += 1
        if (lostResponse && requestCount === 1) throw new TypeError('connection lost after preparing the order')
        return resourceOrder
      },
    })
    const name = 'Согласовать время и ресурсы: День целиком'
    const button = await screen.findByRole('button', { name })
    expect(screen.getByText(/Цена и условия сохранятся/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Принять предложение/ })).toBeNull()
    fireEvent.click(button)
    if (lostResponse) {
      await screen.findByRole('alert')
      expect(screen.queryByRole('heading', { name: 'Согласование заказа resource-deal' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name }))
    }
    await screen.findByRole('heading', { name: 'Согласование заказа resource-deal' })
    expect(screen.queryByText('Бронь создана по условиям предложения')).toBeNull()
    const attempts = view.calls.filter(call => call.method === 'POST')
    expect(attempts).toHaveLength(lostResponse ? 2 : 1)
    expect(attempts[0]!.key).toBeTruthy()
    for (const call of attempts) {
      expect(`${call.method} ${call.path}`).toBe(resourceOrderPath)
      expect(call.key).toBe(attempts[0]!.key)
      expect(call.body).toEqual({})
    }
  })

  it('a changed resource policy prompts a refresh without a whole-day booking', async () => {
    const existingOffer = offered()
    const view = mount('/wedding/slot/s1', {
      '/weddings/w1/slots/s1/shortlist': [{ ...existingOffer, vendor: { ...existingOffer.vendor, bookingMode: 'resources' } }],
      [resourceOrderPath]: withStatus(409, { error: { code: 'resource_policy_required', message: 'Changed policy' } }),
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Согласовать время и ресурсы: День целиком' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Режим бронирования изменился — обновите предложения')
    expect(screen.getByRole('button', { name: 'Обновить предложения' })).toBeTruthy()
    expect(view.calls.filter(call => call.method === 'POST').map(call => `${call.method} ${call.path}`)).toEqual([resourceOrderPath])
  })

  it('the vendor can find the deal after the offer is selected for resource agreement', async () => {
    mount('/vendor-app/offer-requests', {
      '/vendor/offer-requests': [{ ...REQUEST, status: 'closed', closeReason: 'resource_agreement', offer: OFFER }],
    })
    expect((await screen.findByRole('link', { name: 'Открыть сделки' })).getAttribute('href')).toBe('/vendor-app/deals')
    expect(screen.getByText('Пара выбрала ваше предложение. Предложите время и ресурсы в сделке.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Изменить ответ' })).toBeNull()
  })

  it('lost response retries the identical key, without a second intent', async () => {
    let first = true
    const view = mount('/wedding/slot/s1', {
      '/weddings/w1/slots/s1/shortlist': [offered()],
      [acceptPath]: () => { if (first) { first = false; throw new TypeError('connection lost') } return booked },
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Принять предложение: День целиком' }))
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: 'Принять предложение: День целиком' }))
    await waitFor(() => expect(view.calls.filter(call => `${call.method} ${call.path}` === acceptPath)).toHaveLength(2))
    const attempts = view.calls.filter(call => `${call.method} ${call.path}` === acceptPath)
    expect(attempts[0]!.key).toBeTruthy()
    expect(attempts[1]!.key).toBe(attempts[0]!.key)
  })

  it('double tap while pending sends one POST', async () => {
    let resolve: (reply: Reply) => void = () => undefined
    const reply = new Promise<Reply>(done => { resolve = done })
    const view = mount('/wedding/slot/s1', {
      '/weddings/w1/slots/s1/shortlist': [offered()], [acceptPath]: () => reply,
    })
    const button = await screen.findByRole('button', { name: 'Принять предложение: День целиком' })
    fireEvent.click(button); fireEvent.click(button)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(view.calls.filter(call => `${call.method} ${call.path}` === acceptPath)).toHaveLength(1)
    resolve(booked)
    await waitFor(() => expect(view.calls.filter(call => call.path === '/weddings/w1/slots').length).toBeGreaterThan(1))
  })

  it.each(['offer_expired', 'offer_stale_date', 'offer_superseded', 'request_closed', 'offer_declined', 'slot_taken', 'date_taken', 'vendor_unavailable', 'resource_booking_required'])('409 %s is visible, requires reload and never claims success', async code => {
    const view = mount('/compare?slot=s1&entries=e1,e2', {
      '/weddings/w1/slots/s1/shortlist': [offered(), E2],
      [acceptPath]: withStatus(409, { error: { code, message: 'REFUSAL_CANARY' } }),
    })
    const accept = await screen.findByRole('button', { name: 'Принять предложение: День целиком' })
    accept.focus()
    fireEvent.click(accept)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).not.toContain('REFUSAL_CANARY')
    expect(alert.textContent!.length).toBeGreaterThan(10)
    expect(screen.queryByText('Бронь создана по условиям предложения')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Принять предложение: День целиком' })).toBeNull()
    const refresh = screen.getByRole('button', { name: 'Обновить предложения' })
    expect(document.activeElement).toBe(refresh)
    fireEvent.click(refresh)
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Сравнение' }))
    await waitFor(() => expect(view.calls.filter(call => call.path === '/weddings/w1/slots/s1/shortlist').length).toBeGreaterThan(1))
  })

  it.each(['helper', 'coordinator'])('%s cannot accept on the slot or comparison', async role => {
    for (const route of ['/wedding/slot/s1', '/compare?slot=s1&entries=e1,e2']) {
      const view = mount(route, {
        '/weddings': [{ ...WEDDING, role }],
        '/weddings/w1/slots/s1/shortlist': [offered(), E2],
      })
      await screen.findByText('День целиком')
      expect(screen.queryByRole('button', { name: /Принять предложение/ })).toBeNull()
      view.unmount()
    }
  })

  it.each(['expired', 'oldDate', 'closed', 'busy', 'unavailable', 'booked'])('%s is not actionable', async state => {
    const request = { ...REQUEST, offer: { ...OFFER, ...(state === 'expired' ? { validUntil: '2020-01-01' } : {}) },
      ...(state === 'oldDate' ? { weddingDate: '2027-05-01' } : {}),
      ...(state === 'closed' ? { status: 'closed', closeReason: 'removed' } : {}),
    }
    mount('/wedding/slot/s1', {
      '/weddings/w1/slots': [state === 'booked' ? booked : SLOT],
      '/weddings/w1/slots/s1/shortlist': [entry('e1', 'v1', 'Анна Фотограф', 1, {
        request, ...(state === 'busy' ? { occupancy: 'busy' } : {}), ...(state === 'unavailable' ? { available: false } : {}),
      })],
    })
    await screen.findByText('День целиком')
    expect(screen.queryByRole('button', { name: /Принять предложение/ })).toBeNull()
  })

  it('validUntil uses the wedding timezone even when the device already crossed midnight', async () => {
    vi.setSystemTime(new Date('2026-09-28T01:00:00Z'))
    mount('/wedding/slot/s1', {
      '/weddings': [{ ...WEDDING, role: 'couple', tz: 'Pacific/Honolulu' }],
      '/weddings/w1/slots/s1/shortlist': [entry('e1', 'v1', 'Анна Фотограф', 1, {
        request: { ...REQUEST, offer: { ...OFFER, validUntil: '2026-09-27' } },
      })],
    })
    expect(await screen.findByRole('button', { name: 'Принять предложение: День целиком' })).toBeTruthy()
    expect(screen.queryByText('Срок предложения истёк')).toBeNull()
  })
})
