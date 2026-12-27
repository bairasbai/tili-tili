// @vitest-environment jsdom
/*
 * FL-02 · SB-01 (ERR-0272 / R-272, review-016) — внешняя ссылка на гостя-подрядчика
 * `/guest-vendor/{token}` не имела экрана: сервер отдаёт рабочий URL
 * (`backend/src/routes/slots.ts:534`, `POST …/external/invite`), карточка
 * «Пригласить в приложение» (`Wedding.tsx:327-337`) обещает подрядчику дату,
 * тайминг и чат — а `App.tsx` такого маршрута не знал, и `*` уводил его на
 * онбординг. Три операции контракта (`GET /guest-vendor/{token}`,
 * `GET/POST …/messages`) не имели вызова во фронте (R-265).
 *
 * Харнесс `serve`/`open`/`text`/`withStatus` — из audit48: полный `App`, без
 * входа (у гостя-подрядчика нет аккаунта — только токен в самой ссылке, как
 * у гостя дня X).
 */
import { act, render, cleanup, waitFor, fireEvent, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import App from '@/App'
import { projectFile } from '@/test/projectFiles'
import type { VendorProgram } from './api/vendor'

type Routes = Record<string, unknown>
type Call = { method: string; path: string; url: string; body: unknown; idempotencyKey: string | null; signal?: AbortSignal | null }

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
    const call: Call = { method: init?.method ?? 'GET', path, url: full, body,
      idempotencyKey: new Headers(init?.headers).get('Idempotency-Key'), signal: init?.signal }
    calls.push(call)
    if (!(path in routes)) return Promise.resolve(json({ error: { code: 'not_found', message: `нет ответа для ${path}` } }, 404))
    const stored = routes[path]
    const reply = typeof stored === 'function' ? (stored as (c: Call) => unknown)(call) : stored
    return Promise.resolve(reply).then(value =>
      value instanceof Response ? value : isStatus(value) ? json(value.body, value.__status) : json(value))
  }))
  return calls
}

const text = (r: { container: HTMLElement }) => r.container.textContent ?? ''
const posts = (calls: Call[], path: string) => calls.filter(c => c.method === 'POST' && c.path === path)
const gets = (calls: Call[], path: string) => calls.filter(c => c.method === 'GET' && c.path === path)

async function open(route: string, settled: string) {
  const r = render(<MemoryRouter initialEntries={[route]}><App /></MemoryRouter>)
  await waitFor(() => expect(r.container.querySelector('[data-testid="route-loading"]')).toBeNull(), { timeout: 4000 })
  await waitFor(() => expect(text(r)).toContain(settled), { timeout: 4000 })
  return r
}

beforeEach(() => { localStorage.clear() })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const TIMELINE = [{ id: 'e1', name: 'Церемония', startsAt: '2027-06-14T12:00:00+05:00', forGuests: true }]
const PROGRAM: VendorProgram = {
  weddingId: 'w1', wedding: 'Пара', sourceVersion: '1', updatedAt: null,
  acknowledgedAt: null, requiresAcknowledgment: false, readToken: null, expiresAt: null,
  blocks: [{ id: 'e1', name: 'Церемония', startsAt: TIMELINE[0]!.startsAt, endsAt: null,
    location: null, durationMinutes: null, travelMinutes: 0, bufferMinutes: 0, fixed: false,
    outdoor: false, roles: ['participant'], dependsOn: [],
    event: { id: 'main', name: 'Свадьба', date: '2027-06-14', timeZone: 'Asia/Yekaterinburg', location: null } }],
}
const SLOT = { id: 's-photo', categoryId: 'photo', label: 'Фотограф', deal: null, tileState: 'empty' as const }
const MESSAGES_INITIAL = {
  items: [{ id: 'm1', chatId: 'c1', senderId: null, text: 'Здравствуйте, ждём вас', sentAt: '2027-06-13T10:00:00.000Z', system: false, mine: false }],
  nextCursor: null,
}

