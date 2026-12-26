// @vitest-environment jsdom
/*
 * Фича 008 «Импорт гостей списком, заявка консьержу, деталь задачи» (контракт
 * v0.31.0, задание FE-008). Каждый тест здесь был красным на коде до фикса —
 * цитаты красного в отчёте `REPORT-FE.md`.
 *
 * Что закрывается:
 *  — гости: «Добавить списком» → панель с предпросмотром (имя · телефон ·
 *    «с +1»; пометки «уже в списке» по текущему списку, «телефон не
 *    распознан», «нет имени») → «Добавить N гостей» — один
 *    `POST …/guests/import` только с чистыми строками → список перечитан;
 *    итог «Добавлено N · пропущено M» — из ответа сервера, не из
 *    предпросмотра; отказ — словами сервера; без свадьбы — как у соседей (T1);
 *  — категория с пустой выдачей: «Оставить заявку консьержу» только
 *    вошедшему и только при `ready` и нуле анкет → форма (бюджет в рублях →
 *    `Money` в копейках, комментарий) → `POST /catalog/concierge` → «Заявка
 *    принята — свяжемся в течение суток»; 409 `concierge_pending` — словами
 *    сервера; второй раз не отправляется (T2);
 *  — чек-лист: тап по названию раскрывает строку (срок датой по-русски или
 *    «дата свадьбы не задана», период), «Переименовать» → `PATCH { title }`,
 *    «Удалить» → «Удалить?» → `DELETE` (только у своей задачи), галочка —
 *    `PATCH { done }` как была; ошибка — словами сервера под строкой (T3).
 *
 * Проверяется то, что ушло на сервер и что видно на экране, а не то, что
 * нарисовал обработчик (приём из `audit25`/`audit30`/`audit32`/`audit34`).
 */
