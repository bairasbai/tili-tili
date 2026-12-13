// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Invite from '@/pages/Invite'
import { saveTokens } from './api/client'
import { getGuestDay, saveGuestToken, type FamilyRsvpMember } from './api/guest'
import type { components } from './api/schema'
import { setI18nLang } from './i18n'
import type { InvitationDesign } from './invitationDesign'

// Exercise the real Invite/client with server-shaped, version-bound response fixtures.
const TOKEN = 'PRIVATE-GUEST-TOKEN'
const SOURCE = '9007199254740993'
const CAPTURED = '2027-06-13T06:00:00.123456Z'
const NAME = 'Permitted MAIN ceremony'
const VENUE = 'PRIVATE LIVE VENUE'
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', ...headers },
})
const denied = () => json({ error: { code: 'gone', message: 'Guest link revoked' } }, 410)
const day = (name = NAME, sourceVersion = SOURCE) => ({
  date: '2027-06-14', tz: 'Asia/Yekaterinburg', sourceVersion, capturedAt: CAPTURED,
  venue: VENUE, dressCode: null, dressNote: 'PRIVATE DRESS NOTE',
  timeline: [{ id: 'main-block', name, startsAt: '2027-06-14T08:00:00.000Z', endsAt: '2027-06-14T08:30:00.000Z', location: 'Captured main hall', forGuests: true }],
  table: { name: 'PRIVATE TABLE' }, bus: { name: 'PRIVATE BUS', time: '12:00', carrier: 'PRIVATE CARRIER' },
  coordinator: { name: 'PRIVATE COORDINATOR', phone: '+79991234567' },
  chat: { open: true, opensAt: '2027-06-13T04:00:00.000Z', closesAt: '2027-06-15T18:59:59.000Z' },
})
const rsvp = {
  guestName: 'PRIVATE GUEST NAME', status: 'pending',
  wedding: { title: 'PRIVATE WEDDING TITLE', date: '2027-06-14', tz: 'Asia/Yekaterinburg', venue: VENUE, city: { name: 'PRIVATE CITY' }, inviteText: 'PRIVATE INVITATION TEXT', inviteThemeId: 0 },
  events: [{ id: 'additional', name: 'PRIVATE ADDITIONAL EVENT', isMain: false, date: '2027-06-15', timeZone: 'Asia/Yekaterinburg' }],
}
const family = [
  { guestId: 'a231e845-24e7-4b0f-bb77-42d61e3ec356', name: 'Виктор', status: 'no' },
  { guestId: '2ae8a48d-911e-47b8-ada4-f7366dffc130', name: 'Мария', status: 'yes' },
] satisfies (FamilyRsvpMember & { name: string })[]
type Call = { path: string; method: string; headers: Headers; body?: unknown }
type InviteFixture = {
  status?: 'yes' | 'no'
  members?: (Omit<FamilyRsvpMember, 'status'> & { name: string; status: 'yes' | 'no' | 'pending' })[]
  weddingDate?: string
  invitationDesign?: InvitationDesign
  mainEvent?: components['schemas']['GuestInvitedEvent']
  dayArrival?: components['schemas']['VenueArrival']
}
function serve(fixture: InviteFixture = {}) {
  const calls: Call[] = []
  let members = fixture.members
  let weddingDate = fixture.weddingDate ?? rsvp.wedding.date
  const events = fixture.mainEvent ? [fixture.mainEvent, ...rsvp.events] : rsvp.events
  let down = false, code = 200, dayCode: number | null = null, current = day(), hold: Promise<Response> | null = null
  let planB: { reserveAddress: string | null } | undefined
  let thanks: { id: string; text: string; sentAt: string }[] = []
  let future = false
  let rsvpHold: Promise<Response> | null = null
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^\/api/, '').split('?')[0]!
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path, method, headers: new Headers(init?.headers), ...(body ? { body } : {}) })
    if (down) throw new TypeError('Failed to fetch')
    if (path === '/rsvp/' + TOKEN || path === '/join/' + TOKEN + '/day') {
      const status = path.endsWith('/day') ? dayCode ?? code : code
      if (status === 410) return denied()
      if (status === 503) return json({ error: { code: 'unavailable', message: 'Temporarily unavailable' } }, 503)
      if (path.endsWith('/day')) return hold ?? json({ ...current, arrival: fixture.dayArrival, planB }, 200, { etag: `"${current.sourceVersion}"` })
      if (method === 'POST' && members) {
        const submitted = (body as { members: FamilyRsvpMember[] }).members
        members = members.map(member => ({ ...member, ...submitted.find(answer => answer.guestId === member.guestId) }))
        return json({ status: members[0]?.status, guestName: members[0]?.name, members })
      }
      if (future) return rsvpHold ?? json({ ...rsvp, status: 'yes', wedding: { ...rsvp.wedding, date: '2027-07-14' } })
      return json({
        ...rsvp, status: members?.[0]?.status ?? fixture.status ?? rsvp.status, members, events, thanks,
        wedding: { ...rsvp.wedding, date: weddingDate, invitationDesign: fixture.invitationDesign },
      })
    }
    if (path === '/rsvp/' + TOKEN + '/events') return json({ events: [] })
    if (path === '/join/' + TOKEN + '/menu-vote') return json({
      question: '', options: future ? [{ id: 'menu', name: 'Овощи на гриле' }] : [],
    })
    if (path === '/join/' + TOKEN + '/shuttle') return json({
      routes: future ? [{ id: 'bus', name: 'Тестовый рейс', seats: 2, taken: 0 }] : [],
    })
    if (path === '/join/' + TOKEN + '/hotels') return json(future ? [{ id: 'hotel', name: 'Тестовый отель', rooms: 2, booked: 0 }] : [])
    throw new Error('Unexpected fixture request ' + path)
  }))
  return {
    calls, status: (value: number) => { code = value },
    editMember: (change: FamilyRsvpMember) => {
      members = members?.map(member => member.guestId === change.guestId ? { ...member, ...change } : member)
    },
    dayStatus: (value: number) => { dayCode = value },
    replaceProgramme: (programme: ReturnType<typeof day>) => {
      current = programme
      weddingDate = programme.date
    },
    planB: (reserveAddress: string | null) => { planB = { reserveAddress } },
    thanks: (text: string) => { thanks = [{ id: 'thanks-test', text, sentAt: CAPTURED }] },
    future: () => { future = true },
    holdRsvp: (value: Promise<Response>) => { rsvpHold = value },
    hold: (value: Promise<Response> | null) => { hold = value },
    offline: () => { down = true; vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false); fireEvent(window, new Event('offline')) },
    online: () => { down = false; vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true); fireEvent(window, new Event('online')) },
  }
}
const open = () => render(<MemoryRouter initialEntries={['/invite']}><Routes><Route path="/invite" element={<Invite />} /></Routes></MemoryRouter>)
const storedValues = (exclude: string[] = []) => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
  .filter(key => !exclude.includes(key)).map(key => localStorage.getItem(key) ?? '').join('')