describe('FL-02 · /guest-vendor/:token — кабинет гостя-подрядчика (SB-01, ERR-0272)', () => {
  it('T1 по ссылке — кабинет, не онбординг', async () => {
    const calls = serve({
      '/guest-vendor/tok1': { weddingDate: '2027-06-14', slot: SLOT, chatId: 'c1', holdHours: 72, timeline: TIMELINE },
      '/guest-vendor/tok1/messages': MESSAGES_INITIAL,
      '/guest-vendor/tok1/timeline': PROGRAM,
    })
    const r = await open('/guest-vendor/tok1', 'Церемония')
    /* Реальные строки онбординга (Onboarding.tsx:10,35) — не заголовок вкладки
       (тот `document.title`, никогда не текст DOM, ERR-0251 класс). */
    expect(text(r)).not.toContain('Пропустить')
    expect(text(r)).not.toContain('Все специалисты')
    /* Сообщение — из отдельного запроса чата (`GuestVendorChat`), он может
       прийти чуть позже основного «Церемония» — ждём отдельно. */
    await waitFor(() => expect(text(r)).toContain('Здравствуйте, ждём вас'), { timeout: 4000 })
    expect(r.container.querySelector('nav.glass-tab'), 'на этом маршруте нет нижней навигации').toBeNull()
    expect(gets(calls, '/guest-vendor/tok1').length).toBeGreaterThanOrEqual(1)
  })

  it('T2 написать паре: один POST, затем список сообщений перечитан', async () => {
    let msgGets = 0
    const calls = serve({
      '/guest-vendor/tok1': { weddingDate: '2027-06-14', slot: SLOT, chatId: 'c1', holdHours: 72, timeline: TIMELINE },
      '/guest-vendor/tok1/timeline': PROGRAM,
      '/guest-vendor/tok1/messages': (c: Call) => {
        if (c.method === 'POST') {
          return { id: 'm2', chatId: 'c1', senderId: null, text: (c.body as { text: string }).text, sentAt: '2027-06-13T11:00:00.000Z', system: false, mine: true }
        }
        msgGets++
        return MESSAGES_INITIAL
      },
    })
    await open('/guest-vendor/tok1', 'Церемония')
    const input = await screen.findByPlaceholderText<HTMLInputElement>('Сообщение…')
    fireEvent.change(input, { target: { value: 'Уже еду, буду в 12' } })
    fireEvent.click(screen.getByLabelText('Отправить'))
    await waitFor(() => expect(posts(calls, '/guest-vendor/tok1/messages')).toHaveLength(1))
    expect(posts(calls, '/guest-vendor/tok1/messages')[0]!.body).toEqual({ text: 'Уже еду, буду в 12' })
    await waitFor(() => expect(msgGets).toBeGreaterThanOrEqual(2))
  })


  it.each([false, true])('сохраняет ключ после потери ответа и возврата сети, реплика исправлена: %s', async (edited) => {
    const path = '/guest-vendor/tok1/messages'
    let sends = 0
    let reads = 0
    let finishStaleRead!: (value: unknown) => void
    const staleRead = new Promise<unknown>(resolve => { finishStaleRead = resolve })
    const sentText = 'Буду в 16:00'
    const receipt = { id: 'm2', chatId: 'c1', text: edited ? 'Буду в 16:30' : sentText,
      sentAt: '2027-06-13T11:00:00.000Z', mine: true, revision: edited ? 1 : 0,
      editedAt: edited ? '2027-06-13T11:01:00.000Z' : null }
    const calls = serve({
      '/guest-vendor/tok1': { weddingDate: '2027-06-14', slot: SLOT, chatId: 'c1', holdHours: 72, timeline: TIMELINE },
      '/guest-vendor/tok1/timeline': PROGRAM,
      [path]: (call: Call) => {
        if (call.method !== 'POST') {
          if (++reads === 1) return staleRead
          return sends ? { items: [receipt], nextCursor: null } : MESSAGES_INITIAL
        }
        if (++sends === 1) throw new TypeError('Lost HTTP response')
        return { __status: 201, body: receipt }
      },
    })
    await open('/guest-vendor/tok1', 'Церемония')
    const input = await screen.findByPlaceholderText<HTMLInputElement>('Сообщение…')
    fireEvent.change(input, { target: { value: sentText } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeNull())
    const firstKey = posts(calls, path)[0]?.idempotencyKey
    expect(firstKey).toBeTruthy()
    expect(input.value).toBe(sentText)
    expect(screen.queryByText('Сообщение отправлено')).toBeNull()

    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      fireEvent(window, new Event('offline'))
      await waitFor(() => expect(screen.queryByPlaceholderText('Сообщение…')).toBeNull())
      online.mockReturnValue(true)
      fireEvent(window, new Event('online'))
      const retry = await screen.findByPlaceholderText<HTMLInputElement>('Сообщение…')
      expect(retry.value).toBe(sentText)
      await screen.findByText(receipt.text)
      await act(async () => finishStaleRead(withStatus(403, 'forbidden', 'Ответ старой проверки')))
      expect(retry.value).toBe(sentText)
      expect(screen.queryByText('Ответ старой проверки')).toBeNull()
      expect(posts(calls, path)).toHaveLength(1)
      fireEvent.keyDown(retry, { key: 'Enter' })
      await screen.findByText('Сообщение отправлено')
      expect(posts(calls, path).map(call => call.idempotencyKey)).toEqual([firstKey, firstKey])
      expect(retry.value).toBe('')
      expect(screen.getAllByText(receipt.text)).toHaveLength(1)
    } finally { online.mockRestore() }
  })

  it('проверяет ту же правку после перечитывания программы и потери квитанции', async () => {
    const path = '/guest-vendor/tok1/messages'
    const patchPath = path + '/m1'
    const original = {
      ...MESSAGES_INITIAL.items[0]!, mine: true, revision: 0,
      editableUntil: new Date(Date.now() + 60_000).toISOString(),
    }
    const changed = { ...original, text: 'Встречаемся у южного входа', revision: 1, editedAt: new Date().toISOString() }
    let committed = false
    let finishFirst!: (reply: unknown) => void
    const failedResponse = new Promise<unknown>(resolve => { finishFirst = resolve })
    const unavailable = withStatus(503, 'service_unavailable', 'Временно недоступно')
    const calls = serve({
      '/guest-vendor/tok1': { weddingDate: '2027-06-14', slot: SLOT, chatId: 'c1', holdHours: 72, timeline: TIMELINE },
      '/guest-vendor/tok1/timeline': PROGRAM,
      [path]: (call: Call) => call.method === 'GET' ? { items: [committed ? changed : original], nextCursor: null } : null,
      [patchPath]: (call: Call) => {
        if (call.method !== 'PATCH') return null
        if (committed) return changed
        committed = true
        return failedResponse
      },
    })
    const patches = () => calls.filter(call => call.method === 'PATCH' && call.path === patchPath)
    try {
      await open('/guest-vendor/tok1', original.text)
      fireEvent.click(await screen.findByRole('button', { name: 'Редактировать сообщение' }))
      fireEvent.change(screen.getByRole('textbox', { name: 'Сообщение' }), { target: { value: changed.text } })
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
      await waitFor(() => expect(patches()).toHaveLength(1))

      fireEvent(window, new Event('focus'))
      await waitFor(() => expect(gets(calls, '/guest-vendor/tok1/timeline').length).toBeGreaterThan(1))
      await waitFor(() => expect(screen.getAllByText(changed.text).length).toBeGreaterThan(0))
      await act(async () => finishFirst(unavailable))
      fireEvent.click(await screen.findByRole('button', { name: 'Проверить сохранение' }))

      await waitFor(() => expect(patches()).toHaveLength(2))
      expect(patches()[1]!.body).toEqual(patches()[0]!.body)
      expect(patches()[1]!.body).toMatchObject({ text: changed.text, expectedRevision: 0, editKey: expect.any(String) })
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Проверить сохранение' })).toBeNull())
      expect(screen.getAllByText(changed.text)).toHaveLength(1)
    } finally {
      finishFirst(unavailable)
    }
  })

  it.each([false, true])('поздний ответ не удаляет новую отправку правки, тот же ключ: %s', async sameKey => {
    const path = '/guest-vendor/tok1/messages'
    const patchPath = path + '/m1'
    const original = { ...MESSAGES_INITIAL.items[0]!, mine: true, revision: 0,
      editableUntil: new Date(Date.now() + 60_000).toISOString() }
    const a = { ...original, text: 'Редакция А', revision: 1, editedAt: new Date().toISOString() }
    const b = { ...a, text: 'Редакция Б', revision: 2 }
    const final = sameKey ? a : b
    const unavailable = withStatus(503, 'service_unavailable', 'Чат временно недоступен')
    let replyA!: (v: unknown) => void
    let replyB!: (v: unknown) => void
    const deferredA = new Promise(resolve => { replyA = resolve })
    const deferredB = new Promise(resolve => { replyB = resolve })
    let current = original
    let failHistory = false
    let sends = 0
    let editRequests = 0
    const calls = serve({
      '/guest-vendor/tok1': { weddingDate: '2027-06-14', slot: SLOT, chatId: 'c1', holdHours: 72, timeline: TIMELINE },
      '/guest-vendor/tok1/timeline': PROGRAM,
      [path]: (call: Call) => {
        if (call.method === 'POST') return { id: 'send-' + ++sends, sentAt: original.sentAt, mine: true, ...call.body as { text: string } }
        if (failHistory) { failHistory = false; return unavailable }
        return { items: [current], nextCursor: null }
      },
      [patchPath]: () => {
        editRequests++
        if (editRequests === 1) {
          if (!sameKey) current = a
          return deferredA
        }
        if (editRequests === 2) { current = final; return deferredB }
        return final
      },
    })
    const patches = () => calls.filter(call => call.method === 'PATCH' && call.path === patchPath)
    const edit = async (value: string) => {
      fireEvent.click(await screen.findByRole('button', { name: 'Редактировать сообщение' }))
      fireEvent.change(screen.getByRole('textbox', { name: 'Сообщение' }), { target: { value } })
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    }
    const send = (value: string) => {
      fireEvent.change(screen.getByPlaceholderText('Сообщение…'), { target: { value } })
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))
    }
    try {
      await open('/guest-vendor/tok1', original.text)
      await edit(a.text)
      await waitFor(() => expect(patches()).toHaveLength(1))
      const readsBefore = gets(calls, path).length
      failHistory = true
      send('Перечитать историю')
      await waitFor(() => expect(gets(calls, path)).toHaveLength(readsBefore + 1))
      await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Сообщение' })).toBeNull())

      send('Повторить чтение')
      const recovered = await screen.findByRole('button', { name: 'Проверить сохранение' })
      if (sameKey) fireEvent.click(recovered)
      else {
        fireEvent.keyDown(screen.getByRole('textbox', { name: 'Сообщение' }), { key: 'Escape' })
        await edit(b.text)
      }
      await waitFor(() => expect(patches()).toHaveLength(2))

      await act(async () => replyA(sameKey ? withStatus(429, 'rate_limit', 'Слишком много запросов') : a))
      fireEvent(window, new Event('focus'))
      await waitFor(() => expect(gets(calls, '/guest-vendor/tok1/timeline').length).toBeGreaterThan(1))
      const retry = await screen.findByRole('button', { name: 'Проверить сохранение' })
      await act(async () => replyB(unavailable))
      fireEvent.click(retry)
      await waitFor(() => expect(patches()).toHaveLength(3))
      expect(patches()[2]!.body).toEqual(patches()[1]!.body)
      expect(patches()[2]!.body).toMatchObject({ text: final.text, expectedRevision: sameKey ? 0 : 1 })
      if (sameKey) expect(patches()[1]!.body).toEqual(patches()[0]!.body)
    } finally {
      replyA(a)
      replyB(unavailable)
    }
  })

  it('404 отдельной реплики сохраняет программу и действующую внешнюю ссылку', async () => {
    const path = '/guest-vendor/tok1/messages'
    const original = {
      ...MESSAGES_INITIAL.items[0]!, mine: true, revision: 0,
      editableUntil: new Date(Date.now() + 60_000).toISOString(),
    }
    const refusal = 'Эта реплика больше недоступна'
    serve({
      '/guest-vendor/tok1': { weddingDate: '2027-06-14', slot: SLOT, chatId: 'c1', holdHours: 72, timeline: TIMELINE },
      '/guest-vendor/tok1/timeline': PROGRAM,
      [path]: { items: [original], nextCursor: null },
      [path + '/m1']: withStatus(404, 'not_found', refusal),
    })
    await open('/guest-vendor/tok1', original.text)
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать сообщение' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Сообщение' }), { target: { value: 'Новая редакция' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await screen.findByText(refusal)
    expect(screen.getByText('Церемония')).toBeTruthy()
    expect(screen.getByText(original.text)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Проверить сохранение' })).toBeNull()
  })

  it('пустой успешный ответ не подтверждает отправку и не выбрасывает черновик', async () => {
    const path = '/guest-vendor/tok1/messages'
    const calls = serve({
      '/guest-vendor/tok1': { weddingDate: '2027-06-14', slot: SLOT, chatId: 'c1', holdHours: 72, timeline: TIMELINE },
      '/guest-vendor/tok1/timeline': PROGRAM,
      [path]: (call: Call) => call.method === 'POST' ? { __status: 204, body: null } : MESSAGES_INITIAL,
    })
    const r = await open('/guest-vendor/tok1', 'Церемония')
    const input = await screen.findByPlaceholderText<HTMLInputElement>('Сообщение…')
    fireEvent.change(input, { target: { value: 'Нужно подтвердить встречу' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText('Не удалось подтвердить отправку. Повторите попытку.')
    expect(posts(calls, path)).toHaveLength(1)
    expect(input.value).toBe('Нужно подтвердить встречу')
    expect(text(r)).not.toContain('Сообщение отправлено')
  })



  it('при офлайне прерывает ожидание тела квитанции и разрешает повтор той же попытки', async () => {
    const path = '/guest-vendor/tok1/messages'
    const receipt = { id: 'm2', chatId: 'c1', text: 'Встречаемся у входа', sentAt: '2027-06-13T11:00:00.000Z', mine: true }
    let firstSignal: AbortSignal | undefined
    const calls = serve({
      '/guest-vendor/tok1': { weddingDate: '2027-06-14', slot: SLOT, chatId: 'c1', holdHours: 72, timeline: TIMELINE },
      '/guest-vendor/tok1/timeline': PROGRAM,
      [path]: (call: Call) => {
        if (call.method !== 'POST') return MESSAGES_INITIAL
        if (firstSignal) return { __status: 201, body: receipt }
        firstSignal = call.signal ?? undefined
        return new Response(new ReadableStream({ start(controller) {
          call.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true })
        } }), { status: 201, headers: { 'content-type': 'application/json' } })
      },
    })
    await open('/guest-vendor/tok1', 'Церемония')
    const input = await screen.findByPlaceholderText<HTMLInputElement>('Сообщение…')
    fireEvent.change(input, { target: { value: receipt.text } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText('Отправляем…')
    expect(firstSignal?.aborted).toBe(false)

    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      fireEvent(window, new Event('offline'))
      await waitFor(() => expect(firstSignal?.aborted).toBe(true))
      online.mockReturnValue(true)
      fireEvent(window, new Event('online'))
      const retry = await screen.findByPlaceholderText<HTMLInputElement>('Сообщение…')
      expect(retry.value).toBe(receipt.text)
      expect(posts(calls, path)).toHaveLength(1)
      fireEvent.keyDown(retry, { key: 'Enter', repeat: true })
      expect(posts(calls, path)).toHaveLength(1)
      fireEvent.keyDown(retry, { key: 'Enter' })
      await screen.findByText('Сообщение отправлено')
      const attempts = posts(calls, path)
      expect(attempts).toHaveLength(2)
      expect(attempts[1]?.idempotencyKey).toBe(attempts[0]?.idempotencyKey)
    } finally { online.mockRestore() }
  })


  it('T3 ссылка истекла: полноэкранное сообщение и ничего больше', async () => {
    serve({ '/guest-vendor/tok2': withStatus(410, 'gone', 'Ссылка истекла или отозвана') })
    const r = await open('/guest-vendor/tok2', 'Ссылка истекла')
    expect(text(r)).toContain('Попросите пару прислать новую ссылку.')
    expect(text(r)).not.toContain('Церемония')
    expect(r.container.querySelector('input')).toBeNull()
    expect(r.container.querySelector('button[aria-label="Отправить"]')).toBeNull()
  })

  it('T4 дата ещё не выбрана — словами, а не выдуманным числом (R-178)', async () => {
    serve({
      '/guest-vendor/tok3': { weddingDate: null, slot: { id: 's-mc', categoryId: 'host', label: 'Ведущий', deal: null, tileState: 'empty' }, chatId: 'c3', holdHours: 24, timeline: [] },
      '/guest-vendor/tok3/messages': { items: [], nextCursor: null },
      '/guest-vendor/tok3/timeline': { ...PROGRAM, blocks: [] },
    })
    const r = await open('/guest-vendor/tok3', 'Пара ещё не выбрала дату')
    expect(text(r)).not.toMatch(/\d{2}\.\d{2}\.\d{4}/)
  })

  it('T5 исходники: адреса контракта и маршрут прописаны', () => {
    expect(projectFile('src/lib/api/guestVendor.ts')).toContain('/guest-vendor/{token}')
    expect(projectFile('src/lib/api/guestVendor.ts')).toContain('/guest-vendor/{token}/messages')
    expect(projectFile('index.html')).toMatch(/SEGMENTS = \[[^\]]*'guest-vendor'/)
    expect(projectFile('src/App.tsx')).toContain('path="/guest-vendor/:token"')
  })
})
