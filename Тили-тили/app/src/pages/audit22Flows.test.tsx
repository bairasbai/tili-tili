// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Home from './Home'
import { Budget, Guests, Timeline } from './Wedding'
import { ContractWizard, InviteEditor } from './Tools'
import EventInvitations from './EventInvitations'
import { Logistics } from './Logistics'
import { Join } from './Team'
import { GiftPick } from './Wishlist'
import Invite from './Invite'
import { saveTokens } from '@/lib/api/client'
import { saveGuestToken } from '@/lib/api/guest'
import { setI18nLang } from '@/lib/i18n'
import type { Slot } from '@/lib/types'

const store = vi.hoisted(() => ({ weddingId: '71000000-0000-4000-8000-000000000001', weddingDate: '2030-06-14',
  slots: [] as Slot[], slotsState: 'ready', weddingsState: 'ready', setWeddingId: vi.fn(), finishOnboarding: vi.fn() }))
vi.mock('@/lib/store', () => ({ useStore: () => store, useSlotsForRole: () => false }))
const W = store.weddingId, EXTRA = '71000000-0000-4000-8000-000000000002', DEAL = '71000000-0000-4000-8000-000000000003'
const OTHER_W = '71000000-0000-4000-8000-000000000004'
const program = { id: EXTRA, name: 'Второй день', kind: 'second_day' as const, date: '2030-06-16', timeZone: 'Asia/Yekaterinburg', isMain: false, location: null }
const wedding = { id: W, title: 'Синтетическая пара', date: store.weddingDate, tz: 'Europe/Moscow', city: { name: 'Уфа', region: 'Башкортостан' } }
const money = (amount: number) => ({ amount, currency: 'RUB' })
type Call = { path: string; method: string; body: unknown; key: string | null; authorization: string | null; signal?: AbortSignal | null }
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ETag: '"audit22-v1"' } })
let calls: Call[], people: unknown[], timeline: unknown[], unknown: string[]
let handler: ((call: Call) => Response | Promise<Response> | undefined) | undefined
let blobs: Blob[]
function mount(page: React.ReactNode, path = '/') { return render(<MemoryRouter initialEntries={[path]}>{page}</MemoryRouter>) }
const writes = (suffix: string) => calls.filter(c => c.method !== 'GET' && c.path.endsWith(suffix))
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setI18nLang('ru'); store.slots = []; store.setWeddingId.mockReset()
  calls = []; people = []; timeline = []; unknown = []; blobs = []; handler = undefined
  saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: W, sid: EXTRA }))}.signature`, refreshToken: 'synthetic-a22' })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname.replace(/^\/api/, '')
    const headers = new Headers(init?.headers)
    const call = { path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) as unknown : null,
      key: headers.get('Idempotency-Key'), authorization: headers.get('Authorization'), signal: init?.signal }; calls.push(call)
    const custom = handler?.(call); if (custom) return custom
    if (call.method === 'GET') {
      if (path === '/weddings') return json([{ ...wedding, role: 'couple' }, { ...wedding, id: OTHER_W, role: 'helper' }])
      if (path === `/weddings/${W}`) return json(wedding)
      if (path.endsWith('/guests')) return json(people)
      if (path.endsWith('/slots')) return json([])
      if (path.endsWith('/events')) return json([program])
      if (path.endsWith('/timeline')) return json(timeline)
      if (path.endsWith('/timeline/acknowledgments')) return json({ items: [], version: 'audit22-v1' })
      if (path.endsWith('/tips')) return json({ items: [] })
      if (path.endsWith('/budget')) return json({ total: money(0), spent: money(0), reserve: money(0), reserveBps: 1000, settingsVersion: 1,
        categories: [{ id: 'photo', title: 'Фотограф', planned: money(0), fromSlots: 0, items: [] }] })
      if (['/notifications', '/me/favorites'].includes(path) || /\/(tasks|members|buses|hotels)$/.test(path)) return json([])
    }
    if (call.method === 'PATCH' && path === `/weddings/${W}`) return json(wedding)
    if (call.method === 'POST' && /\/(items|hotels)$/.test(path)) return json({ id: DEAL }, 201)
    if (call.method === 'PUT' && path.endsWith('/timeline')) return json(call.body)
    unknown.push(`${call.method} ${path}`)
    return json({ error: { code: 'test_route', message: 'Непредусмотренный запрос' } }, 500)
  }))
  vi.stubGlobal('URL', URL)
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:synthetic-a22' })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
})
afterEach(async () => {
  cleanup(); await act(async () => undefined); saveGuestToken(null); saveTokens(null)
  vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear()
  expect(unknown).toEqual([])
})

describe('audit22 real page output and HTTP mutations (FE04–12)', () => {
  it('FE04 Home counts each named family row once, including independent yes/pending answers', async () => {
    localStorage.setItem('tt_wedding_id', JSON.stringify(W))
    people = [{ id: 'g1', partyId: 'p', partyPosition: 1, partySize: 2, name: 'Анна', status: 'yes', plusOne: true },
      { id: 'g2', partyId: 'p', partyPosition: 2, partySize: 2, name: 'Борис', status: 'pending' }]
    mount(<Home />)
    await screen.findByText('1 подтвердили · 1 ждут ответа')
    expect(screen.queryByRole('heading', { name: 'С чего начать подготовку' })).toBeNull()
  })
  it.each([program.date, null])('FE05 contract preview uses selected event date %s, including unknown date', async date => {
    store.slots = [{ id: 'slot', categoryId: 'photo', label: 'Фотограф', icon: '📷', tile: '', state: 'booked', dealId: DEAL,
      dealState: 'booked', vendor: 'Синтетический фотограф', programEvent: { ...program, date } }]
    mount(<ContractWizard />, `/contract?deal=${DEAL}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Далее' }))
    const label = screen.getByText('Дата оказания услуги')
    expect(label.parentElement?.textContent).toContain(date ? '16 июня 2030' : 'уточняется')
    expect(label.parentElement?.textContent).not.toContain('14 июня')
  })
  it('FE06 displays and edits additional block in its own zone; retains its eventId in the saved list', async () => {
    timeline = [{ id: 'block-extra', eventId: EXTRA, name: 'Ужин второго дня', startsAt: '2030-06-16T05:00:00.000Z', endsAt: null, forGuests: true }]
    mount(<Timeline />)
    const block = await screen.findByText('Ужин второго дня')
    await waitFor(() => expect(block.closest('.card-s')?.textContent).toContain('10:00'))
    fireEvent.click(screen.getByRole('button', { name: 'Править' }))
    fireEvent.click(screen.getByRole('button', { name: 'Изменить блок: Ужин второго дня' }))
    const input = screen.getByLabelText('Начало блока')
    expect((input as HTMLInputElement).value).toContain('2030-06-16T10:00')
    fireEvent.change(input, { target: { value: '2030-06-16T11:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить блок' }))
    await waitFor(() => expect(writes('/timeline')).toHaveLength(1))
    expect(writes('/timeline')[0]!.body).toMatchObject([{ eventId: EXTRA, startsAt: '2030-06-16T06:00:00.000Z' }])
  })
  it.each(['150000,00', '-5000', '1e3'])('FE07 total budget refuses malformed whole rubles %s without changing amount', async text => {
    mount(<Budget />)
    await screen.findByText('Фотограф')
    fireEvent.change(await screen.findByPlaceholderText('Общий бюджет, ₽'), { target: { value: text } })
    const field = screen.getByPlaceholderText('Общий бюджет, ₽').parentElement!
    fireEvent.click(within(field).getByRole('button'))
    await screen.findByRole('alert')
    expect(writes(`/weddings/${W}`)).toHaveLength(0)
    expect((screen.getByPlaceholderText('Общий бюджет, ₽') as HTMLInputElement).value).toBe(text)
  })
  it('FE07 custom expense refuses fractional input and preserves the draft', async () => {
    mount(<Budget />)
    await screen.findByText('Фотограф')
    fireEvent.click(screen.getByRole('button', { name: 'Добавить расход' }))
    const title = screen.getByPlaceholderText<HTMLInputElement>('Статья расхода (например, «Фейерверк»)')
    const amount = screen.getByPlaceholderText<HTMLInputElement>('Сумма, ₽')
    fireEvent.change(title, { target: { value: 'Салют' } })
    fireEvent.change(amount, { target: { value: '1500,50' } })
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Добавить' })
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    await screen.findByRole('alert')
    expect(writes('/items')).toHaveLength(0)
    expect(title.value).toBe('Салют')
    expect(amount.value).toBe('1500,50')
  })
  it('постоянные подписи бюджетных черновиков различимы после ввода', async () => {
    mount(<Budget />)
    await screen.findByText('Фотограф')
    const total = await screen.findByLabelText('Общий бюджет, ₽') as HTMLInputElement
    expect(total.parentElement && within(total.parentElement).getByRole('button', { name: 'Задать бюджет' })).toBeTruthy()
    fireEvent.change(total, { target: { value: '120 000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Добавить расход' }))
    const title = screen.getByLabelText('Название статьи расхода') as HTMLInputElement
    const amount = screen.getByLabelText('Сумма статьи, ₽') as HTMLInputElement
    const category = screen.getByLabelText('Категория бюджета') as HTMLSelectElement
    fireEvent.change(title, { target: { value: 'Тестовая статья' } })
    fireEvent.change(amount, { target: { value: '1000' } })
    for (const [field, label] of [[total, 'Общий бюджет, ₽'], [title, 'Название статьи расхода'], [amount, 'Сумма статьи, ₽'], [category, 'Категория бюджета']] as const) {
      expect(screen.getByLabelText(label)).toBe(field)
      expect(field.labels?.[0]?.textContent).toBe(label)
      expect(field.classList.contains('outline-none')).toBe(false)
    }
    expect(total.value).toBe('120 000')
    expect(title.value).toBe('Тестовая статья')
    expect(amount.value).toBe('1000')
    expect(calls.filter(c => c.method !== 'GET')).toHaveLength(0)
  })
  it('FE07 valid grouped whole-ruble budget still sends its exact minor-unit amount', async () => {
    mount(<Budget />)
    await screen.findByText('Фотограф')
    const input = await screen.findByPlaceholderText('Общий бюджет, ₽')
    fireEvent.change(input, { target: { value: '150 000' } })
    const save = screen.getByRole('button', { name: 'Задать бюджет' }) as HTMLButtonElement
    expect(save.disabled).toBe(false); expect(input.isConnected).toBe(true)
    fireEvent.click(save)
    await waitFor(() => expect(writes(`/weddings/${W}`), JSON.stringify(calls)).toHaveLength(1))
    expect(writes(`/weddings/${W}`)[0]!.body).toEqual({ budgetTotal: money(15_000_000) })
  })
  it('returns from the event roster to the same family row, RSVP filter and keyboard focus', async () => {
    localStorage.setItem('tt_wedding_id', JSON.stringify(W))
    people = [
      { id: 'g1', partyId: 'p1', partyPosition: 1, partySize: 2, name: 'Анна', status: 'yes' },
      { id: 'g2', partyId: 'p1', partyPosition: 2, partySize: 2, name: 'Борис', status: 'pending' },
      { id: 'g3', partyId: 'p2', partyPosition: 1, name: 'Вера', status: 'yes' },
    ]
    handler = call => {
      if (call.method === 'GET' && call.path.endsWith('/invitation-design')) {
        return new Response(JSON.stringify({ draft: { schemaVersion: 1, content: [] }, published: null, version: '0' }), {
          headers: { 'Content-Type': 'application/json', ETag: '"invitation-0"' },
        })
      }
      if (call.method === 'GET' && call.path.endsWith('/invitations')) return json({ event: program, people: [
        { guestId: 'g1', name: 'Анна', invited: true },
        { guestId: 'g2', name: 'Борис', invited: false },
        { guestId: 'g3', name: 'Вера', invited: true },
      ] })
    }
    mount(<Routes>
      <Route path="/wedding/guests" element={<Guests />} />
      <Route path="/wedding/events/:eventId/invitations" element={<EventInvitations />} />
      <Route path="/wedding/invites" element={<InviteEditor />} />
    </Routes>, '/wedding/guests')
    await screen.findByText('Борис')
    fireEvent.click(screen.getByRole('button', { name: 'Ждём', pressed: false }))
    const family = await screen.findByRole('button', { name: 'Приглашения · Анна' })
    fireEvent.click(family)
    expect(screen.getByRole('link', { name: 'Подготовить приглашение · Анна' }).getAttribute('href')).toBe('/wedding/invites')
    fireEvent.click(await screen.findByRole('link', { name: 'Приглашённые · Второй день' }))
    const anna = await screen.findByRole('checkbox', { name: 'Анна' })
    await waitFor(() => expect(document.activeElement).toBe(anna.closest('li')))
    fireEvent.click(screen.getByRole('button', { name: 'Изменить состав' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Борис' }))
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Борис' }).checked).toBe(false)
    fireEvent.click(screen.getByRole('link', { name: 'Вернуться к семье' }))
    const restored = await screen.findByRole('button', { name: 'Приглашения · Анна', expanded: true })
    expect(screen.getByRole('button', { name: 'Ждём', pressed: true })).toBeTruthy()
    expect(screen.queryByText('Вера')).toBeNull()
    expect(document.activeElement).toBe(restored)
    fireEvent.click(screen.getByRole('link', { name: 'Подготовить приглашение · Анна' }))
    const linkList = await screen.findByRole('list', { name: 'Именные ссылки' })
    const primaryRow = within(linkList).getByText('Анна').closest('li')
    await waitFor(() => expect(document.activeElement).toBe(primaryRow))
    fireEvent.click(screen.getByRole('link', { name: 'Вернуться к семье' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Приглашения · Анна', expanded: true })))
    expect(calls.filter(call => call.method !== 'GET')).toEqual([])
  })

  it('shows a linked family room request separately from individual guest placements', async () => {
    localStorage.setItem('tt_wedding_id', JSON.stringify(W))
    handler = call => {
      if (call.method !== 'GET' || !call.path.endsWith('/logistics/lodging')) return
      return json({
        hotels: [{ id: 'hotel', name: 'Тестовый отель', rooms: 4, used: 2 }],
        rooms: [
          { id: 'room1', hotelId: 'hotel', label: 'Семейный номер', capacity: 2, legacyPartyId: 'p1', version: 1 },
          { id: 'room2', hotelId: 'hotel', label: 'Второй номер', capacity: 1, legacyPartyId: null, version: 1 },
        ],
        guests: [{ id: 'g1', label: 'Анна' }, { id: 'g2', label: 'Борис' }],
        placements: [
          { id: 'place1', roomId: 'room1', guestId: 'g1', guestName: 'Анна', checkIn: '2030-06-14', checkOut: '2030-06-15', source: 'guest', version: 1 },
          { id: 'place2', roomId: 'room2', guestId: 'g2', guestName: 'Борис', checkIn: '2030-06-14', checkOut: '2030-06-15', source: 'hotel', version: 1 },
        ],
        requests: [{ hotelId: 'hotel', partyId: 'p2', label: 'Вера' }],
        team: [],
      })
    }
    mount(<Logistics />)
    fireEvent.click(await screen.findByRole('button', { name: 'План размещения' }))
    const linked = (await screen.findByText('Семейная заявка привязана к номеру')).closest('article')!
    const personal = screen.getByRole('heading', { name: /Второй номер/ }).closest('article')!
    expect(within(within(linked).getByRole('region', { name: 'Размещение гостей' })).getByText(/^Анна ·/)).toBeTruthy()
    expect(within(personal).queryByText('Семейная заявка привязана к номеру')).toBeNull()
    expect(within(personal).getByText(/^Борис ·/)).toBeTruthy()
    expect(screen.getByText('Вера')).toBeTruthy()
    expect(calls.filter(call => call.method !== 'GET')).toEqual([])
  })

  it('DES-B2b-02 hotel form retains five visible labels and draft values until cancel', async () => {
    localStorage.setItem('tt_wedding_id', JSON.stringify(W))
    mount(<Logistics />)
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить отельный блок' }))
    const fields = [
      ['Название отеля', 'Тестовый отель'], ['Номеров', '5'], ['₽/ночь', '1000'],
      ['Бронь до', '2030-06-01'], ['Промокод отеля', 'TEST'],
    ] as const
    for (const [name, value] of fields) {
      const input = screen.getByLabelText(name) as HTMLInputElement
      const label = input.labels?.[0]
      expect(label?.textContent).toBe(name)
      fireEvent.change(input, { target: { value } })
      expect(input.value).toBe(value)
      expect(screen.getByLabelText(name)).toBe(input)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByLabelText('Название отеля')).toBeNull()
    expect(writes('/hotels')).toHaveLength(0)
  })

  it.each(['10 000', '10\u00a0000', '10\u202f000'])('FE08 hotel grouped price %s sends exactly ten thousand rubles', async price => {
    localStorage.setItem('tt_wedding_id', JSON.stringify(W))
    mount(<Logistics />); fireEvent.click(await screen.findByRole('button', { name: 'Добавить отельный блок' }))
    fireEvent.change(screen.getByPlaceholderText('Название отеля'), { target: { value: 'Тестовый отель' } })
    fireEvent.change(screen.getByPlaceholderText('Номеров'), { target: { value: '5' } })
    fireEvent.change(screen.getByPlaceholderText('₽/ночь'), { target: { value: price } })
    fireEvent.click(screen.getByRole('button', { name: 'Добавить отель' }))
    await waitFor(() => expect(writes('/hotels')).toHaveLength(1))
    expect(writes('/hotels')[0]!.body).toMatchObject({ price: money(1_000_000) })
  })
  it('FE08 malformed hotel price remains in the form and sends no request', async () => {
    localStorage.setItem('tt_wedding_id', JSON.stringify(W))
    mount(<Logistics />); fireEvent.click(await screen.findByRole('button', { name: 'Добавить отельный блок' }))
    fireEvent.change(screen.getByPlaceholderText('Название отеля'), { target: { value: 'Тестовый отель' } })
    fireEvent.change(screen.getByPlaceholderText('Номеров'), { target: { value: '5' } })
    fireEvent.change(screen.getByPlaceholderText('₽/ночь'), { target: { value: '1000,50' } })
    fireEvent.click(screen.getByRole('button', { name: 'Добавить отель' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Введите цену целым числом рублей')
    expect(writes('/hotels')).toHaveLength(0)
    expect((screen.getByPlaceholderText('₽/ночь') as HTMLInputElement).value).toBe('1000,50')
  })
  it('FE09 accepting a helper invitation selects its returned wedding even when a couple wedding exists', async () => {
    handler = c => c.path === '/invites/test-code' ? json({ role: 'helper', weddingTitle: 'Чужая свадьба' })
      : c.path === '/invites/test-code/accept' ? json({ weddingId: OTHER_W, role: 'helper' }) : undefined
    mount(<Routes><Route path="/join/:code" element={<Join />} /></Routes>, '/join/test-code')
    const button = await screen.findByRole('button', { name: 'Принять приглашение' })
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(button)
    await screen.findByText('Вы в команде!'); expect(store.setWeddingId).toHaveBeenCalledWith(OTHER_W)
  })
  it.each([
    { lang: 'ru', accept: 'Принять приглашение', pending: 'Секунду…', joined: 'Вы в команде!' },
    { lang: 'en', accept: 'Accept the invitation', pending: 'One moment…', joined: 'You’re on the team!' },
  ] as const)('announces a pending invitation and focuses the confirmation in $lang', async ({ lang, accept, pending, joined }) => {
    setI18nLang(lang)
    let finish!: (response: Response) => void
    const response = new Promise<Response>(resolve => { finish = resolve })
    handler = call => call.path === '/invites/test-code' ? json({ role: 'helper', weddingTitle: 'Синтетическая свадьба' })
      : call.path === '/invites/test-code/accept' ? response : undefined
    mount(<Routes><Route path="/join/:code" element={<Join />} /></Routes>, '/join/test-code')
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: accept })
    await waitFor(() => expect(button.disabled).toBe(false))
    button.focus()
    fireEvent.click(button)

    expect.soft(screen.queryByRole('status')?.textContent).toBe(pending)
    expect(button.disabled).toBe(true)
    expect(store.setWeddingId).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: joined })).toBeNull()

    await act(async () => { finish(json({ weddingId: OTHER_W, role: 'helper' })) })
    const heading = await screen.findByRole('heading', { name: joined })
    expect(document.activeElement).toBe(heading)
    expect(store.setWeddingId).toHaveBeenCalledExactlyOnceWith(OTHER_W)
  })
  it.each([
    { lang: 'ru', accept: 'Принять приглашение', leave: 'Открыть приложение', role: 'помощник',
      rights: 'Вам будет доступно', warning: 'Ссылка недействительна: истекла, отозвана или уже использована' },
    { lang: 'en', accept: 'Accept the invitation', leave: 'Open the app', role: 'helper',
      rights: 'You’ll get access to', warning: 'This link has expired, been revoked, or already been used' },
  ] as const)('withdraws revoked team invitation after acceptance fails in $lang', async ({ lang, accept, leave, role, rights, warning }) => {
    setI18nLang(lang)
    const title = 'Synthetic RSVP Family'
    handler = call => call.path === '/invites/test-code' ? json({ role: 'helper', weddingTitle: title })
      : call.path === '/invites/test-code/accept'
        ? json({ error: { code: 'gone', message: 'Ссылка недействительна: истекла, отозвана или уже использована' } }, 410)
        : undefined
    mount(<Routes><Route path="/join/:code" element={<Join />} /><Route path="/" element={<h1>Public landing</h1>} /></Routes>, '/join/test-code')
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: accept })
    await waitFor(() => expect(button.disabled).toBe(false))
    expect(screen.getByRole('heading', { name: new RegExp(title) })).toBeTruthy()
    expect(screen.getByText(role)).toBeTruthy()
    expect(screen.getByText(rights)).toBeTruthy()
    button.focus()
    fireEvent.click(button)

    const alert = await screen.findByRole('alert')
    expect.soft(alert.textContent).toBe(warning)
    expect.soft(screen.queryByRole('heading', { name: new RegExp(title) })).toBeNull()
    expect.soft(screen.queryByText(role)).toBeNull()
    expect.soft(screen.queryByText(rights)).toBeNull()
    const remainingAccept = screen.queryByRole<HTMLButtonElement>('button', { name: accept })
    expect.soft(remainingAccept === null || remainingAccept.disabled).toBe(true)
    expect(store.setWeddingId).not.toHaveBeenCalled()
    expect(writes('/accept')).toHaveLength(1)

    const leaveButton = screen.getByRole('button', { name: leave })
    expect(document.activeElement).toBe(leaveButton)
    fireEvent.click(leaveButton)
    await screen.findByRole('heading', { name: 'Public landing' })
  })
  it.each(['network', 'focus'])('hides team invitation during %s recovery and rejects an obsolete preview response', async mode => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    const title = 'Synthetic private family'
    let resolveObsolete!: (value: Response) => void
    let resolveCurrent!: (value: Response) => void
    const obsolete = new Promise<Response>(resolve => { resolveObsolete = resolve })
    const current = new Promise<Response>(resolve => { resolveCurrent = resolve })
    let reads = 0
    handler = call => {
      if (call.path !== '/invites/test-code' || call.method !== 'GET') return undefined
      reads += 1
      return reads === 1 ? json({ role: 'helper', weddingTitle: title }) : reads === 2 ? obsolete : current
    }
    const setActive = (active: boolean) => {
      if (mode === 'network') online.mockReturnValue(active)
      const event = mode === 'network' ? (active ? 'online' : 'offline') : (active ? 'focus' : 'blur')
      act(() => window.dispatchEvent(new Event(event)))
    }
    const expectInvitationUnavailable = () => {
      expect.soft(screen.queryByRole('heading', { name: new RegExp(title) })).toBeNull()
      expect.soft(screen.queryByText('Вам будет доступно')).toBeNull()
      const accept = screen.queryByRole<HTMLButtonElement>('button', { name: 'Принять приглашение' })
      expect.soft(accept === null || accept.disabled).toBe(true)
    }
    mount(<Routes><Route path="/join/:code" element={<Join />} /></Routes>, '/join/test-code')
    await screen.findByRole('heading', { name: new RegExp(title) })
    setActive(false)
    expectInvitationUnavailable()
    setActive(true)
    await waitFor(() => expect(reads).toBe(2))
    expectInvitationUnavailable()

    setActive(false)
    if (mode === 'focus') {
      act(() => window.dispatchEvent(new Event('online')))
      expect(reads).toBe(2)
    }
    setActive(true)
    await waitFor(() => expect(reads).toBe(3))
    expectInvitationUnavailable()
    await act(async () => {
      resolveCurrent(json({ error: { code: 'gone', message: 'Ссылка недействительна: истекла, отозвана или уже использована' } }, 410))
    })
    expect((await screen.findByRole('alert')).textContent).toBe('Ссылка недействительна: истекла, отозвана или уже использована')
    await act(async () => { resolveObsolete(json({ role: 'helper', weddingTitle: title })) })
    expectInvitationUnavailable()
    expect(store.setWeddingId).not.toHaveBeenCalled()
    expect(writes('/accept')).toHaveLength(0)
  })
  it('waits for the acceptance receipt when rereading a just-used invitation returns 410', async () => {
    let finish!: (response: Response) => void
    const pending = new Promise<Response>(resolve => { finish = resolve })
    let reads = 0
    handler = call => {
      if (call.path === '/invites/test-code/accept') return pending
      if (call.path !== '/invites/test-code') return undefined
      reads += 1
      return reads === 1 ? json({ role: 'helper', weddingTitle: 'Synthetic pending family' })
        : json({ error: { code: 'gone', message: 'Уже использовано' } }, 410)
    }
    mount(<Routes><Route path="/join/:code" element={<Join />} /></Routes>, '/join/test-code')
    const accept = await screen.findByRole('button', { name: 'Принять приглашение' })
    accept.focus()
    fireEvent.click(accept)
    await waitFor(() => expect(writes('/accept')).toHaveLength(1))
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(reads).toBe(2))
    expect(screen.queryByRole('heading', { name: /Synthetic pending family/ })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Открыть приложение' })).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Секунду…')
    await act(async () => { finish(json({ weddingId: OTHER_W, role: 'helper' })) })
    const heading = await screen.findByRole('heading', { name: 'Вы в команде!' })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(store.setWeddingId).toHaveBeenCalledExactlyOnceWith(OTHER_W)
  })
  it.each(['lost body', 'invalid receipt', 'HTTP timeout', 'server failure'])('recovers team acceptance after %s without sending a second POST', async failure => {
    const failedReceipt = failure === 'lost body' ? new Response(new ReadableStream({
      start(controller) { controller.error(new Error('Synthetic network interruption')) },
    }), { headers: { 'Content-Type': 'application/json' } })
      : failure === 'invalid receipt' ? json({ weddingId: 'invalid', role: 'helper' })
        : json({ error: { code: 'test_failure' } }, failure === 'HTTP timeout' ? 408 : 503)
    handler = call => {
      if (call.path === '/invites/test-code') return json({ role: 'helper', weddingTitle: 'Private preview', inviterName: 'Private inviter' })
      if (call.path === '/invites/test-code/accept') return failedReceipt
      if (call.path === '/invites/test-code/acceptance') return json({ weddingId: OTHER_W, role: 'coordinator' })
      return undefined
    }
    mount(<Routes><Route path="/join/:code" element={<Join />} /></Routes>, '/join/test-code')
    const accept = await screen.findByRole('button', { name: 'Принять приглашение' })
    accept.focus()
    fireEvent.click(accept)
    const check = await screen.findByRole('button', { name: 'Проверить принятие' })
    await waitFor(() => expect(document.activeElement).toBe(check))
    expect(screen.queryByText(/Private preview/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Принять приглашение' })).toBeNull()
    expect(store.setWeddingId).not.toHaveBeenCalled()
    expect(calls.some(call => call.path.endsWith('/acceptance'))).toBe(false)

    fireEvent.click(check)
    const heading = await screen.findByRole('heading', { name: 'Вы в команде!' })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(screen.getByText('Ваша роль · Координатор')).toBeTruthy()
    expect(screen.queryByText(/Private inviter/)).toBeNull()
    expect(store.setWeddingId).toHaveBeenCalledExactlyOnceWith(OTHER_W)
    const receipt = calls.find(call => call.path === '/invites/test-code/acceptance')
    expect(receipt).toMatchObject({ method: 'GET', authorization: expect.stringMatching(/^Bearer /) })
    expect(writes('/accept')).toHaveLength(1)
  })
  it('keeps a receipt check available after a 410 on a reopened team invitation', async () => {
    let checks = 0
    const gone = () => json({ error: { code: 'gone', message: 'Ссылка закрыта' } }, 410)
    handler = call => call.path === '/invites/test-code' ? gone()
      : call.path === '/invites/test-code/acceptance' ? (++checks === 1 ? gone() : json({ weddingId: OTHER_W, role: 'couple' }))
        : undefined
    mount(<Routes><Route path="/join/:code" element={<Join />} /></Routes>, '/join/test-code')
    await screen.findByText('Ссылка недействительна: истекла, отозвана или уже использована')
    const check = screen.getByRole<HTMLButtonElement>('button', { name: 'Проверить принятие' })
    check.focus()
    fireEvent.click(check)
    await screen.findByText('Принятие приглашения пока не подтверждено. Проверьте результат.')
    expect(check.disabled).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(check))
    expect(screen.queryByRole('button', { name: 'Принять приглашение' })).toBeNull()
    expect(store.setWeddingId).not.toHaveBeenCalled()

    fireEvent.click(check)
    await screen.findByRole('heading', { name: 'Вы в команде!' })
    expect(store.setWeddingId).toHaveBeenCalledExactlyOnceWith(OTHER_W)
    expect(checks).toBe(2)
    expect(writes('/accept')).toHaveLength(0)
  })
  it('requires a fresh preview and explicit retry after team acceptance times out before committing', async () => {
    let finishPreview!: (response: Response) => void
    const nextPreview = new Promise<Response>(resolve => { finishPreview = resolve })
    let previews = 0
    handler = call => {
      if (call.path === '/invites/test-code') {
        return ++previews === 1 ? json({ role: 'helper', weddingTitle: 'Obsolete preview' }) : nextPreview
      }
      if (call.path === '/invites/test-code/acceptance') return json({ error: { code: 'gone' } }, 410)
      if (call.path === '/invites/test-code/accept') {
        if (writes('/accept').length > 1) return json({ weddingId: OTHER_W, role: 'helper' })
        return new Promise<Response>((_, reject) => {
          call.signal?.addEventListener('abort', () => reject(call.signal?.reason), { once: true })
        })
      }
      return undefined
    }
    mount(<Routes><Route path="/join/:code" element={<Join />} /></Routes>, '/join/test-code')
    const accept = await screen.findByRole('button', { name: 'Принять приглашение' })
    vi.useFakeTimers()
    try {
      fireEvent.click(accept)
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    } finally {
      vi.useRealTimers()
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить принятие' }))
    await waitFor(() => expect(previews).toBe(2))
    expect(screen.queryByText(/Obsolete preview/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Принять приглашение' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Проверить принятие' })).toBeTruthy()
    expect(writes('/accept')).toHaveLength(1)

    await act(async () => { finishPreview(json({ role: 'helper', weddingTitle: 'Fresh preview' })) })
    await screen.findByRole('heading', { name: /Fresh preview/ })
    expect(writes('/accept')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Принять приглашение' }))
    await screen.findByRole('heading', { name: 'Вы в команде!' })
    expect(writes('/accept')).toHaveLength(2)
    expect(store.setWeddingId).toHaveBeenCalledExactlyOnceWith(OTHER_W)
  })
  it.each(['account change', 'code change', 'unmount'])('ignores a late team acceptance check after %s', async change => {
    let finish!: (response: Response) => void
    const receipt = new Promise<Response>(resolve => { finish = resolve })
    handler = call => call.path === '/invites/test-code/acceptance' ? receipt
      : ['/invites/test-code', '/invites/other-code'].includes(call.path) ? json({ error: { code: 'gone' } }, 410)
        : undefined
    const view = mount(<><Link to="/join/other-code">Другая ссылка</Link>
      <Routes><Route path="/join/:code" element={<Join />} /></Routes></>, '/join/test-code')
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить принятие' }))
    await waitFor(() => expect(calls.some(call => call.path.endsWith('/acceptance'))).toBe(true))
    if (change === 'account change') {
      act(() => saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: OTHER_W, sid: DEAL }))}.signature`,
        refreshToken: 'synthetic-second-account' }))
    } else if (change === 'code change') {
      fireEvent.click(screen.getByRole('link', { name: 'Другая ссылка' }))
    } else {
      view.unmount()
    }
    await act(async () => { finish(json({ weddingId: OTHER_W, role: 'couple' })) })
    expect(store.setWeddingId).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: 'Вы в команде!' })).toBeNull()
    expect(writes('/accept')).toHaveLength(0)
  })
  it('discards a completed team invitation receipt when the session changes', async () => {
    handler = call => call.path === '/invites/test-code' ? json({
      role: 'helper', weddingTitle: 'Synthetic wedding', inviterName: 'Synthetic private inviter',
    }) : call.path === '/invites/test-code/accept' ? json({ weddingId: OTHER_W, role: 'helper' }) : undefined
    mount(<Routes><Route path="/join/:code" element={<Join />} /></Routes>, '/join/test-code')
    fireEvent.click(await screen.findByRole('button', { name: 'Принять приглашение' }))
    await screen.findByRole('heading', { name: 'Вы в команде!' })
    expect(screen.getByText(/Synthetic private inviter/)).toBeTruthy()
    act(() => saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: OTHER_W, sid: DEAL }))}.signature`,
      refreshToken: 'synthetic-second-account' }))
    expect(screen.queryByRole('heading', { name: 'Вы в команде!' })).toBeNull()
    expect(screen.queryByText(/Synthetic private inviter/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Открыть нашу свадьбу/ })).toBeNull()
  })
  it('keeps the team invitation code when refresh expires the session during acceptance', async () => {
    handler = call => call.path === '/invites/test-code' ? json({ role: 'helper', weddingTitle: 'Synthetic wedding' })
      : call.path === '/invites/test-code/accept' || call.path === '/auth/refresh'
        ? json({ error: { code: 'unauthorized', message: 'Войдите снова' } }, 401) : undefined
    mount(<Routes><Route path="/join/:code" element={<Join />} /><Route path="/auth" element={<h1>Sign in again</h1>} /></Routes>,
      '/join/test-code')
    fireEvent.click(await screen.findByRole('button', { name: 'Принять приглашение' }))
    await screen.findByRole('heading', { name: 'Sign in again' })
    expect(sessionStorage.getItem('tt_join_code')).toBe('test-code')
    expect(writes('/auth/refresh')).toHaveLength(1)
    expect(store.setWeddingId).not.toHaveBeenCalled()
  })
  it.each(['gift', 'fund', 'gift-remount', 'fund-remount', 'gift-closed-remount'])('FE10 an unknown %s contribution outcome retries the same idempotency key and body', async mode => {
    const kind = mode.startsWith('gift') ? 'gift' : 'fund'
    saveGuestToken('synthetic-guest-a22')
    const item = { id: DEAL, name: 'Тестовое желание', group: true, price: money(100000), funded: money(0), reserved: false }
    let attempts = 0
    handler = c => {
      if (c.path === '/gifts/synthetic-guest-a22' && c.method === 'GET') return json({ gifts: kind === 'gift' ? [{ ...item, reserved: mode.includes('closed') && attempts > 0 }] : [], funds: kind === 'fund' ? [{ id: DEAL, name: 'Тестовый фонд', target: money(100000), collected: money(0) }] : [] })
      if (c.method === 'POST' && c.path.startsWith('/gifts/')) { attempts++; return attempts === 1 ? Promise.reject(new TypeError('Lost response')) : json(item) }
      if (c.path.endsWith('/team')) return json([])
      return undefined
    }
    mount(<GiftPick />)
    fireEvent.click(await screen.findByRole('button', { name: kind === 'gift' ? /Скинуться/ : 'Обещаю внести' }))
    fireEvent.change(screen.getByPlaceholderText('Сумма, ₽'), { target: { value: '100' } })
    fireEvent.click(screen.getByRole('button', { name: 'Записать обещание' })); await screen.findByRole('alert')
    if (mode.endsWith('remount')) {
      cleanup(); mount(<GiftPick />)
      // A pending attempt may restore its open form, otherwise reopen it.
      await screen.findByText(kind === 'gift' ? 'Тестовое желание' : 'Тестовый фонд')
      if (!screen.queryByRole('button', { name: 'Повторить обещание' }) && !screen.queryByRole('button', { name: 'Записать обещание' })) {
        fireEvent.click(screen.getByRole('button', { name: kind === 'gift' ? /Скинуться/ : 'Обещаю внести' }))
        fireEvent.change(screen.getByPlaceholderText('Сумма, ₽'), { target: { value: '100' } })
      }
    }
    fireEvent.click(screen.queryByRole('button', { name: 'Повторить обещание' }) ?? screen.getByRole('button', { name: 'Записать обещание' }))
    await waitFor(() => expect(attempts).toBe(2))
    const posts = calls.filter(c => c.method === 'POST'); expect(posts[0]!.key).toBeTruthy()
    expect(posts[1]!.key).toBe(posts[0]!.key); expect(posts[1]!.body).toEqual(posts[0]!.body)
  })
  it('FE06 conflict refresh reloads event timezone together with the new timeline version', async () => {
    let version = 1
    const block = { id: 'extra', eventId: EXTRA, name: 'Изменяемый ужин', startsAt: '2030-06-16T05:00:00.000Z', forGuests: true }
    const response = (data: unknown) => { const r = json(data); r.headers.set('ETag', `"v${version}"`); return r }
    handler = c => {
      if (c.method === 'GET' && c.path.endsWith('/timeline')) return response([block])
      if (c.method === 'GET' && c.path.endsWith('/events')) return response([{ ...program, timeZone: version === 1 ? 'Asia/Yekaterinburg' : 'Asia/Vladivostok' }])
      if (c.method === 'PUT' && c.path.endsWith('/timeline')) { version = 2; return json({ error: { code: 'timeline_conflict', message: 'Программа изменилась' } }, 409) }
      return undefined
    }
    mount(<Timeline />); await screen.findByText('Изменяемый ужин')
    await waitFor(() => expect(screen.getByText('Изменяемый ужин').closest('.card-s')?.textContent).toContain('10:00'))
    fireEvent.click(screen.getByRole('button', { name: 'Править' }))
    fireEvent.click(screen.getByRole('button', { name: 'Изменить блок: Изменяемый ужин' }))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить блок' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Обновить' }))
    await waitFor(() => expect(screen.getByText('Изменяемый ужин').closest('.card-s')?.textContent).toContain('15:00'))
  })
  it('SC-008 lets a coordinator resume editing after another session deleted the open block', async () => {
    const timelinePath = `/weddings/${W}/timeline`
    const removed = { id: 'removed-block', name: 'Сбор гостей', startsAt: '2030-06-16T05:00:00.000Z' }
    const survivor = { id: 'stable-block', name: 'Церемония', startsAt: '2030-06-16T06:00:00.000Z' }
    let blocks = [removed, survivor]
    let version = '1'
    const snapshot = () => {
      const response = json(blocks)
      response.headers.set('ETag', `"${version}"`)
      return response
    }
    handler = c => {
      if (c.path !== timelinePath) return undefined
      if (c.method === 'GET') return snapshot()
      if (version === '1') {
        version = '2'
        blocks = [survivor]
        return json({ error: { code: 'timeline_conflict', message: 'Программа уже изменена — обновите её и проверьте свои правки' } }, 409)
      }
      blocks = c.body as typeof blocks
      version = '3'
      return snapshot()
    }
    mount(<Timeline />)
    await screen.findByText(removed.name)
    fireEvent.click(screen.getByRole('button', { name: 'Править' }))
    fireEvent.click(screen.getByRole('button', { name: 'Изменить блок: ' + removed.name }))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить блок' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Обновить' }))
    await screen.findByText('Открытый блок удалён в другой сессии')
    expect(screen.queryByText(removed.name)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть черновик' }))
    const edit = screen.getByRole('button', { name: 'Изменить блок: ' + survivor.name })
    expect(edit.getAttribute('aria-disabled')).toBe('false')
    fireEvent.click(edit)
    const quickAdd = screen.getByLabelText('Название нового блока')
    const detailedName = screen.getByLabelText('Название блока')
    expect(quickAdd).not.toBe(detailedName)
    expect(document.activeElement).toBe(detailedName)
    fireEvent.change(detailedName, { target: { value: 'Начало церемонии' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить блок' }))
    await screen.findByText('Начало церемонии')
    expect(writes(timelinePath)).toHaveLength(2)
    expect(writes(timelinePath)[1]!.body).toEqual([expect.objectContaining({ id: survivor.id, name: 'Начало церемонии' })])
  })
  it('FE10 only an explicit separate promise starts a new intent after an unknown outcome', async () => {
    saveGuestToken('synthetic-intent-a22'); let attempts = 0
    const item = { id: DEAL, name: 'Отдельное желание', group: true, price: money(100000), funded: money(0), reserved: false }
    handler = c => {
      if (c.path === '/gifts/synthetic-intent-a22' && c.method === 'GET') return json({ gifts: [item], funds: [] })
      if (c.method === 'POST' && c.path.startsWith('/gifts/')) { attempts++; return attempts === 1 ? Promise.reject(new TypeError('Lost response')) : json(item) }
      if (c.path.endsWith('/team')) return json([])
      return undefined
    }
    mount(<GiftPick />); fireEvent.click(await screen.findByRole('button', { name: /Скинуться/ }))
    fireEvent.change(screen.getByPlaceholderText('Сумма, ₽'), { target: { value: '100' } })
    fireEvent.click(screen.getByRole('button', { name: 'Записать обещание' })); await screen.findByRole('alert')
    expect((screen.getByRole('button', { name: 'Записать обещание' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Новое отдельное обещание' }))
    fireEvent.click(screen.getByRole('button', { name: /Скинуться/ }))
    fireEvent.change(screen.getByPlaceholderText('Сумма, ₽'), { target: { value: '100' } })
    fireEvent.click(screen.getByRole('button', { name: 'Записать обещание' }))
    await waitFor(() => expect(attempts).toBe(2))
    const posts = calls.filter(c => c.method === 'POST'); expect(posts[0]!.key).toBeTruthy(); expect(posts[1]!.key).not.toBe(posts[0]!.key)
  })
  it('подарки гостя обновляются при смене приглашения в открытой вкладке', async () => {
    const first = 'synthetic-gift-guest-first', second = 'synthetic-gift-guest-second'
    handler = call => {
      if (call.method === 'GET' && [`/join/${first}/team`, `/join/${second}/team`].includes(call.path)) return json({ vendors: [] })
      if (call.method !== 'GET' || (call.path !== `/gifts/${first}` && call.path !== `/gifts/${second}`)) return
      return json({ gifts: [{ id: DEAL, name: call.path.endsWith(first) ? 'Подарок для первой свадьбы' : 'Подарок для второй свадьбы',
        group: false, price: money(100000), reserved: false }], funds: [], antiGifts: [] })
    }
    saveGuestToken(first)
    mount(<GiftPick />)
    await screen.findByText('Подарок для первой свадьбы')

    act(() => saveGuestToken(second))
    await screen.findByText('Подарок для второй свадьбы')
    expect(screen.queryByText('Подарок для первой свадьбы')).toBeNull()
    expect(calls.filter(call => call.path.startsWith('/gifts/')).map(call => call.path)).toEqual([`/gifts/${first}`, `/gifts/${second}`])
  })

  it.each(['saved', 'unwritten', 'different note', 'other token', 'revoked', 'check unavailable'] as const)('FE11 reconciles a lost family RSVP response: %s', async outcome => {
    saveGuestToken('synthetic-rsvp-a22')
    const rsvpPath = '/rsvp/synthetic-rsvp-a22'
    const nextToken = 'synthetic-rsvp-next'
    const original = {
      guestName: 'Анна',
      status: 'pending',
      members: [
        { guestId: 'g1', name: 'Анна', status: 'pending' },
        { guestId: 'g2', name: 'Борис', status: 'pending' },
      ],
      wedding: { ...wedding, date: '2099-06-14' },
    }
    const updates = [
      { guestId: 'g1', status: 'yes', diet: 'other', dietNote: 'Без орехов', transfer: 'need' },
      { guestId: 'g2', status: 'no' },
    ]
    const persisted = {
      ...original,
      status: 'yes',
      members: [
        { ...original.members[0]!, ...updates[0]!, dietNote: outcome === 'different note' ? 'Без молока' : 'Без орехов' },
        { ...original.members[1]!, ...updates[1]! },
      ],
    }
    let releaseCheck!: (response: Response) => void
    const pendingCheck = new Promise<Response>(resolve => { releaseCheck = resolve })
    let reads = 0
    handler = c => {
      if (c.path === rsvpPath && c.method === 'GET') {
        reads++
        if (reads === 1) return json(original)
        if (reads === 2) return pendingCheck
        return json(outcome === 'check unavailable' ? persisted : original)
      }
      if (c.path === rsvpPath && c.method === 'POST') {
        if (writes(rsvpPath).length === 1) return json({ error: { code: 'internal', message: 'Потерян ответ' } }, 500)
        return json(persisted)
      }
      if (c.path === `/rsvp/${nextToken}`) return json({ ...original, guestName: 'Вера', members: [{ ...original.members[0]!, name: 'Вера' }, original.members[1]!] })
      if (c.path.endsWith('/events')) return json({ items: [] })
      if (c.path.endsWith('/menu-vote')) return json({ options: [] })
      if (c.path.endsWith('/shuttle')) return json({ routes: [] })
      if (c.path.endsWith('/hotels')) return json([])
      return undefined
    }
    mount(<Invite />)
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть приглашение' }))
    await waitFor(() => {
      const answers = screen.getAllByRole<HTMLButtonElement>('button', { name: 'Приду' })
      expect(answers).toHaveLength(2)
      expect(answers.every(answer => answer.isConnected && !answer.disabled)).toBe(true)
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Приду' })[0]!)
    fireEvent.click(await screen.findByRole('button', { name: 'Другое' }))
    const note = await screen.findByPlaceholderText<HTMLInputElement>('Например: аллергия на орехи')
    fireEvent.change(note, { target: { value: 'Без орехов' } })
    fireEvent.click(screen.getByRole('button', { name: 'Нужен трансфер' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Не смогу' })[1]!)
    const summary = screen.getByRole('region', { name: 'Кто придёт' })
    expect(within(summary).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Анна · Приду', 'Борис · Не смогу'])
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Сохранить ответы семьи' })
    fireEvent.click(save)
    const check = await screen.findByRole('button', { name: 'Проверить результат' })
    expect(writes(rsvpPath).map(call => call.body)).toEqual([{ members: updates }])
    expect(screen.queryByRole('button', { name: 'Сохранить ответы семьи' })).toBeNull()
    expect(screen.queryByText('Ответы семьи сохранены')).toBeNull()
    expect(note.value).toBe('Без орехов')
    fireEvent.click(check)
    fireEvent.click(screen.getByRole('button', { name: 'Проверяем результат…' }))
    expect(calls.filter(call => call.path === rsvpPath).map(call => [call.method, call.authorization])).toEqual([
      ['GET', null], ['POST', null], ['GET', null],
    ])
    if (outcome === 'other token') {
      act(() => saveGuestToken(nextToken))
      await screen.findByText('Вера')
      await act(async () => releaseCheck(json(persisted)))
      expect(screen.queryByText('Ответы семьи сохранены')).toBeNull()
      expect(screen.queryByDisplayValue('Без орехов')).toBeNull()
      expect(calls.filter(call => call.path === `/rsvp/${nextToken}`).map(call => call.method)).toEqual(['GET'])
      return
    }
    if (outcome === 'revoked') {
      await act(async () => releaseCheck(json({ error: { code: 'gone', message: 'Ссылка отозвана' } }, 410)))
      await screen.findByText('Ссылка больше не действует')
      expect(screen.queryByDisplayValue('Без орехов')).toBeNull()
      expect(writes(rsvpPath)).toHaveLength(1)
      return
    }
    if (outcome === 'check unavailable') {
      await act(async () => releaseCheck(json({ error: { code: 'unavailable', message: 'Нет ответа' } }, 503)))
      await screen.findByText('Не удалось проверить сохранённые ответы. Попробуйте проверить ещё раз.')
      expect(screen.queryByRole('button', { name: 'Сохранить ответы семьи' })).toBeNull()
      expect(note.value).toBe('Без орехов')
      fireEvent.click(screen.getByRole('button', { name: 'Проверить результат' }))
      await screen.findByText('Ответы семьи сохранены')
      expect(calls.filter(call => call.path === rsvpPath).map(call => call.method)).toEqual(['GET', 'POST', 'GET', 'GET'])
      return
    }
    await act(async () => releaseCheck(json(outcome === 'unwritten' ? original : persisted)))
    if (outcome === 'saved') {
      await screen.findByText('Ответы семьи сохранены')
      expect(writes(rsvpPath)).toHaveLength(1)
      expect(screen.getByRole('button', { name: 'Сохранить ответы семьи' }).getAttribute('aria-disabled')).toBe('true')
      return
    }
    await screen.findByText('Ответ пока не подтверждён. Проверьте выбор перед повторной отправкой.')
    expect(note.value).toBe('Без орехов')
    expect(screen.queryByText('Ответы семьи сохранены')).toBeNull()
    expect(writes(rsvpPath)).toHaveLength(1)
    if (outcome === 'unwritten') {
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить ответы семьи' }))
      await screen.findByText('Ответы семьи сохранены')
      expect(calls.filter(call => call.path === rsvpPath).map(call => call.method).slice(0, 4)).toEqual(['GET', 'POST', 'GET', 'POST'])
      expect(writes(rsvpPath).map(call => call.body)).toEqual([{ members: updates }, { members: updates }])
    }
  })
  it('SC-006 refreshes the family shuttle immediately after saving one person’s event refusal', async () => {
    const token = 'synthetic-family-sc006'
    saveGuestToken(token)
    const rsvp = `/rsvp/${token}`
    const shuttle = `/join/${token}/shuttle`
    const extra = { ...program, name: 'Завтрак семьи', guestIds: ['g1', 'g2'] }
    const members = [
      { guestId: 'g1', name: 'Анна', status: 'yes' },
      { guestId: 'g2', name: 'Борис', status: 'yes' },
      { guestId: 'g3', name: 'Вера', status: 'yes' },
    ]
    const eventPeople = members.slice(0, 2).map(p => ({ ...p, status: 'attending', version: '1', source: 'guest_response', request: null }))
    let saved = false
    handler = c => {
      if (c.path === rsvp) return json({ guestName: 'Анна', status: 'yes', members, wedding, events: [extra] })
      if (c.path === rsvp + '/events') return json({ events: [{
        event: extra, deadline: { state: 'none', date: null, timeZone: null, closesAt: null }, people: eventPeople,
      }] })
      if (c.path === rsvp + '/events/' + EXTRA + '/answers') {
        saved = true
        return json({ people: [eventPeople[0], { ...eventPeople[1], status: 'declined', version: '2' }] })
      }
      if (c.path === shuttle) return json({
        routes: [{ id: 'b1', name: 'Рейс на завтрак', eventId: EXTRA, direction: 'outbound', seats: 2, taken: Number(!saved) + 1 }],
        members: members.map(p => {
          const booked = p.guestId === 'g1' || (p.guestId === 'g2' && !saved)
          return { ...p, eligibleBusIds: booked ? ['b1'] : [], busIds: booked ? ['b1'] : [] }
        }),
      })
      if (c.path.endsWith('/menu-vote')) return json({ options: [] })
      if (c.path.endsWith('/day')) return json({ events: [] })
      return undefined
    }
    mount(<Invite />)
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть приглашение' }))
    const routeButtons = () => screen.getAllByRole('button', { name: /Рейс на завтрак/, pressed: true })
    await waitFor(() => expect(routeButtons()).toHaveLength(2))
    fireEvent.click(await screen.findByRole('button', { name: 'Борис — Не приду' }))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(routeButtons()).toHaveLength(1))
    expect(routeButtons()[0]!.getAttribute('aria-pressed')).toBe('true')
    expect(writes('/answers')[0]!.body).toEqual({ answers: [{ guestId: 'g2', status: 'declined', expectedVersion: '1' }] })
    expect(calls.filter(call => call.path === shuttle && call.method === 'GET')).toHaveLength(2)
  })

  it('releases each local guest download URL after a delay and uses the light-fill text token', async () => {
    localStorage.setItem('tt_wedding_id', JSON.stringify(W))
    people = [
      { id: 'g1', name: 'Альфа', status: 'yes', partySize: 1 },
      { id: 'g2', name: 'Бета', status: 'no', partySize: 1 },
      { id: 'g3', name: 'Гамма', status: 'pending', partySize: 1 },
    ]
    mount(<Guests />)
    await screen.findByText('Альфа')
    for (const initial of ['А', 'Б', 'Г']) {
      const badge = screen.getByText(initial, { selector: 'div' })
      expect(badge.classList.contains('text-[var(--on-grad)]')).toBe(true)
      expect(badge.classList.contains('text-white')).toBe(false)
    }
    vi.mocked(URL.createObjectURL).mockReturnValueOnce('blob:synthetic-first').mockReturnValueOnce('blob:synthetic-second')
    vi.mocked(URL.revokeObjectURL).mockClear()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Список CSV' }))
      fireEvent.click(screen.getByRole('button', { name: 'Список CSV' }))
      expect(URL.revokeObjectURL).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(999) })
      expect(URL.revokeObjectURL).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1) })
      expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([['blob:synthetic-first'], ['blob:synthetic-second']])
    } finally {
      vi.useRealTimers()
    }
  })
  it('FE12 guest CSV quotes semicolons, quotes and newlines as one cell and one record', async () => {
    localStorage.setItem('tt_wedding_id', JSON.stringify(W))
    people = [{ id: 'g1', name: 'Анна; "Аня"\nИванова', status: 'yes', partySize: 1,
      dietNote: 'Личное питание', childNeeds: 'Личный детский стульчик', accessibilityNeeds: 'Личный доступ' }]
    mount(<Guests />); await screen.findByText('Анна; "Аня" Иванова')
    fireEvent.click(screen.getByRole('button', { name: 'Список CSV' }))
    expect(blobs).toHaveLength(1)
    const text = await new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = reject; r.readAsText(blobs[0]!) })
    expect(text).toContain('"Анна; ""Аня""\nИванова";Придёт;нет')
    expect(text).not.toContain('Личн')
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:synthetic-a22'), { timeout: 2000 })
  })
})
