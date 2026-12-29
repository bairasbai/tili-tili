// @vitest-environment jsdom
/*
 * Аудит, блок 5: каждая кнопка делает то, что на ней написано (R-176).
 *
 * Три дыры, найденные инвентаризацией 337 элементов:
 *  — форма гостя не спрашивала еду и трансфер, хотя контракт их принимает с
 *    v0.24, — кейтеринг не узнавал об аллергиях никогда;
 *  — телефон гостя ввести было негде, и «Напомнить не ответившим» не имела
 *    ни одного адресата;
 *  — три тумблера «Вопросы в RSVP» в редакторе приглашений переключали
 *    состояние экрана и никуда не уходили.
 * Здесь проверяется тело запроса, которое уходит на сервер, — не то, что
 * нарисовал экран.
 */
import { render, cleanup, waitFor, fireEvent, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import App from '@/App'

type Routes = Record<string, unknown>
type Call = { method: string; path: string; body: unknown }

/* Сеть по таблице (как в audit17) плюс журнал запросов: проверяем, ЧТО ушло. */
function serve(routes: Routes): Call[] {
  const calls: Call[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^\/api/, '').split('?')[0] ?? ''
    const method = init?.method ?? 'GET'
    let body: unknown = null
    try { body = init?.body ? JSON.parse(String(init.body)) : null } catch { body = init?.body }
    calls.push({ method, path, body })
    if (!(path in routes)) return Promise.resolve(json({ error: { code: 'not_found', message: `нет ответа для ${path}` } }, 404))
    return Promise.resolve(json(routes[path]))
  }))
  return calls
}

const WEDDING = { id: 'w1', title: 'Аня ♥ Боря', date: '2027-06-14', city: { name: 'Уфа' }, tz: 'Asia/Yekaterinburg', dressCode: 'd1' }
const COUPLE_OK: Routes = {
  '/weddings': [WEDDING],
  '/weddings/w1': WEDDING,
  '/weddings/w1/slots': [],
  '/weddings/w1/guests': [{ id: 'g1', name: 'Гость Первый', status: 'pending', plusOne: false, phone: null }],
  '/notifications': [],
  '/me/favorites': [],
}

async function open(route: string, settled: string) {
  const r = render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>)
  await waitFor(() => expect(r.container.querySelector('[data-testid="route-loading"]')).toBeNull(), { timeout: 4000 })
  await waitFor(() => expect(r.container.textContent ?? '').toContain(settled), { timeout: 4000 })
  return r
}

describe('гость: еда и трансфер уходят на сервер вместе с ответом', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('tt_guest_token', 'tok1')
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('«Приду с радостью» шлёт plusOne, diet и transfer, а страница показывает выбранное', async () => {
    const calls = serve({
      '/rsvp/tok1': { guestName: 'Марина', status: 'pending', wedding: { title: 'Аня ♥ Боря', date: '2027-06-14', city: { name: 'Уфа' } } },
      '/join/tok1/menu-vote': { options: [] },
      '/join/tok1/shuttle': { routes: [] },
      '/join/tok1/hotels': [],
    })
    await open('/invite', 'Вы придёте?')
    fireEvent.click(screen.getByText('Открыть приглашение'))
    fireEvent.click(screen.getByText('С +1'))
    fireEvent.click(screen.getByText('Веганское'))
    fireEvent.click(screen.getByText('Нужен трансфер'))
    fireEvent.click(screen.getByText('Приду с радостью'))

    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.path === '/rsvp/tok1')).toBe(true))
    const sent = calls.find(c => c.method === 'POST' && c.path === '/rsvp/tok1')!.body as Record<string, unknown>
    expect(sent).toMatchObject({ status: 'yes', plusOne: true, diet: 'vegan', transfer: 'need' })
  })

  it('уже ответивший видит свой выбор с сервера и может его изменить', async () => {
    serve({
      '/rsvp/tok1': { guestName: 'Марина', status: 'yes', plusOne: true, diet: 'other', dietNote: 'орехи', childNeeds: 'детский стульчик', accessibilityNeeds: 'вход без ступеней', transfer: 'own', wedding: { title: 'Аня ♥ Боря', date: '2027-06-14' } },
      '/join/tok1/menu-vote': { options: [] },
      '/join/tok1/shuttle': { routes: [] },
      '/join/tok1/hotels': [],
    })
    const { container } = await open('/invite', 'Ждём вас!')
    expect(container.textContent).toContain('С +1 · Другое · Доберусь сам(а)')
    expect(screen.getByText('Ограничения по еде · орехи')).toBeTruthy()
    expect(screen.getByText('Потребности ребёнка · детский стульчик')).toBeTruthy()
    expect(screen.getByText('Условия доступности · вход без ступеней')).toBeTruthy()
    fireEvent.click(screen.getByText('Изменить ответ'))
    /* Форма открывается с прежними значениями, а не пустой. */
    expect(screen.getByText('Приду с радостью')).toBeTruthy()
    expect(screen.getByDisplayValue('орехи')).toBeTruthy()
    expect(screen.getByDisplayValue('детский стульчик')).toBeTruthy()
    expect(screen.getByDisplayValue('вход без ступеней')).toBeTruthy()
  })
})