import { act, render, cleanup, waitFor, fireEvent, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { StoreProvider, useStore } from './store'
import { Checklist, Guests } from '@/pages/Wedding'
import { getI18nLang, setI18nLang } from './i18n'
import { VendorList } from '@/pages/Search'

type Routes = Record<string, unknown>
type Call = { method: string; path: string; url: string; body: unknown; headers: Record<string, string> }

/* Сеть падает на этом адресе: `TypeError` — то, что бросает настоящий fetch. */
const DOWN = Symbol('down')

function isStatus(v: unknown): v is { __status: number; body: unknown; headers: Record<string, string> } {
  return typeof v === 'object' && v !== null && '__status' in v
}
function isLater(v: unknown): v is { __later: Promise<unknown> } {
  return typeof v === 'object' && v !== null && '__later' in v
}

/** Отказ сервера в формате контракта: код и текст. */
const withStatus = (status: number, code: string, message: string) =>
  ({ __status: status, body: { error: { code, message } }, headers: {} })

/** Ответ, который придёт, когда тест его отпустит (окно «запрос в пути»). */
function gate() {
  let release!: (body: unknown) => void
  const promise = new Promise<unknown>(resolve => { release = resolve })
  return { reply: { __later: promise }, release }
}

function serve(routes: Routes): Call[] {
  const calls: Call[] = []
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(status === 204 || status === 201 && body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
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
    if (isLater(reply)) return reply.__later.then(body => isStatus(body) ? json(body.body, body.__status, body.headers) : json(body))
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
const posts = (calls: Call[], path: string) => calls.filter(c => c.method === 'POST' && c.path === path)
const patches = (calls: Call[], path: string) => calls.filter(c => c.method === 'PATCH' && c.path === path)
const deletes = (calls: Call[], path: string) => calls.filter(c => c.method === 'DELETE' && c.path === path)
const gets = (calls: Call[], path: string) => calls.filter(c => c.method === 'GET' && c.path === path)
const settle = () => new Promise(resolve => setTimeout(resolve, 50))
const alerts = () => screen.queryAllByRole('alert').map(e => e.textContent).join(' | ')
const button = (name: string | RegExp) => screen.getByRole('button', { name })

/* ── T1: гости — «Добавить списком» ──────────────────────────────────────── */

describe('T1: «Добавить списком» — предпросмотр, один POST …/guests/import, итог словами сервера', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const IMPORT = '/weddings/w1/guests/import'
  const MARK = { id: 'g1', name: 'Марк', status: 'pending', plusOne: false, phone: null, hasPhone: false }
  const created = (...names: string[]) => names.map((name, i) => ({ id: `n${i}`, name, status: 'pending', plusOne: false }))
  const openGuests = () => renderAt('/wedding/guests', <Route path="/wedding/guests" element={<Guests />} />)
  const openPanel = async (r: ReturnType<typeof renderAt>, settledText: string) => {
    await waitFor(() => expect(text(r)).toContain(settledText), { timeout: 4000 })
    fireEvent.click(screen.getByLabelText('Добавить списком'))
    return screen.getByLabelText('Список гостей') as HTMLTextAreaElement
  }

  const chooseGuestFile = (source: string, name = 'guests.csv', read?: () => Promise<ArrayBuffer>) => {
    const file = new File([source], name)
    Object.defineProperty(file, 'arrayBuffer', { value: read ?? (() => Promise.resolve(new TextEncoder().encode(source).buffer)) })
    fireEvent.change(screen.getByLabelText('Загрузить список из файла'), { target: { files: [file] } })
  }

  it('сообщает активный фильтр гостей и переключает только видимый список', async () => {
    const guests = [
      { ...MARK, id: 'g-yes', name: 'Гость Явка', status: 'yes' },
      { ...MARK, id: 'g-pending', name: 'Гость Ожидание', status: 'pending' },
      { ...MARK, id: 'g-no', name: 'Гость Отказ', status: 'no' },
    ]
    const calls = serve(base({ '/weddings/w1/guests': guests }))
    openGuests()
    await screen.findByText('Гость Явка')
    const labels = ['Все', 'Придут', 'Ждём', 'Не придут'] as const
    const expectFilter = (active: typeof labels[number], names: string[]) => {
      for (const label of labels) {
        const filter = screen.getByRole('button', { name: label, pressed: label === active })
        expect(filter.getAttribute('aria-pressed')).toBe(label === active ? 'true' : 'false')
      }
      for (const g of guests) {
        expect(!!screen.queryByText(g.name)).toBe(names.includes(g.name))
      }
    }
    expectFilter('Все', guests.map(g => g.name))
    fireEvent.click(screen.getByRole('button', { name: 'Придут', pressed: false }))
    expectFilter('Придут', ['Гость Явка'])
    fireEvent.click(screen.getByRole('button', { name: 'Ждём', pressed: false }))
    expectFilter('Ждём', ['Гость Ожидание'])
    fireEvent.click(screen.getByRole('button', { name: 'Не придут', pressed: false }))
    expectFilter('Не придут', ['Гость Отказ'])
    fireEvent.click(screen.getByRole('button', { name: 'Все', pressed: false }))
    expectFilter('Все', guests.map(g => g.name))
    expect(calls.filter(c => c.path.startsWith('/weddings/w1/guests') && c.method !== 'GET')).toHaveLength(0)
  })

  it('открывает CSV в предпросмотре и сохраняет группу только после подтверждения', async () => {
    const attendee = { ...created('Анна, Петрова')[0], group: 'Друзья; семья' }
    let imported = false
    const calls = serve(base({
      '/weddings/w1/guests': () => imported ? [MARK, attendee] : [MARK],
      [IMPORT]: () => { imported = true; return { created: [attendee], skipped: [] } },
    }))
    const area = await openPanel(openGuests(), 'Марк')
    const csv = '\uFEFF"Имя";"Телефон";"+1";"Группа"\r\n"Анна, Петрова";"+79170001111";"+1";"Друзья; семья"\r\nМарк'
    chooseGuestFile(csv)
    await screen.findByText('Анна, Петрова · +79170001111 · с +1')
    expect(screen.getByText('Группа · Друзья; семья')).toBeTruthy()
    expect(area.value).toBe('"Анна, Петрова";"+79170001111";"+1";"Друзья; семья"\nМарк')
    expect(screen.getByText('уже в списке')).toBeTruthy()
    expect(posts(calls, IMPORT)).toEqual([])
    fireEvent.click(button('Добавить 1 гостя'))
    await waitFor(() => expect(posts(calls, IMPORT)).toHaveLength(1))
    expect(posts(calls, IMPORT)[0]!.body).toEqual({
      guests: [{ name: 'Анна, Петрова', phone: '+79170001111', plusOne: true, group: 'Друзья; семья' }],
    })
    await waitFor(() => expect(area.value).toBe(''))
    expect(await screen.findByText('Группа · Друзья; семья')).toBeTruthy()
  })

  it('вставляет подписанную таблицу, сохраняет группу и повторяет исправленную строку без заголовка', async () => {
    let imported = false
    const calls = serve(base({
      '/weddings/w1/guests': [MARK],
      [IMPORT]: () => {
        const response = { created: created(imported ? 'Борис' : 'Анна, Петрова'), skipped: [] }
        imported = true
        return response
      },
    }))
    const area = await openPanel(openGuests(), 'Марк')
    const csv = 'Гость;Телефон;Сторона;+1\r\n"Анна, Петрова";+79170001111;Друзья;да\r\nБорис;12;Жених;нет'
    expect(fireEvent.paste(area, { clipboardData: { getData: () => csv } })).toBe(false)

    expect(area.value).toBe('"Анна, Петрова";+79170001111;Друзья;да\nБорис;12;Жених;нет')
    expect(screen.getByText('Группа · Друзья')).toBeTruthy()
    expect(posts(calls, IMPORT)).toEqual([])
    fireEvent.click(button('Добавить 1 гостя'))
    await waitFor(() => expect(area.value).toBe('Борис;12;Жених;нет'))
    expect(posts(calls, IMPORT)[0]!.body).toEqual({
      guests: [{ name: 'Анна, Петрова', phone: '+79170001111', group: 'Друзья', plusOne: true }],
    })

    area.select()
    expect(fireEvent.paste(area, { clipboardData: { getData: () => '' } })).toBe(true)
    expect(area.value).toBe('Борис;12;Жених;нет')
    fireEvent.paste(area, { clipboardData: { getData: () => 'Борис;+79170002222;Жених;да' } })
    fireEvent.click(button('Добавить 1 гостя'))
    await waitFor(() => expect(area.value).toBe(''))
    expect(posts(calls, IMPORT)[1]!.body).toEqual({
      guests: [{ name: 'Борис', phone: '+79170002222', group: 'Жених', plusOne: true }],
    })
  })

  it('возвращается к построчному формату при замене всей таблицы обычным списком', async () => {
    const calls = serve(base({
      '/weddings/w1/guests': [MARK],
      [IMPORT]: { created: created('Борис'), skipped: [] },
    }))
    const area = await openPanel(openGuests(), 'Марк')
    fireEvent.paste(area, { clipboardData: { getData: () => '+1;Сторона;Имя;Телефон\nда;Друзья;Анна;+79170001111' } })
    area.select()
    fireEvent.paste(area, { clipboardData: { getData: () => 'Борис, +79170002222, +1' } })
    fireEvent.click(button('Добавить 1 гостя'))
    await waitFor(() => expect(posts(calls, IMPORT)).toHaveLength(1))
    expect(posts(calls, IMPORT)[0]!.body).toEqual({
      guests: [{ name: 'Борис', phone: '+79170002222', plusOne: true }],
    })
  })

  it('сохраняет черновик при вставке таблицы с неоднозначным заголовком', async () => {
    const calls = serve(base({ '/weddings/w1/guests': [MARK] }))
    const area = await openPanel(openGuests(), 'Марк')
    fireEvent.change(area, { target: { value: 'Борис' } })
    area.select()
    const csv = 'Заметки;Имя;Телефон;Источник,Имя,Телефон,+1\nзаметка,Анна,+79170001111,да'
    expect(fireEvent.paste(area, { clipboardData: { getData: () => csv } })).toBe(false)
    expect(area.value).toBe('Борис')
    expect(alerts()).toContain('В заголовке смешаны разделители')
    expect(posts(calls, IMPORT)).toEqual([])
  })

  it('сообщает состояние раскрытия импорта и возвращает фокус после закрытия', async () => {
    const calls = serve(base({ '/weddings/w1/guests': [MARK] }))
    openGuests()
    await screen.findByText('Марк')
    const trigger = button('Добавить списком')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(trigger)
    const draft = screen.getByLabelText('Список гостей')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const panel = document.getElementById(trigger.getAttribute('aria-controls')!)
    expect(panel?.contains(draft)).toBe(true)

    const close = button('Закрыть')
    close.focus()
    fireEvent.click(close)
    expect(screen.queryByLabelText('Список гостей')).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
    expect(posts(calls, IMPORT)).toEqual([])
  })

  it.each(['csv', 'txt'] as const)('импортирует весь файл %s с длинным оформлением корректного телефона', async extension => {
    const formatted = '+7     (917)     000     -     11     -     22'
    expect(formatted.length).toBeGreaterThan(32)
    const guests = created('Марина', 'Лев')
    let saved = false
    const calls = serve(base({
      '/weddings/w1/guests': () => saved ? guests : [],
      [IMPORT]: ({ body }: Call) => {
        const rows = (body as { guests: { phone?: string }[] }).guests
        if (rows.some(row => (row.phone?.length ?? 0) > 32)) {
          return withStatus(422, 'validation_failed', 'Запрос не прошёл проверку')
        }
        saved = true
        return { created: guests, skipped: [] }
      },
    }))
    const r = openGuests()
    await openPanel(r, 'Список пуст')
    chooseGuestFile(extension === 'csv' ? `Имя;Телефон\nМарина;${formatted}\nЛев;` : `Марина, ${formatted}\nЛев`, `list.${extension}`)
    await screen.findByText(`Марина · ${formatted}`, { normalizer: value => value.trim() })
    fireEvent.click(button('Добавить 2 гостей'))
    await waitFor(() => expect(posts(calls, IMPORT)).toHaveLength(1))
    expect(posts(calls, IMPORT)[0]?.body).toEqual({ guests: [{ name: 'Марина', phone: '+79170001122' }, { name: 'Лев' }] })
    expect(await screen.findByText('Добавлено 2 · пропущено 0')).toBeTruthy()
  })

  it('сохраняет прежний черновик при повреждённых кавычках или недопустимой кодировке', async () => {
    const calls = serve(base({ '/weddings/w1/guests': [] }))
    const area = await openPanel(openGuests(), 'Список пуст')
    fireEvent.change(area, { target: { value: 'Ирина' } })
    chooseGuestFile('"Анна\nЛишняя строка",123')
    await screen.findByText('Проверьте кавычки в файле. Каждый гость должен быть на отдельной строке.')
    expect(area.value).toBe('Ирина')
    chooseGuestFile('invalid', 'guests.txt', async () => Uint8Array.of(0xc0, 0xaf).buffer)
    await screen.findByText('Не удалось прочитать файл. Сохраните его в UTF-8 и повторите.')
    expect(area.value).toBe('Ирина')
    expect(posts(calls, IMPORT)).toEqual([])
  })

  it('отбрасывает задержанный результат чтения после смены свадьбы', async () => {
    const next = { ...WEDDING, id: 'w2', title: 'Другая свадьба' }
    const calls = serve(base({
      '/weddings': [{ ...WEDDING, role: 'couple' }, { ...next, role: 'couple' }],
      '/weddings/w1/guests': [], '/weddings/w2/guests': [], '/weddings/w2': next, '/weddings/w2/slots': [],
    }))
    function SwitchGuests() {
      const { setWeddingId } = useStore()
      return <><button onClick={() => setWeddingId('w2')}>Сменить свадьбу</button><Guests /></>
    }
    const r = renderAt('/wedding/guests', <Route path="/wedding/guests" element={<SwitchGuests />} />)
    await openPanel(r, 'Список пуст')
    let complete!: (bytes: ArrayBuffer) => void
    const read = new Promise<ArrayBuffer>(resolve => { complete = resolve })
    chooseGuestFile('Гость первой свадьбы', 'list.txt', () => read)
    expect(screen.getByText('Читаем список гостей…')).toBeTruthy()
    fireEvent.click(button('Сменить свадьбу'))
    await waitFor(() => expect(gets(calls, '/weddings/w2/guests')).toHaveLength(1))
    const nextDraft = await openPanel(r, 'Список пуст')
    await act(async () => complete(new TextEncoder().encode('Гость первой свадьбы').buffer))
    expect(nextDraft.value).toBe('')
    expect(calls.some(call => call.method === 'POST' && call.path.endsWith('/guests/import'))).toBe(false)
  })

  it('закрытие панели освобождает новый выбор и отбрасывает старое чтение', async () => {
    serve(base({ '/weddings/w1/guests': [] }))
    const r = openGuests()
    await openPanel(r, 'Список пуст')
    let complete!: (bytes: ArrayBuffer) => void
    const read = new Promise<ArrayBuffer>(resolve => { complete = resolve })
    chooseGuestFile('Старый список', 'old.txt', () => read)
    fireEvent.click(button('Закрыть'))
    const next = await openPanel(r, 'Список пуст')
    expect(next.disabled).toBe(false)
    chooseGuestFile('Мария', 'new.txt')
    await waitFor(() => expect(next.value).toBe('Мария'))
    await act(async () => complete(new TextEncoder().encode('Старый список').buffer))
    expect(next.value).toBe('Мария')
  })

  it('отклоняет слишком длинный файловый список до построения предпросмотра', async () => {
    serve(base({ '/weddings/w1/guests': [] }))
    const area = await openPanel(openGuests(), 'Список пуст')
    chooseGuestFile('Анна\n'.repeat(301), 'list.txt')
    await screen.findByText('В одном файле не больше 300 гостей. Разделите список.')
    expect(area.value).toBe('')
  })

  it('три строки → предпросмотр: имя · телефон · «с +1», «Марк» помечен «уже в списке»; «Добавить 2 гостей» → один POST с двумя строками → список перечитан, «Добавлено 2 · пропущено 0»', async () => {
    let guests: unknown[] = [MARK]
    const calls = serve(base({
      '/weddings/w1/guests': () => guests,
      [IMPORT]: () => { guests = [...guests, ...created('Анна Петрова', 'Ольга и Сергей')]; return { created: created('Анна Петрова', 'Ольга и Сергей'), skipped: [] } },
    }))
    const r = openGuests()
    const area = await openPanel(r, 'Марк')
    fireEvent.change(area, { target: { value: 'Анна Петрова, +79170001111, +1\nМарк\nОльга и Сергей' } })
    expect(text(r)).toContain('Анна Петрова · +79170001111 · с +1')
    expect(text(r)).toContain('уже в списке')
    expect(text(r), 'итог до ответа сервера').not.toContain('Добавлено')
    const btn = button('Добавить 2 гостей')
    expect(btn.hasAttribute('disabled')).toBe(false)
    fireEvent.click(btn)
    await waitFor(() => expect(posts(calls, IMPORT).length).toBe(1), { timeout: 4000 })
    expect(posts(calls, IMPORT)[0]!.body).toEqual({ guests: [
      { name: 'Анна Петрова', phone: '+79170001111', plusOne: true },
      { name: 'Ольга и Сергей' },
    ] })
    await waitFor(() => expect(text(r)).toContain('Добавлено 2 · пропущено 0'), { timeout: 4000 })
    await waitFor(() => expect(gets(calls, '/weddings/w1/guests').length).toBe(2), { timeout: 4000 })
    await waitFor(() => expect(text(r)).toContain('Ольга и Сергей'), { timeout: 4000 })
    expect(posts(calls, IMPORT).length, 'второй импорт').toBe(1)
  })

  it('после частичного успеха строки с ошибками остаются для исправления в исходном порядке', async () => {
    const calls = serve(base({
      '/weddings/w1/guests': [],
      [IMPORT]: { created: created('Анна'), skipped: [{ index: 1, name: 'Денис', reason: 'duplicate' }, { index: 2, name: 'Ира', reason: 'invalid' }] },
    }))
    const r = openGuests()
    const area = await openPanel(r, 'Список пуст')
    fireEvent.change(area, { target: { value: 'Анна\nОля, 12345\nДенис\nИра, 8 917 000-11-22\nА' } })
    fireEvent.click(button('Добавить 3 гостей'))
    await waitFor(() => expect(posts(calls, IMPORT).length).toBe(1), { timeout: 4000 })
    await waitFor(() => expect(text(r)).toContain('Добавлено 1 · пропущено 2'), { timeout: 4000 })
    expect(text(r)).toContain('Денис — уже в списке')
    expect(text(r)).toContain('Ира — строка не прошла проверку')
    expect(area.value).toBe('Оля, 12345\nИра, 8 917 000-11-22\nА')
    fireEvent.change(area, { target: { value: 'Ольга\nИрина' } })
    expect(text(r)).not.toContain('Добавлено 1 · пропущено 2')
    expect(button('Добавить 2 гостей').hasAttribute('disabled')).toBe(false)
  })

  it('после потери ответа повторяет отправку, читает итог сервера и оставляет ошибки в черновике', async () => {
    let received = false
    let guests: unknown[] = [MARK]
    const calls = serve(base({
      '/weddings/w1/guests': () => guests,
      [IMPORT]: () => {
        if (received) return { created: [], skipped: [{ index: 0, name: 'Анна', reason: 'duplicate' }] }
        received = true
        guests = [...guests, ...created('Анна')]
        return DOWN
      },
    }))
    const r = openGuests()
    const area = await openPanel(r, 'Марк')
    fireEvent.change(area, { target: { value: 'Анна\nОля, 12345' } })
    fireEvent.click(button('Добавить 1 гостя'))
    await waitFor(() => expect(alerts()).toContain('Сервер недоступен. Попробуйте позже'), { timeout: 4000 })
    expect(area.value).toBe('Анна\nОля, 12345')
    fireEvent.click(button('Добавить 1 гостя'))
    await waitFor(() => expect(text(r)).toContain('Добавлено 0 · пропущено 1'), { timeout: 4000 })
    expect(posts(calls, IMPORT).map(call => call.body)).toEqual([
      { guests: [{ name: 'Анна' }] },
      { guests: [{ name: 'Анна' }] },
    ])
    expect(area.value).toBe('Оля, 12345')
    await waitFor(() => expect(gets(calls, '/weddings/w1/guests').length).toBe(2), { timeout: 4000 })
  })

  it('строки с ошибками и дубликаты помечены и не уходят; N считает только чистые; при N = 0 кнопка закрыта', async () => {
    const calls = serve(base({ '/weddings/w1/guests': [MARK], [IMPORT]: { created: created('Ольга'), skipped: [] } }))
    const r = openGuests()
    const area = await openPanel(r, 'Марк')
    fireEvent.change(area, { target: { value: 'А\nАнна, 12345\nМарк' } })
    expect(text(r)).toContain('нет имени')
    expect(text(r)).toContain('телефон не распознан')
    expect(text(r)).toContain('уже в списке')
    expect(button('Добавить 0 гостей').hasAttribute('disabled'), 'кнопка открыта без единой чистой строки').toBe(true)
    fireEvent.change(area, { target: { value: 'А\nАнна, 12345\nМарк\nОльга' } })
    const btn = button('Добавить 1 гостя')
    expect(btn.hasAttribute('disabled')).toBe(false)
    fireEvent.click(btn)
    await waitFor(() => expect(posts(calls, IMPORT).length).toBe(1), { timeout: 4000 })
    expect(posts(calls, IMPORT)[0]!.body, 'ушли строки с ошибками или дубликат').toEqual({ guests: [{ name: 'Ольга' }] })
  })

  it('кнопка закрыта на время запроса; отказ сервера — его текст role=alert, панель остаётся, итога нет', async () => {
    const g = gate()
    const calls = serve(base({ '/weddings/w1/guests': [], [IMPORT]: g.reply }))
    const r = openGuests()
    const area = await openPanel(r, 'Список пуст')
    fireEvent.change(area, { target: { value: 'Анна' } })
    fireEvent.click(button('Добавить 1 гостя'))
    await waitFor(() => expect(posts(calls, IMPORT).length).toBe(1), { timeout: 4000 })
    expect(button(/Добавляем|Добавить 1 гостя/).hasAttribute('disabled'), 'кнопка открыта, пока запрос в пути').toBe(true)
    g.release(withStatus(422, 'validation_failed', 'Запрос не прошёл проверку'))
    await waitFor(() => expect(alerts()).toContain('Запрос не прошёл проверку'), { timeout: 4000 })
    expect(screen.getByLabelText('Список гостей')).toBeTruthy()
    expect(text(r), 'итог без ответа 201').not.toContain('Добавлено')
  })

  it('без свадьбы — «Сначала создайте свадьбу — гости живут в ней», запроса нет', async () => {
    signedIn()
    const calls = serve({ '/weddings': [], '/me/favorites': [], '/users/me': ME })
    const r = openGuests()
    /* Без свадьбы список — не «пуст», а «свадьбы нет» (ревью 015, FB6): ноль — не «неизвестно». */
    await waitFor(() => expect(text(r)).toContain('Свадьбы пока нет — заведите её'), { timeout: 4000 })
    expect(text(r)).not.toContain('Список пуст')
    fireEvent.click(screen.getByLabelText('Добавить списком'))
    fireEvent.change(screen.getByLabelText('Список гостей'), { target: { value: 'Анна' } })
    fireEvent.click(button('Добавить 1 гостя'))
    await settle()
    expect(text(r)).toContain('Сначала создайте свадьбу — гости живут в ней')
    expect(calls.filter(c => c.method === 'POST').length).toBe(0)
  })
})

/* ── T2: категория с пустой выдачей — заявка консьержу ───────────────────── */

describe('T2: пустая выдача → «Оставить заявку консьержу» → POST /catalog/concierge; 409 словами сервера; только вошедшему', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const CONCIERGE = '/catalog/concierge'
  const CATS = [{ id: 'photo', title: 'Фотограф', icon: '📷' }]
  const EMPTY = { items: [], nextCursor: null }
  const catalog = (over: Routes = {}) => base({ '/catalog/categories': CATS, '/catalog/vendors': EMPTY, ...over })
  const openList = () => renderAt('/search/photo', <Route path="/search/:catId" element={<VendorList />} />)
  const ASK = 'Оставить заявку консьержу'

  it('форма: 50000 ₽ → Money в копейках, комментарий → «Отправить» → POST; после — «Заявка принята — свяжемся в течение суток», формы и кнопки нет', async () => {
    const calls = serve(catalog({ [CONCIERGE]: { __status: 201, body: null, headers: {} } }))
    const r = openList()
    await waitFor(() => expect(text(r)).toContain('Под фильтр никто не подходит'), { timeout: 4000 })
    fireEvent.click(screen.getByText(ASK))
    fireEvent.change(screen.getByLabelText('Бюджет, ₽'), { target: { value: '50000' } })
    fireEvent.change(screen.getByLabelText('Комментарий'), { target: { value: 'Хочется репортаж, без постановки' } })
    fireEvent.click(button('Отправить'))
    await waitFor(() => expect(posts(calls, CONCIERGE).length).toBe(1), { timeout: 4000 })
    expect(posts(calls, CONCIERGE)[0]!.body).toEqual({
      categoryId: 'photo',
      budget: { amount: 5_000_000, currency: 'RUB' },
      comment: 'Хочется репортаж, без постановки',
      city: 'Уфа',
    })
    await waitFor(() => expect(text(r)).toContain('Заявка принята — свяжемся в течение суток'), { timeout: 4000 })
    expect(screen.queryByText(ASK), 'кнопка после принятой заявки').toBeNull()
    expect(screen.queryByLabelText('Бюджет, ₽'), 'форма после принятой заявки').toBeNull()
    expect(posts(calls, CONCIERGE).length).toBe(1)
  })

  it('без бюджета и комментария — тело только с категорией и городом; кнопка закрыта на время запроса', async () => {
    const g = gate()
    const calls = serve(catalog({ [CONCIERGE]: g.reply }))
    const r = openList()
    await waitFor(() => expect(text(r)).toContain(ASK), { timeout: 4000 })
    fireEvent.click(screen.getByText(ASK))
    fireEvent.click(button('Отправить'))
    await waitFor(() => expect(posts(calls, CONCIERGE).length).toBe(1), { timeout: 4000 })
    expect(posts(calls, CONCIERGE)[0]!.body).toEqual({ categoryId: 'photo', city: 'Уфа' })
    expect(button(/Отправляем|Отправить/).hasAttribute('disabled'), 'кнопка открыта, пока запрос в пути').toBe(true)
    g.release({ __status: 201, body: null, headers: {} })
    await waitFor(() => expect(text(r)).toContain('Заявка принята'), { timeout: 4000 })
  })

  it('409 concierge_pending — текст сервера role=alert, форма остаётся, «принята» не говорим', async () => {
    serve(catalog({ [CONCIERGE]: withStatus(409, 'concierge_pending', 'Заявка по этой категории уже в работе — мы свяжемся в течение суток') }))
    const r = openList()
    await waitFor(() => expect(text(r)).toContain(ASK), { timeout: 4000 })
    fireEvent.click(screen.getByText(ASK))
    fireEvent.click(button('Отправить'))
    await waitFor(() => expect(alerts()).toContain('Заявка по этой категории уже в работе'), { timeout: 4000 })
    expect(screen.getByLabelText('Комментарий')).toBeTruthy()
    expect(text(r)).not.toContain('Заявка принята')
  })

  it('без входа кнопки нет; при непустой выдаче нет; при отказе сервера нет (контроль — зелёный и до фикса)', async () => {
    localStorage.clear(); localStorage.setItem('tt_onboarded', '1')
    serve(catalog({ '/weddings': [] }))
    const r = openList()
    await waitFor(() => expect(text(r)).toContain('Под фильтр никто не подходит'), { timeout: 4000 })
    expect(screen.queryByText(ASK), 'консьерж без входа').toBeNull()
    cleanup(); vi.unstubAllGlobals()
    couple()
    serve(catalog({ '/catalog/vendors': { items: [{ id: 'v1', name: 'Фото «Кадр»', categoryId: 'photo', city: 'Уфа', rating: null, reviewsCount: 0 }], nextCursor: null } }))
    const r2 = openList()
    await waitFor(() => expect(text(r2)).toContain('Фото «Кадр»'), { timeout: 4000 })
    expect(screen.queryByText(ASK), 'консьерж при живой выдаче').toBeNull()
    cleanup(); vi.unstubAllGlobals()
    serve(catalog({ '/catalog/vendors': DOWN }))
    const r3 = openList()
    await waitFor(() => expect(text(r3)).toContain('Сервер недоступен'), { timeout: 4000 })
    expect(screen.queryByText(ASK), 'консьерж вместо ответа сервера').toBeNull()
  })
})

/* ── T3: чек-лист — деталь задачи ────────────────────────────────────────── */

describe('T3: тап по задаче раскрывает срок и период; «Переименовать» → PATCH title, «Удалить» → DELETE; галочка — как была', () => {
  beforeEach(couple)
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  const SYS = { id: 't1', title: 'Выбрать площадку', period: '9', done: false, custom: false, due: '2026-09-14' }
  const OWN = { id: 't2', title: 'Заказать торт', period: '9', done: false, custom: true, due: null }
  const T1 = '/weddings/w1/tasks/t1'
  const T2 = '/weddings/w1/tasks/t2'
  const openList = () => renderAt('/wedding/checklist', <Route path="/wedding/checklist" element={<Checklist />} />)
  /* Строка задачи — кнопка, чьё имя начинается с названия: карточка «Следующий
     шаг →» показывает то же название, и getByText нашёл бы два элемента. */
  const row = (title: string) => screen.getByRole('button', { name: new RegExp('^' + title) })

  it('тап по названию раскрывает строку: «Срок: 14 сентября 2026 г. · За 9 мес», запроса нет; галочка → PATCH { done: true }', async () => {
    const calls = serve(base({ '/weddings/w1/tasks': [SYS, OWN], [T1]: { ...SYS, done: true } }))
    const r = openList()
    await waitFor(() => expect(text(r)).toContain('Выбрать площадку'), { timeout: 4000 })
    expect(text(r), 'срок раскрыт до тапа').not.toContain('Срок:')
    fireEvent.click(row('Выбрать площадку'))
    expect(text(r)).toContain('Срок: 14 сентября 2026 г. · За 9 мес')
    await settle()
    expect(patches(calls, T1).length, 'тап по названию отметил задачу').toBe(0)
    fireEvent.click(screen.getAllByLabelText('Отметить выполненной')[0]!)
    await waitFor(() => expect(patches(calls, T1).length).toBe(1), { timeout: 4000 })
    expect(patches(calls, T1)[0]!.body).toEqual({ done: true })
  })

  it('у задачи без срока — «Срок не задан» словами, даже если дата свадьбы известна', async () => {
    serve(base({ '/weddings/w1/tasks': [OWN] }))
    const r = openList()
    await waitFor(() => expect(text(r)).toContain('Заказать торт'), { timeout: 4000 })
    fireEvent.click(row('Заказать торт'))
    expect(text(r)).toContain('Срок: Срок не задан')
  })

  it('в EN переведённая шаблонная задача открывается без перезаписи при сохранении неизменённого названия', async () => {
    const previous = getI18nLang()
    const previousStoredLang = localStorage.getItem('tt_lang')
    localStorage.setItem('tt_lang', 'en')
    setI18nLang('en')
    try {
      const title = 'Выбрать дату свадьбы'
      const calls = serve(base({ '/weddings/w1/tasks': [{ ...SYS, title }, { ...OWN, title }] }))
      openList()
      await waitFor(() => expect(row('Pick the wedding date')).toBeTruthy(), { timeout: 4000 })
      fireEvent.click(row('Pick the wedding date'))
      fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
      expect((screen.getByLabelText('Task title') as HTMLInputElement).value).toBe('Pick the wedding date')
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(screen.queryByLabelText('Task title')).toBeNull())
      expect(patches(calls, T1)).toHaveLength(0)

      fireEvent.click(row(title))
      fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
      expect((screen.getByLabelText('Task title') as HTMLInputElement).value).toBe(title)
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(patches(calls, T2)).toHaveLength(0)
      expect(calls.filter(c => c.method !== 'GET')).toHaveLength(0)
    } finally {
      cleanup()
      if (previousStoredLang === null) localStorage.removeItem('tt_lang')
      else localStorage.setItem('tt_lang', previousStoredLang)
      setI18nLang(previous)
    }
  })

  it('«Переименовать» → поле с текущим названием → «Сохранить» → PATCH { title } → список перечитан', async () => {
    let reads = 0
    const calls = serve(base({ '/weddings/w1/tasks': () => { reads++; return [SYS] }, [T1]: { ...SYS, title: 'Выбрать площадку и дату' } }))
    const r = openList()
    await waitFor(() => expect(text(r)).toContain('Выбрать площадку'), { timeout: 4000 })
    fireEvent.click(row('Выбрать площадку'))
    fireEvent.click(screen.getByText('Переименовать'))
    const field = screen.getByLabelText('Название задачи') as HTMLInputElement
    expect(field.value).toBe('Выбрать площадку')
    fireEvent.change(field, { target: { value: 'Выбрать площадку и дату' } })
    fireEvent.click(screen.getByText('Сохранить'))
    await waitFor(() => expect(patches(calls, T1).length).toBe(1), { timeout: 4000 })
    expect(patches(calls, T1)[0]!.body).toEqual({ title: 'Выбрать площадку и дату' })
    await waitFor(() => expect(reads).toBe(2), { timeout: 4000 })
  })

  it('«Удалить» → «Удалить?» → DELETE → список перечитан; до подтверждения запроса нет; у шаблонной задачи «Удалить» нет', async () => {
    let reads = 0
    const calls = serve(base({ '/weddings/w1/tasks': () => { reads++; return [SYS, OWN] }, [T2]: { __status: 204, body: null, headers: {} } }))
    const r = openList()
    await waitFor(() => expect(text(r)).toContain('Заказать торт'), { timeout: 4000 })
    fireEvent.click(row('Выбрать площадку'))
    expect(screen.queryByText('Удалить'), '«Удалить» у шаблонной задачи — сервер отвечает 409').toBeNull()
    expect(screen.getByText('Переименовать')).toBeTruthy()
    fireEvent.click(row('Заказать торт'))
    fireEvent.click(screen.getByText('Удалить'))
    await settle()
    expect(deletes(calls, T2).length, 'удалено без подтверждения').toBe(0)
    fireEvent.click(screen.getByText('Удалить?'))
    await waitFor(() => expect(deletes(calls, T2).length).toBe(1), { timeout: 4000 })
    await waitFor(() => expect(reads).toBe(2), { timeout: 4000 })
  })

  it('отказ сервера на переименовании — его текст role=alert под строкой, поле остаётся', async () => {
    serve(base({ '/weddings/w1/tasks': [SYS], [T1]: withStatus(422, 'validation_failed', 'Название слишком длинное') }))
    const r = openList()
    await waitFor(() => expect(text(r)).toContain('Выбрать площадку'), { timeout: 4000 })
    fireEvent.click(row('Выбрать площадку'))
    fireEvent.click(screen.getByText('Переименовать'))
    fireEvent.change(screen.getByLabelText('Название задачи'), { target: { value: 'Длинное' } })
    fireEvent.click(screen.getByText('Сохранить'))
    await waitFor(() => expect(alerts()).toContain('Название слишком длинное'), { timeout: 4000 })
    expect(screen.getByLabelText('Название задачи')).toBeTruthy()
  })
})