async function warm(control: ReturnType<typeof serve>) {
  open(); await act(async () => { await Promise.resolve() }); await screen.findByText(NAME)
  expect(control.calls.some(c => c.path === '/join/' + TOKEN + '/day')).toBe(true)
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}
function mapQueries() {
  return screen.queryAllByRole('link').flatMap(link => {
    const href = link.getAttribute('href')
    return href?.startsWith('https://yandex.ru/maps/') ? [new URL(href).searchParams.get('text')] : []
  })
}
function readonlyCopy() {
  expect(screen.getByText(NAME)).toBeTruthy()
  expect(document.body.textContent).toContain('Офлайн-копия')
  expect(document.body.textContent).toContain('Актуальность и доступ не проверены')
  expect(document.body.textContent).toContain(SOURCE)
  expect(screen.queryByRole('button', { name: 'Открыть чат дня' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Открыть приглашение' })).toBeNull()
  expect(document.querySelector('a[href^="tel:"]')).toBeNull()
  for (const hidden of ['PRIVATE GUEST NAME', 'PRIVATE WEDDING TITLE', 'PRIVATE INVITATION TEXT', 'PRIVATE ADDITIONAL EVENT', 'PRIVATE LIVE VENUE', 'PRIVATE COORDINATOR', '+79991234567', 'PRIVATE TABLE', 'PRIVATE BUS', 'PRIVATE DRESS NOTE']) {
    expect(document.body.textContent).not.toContain(hidden)
  }
}
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); saveTokens(null); saveGuestToken(TOKEN); setI18nLang('ru')
  vi.stubGlobal('crypto', webcrypto); vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-06-13T12:00:00.000Z'))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('T009 guest MAIN day offline lifecycle through the real Invite and API client', () => {
  it('holds guest actions offline and while reconnect checks the invitation', async () => {
    const control = serve()
    control.future()
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Изменить ответ' }))
    fireEvent.click(screen.getByRole('button', { name: 'С +1' }))
    expect(screen.getByRole('button', { name: 'С +1' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: /^Другое$/ }))
    const dietaryNote = screen.getByRole('textbox', { name: 'Ограничения по еде' }) as HTMLInputElement
    fireEvent.change(dietaryNote, { target: { value: 'Орехи' } })
    const controls = [
      screen.getByRole('button', { name: 'Приду с радостью' }),
      await screen.findByRole('button', { name: /Овощи на гриле/ }),
      await screen.findByRole('button', { name: /Тестовый рейс/ }),
      await screen.findByRole('button', { name: /Тестовый отель/ }),
    ] as HTMLButtonElement[]
    expect(controls.every(button => !button.disabled)).toBe(true)

    control.offline()
    expect(screen.getByText('Нет связи с сервером')).toBeTruthy()
    expect(controls.every(button => button.disabled)).toBe(true)
    for (const button of controls) fireEvent.click(button)
    expect(control.calls.every(call => call.method === 'GET')).toBe(true)

    let finish!: (response: Response) => void
    control.holdRsvp(new Promise(resolve => { finish = resolve }))
    control.online()
    expect(controls.every(button => button.disabled)).toBe(true)
    expect(screen.getByText('Обновляем приглашение…')).toBeTruthy()
    await act(async () => finish(json({ ...rsvp, status: 'yes', wedding: { ...rsvp.wedding, date: '2027-07-14' } })))
    await waitFor(() => expect(controls.every(button => !button.disabled)).toBe(true))
    expect(screen.getByRole('button', { name: 'С +1' }).getAttribute('aria-pressed')).toBe('true')
    expect(dietaryNote.value).toBe('Орехи')
    expect(control.calls.every(call => call.method === 'GET')).toBe(true)
  })
  it('refreshes a published thank-you on focus and hides it after link revocation', async () => {
    const control = serve()
    await warm(control)
    const text = 'Спасибо за тёплый вечер'
    control.thanks(text)
    expect(screen.queryByText(text)).toBeNull()
    await act(async () => { fireEvent.focus(window) })
    await screen.findByText(text)
    expect(storedValues()).not.toContain(text)

    control.status(410)
    fireEvent.focus(window)
    await screen.findByText('Ссылка больше не действует')
    expect(screen.queryByText(text)).toBeNull()
    const reads = control.calls.length
    fireEvent.focus(window)
    expect(control.calls).toHaveLength(reads)
  })
  it('refreshes the open programme and its route on focus while retaining the RSVP draft', async () => {
    const control = serve({ status: 'yes' })
    await warm(control)
    fireEvent.click(screen.getByRole('button', { name: 'Открыть приглашение' }))
    fireEvent.click(screen.getByRole('button', { name: 'Изменить ответ' }))
    fireEvent.click(screen.getByRole('button', { name: 'С +1' }))
    expect(mapQueries()).toContain(VENUE + ', PRIVATE CITY')

    const name = 'Церемония после переноса'
    const address = 'Казань, улица Примерная, 24'
    const moved = day(name, '9007199254740994')
    moved.timeline[0] = { ...moved.timeline[0]!, location: address, startsAt: '2027-06-14T10:30:00.000Z', endsAt: '2027-06-14T11:00:00.000Z' }
    let finish!: (response: Response) => void
    control.hold(new Promise(resolve => { finish = resolve }))
    const previous = control.calls.length
    fireEvent.focus(window)
    await waitFor(() => {
      const refreshed = control.calls.slice(previous)
      expect(refreshed).toContainEqual(expect.objectContaining({ method: 'GET', path: '/rsvp/' + TOKEN }))
      expect(refreshed).toContainEqual(expect.objectContaining({ method: 'GET', path: '/join/' + TOKEN + '/day' }))
    })
    const routesWhileChecking = mapQueries()
    await act(async () => { finish(json({ ...moved, planB: { reserveAddress: address } }, 200, { etag: '"9007199254740994"' })) })

    expect((await screen.findByText(name)).closest('li')?.textContent).toContain('15:30')
    expect(screen.queryByText(NAME)).toBeNull()
    expect(routesWhileChecking).not.toContain(VENUE + ', PRIVATE CITY')
    expect(mapQueries().length).toBeGreaterThan(0)
    expect(mapQueries().every(query => query === address)).toBe(true)
    expect(screen.queryByRole('button', { name: 'Открыть приглашение' })).toBeNull()
    expect(screen.getByRole('button', { name: 'С +1' }).getAttribute('aria-pressed')).toBe('true')
    expect(control.calls.every(call => call.method === 'GET')).toBe(true)
  })

  it.each([
    { scenario: 'ordinary reschedule', planB: false },
    { scenario: 'published backup plan', planB: true },
  ])('replaces the authored location and schedule after $scenario reaches the programme window', async ({ planB }) => {
    const oldAddress = 'Тестовый адрес старого зала'
    const oldPlace = 'Зал из оформления'
    const oldProgramme = 'Встреча из оформления'
    const oldTime = '09:25'
    const greeting = 'Будем рады видеть вас!'
    const control = serve({
      status: 'yes',
      weddingDate: '2027-07-14',
      invitationDesign: { schemaVersion: 1, content: [
        { type: 'Text', props: { id: 'greeting', heading: greeting, body: 'Пара ждёт гостей.' } },
        { type: 'Place', props: { id: 'place', name: oldPlace, address: oldAddress } },
        { type: 'Program', props: { id: 'programme', items: [{ time: oldTime, label: oldProgramme }] } },
      ] },
    })
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть приглашение' }))
    expect(control.calls.some(call => call.path === '/join/' + TOKEN + '/day')).toBe(false)
    expect(mapQueries()).toContain(oldAddress)
    expect(screen.getByText(oldPlace)).toBeTruthy()
    expect(screen.getByText(oldProgramme).closest('li')?.textContent).toContain(oldTime)

    const newVenue = 'Тестовый зал по новому адресу'
    const reserveAddress = 'Казань, тестовый адрес резервного зала'
    const newProgramme = 'Встреча по опубликованной программе'
    control.replaceProgramme({ ...day(newProgramme, '9007199254740994'), venue: newVenue })
    if (planB) control.planB(reserveAddress)
    const visibility = vi.spyOn(document, 'visibilityState', 'get')
    visibility.mockReturnValue('hidden')
    fireEvent(document, new Event('visibilitychange'))
    visibility.mockReturnValue('visible')
    fireEvent(document, new Event('visibilitychange'))

    expect(await screen.findByText(newProgramme)).toBeTruthy()
    const expectedAddress = planB ? reserveAddress : newVenue + ', PRIVATE CITY'
    expect(mapQueries()).toContain(expectedAddress)
    expect(mapQueries().every(query => query === expectedAddress)).toBe(true)
    expect(screen.queryByText(oldPlace)).toBeNull()
    expect(screen.queryByText(oldAddress)).toBeNull()
    expect(screen.queryByText(oldProgramme)).toBeNull()
    expect(screen.queryByText(oldTime)).toBeNull()
    expect(screen.getByRole('heading', { name: greeting })).toBeTruthy()
  })

  it('offers no old route when the published backup plan has no address', async () => {
    const location = 'Старый адрес основного события'
    const eventEntrance = 'Вход из карточки старого события'
    const dayEntrance = 'Вход из старой программы'
    const control = serve({
      status: 'yes',
      mainEvent: {
        id: 'main-event', name: 'Основное событие', kind: 'ceremony', date: '2027-06-14',
        timeZone: 'Asia/Yekaterinburg', location, isMain: true, guestIds: [],
        arrival: { entrance: eventEntrance, parking: null, accessibleRoute: null },
      },
      dayArrival: { entrance: dayEntrance, parking: null, accessibleRoute: null },
    })
    await warm(control)
    fireEvent.click(screen.getByRole('button', { name: 'Открыть приглашение' }))
    for (const detail of [location, eventEntrance, dayEntrance]) expect(screen.getByText(detail)).toBeTruthy()
    expect(mapQueries()).toContain(VENUE + ', PRIVATE CITY')

    control.planB(null)
    fireEvent.focus(window)
    expect(await screen.findByText('План Б включён')).toBeTruthy()
    expect(screen.getAllByText('Уточните детали у организаторов.').length).toBeGreaterThan(0)
    for (const detail of [location, eventEntrance, dayEntrance]) expect(screen.queryByText(detail)).toBeNull()
    expect(mapQueries()).toEqual([])
  })

  it('shows the current published meeting point online and omits it from the offline copy', async () => {
    const control = serve({ status: 'yes' })
    control.planB('Synthetic backup address')
    await warm(control)
    await screen.findByText(/^Новая точка сбора.*Synthetic backup address/)
    expect(storedValues()).not.toContain('Synthetic backup address')
    control.offline()
    await waitFor(() => expect(screen.queryAllByText(/Synthetic backup address/)).toHaveLength(0))
    control.planB(null)
    control.online()
    await screen.findByText('Уточните детали у организаторов.')
    expect(screen.queryAllByText(/Synthetic backup address/)).toHaveLength(0)
  })
  it('opens the family programme and published backup route when the primary guest declines but another attends', async () => {
    const control = serve({ members: family })
    const reserveAddress = 'Казань, резервная точка встречи семьи'
    control.planB(reserveAddress)
    await warm(control)
    expect(await screen.findByText('Новая точка сбора · ' + reserveAddress)).toBeTruthy()
    expect(mapQueries()).toContain(reserveAddress)
    expect(mapQueries().every(query => query === reserveAddress)).toBe(true)
    expect(localStorage.getItem('tt_guest_token')).toBe(TOKEN)
    expect(storedValues(['tt_guest_token'])).not.toContain(reserveAddress)

    control.status(410)
    fireEvent.focus(window)
    await screen.findByText('Ссылка больше не действует')
    expect(screen.queryByText(NAME)).toBeNull()
    expect(mapQueries()).toHaveLength(0)
  })
  it('keeps a more recent meal and the other family answers when a stale invitation changes only transport', async () => {
    const [primary, companion] = family
    const control = serve({ members: [
      { ...primary!, status: 'yes', diet: 'vegetarian', dietNote: ' Прежнее меню ', transfer: 'own' }, companion!,
    ] })
    await warm(control)
    fireEvent.click(screen.getByRole('button', { name: 'Открыть приглашение' }))
    const guest = within(screen.getByRole('group', { name: 'Виктор' }))
    expect(guest.getByRole('button', { name: 'Вегетарианское' }).getAttribute('aria-pressed')).toBe('true')
    control.editMember({ guestId: primary!.guestId, status: 'yes', diet: 'vegan', dietNote: 'Новое меню' })
    control.editMember({ guestId: companion!.guestId, status: 'no' })
    fireEvent.click(guest.getByRole('button', { name: 'Нужен трансфер' }))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить ответы семьи' }))
    await screen.findByText('Ответы семьи сохранены')
    await waitFor(() => expect(guest.getByRole('button', { name: 'Веганское' }).getAttribute('aria-pressed')).toBe('true'))
    expect(guest.getByRole('button', { name: 'Нужен трансфер' }).getAttribute('aria-pressed')).toBe('true')
    expect((guest.getByRole('textbox', { name: 'Ограничения по еде' }) as HTMLInputElement).value).toBe('Новое меню')
    expect(within(screen.getByRole('group', { name: 'Мария' })).getByRole('button', { name: 'Не смогу' }).getAttribute('aria-pressed')).toBe('true')
    expect(control.calls.filter(call => call.method === 'POST').map(call => call.body)).toEqual([
      { members: [{ guestId: primary!.guestId, transfer: 'need' }] },
    ])
  })
  it('saves details for the attending guest while another family member is still pending', async () => {
    const control = serve({ members: [
      { ...family[0]!, status: 'yes', transfer: 'own' }, { ...family[1]!, status: 'pending' },
    ] })
    await warm(control)
    fireEvent.click(screen.getByRole('button', { name: 'Открыть приглашение' }))
    const guest = within(screen.getByRole('group', { name: 'Виктор' }))
    fireEvent.click(guest.getByRole('button', { name: 'Нужен трансфер' }))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить ответы семьи' }))
    await screen.findByText('Ответы семьи сохранены')
    expect(control.calls.filter(call => call.method === 'POST').map(call => call.body)).toEqual([
      { members: [{ guestId: family[0]!.guestId, transfer: 'need' }] },
    ])
  })
  it('saves separate family answers and discards the old programme after the last attendee declines', async () => {
    const authored = 'Программа из шаблона для семьи'
    const control = serve({ members: [
      { ...family[0]!, status: 'yes' },
      { ...family[1]!, status: 'no' },
    ], invitationDesign: { schemaVersion: 1, content: [
      { type: 'Program', props: { id: 'authored', items: [{ time: '12:00', label: authored }] } },
    ] } })
    const reserveAddress = 'Казань, прежняя точка встречи семьи'
    control.planB(reserveAddress)
    await warm(control)
    await waitFor(() => expect(storedValues()).toContain(SOURCE))
    fireEvent.click(screen.getByRole('button', { name: 'Открыть приглашение' }))
    const primary = within(screen.getByRole('group', { name: 'Виктор' }))
    const other = within(screen.getByRole('group', { name: 'Мария' }))
    expect(primary.getByRole('button', { name: 'Приду' }).getAttribute('aria-pressed')).toBe('true')
    expect(other.getByRole('button', { name: 'Не смогу' }).getAttribute('aria-pressed')).toBe('true')
    let finish!: (response: Response) => void
    control.hold(new Promise(resolve => { finish = resolve }))
    const stale = getGuestDay(TOKEN)
    const initialDayReads = control.calls.filter(call => call.path === '/join/' + TOKEN + '/day').length
    fireEvent.click(primary.getByRole('button', { name: 'Не смогу' }))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить ответы семьи' }))

    await screen.findByText('Ответы семьи сохранены')
    expect(control.calls.filter(call => call.method === 'POST')).toEqual([
      expect.objectContaining({ path: '/rsvp/' + TOKEN, body: {
        members: [{ guestId: family[0]!.guestId, status: 'no' }],
      } }),
    ])
    await waitFor(() => {
      expect(screen.queryByText(NAME)).toBeNull()
      expect(storedValues()).not.toContain(SOURCE)
    })
    await act(async () => { finish(json(day(), 200, { etag: `"${SOURCE}"` })); await stale })
    expect(storedValues()).not.toContain(SOURCE)
    expect(screen.queryByText(authored)).toBeNull()
    expect(mapQueries()).toHaveLength(0)
    expect(control.calls.filter(call => call.path === '/join/' + TOKEN + '/day')).toHaveLength(initialDayReads)
    expect(localStorage.getItem('tt_guest_token')).toBe(TOKEN)
    cleanup()
    control.offline()
    const previous = control.calls.length
    open()
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByText(NAME)).toBeNull()
    expect(screen.queryByText('Офлайн-копия')).toBeNull()
    expect(control.calls).toHaveLength(previous)
  })
  it('discards a saved programme when the fresh day reply is empty despite an older RSVP', async () => {
    const control = serve({ members: family })
    await warm(control)
    await waitFor(() => expect(storedValues()).toContain(SOURCE))
    control.hold(Promise.resolve(json({ ...day(), date: null, venue: null, timeline: [], table: null, bus: null,
      coordinator: null, chat: { open: false, opensAt: null, closesAt: null } }, 200, { etag: `"${SOURCE}"` })))
    fireEvent.focus(window)
    await waitFor(() => expect(storedValues()).not.toContain(SOURCE))
    control.offline(); cleanup(); open()
    await screen.findByText('Нет связи. Сохранённой программы на этом устройстве нет.')
    expect(screen.queryByText(NAME)).toBeNull()
  })
  it('keeps the newer copy when an earlier empty day reply arrives late', async () => {
    const control = serve({ members: family })
    let finish!: (response: Response) => void
    control.hold(new Promise(resolve => { finish = resolve }))
    const stale = getGuestDay(TOKEN)
    await waitFor(() => expect(control.calls).toContainEqual(expect.objectContaining({ path: '/join/' + TOKEN + '/day' })))
    control.hold(null)
    await getGuestDay(TOKEN)
    expect(storedValues()).toContain(SOURCE)
    finish(json({ ...day(), date: null, capturedAt: '2027-06-13T05:00:00.000Z', timeline: [] }, 200, { etag: `"${SOURCE}"` }))
    await stale
    control.offline(); open()
    await screen.findByText(NAME)
    readonlyCopy()
  })
  it.each(['anonymous', 'registered'] as const)('%s cold offline reload restores only saved MAIN program beyond RSVP gate, without HTTP or authority', async kind => {
    if (kind === 'registered') saveTokens({ accessToken: 'e30.' + btoa(JSON.stringify({ sub: 'registered-user', sid: 'registered-session' })) + '.test', refreshToken: 'registered-refresh' })
    const control = serve(); await warm(control)
    control.offline(); cleanup(); const previous = control.calls.length; open()
    await screen.findByText(NAME)
    readonlyCopy(); expect(control.calls).toHaveLength(previous)
    const cache = storedValues(['tt_guest_token', 'tt_auth', 'tt_lang'])
    expect(cache).toContain(SOURCE); expect(cache).toContain(CAPTURED)
    expect(cache).not.toContain(TOKEN); expect(cache).not.toContain('+79991234567'); expect(cache).not.toContain('PRIVATE INVITATION TEXT')
    expect(control.calls.every(c => c.method === 'GET')).toBe(true)
  })
  it('cold reload on network 5xx preserves a labelled stale minimal program instead of treating outage as link denial', async () => {
    const control = serve(); await warm(control); cleanup(); control.status(503); open()
    await screen.findByText(NAME)
    readonlyCopy(); expect(localStorage.getItem('tt_guest_token')).toBe(TOKEN)
    expect(control.calls.every(c => c.method === 'GET')).toBe(true)
  })
  it('reconnect keeps copy read-only until fresh GET completes and never replays RSVP, chat or booking writes', async () => {
    const control = serve(); await warm(control); control.offline(); cleanup(); open()
    await screen.findByText(NAME); readonlyCopy()
    let finish!: (response: Response) => void
    control.hold(new Promise(resolve => { finish = resolve })); const previous = control.calls.length; control.online()
    await waitFor(() => expect(control.calls.slice(previous).some(c => c.path === '/join/' + TOKEN + '/day')).toBe(true))
    readonlyCopy(); expect(control.calls.slice(previous).every(c => c.method === 'GET')).toBe(true)
    finish(json(day('Fresh MAIN program', '9007199254740994'), 200, { etag: '"9007199254740994"' }))
    await screen.findByText('Fresh MAIN program')
    expect(control.calls.every(c => c.method === 'GET')).toBe(true)
  })
  it('known 410 on a concurrent same guest-day read prevents late older day data from appearing or being saved', async () => {
    const control = serve(); let finish!: (response: Response) => void
    control.hold(new Promise(resolve => { finish = resolve })); open()
    await waitFor(() => expect(control.calls.some(c => c.path === '/join/' + TOKEN + '/day')).toBe(true))
    control.status(410)
    await expect(getGuestDay(TOKEN)).rejects.toMatchObject({ status: 410 })
    await act(async () => { finish(json(day(), 200, { etag: `"${SOURCE}"` })); await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(screen.queryByText(NAME)).toBeNull()
    expect(storedValues()).not.toContain(NAME)
    control.offline(); cleanup(); open(); expect(screen.queryByText(NAME)).toBeNull()
    expect(control.calls.every(c => c.method === 'GET')).toBe(true)
  })
  it.each(['replacement', 'removal'] as const)('%s of the guest token withdraws the old visible copy without granting the new token cached access', async action => {
    const control = serve(); await warm(control); control.offline()
    const next = action === 'replacement' ? 'OTHER-GUEST-TOKEN' : null
    saveGuestToken(next)
    fireEvent(window, new StorageEvent('storage', { key: 'tt_guest_token', oldValue: TOKEN, newValue: next ?? '' }))
    await waitFor(() => expect(screen.queryByText(NAME)).toBeNull())
    if (action === 'removal') expect(document.body.textContent).toContain('Нужна ссылка из приглашения')
    expect(control.calls.every(c => c.method === 'GET')).toBe(true)
  })
  it('a cold known 410 remains a hard link denial with no invented program and no mutation', async () => {
    const control = serve(); control.status(410); open()
    await screen.findByText('Ссылка больше не действует')
    expect(screen.queryByText(NAME)).toBeNull()
    expect(control.calls.every(c => c.method === 'GET')).toBe(true)
    expect(control.calls.some(c => c.path === '/join/' + TOKEN + '/day')).toBe(false)
  })
  it('unavailable WebCrypto never creates a token-containing namespace fallback', async () => {
    vi.stubGlobal('crypto', undefined); const control = serve(); await warm(control)
    control.offline(); cleanup(); open()
    await waitFor(() => expect(screen.queryByText(NAME)).toBeNull())
    const copies = storedValues(['tt_guest_token'])
    expect(copies).not.toContain(TOKEN); expect(copies).not.toContain(NAME)
    expect(control.calls.every(c => c.method === 'GET')).toBe(true)
  })
  it('observed A→B→A cannot revive the earlier visible or persisted MAIN copy', async () => {
    const control = serve(); await warm(control); control.offline()
    await act(async () => { saveGuestToken('OTHER'); saveGuestToken(TOKEN) })
    await waitFor(() => expect(screen.queryByText(NAME)).toBeNull())
    expect(storedValues(['tt_guest_token'])).not.toContain(NAME)
    expect(control.calls.every(c => c.method === 'GET')).toBe(true)
  })
  it('removal while the cold namespace hash is pending prevents late restoration', async () => {
    const control = serve(); await warm(control); cleanup(); control.offline()
    let finish!: (value: ArrayBuffer) => void
    const digest = vi.fn(() => new Promise<ArrayBuffer>(resolve => { finish = resolve }))
    vi.stubGlobal('crypto', { subtle: { digest } }); open()
    await waitFor(() => expect(digest).toHaveBeenCalled())
    await act(async () => { saveGuestToken(null); finish(new Uint8Array(32).buffer) })
    expect(screen.queryByText(NAME)).toBeNull()
    expect(document.body.textContent).toContain('Нужна ссылка из приглашения')
    expect(storedValues(['tt_guest_token'])).not.toContain(NAME)
    expect(control.calls.every(c => c.method === 'GET')).toBe(true)
  })
  it('without WebCrypto a warm offline transition hides live contacts and RSVP/chat actions', async () => {
    vi.stubGlobal('crypto', undefined); const control = serve(); await warm(control); control.offline()
    await screen.findByText('Нет связи. Сохранённой программы на этом устройстве нет.')
    expect(screen.queryByText(NAME)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Приду' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Открыть чат дня' })).toBeNull()
    expect(document.querySelector('a[href^="tel:"]')).toBeNull()
    expect(control.calls.every(c => c.method === 'GET')).toBe(true)
  })
  it('English offline copy keeps version/time provenance and read-only warning visible', async () => {
    setI18nLang('en'); const control = serve(); await warm(control); control.offline(); cleanup(); open()
    await screen.findByText(NAME)
    expect(document.body.textContent).toContain('Offline copy')
    expect(document.body.textContent).toContain('Current version and access have not been verified.')
    expect(document.body.textContent).toContain('Server snapshot time')
    expect(document.body.textContent).toContain('Schedule version')
    expect(document.body.textContent).toContain(SOURCE)
    expect(document.body.textContent).toContain(CAPTURED)
    expect(document.querySelector('a[href^="tel:"]')).toBeNull()
    expect(control.calls.every(c => c.method === 'GET')).toBe(true)
  })
  it('a day-only known 410 closes the reader without an automatic RSVP/day retry loop', async () => {
    const control = serve(); control.dayStatus(410); open()
    await screen.findByText('Ссылка больше не действует')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(control.calls.filter(call => call.path === '/join/' + TOKEN + '/day')).toHaveLength(1)
    expect(control.calls.filter(call => call.path === '/rsvp/' + TOKEN)).toHaveLength(1)
    expect(screen.queryByText(NAME)).toBeNull()
    expect(control.calls.every(call => call.method === 'GET')).toBe(true)
  })
})