describe('пара: телефон гостя вводится и уходит на сервер', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('tt_onboarded', '1')
    localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'a', refreshToken: 'r' }))
    localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('подписи гостя, номера и второго человека остаются доступными при черновом вводе', async () => {
    const calls = serve(COUPLE_OK)
    await open('/wedding/guests', 'Гость Первый')
    fireEvent.click(screen.getByLabelText('Добавить гостя'))
    const name = screen.getByRole('textbox', { name: 'Имя гостя или семьи' }) as HTMLInputElement
    const phone = screen.getByRole('textbox', { name: /Телефон — для SMS-напоминания/ }) as HTMLInputElement
    const family = screen.getByRole('textbox', { name: 'Второй человек семьи' }) as HTMLInputElement
    fireEvent.change(name, { target: { value: 'Тестовый гость' } })
    fireEvent.change(family, { target: { value: 'Тестовый второй гость' } })
    expect(screen.getByRole('textbox', { name: 'Имя гостя или семьи' })).toBe(name)
    expect(screen.getByRole('textbox', { name: 'Второй человек семьи' })).toBe(family)
    expect(name.labels?.[0]?.textContent).toContain('Имя гостя или семьи')
    expect(phone.labels?.[0]?.textContent).toContain('+7')
    expect(family.labels?.[0]?.textContent).toContain('Второй человек семьи')
    for (const field of [name, phone, family]) expect(field.classList.contains('outline-none')).toBe(false)
    expect(calls.filter(c => c.method !== 'GET')).toHaveLength(0)
  })

  it('inline редакторы семьи и телефона: увеличенные области и отмена черновиков без записи', async () => {
    const calls = serve(COUPLE_OK)
    await open('/wedding/guests', 'Гость Первый')
    const familyTrigger = screen.getByRole('button', { name: /Добавить человека в семью/ })
    expect(familyTrigger.classList.contains('min-h-11')).toBe(true)
    familyTrigger.focus()
    fireEvent.click(familyTrigger)
    const family = screen.getByRole('textbox', { name: 'Имя человека' }) as HTMLInputElement
    expect(family.labels?.[0]?.textContent).toBe('Имя человека')
    expect(family.classList.contains('outline-none')).toBe(false)
    expect(document.activeElement).toBe(family)
    expect(family.classList.contains('min-h-11')).toBe(true)
    expect(family.parentElement?.classList.contains('flex-wrap')).toBe(true)
    fireEvent.change(family, { target: { value: 'Черновик семьи' } })
    for (const button of [screen.getByRole('button', { name: 'Добавить' }), screen.getByRole('button', { name: 'Отмена' })]) {
      expect(button.classList.contains('min-h-11')).toBe(true)
      expect(button.classList.contains('min-w-11')).toBe(true)
    }
    const familyCancel = screen.getByRole('button', { name: 'Отмена' })
    familyCancel.focus()
    fireEvent.click(familyCancel)
    expect(screen.queryByRole('textbox', { name: 'Имя человека' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Добавить человека в семью/ }))

    const phoneTrigger = screen.getByRole('button', { name: /телефон для напоминания/ })
    expect(phoneTrigger.classList.contains('min-h-11')).toBe(true)
    phoneTrigger.focus()
    fireEvent.click(phoneTrigger)
    const phone = screen.getByRole('textbox', { name: 'Телефон гостя' }) as HTMLInputElement
    expect(phone.labels?.[0]?.textContent).toBe('Телефон гостя')
    expect(phone.classList.contains('outline-none')).toBe(false)
    expect(document.activeElement).toBe(phone)
    expect(phone.classList.contains('min-h-11')).toBe(true)
    expect(phone.parentElement?.classList.contains('w-full')).toBe(true)
    expect(phone.parentElement?.parentElement?.classList.contains('flex-wrap')).toBe(true)
    fireEvent.change(phone, { target: { value: '123' } })
    for (const button of [screen.getByRole('button', { name: 'Сохранить' }), screen.getByRole('button', { name: 'Отмена' })]) {
      expect(button.classList.contains('min-h-11')).toBe(true)
      expect(button.classList.contains('min-w-11')).toBe(true)
    }
    const phoneCancel = screen.getByRole('button', { name: 'Отмена' })
    phoneCancel.focus()
    fireEvent.click(phoneCancel)
    expect(screen.queryByRole('textbox', { name: 'Телефон гостя' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /телефон для напоминания/ }))
    expect(screen.getByText('Гость Первый')).toBeTruthy()
    expect(calls.filter(c => c.method !== 'GET')).toHaveLength(0)
  })

  it('«Добавить» шлёт телефон в E.164, «+ телефон для напоминания» — PATCH', async () => {
    const calls = serve(COUPLE_OK)
    await open('/wedding/guests', 'Гость Первый')
    fireEvent.click(screen.getByLabelText('Добавить гостя'))
    fireEvent.change(screen.getByPlaceholderText('Имя гостя или семьи'), { target: { value: 'Ирина' } })
    fireEvent.change(screen.getByPlaceholderText('Телефон — для SMS-напоминания (необязательно)'), { target: { value: '917 000-11-22' } })
    fireEvent.click(screen.getByText('Добавить'))
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.path === '/weddings/w1/guests')).toBe(true))
    expect(calls.find(c => c.method === 'POST' && c.path === '/weddings/w1/guests')!.body).toMatchObject({ name: 'Ирина', phone: '+79170001122' })

    fireEvent.click(screen.getByText('+ телефон для напоминания'))
    fireEvent.change(screen.getByLabelText('Телефон гостя'), { target: { value: '9170003344' } })
    fireEvent.click(screen.getByText('Сохранить'))
    await waitFor(() => expect(calls.some(c => c.method === 'PATCH' && c.path === '/weddings/w1/guests/g1')).toBe(true))
    expect(calls.find(c => c.method === 'PATCH' && c.path === '/weddings/w1/guests/g1')!.body).toEqual({ phone: '+79170003344' })
  })
})

describe('редактор приглашений и мастер договора не обещают того, чего нет', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('tt_onboarded', '1')
    localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'a', refreshToken: 'r' }))
    localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('тумблеров «Вопросы в RSVP» нет — есть объяснение, что спросит приглашение', async () => {
    serve(COUPLE_OK)
    const { container } = await open('/wedding/invites', 'Что спросит приглашение')
    expect(container.textContent).not.toContain('Вопросы в RSVP')
    expect(screen.queryByLabelText('Предпочтения по еде')).toBeNull()
  })

  /*
   * «Сгенерировать договор» обязана оформить документ на сервере — до ревью
   * D2-03 этот тест кликал по ней без единого POST и был зелёным, то есть
   * сертифицировал кнопку, которая меняла только экран (R-176). Теперь
   * «Черновик сохранён» показывается только после ответа 201 и проверяется
   * тело запроса: код шаблона и стороны из формы.
   */
  it('«Сгенерировать договор» оформляет документ запросом, «Черновик сохранён» — после ответа сервера', async () => {
    const calls = serve({
      ...COUPLE_OK,
      '/weddings/w1/slots': [{
        id: 's1', categoryId: 'photo', label: 'Фотограф', tileState: 'booked',
        deal: { id: 'd1', state: 'booked', vendor: { id: 'v1', name: 'Елена Фото' }, price: { amount: 4_500_000, currency: 'RUB' }, paid: { amount: 0, currency: 'RUB' } },
      }],
      '/deals/d1/contract': { id: 'doc1', dealId: 'd1', templateCode: 'photographer', version: 1, status: 'draft', pdfUrl: null, docxUrl: null },
      '/weddings/w1/documents': [
        { id: 'doc2', dealId: 'd2', templateCode: 'venue', version: 2, status: 'draft' },
        { id: 'doc1', dealId: 'd1', templateCode: 'photographer', version: 1, status: 'draft' },
      ],
      '/deals/d1/documents': { uploadEnabled: true, versions: [{ id: 'doc1', version: 1, templateCode: 'photographer',
        pendingUploadId: null, uploadInProgress: false, attachment: null }] },
    })
    const { container } = await open('/wedding/documents/new?deal=d1', 'Новый договор')
    const next = screen.getByRole<HTMLButtonElement>('button', { name: 'Далее' })
    await waitFor(() => expect(next.disabled).toBe(false))
    fireEvent.click(next)
    /* Исполнитель подставляется из сделки, как только мозаика пришла. */
    await waitFor(() => expect((screen.getByPlaceholderText('ФИО или название исполнителя') as HTMLInputElement).value).toBe('Елена Фото'))
    fireEvent.change(screen.getByPlaceholderText('ФИО заказчика — как в паспорте'), { target: { value: 'Анна Иванова' } })
    fireEvent.change(screen.getByPlaceholderText('Заполните перед подписанием'), { target: { value: '4510 123456' } })
    expect(calls.some(c => c.method === 'POST')).toBe(false)
    fireEvent.click(screen.getByText('Создать черновик договора'))

    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.path === '/deals/d1/contract')).toBe(true))
    expect(calls.find(c => c.method === 'POST' && c.path === '/deals/d1/contract')!.body).toEqual({
      templateCode: 'photographer',
      fields: { customerFullName: 'Анна Иванова', performerFullName: 'Елена Фото', customerPassport: '4510 123456' },
    })
    await waitFor(() => expect(container.textContent).toContain('Черновик сохранён'))
    expect(container.textContent).toContain('версия 1')
    expect(container.textContent).toContain('Подписанный PDF можно приложить к редакции, если загрузка доступна')
    const version = screen.getByRole('link', { name: 'Открыть редакцию' })
    expect(version.getAttribute('href')).toBe('/wedding/documents?document=doc1')
    fireEvent.click(version)
    expect(await screen.findByText('Прикрепить PDF до 10 МиБ')).toBeTruthy()
    expect(calls.filter(call => /^\/deals\/[^/]+\/documents$/.test(call.path)).map(call => call.path)).toEqual(['/deals/d1/documents'])
  })
})
