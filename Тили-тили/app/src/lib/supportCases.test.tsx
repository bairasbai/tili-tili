import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, MemoryRouter, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminWedding } from '@/pages/Admin'
import { StaffSupport, SupportCases, SupportCaseScreen } from '@/pages/SupportCases'
import { saveTokens } from '@/lib/api/client'
import { useLegacySessionKey } from '@/lib/useLegacyActionScope'

const id = 'b4ca72e0-1708-4f7a-ab10-fcf3299e1558'
const weddingId = '38fe8bd1-1708-4f7a-ab10-fcf3299e1558'
const subject = 'Личная тема', message = 'Личный текст автора'
const createdAt = '2026-11-10T10:30:00Z'
const assignment = { id: 'last-assignment', kind: 'assigned', message: null, createdAt }
const detail = { id, subject, createdAt, assigned: true, status: 'in_progress', weddingId,
  history: [{ id, kind: 'opened', message, createdAt }, assignment] }

const tokens = (sub: string) => ({ accessToken: `e30.${btoa(JSON.stringify({ sub, sid: sub + '-session' }))}.test`, refreshToken: 'local-test' })
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
const error = (status: number, code: string, message: string) => reply({ error: { code, message } }, status)

describe('интерфейс поддержки', () => {
  beforeEach(() => { localStorage.clear(); saveTokens(tokens('owner')) })
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); saveTokens(null); localStorage.clear(); history.replaceState(null, '', '/') })

  it('сохраняет черновик и ключ после ошибки связи, после квитанции открывает историю', async () => {
    const keys: (string | null)[] = []
    const drafts: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      if (String(input).endsWith(`/support/cases/${id}`)) return reply(detail)
      if (String(input).endsWith('/weddings')) return reply([{ id: weddingId, role: 'couple', title: 'Аня и Боря' }])
      if (init?.method !== 'POST') return reply({ items: [], nextCursor: null })
      keys.push(new Headers(init.headers).get('Idempotency-Key'))
      drafts.push(JSON.parse(String(init.body)))
      if (keys.length === 1) throw new TypeError('temporary network failure')
      return reply({ id }, 201)
    }))
    render(<MemoryRouter initialEntries={['/support']}><Routes>
      <Route path="/support" element={<SupportCases />} />
      <Route path="/support/cases/:caseId" element={<SupportCaseScreen />} />
    </Routes></MemoryRouter>)
    const topic = await screen.findByLabelText('Тема обращения'), body = screen.getByLabelText('Опишите вопрос')
    fireEvent.change(topic, { target: { value: subject } })
    fireEvent.change(body, { target: { value: message } })
    fireEvent.change(await screen.findByLabelText('Свадьба по обращению'), { target: { value: weddingId } })
    fireEvent.click(screen.getByRole('button', { name: 'Отправить обращение' }))
    await screen.findByRole('alert')
    expect((topic as HTMLInputElement).value).toBe(subject)
    expect((body as HTMLTextAreaElement).value).toBe(message)
    fireEvent.click(screen.getByRole('button', { name: 'Отправить обращение' }))
    expect(await screen.findByText(message)).toBeTruthy()
    expect(keys).toEqual([expect.any(String), keys[0]])
    expect(drafts).toEqual([{ subject, message, weddingId }, { subject, message, weddingId }])
  })

  it('при проверке после возвращения в окно скрывает частный текст, отказ по роли не раскрывает его', async () => {
    let reads = 0, resolve!: (value: Response) => void
    const blocked = new Promise<Response>(done => { resolve = done })
    vi.stubGlobal('fetch', vi.fn(async () => ++reads === 1 ? reply(detail) : blocked))
    render(<MemoryRouter initialEntries={[`/admin/support/${id}`]}><Routes>
      <Route path="/admin/support/:caseId" element={<StaffSupport />} />
    </Routes></MemoryRouter>)
    expect(await screen.findByText(message)).toBeTruthy()
    const summary = screen.getByRole('link', { name: 'Открыть карточку свадьбы' })
    expect(summary.getAttribute('href')).toBe(`/admin/wedding?caseId=${id}&weddingId=${weddingId}`)
    summary.focus()
    act(() => window.dispatchEvent(new Event('focus')))
    const region = screen.getByRole('region', { name: 'Обращение в поддержку' })
    expect(document.activeElement).toBe(region)
    expect(screen.queryByText(message)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Открыть карточку свадьбы' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Закрыть с ответом' })).toBeNull()
    await act(async () => { resolve(error(403, 'forbidden', 'Раздел для сотрудников платформы')) })
    expect(await screen.findByText('Раздел для сотрудников платформы')).toBeTruthy()
    expect(document.activeElement).toBe(region)
    expect(screen.queryByText(message)).toBeNull()
    expect(reads).toBe(2)
  })

  it('отбрасывает поздний ответ предыдущего аккаунта при смене сеанса', async () => {
    let resolve!: (value: Response) => void
    const late = new Promise<Response>(done => { resolve = done })
    const fetcher = vi.fn(async (_input: string, init?: RequestInit) => new Headers(init?.headers).get('Authorization')?.includes(tokens('owner').accessToken)
      ? late : error(404, 'not_found', 'Обращение не найдено'))
    vi.stubGlobal('fetch', fetcher)
    render(<MemoryRouter initialEntries={[`/support/cases/${id}`]}><Routes>
      <Route path="/support/cases/:caseId" element={<SupportCaseScreen />} />
    </Routes></MemoryRouter>)
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
    act(() => saveTokens(tokens('another')))
    expect(await screen.findByText('Обращение не найдено')).toBeTruthy()
    await act(async () => { resolve(reply(detail)) })
    expect(screen.queryByText(subject)).toBeNull()
    expect(screen.queryByText(message)).toBeNull()
  })

  it.each([false, true])('возвращает последнюю видимую реплику после повторного входа (фокус перенесён: %s)', async focusMoved => {
    const earlier = { id: 'opened-message', message: 'Прочитанная реплика', kind: 'opened', createdAt }
    const newest = { ...earlier, id: 'new-answer', message: 'Новая реплика', kind: 'resolved' }
    let seen: ((row: Element) => void) | undefined
    vi.stubGlobal('IntersectionObserver', class {
      constructor(notify: IntersectionObserverCallback) {
        seen = row => notify([{ target: row, isIntersecting: true, boundingClientRect: row.getBoundingClientRect() } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
      }
      observe() {}
      disconnect() {}
    })
    let finish!: (value: Response) => void
    const rechecked = new Promise<Response>(resolve => { finish = resolve })
    const denied = error(401, 'unauthorized', 'Сессия истекла')
    const fetcher = vi.fn().mockResolvedValueOnce(reply({ ...detail, history: [earlier] }))
      .mockResolvedValueOnce(denied.clone()).mockResolvedValueOnce(denied).mockReturnValueOnce(rechecked)
    vi.stubGlobal('fetch', fetcher)
    function SessionOutlet() {
      const revision = useLegacySessionKey('app-session')
      return <Outlet key={revision} />
    }
    function AuthFixture() {
      const { state } = useLocation()
      const nav = useNavigate()
      return <button onClick={() => {
        saveTokens({ accessToken: `e30.${btoa(JSON.stringify({ sub: 'owner', sid: 'second-session' }))}.test`, refreshToken: 'new-session' })
        nav(`/support/cases/${id}`, { replace: true, state })
      }}>Завершить повторный вход</button>
    }
    render(<MemoryRouter initialEntries={[`/support/cases/${id}`]}>
      <button>Другое действие</button>
      <Routes>
        <Route element={<SessionOutlet />}>
          <Route path="/support/cases/:caseId" element={<SupportCaseScreen />} />
          <Route path="/auth" element={<AuthFixture />} />
        </Route>
      </Routes>
    </MemoryRouter>)
    const first = (await screen.findByText(earlier.message)).closest('li')!
    act(() => seen?.(first))
    fireEvent(window, new Event('focus'))
    fireEvent.click(await screen.findByRole('link', { name: 'Войти' }))
    expect(fetcher.mock.calls[2]?.[0]).toMatch(/\/auth\/refresh$/)
    fireEvent.click(await screen.findByRole('button', { name: 'Завершить повторный вход' }))
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4))
    expect(screen.queryByText(earlier.message)).toBeNull()
    const outside = screen.getByRole('button', { name: 'Другое действие' })
    if (focusMoved) outside.focus()
    await act(async () => { finish(reply({ ...detail, history: [earlier, newest] })) })
    const row = (await screen.findByText(earlier.message)).closest('li')
    const newRow = (await screen.findByText(newest.message)).closest('li')
    await act(() => new Promise<void>(resolve => { requestAnimationFrame(() => resolve()) }))
    expect(document.activeElement).toBe(focusMoved ? outside : row)
    expect(document.activeElement).not.toBe(newRow)
  })


  function openStaffBrowser(path: string) {
    history.replaceState(null, '', path)
    render(<BrowserRouter><Routes>
      <Route path="/admin/support" element={<StaffSupport />} />
      <Route path="/admin/support/:caseId" element={<StaffSupport />} />
      <Route path="/admin/wedding" element={<AdminWedding />} />
    </Routes></BrowserRouter>)
  }

  it('возвращает черновик после проверки назначения и перечитывает исходную страницу очереди', async () => {
    const cursor = 'opaque-page-two'
    const reads: (string | null)[] = [], writes: unknown[] = []
    let caseReads = 0, released = false, finish!: (response: Response) => void
    const refresh = new Promise<Response>(done => { finish = done })
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, location.origin)
      if (url.pathname.endsWith('/admin/support/cases')) {
        const page = url.searchParams.get('cursor')
        reads.push(page)
        return reply(page === cursor
          ? { items: [{ id, createdAt, status: 'open', assignedToMe: !released }], nextCursor: null }
          : { items: [], nextCursor: cursor })
      }
      if (url.pathname.endsWith('/admin/support/cases/' + id)) {
        if (init?.method === 'POST') {
          writes.push(JSON.parse(String(init.body)))
          released = true
          return reply({ id })
        }
        return ++caseReads === 2 ? refresh : reply(detail)
      }
      return error(404, 'not_found', 'Не найдено')
    }))

    openStaffBrowser('/admin/support')
    fireEvent.click(await screen.findByRole('button', { name: 'Следующая страница' }))
    const caseNumber = '#' + id.slice(-8)
    const openName = 'Открыть обращение ' + caseNumber
    fireEvent.click(await screen.findByRole('link', { name: openName }))
    const label = 'Ответ пользователю', draft = 'Учебный черновик после проверки деталей'
    fireEvent.change(await screen.findByLabelText(label), { target: { value: draft } })
    expect(Object.values(localStorage).some(value => String(value).includes(draft))).toBe(false)
    const wedding = screen.getByRole('link', { name: 'Открыть карточку свадьбы' })
    expect(wedding.getAttribute('href')).toBe('/admin/wedding?caseId=' + id + '&weddingId=' + weddingId)
    fireEvent.click(wedding)
    await screen.findByRole('heading', { name: 'Карточка свадьбы' })
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
    act(() => window.history.back())
    await waitFor(() => expect(caseReads).toBe(2))
    expect(screen.queryByLabelText(label)).toBeNull()
    await act(async () => { finish(reply(detail)) })
    expect((await screen.findByLabelText<HTMLTextAreaElement>(label)).value).toBe(draft)

    fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
    const previousRow = await screen.findByRole('link', { name: openName })
    await waitFor(() => expect(document.activeElement).toBe(previousRow))
    expect(reads).toEqual([null, cursor, cursor])
    fireEvent.click(previousRow)
    expect((await screen.findByLabelText<HTMLTextAreaElement>(label)).value).toBe(draft)
    fireEvent.click(screen.getByRole('button', { name: 'Вернуть в очередь' }))
    await screen.findByRole('alertdialog')
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(screen.getByLabelText<HTMLTextAreaElement>(label).value).toBe(draft)
    expect(writes).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Вернуть в очередь' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Вернуть и удалить черновик' }))
    const claim = await screen.findByRole('button', { name: 'Взять обращение ' + caseNumber })
    await waitFor(() => expect(document.activeElement).toBe(claim))
    expect(reads).toEqual([null, cursor, cursor, cursor])
    expect(writes).toEqual([{ action: 'release' }])
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
  })

  it.each(['new-assignment', 'new-session', 'denied'] as const)('не возвращает черновик после %s', async change => {
    let reads = 0
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (!input.endsWith('/admin/support/cases/' + id)) return error(404, 'not_found', 'Не найдено')
      if (++reads === 1 || change === 'new-session') return reply(detail)
      if (change === 'denied') return error(403, 'forbidden', 'Раздел для сотрудников платформы')
      return reply({ ...detail, history: [...detail.history, { ...assignment, id: 'reassigned' }] })
    }))

    openStaffBrowser('/admin/support/' + id)
    const label = 'Ответ пользователю'
    fireEvent.change(await screen.findByLabelText(label), { target: { value: 'Черновик прежнего назначения' } })
    fireEvent.click(screen.getByRole('link', { name: 'Открыть карточку свадьбы' }))
    await screen.findByRole('heading', { name: 'Карточка свадьбы' })
    if (change === 'new-session') act(() => saveTokens(tokens('another')))
    act(() => window.history.back())
    if (change === 'denied') {
      await screen.findByText('Раздел для сотрудников платформы')
      expect(screen.queryByLabelText(label)).toBeNull()
    } else {
      expect((await screen.findByLabelText<HTMLTextAreaElement>(label)).value).toBe('')
    }
    await waitFor(() => expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true))
  })


  it('повторяет тот же ответ с прежним ключом после потери квитанции', async () => {
    const answer = 'Учебный ответ с подтверждённым временем'
    const bodies: unknown[] = [], keys: (string | null)[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      if (!input.endsWith('/admin/support/cases/' + id)) return error(404, 'not_found', 'Не найдено')
      if (init?.method !== 'POST') return reply(keys.length === 0 ? detail : {
        ...detail, status: 'resolved',
        history: [...detail.history, { id: 'answer', kind: 'resolved', message: answer, createdAt }],
      })
      keys.push(new Headers(init.headers).get('Idempotency-Key'))
      bodies.push(JSON.parse(String(init.body)))
      if (keys.length === 1) throw new TypeError('response disconnected after commit')
      if (keys[1] !== keys[0]) return error(409, 'support_case_resolved', 'Обращение уже закрыто')
      return reply({ id })
    }))

    openStaffBrowser('/admin/support/' + id)
    const field = await screen.findByLabelText<HTMLTextAreaElement>('Ответ пользователю')
    fireEvent.change(field, { target: { value: ' ' + answer + ' ' } })
    const send = screen.getByRole('button', { name: 'Закрыть с ответом' })
    fireEvent.click(send)
    await screen.findByRole('alert')
    expect(field.value).toBe(' ' + answer + ' ')
    fireEvent.click(send)
    const saved = await screen.findAllByText(answer, { exact: true })
    expect(saved).toHaveLength(1)
    expect(keys).toEqual([expect.any(String), keys[0]])
    expect(bodies).toEqual([{ action: 'resolve', message: answer }, { action: 'resolve', message: answer }])
    expect(screen.queryByLabelText('Ответ пользователю')).toBeNull()
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
  })

  it('после отзыва сеанса сотрудника убирает историю и переводит фокус на вход', async () => {
    const denied = () => error(401, 'unauthorized', 'Сеанс завершён')
    const fetcher = vi.fn().mockResolvedValueOnce(reply(detail)).mockImplementation(async () => denied())
    vi.stubGlobal('fetch', fetcher)
    render(<MemoryRouter initialEntries={['/admin/support/' + id]}><Routes>
      <Route path="/admin/support/:caseId" element={<StaffSupport />} />
    </Routes></MemoryRouter>)

    const label = 'Ответ пользователю'
    const field = await screen.findByLabelText<HTMLTextAreaElement>(label)
    fireEvent.change(field, { target: { value: 'Черновик сотрудника' } })
    field.focus()
    fireEvent(window, new Event('focus'))

    const signIn = await screen.findByText('Войти', { exact: true })
    expect(document.activeElement).toBe(signIn)
    expect(fetcher.mock.calls[2]?.[0]).toMatch(/\/auth\/refresh$/)
    expect(screen.queryByText(message)).toBeNull()
    expect(screen.queryByLabelText(label)).toBeNull()
  })

  it('удерживает фокус в очереди, когда взять обращение не удалось', async () => {
    const pending = { id, createdAt, assignedToMe: false, status: 'open' }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply({ items: [pending], nextCursor: null }))
      .mockResolvedValueOnce(error(409, 'conflict', 'Обращение уже взято'))
      .mockResolvedValueOnce(reply({ items: [], nextCursor: null }))
    vi.stubGlobal('fetch', fetcher)
    render(<MemoryRouter initialEntries={['/admin/support']}><Routes>
      <Route path="/admin/support" element={<StaffSupport />} />
    </Routes></MemoryRouter>)

    const claim = await screen.findByRole('button', { name: /Взять обращение/ })
    claim.focus()
    fireEvent.click(claim)

    expect(await screen.findByText('В очереди пока нет обращений')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Взять обращение/ })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Очередь поддержки' }))
  })

  it('удерживает фокус в очереди при повторном чтении после ошибки связи', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(error(503, 'unavailable', 'Временный сбой очереди'))
      .mockResolvedValueOnce(reply({ items: [], nextCursor: null }))
    vi.stubGlobal('fetch', fetcher)
    render(<MemoryRouter initialEntries={['/admin/support']}><Routes>
      <Route path="/admin/support" element={<StaffSupport />} />
    </Routes></MemoryRouter>)

    const retry = await screen.findByRole('button', { name: 'Повторить' })
    retry.focus()
    fireEvent.click(retry)

    expect(await screen.findByText('В очереди пока нет обращений')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Очередь поддержки' }))
    expect(fetcher).toHaveBeenCalledTimes(2)
  })


  it('скрывает назначенное обращение перед сохранением истории и ждёт свежую очередь', async () => {
    let finish!: (value: Response) => void
    const stale = { id, createdAt, assignedToMe: true, status: 'in_progress' }
    const refresh = new Promise<Response>(done => { finish = done })
    const fetcher = vi.fn().mockResolvedValueOnce(reply({ items: [stale], nextCursor: null })).mockReturnValueOnce(refresh)
    vi.stubGlobal('fetch', fetcher)
    render(<MemoryRouter initialEntries={['/admin/support']}><Routes>
      <Route path="/admin/support" element={<StaffSupport />} />
    </Routes></MemoryRouter>)
    const linkName = 'Открыть обращение #' + id.slice(-8)
    const link = await screen.findByRole('link', { name: linkName })
    link.focus()
    fireEvent(window, new PageTransitionEvent('pagehide', { persisted: true }))
    expect(screen.queryByRole('link', { name: linkName })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Очередь поддержки' }))

    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }))
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('status').textContent).toBe('Проверяем доступ…')
    await act(async () => { finish(reply({ items: [{ ...stale, assignedToMe: false, status: 'open' }], nextCursor: null })) })
    expect(await screen.findByRole('button', { name: 'Взять обращение #' + id.slice(-8) })).toBeTruthy()
    expect(screen.queryByRole('link', { name: linkName })).toBeNull()
  })

  it('после потери сети показывает черновик сотрудника только после нового разрешения', async () => {
    let finish!: (value: Response) => void
    const refresh = new Promise<Response>(done => { finish = done })
    const fetcher = vi.fn().mockResolvedValueOnce(reply(detail)).mockReturnValueOnce(refresh)
    vi.stubGlobal('fetch', fetcher)
    render(<MemoryRouter initialEntries={['/admin/support/' + id]}><Routes>
      <Route path="/admin/support/:caseId" element={<StaffSupport />} />
    </Routes></MemoryRouter>)
    const label = 'Ответ пользователю'
    const draft = 'Мой ещё не отправленный ответ'
    const input = await screen.findByLabelText<HTMLTextAreaElement>(label)
    fireEvent.change(input, { target: { value: draft } })
    input.focus()
    fireEvent(window, new Event('offline'))
    expect(screen.queryByLabelText(label)).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Обращение в поддержку' }))

    fireEvent(window, new Event('online'))
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('status').textContent).toBe('Проверяем доступ…')
    expect(screen.queryByLabelText(label)).toBeNull()
    await act(async () => { finish(reply(detail)) })
    expect((await screen.findByLabelText<HTMLTextAreaElement>(label)).value).toBe(draft)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('перечитывает доступные свадьбы и требует изменить недоступную привязку, сохраняя черновик', async () => {
    let returnWeddings!: (value: Response) => void
    let reads = 0
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      if (init?.method === 'POST') return reply({ id }, 201)
      if (input.endsWith('/weddings')) {
        if (++reads === 1) return reply([{ id: weddingId, role: 'couple', title: 'Закрытая свадьба' }])
        return new Promise<Response>(done => { returnWeddings = done })
      }
      return reply({ items: [], nextCursor: null })
    })
    vi.stubGlobal('fetch', fetcher)
    render(<MemoryRouter initialEntries={['/support']}><Routes>
      <Route path="/support" element={<SupportCases />} />
      <Route path="/support/cases/:caseId" element={<div>Новое обращение</div>} />
    </Routes></MemoryRouter>)
    const select = await screen.findByLabelText('Свадьба по обращению')
    fireEvent.change(screen.getByLabelText('Тема обращения'), { target: { value: subject } })
    fireEvent.change(screen.getByLabelText('Опишите вопрос'), { target: { value: message } })
    fireEvent.change(select, { target: { value: weddingId } })

    fireEvent(window, new PageTransitionEvent('pagehide', { persisted: true }))
    expect(screen.queryByRole('option', { name: 'Закрытая свадьба' })).toBeNull()
    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }))
    await waitFor(() => expect(reads).toBe(2))
    expect(screen.queryByRole('option', { name: 'Закрытая свадьба' })).toBeNull()
    await act(async () => { returnWeddings(reply([])) })
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Отправить обращение' })
    expect(submit.disabled).toBe(true)
    expect((screen.getByLabelText('Тема обращения') as HTMLInputElement).value).toBe(subject)
    expect((screen.getByLabelText('Опишите вопрос') as HTMLTextAreaElement).value).toBe(message)
    const unavailableWedding = screen.getByLabelText('Свадьба по обращению')
    unavailableWedding.focus()
    fireEvent.change(unavailableWedding, { target: { value: '' } })
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Мои обращения' }))
    fireEvent.click(submit)
    expect(await screen.findByText('Новое обращение')).toBeTruthy()
    const writes = fetcher.mock.calls.filter(([, args]) => args?.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]?.[1]?.body))).toEqual({ subject, message })
  })


  it('повторяет только чтение свадеб после отдельной ошибки и возвращает прежнюю привязку', async () => {
    let readWeddings = 0
    const wedding = { id: weddingId, role: 'couple', title: 'Активная свадьба' }
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      if (init?.method === 'POST') return reply({ id }, 201)
      if (!input.endsWith('/weddings')) return reply({ items: [], nextCursor: null })
      if (++readWeddings === 2) return error(503, 'unavailable', 'Временный сбой списка свадеб')
      return reply([wedding])
    })
    vi.stubGlobal('fetch', fetcher)
    render(<MemoryRouter initialEntries={['/support']}><Routes>
      <Route path="/support" element={<SupportCases />} />
      <Route path="/support/cases/:caseId" element={<div>Обращение отправлено</div>} />
    </Routes></MemoryRouter>)
    const select = await screen.findByLabelText<HTMLSelectElement>('Свадьба по обращению')
    fireEvent.change(screen.getByLabelText('Тема обращения'), { target: { value: subject } })
    fireEvent.change(screen.getByLabelText('Опишите вопрос'), { target: { value: message } })
    fireEvent.change(select, { target: { value: weddingId } })
    fireEvent(window, new Event('focus'))

    const retry = await screen.findByRole('button', { name: 'Повторить' })
    expect(retry.closest('form')).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Отправить обращение' }).disabled).toBe(true)
    const readsBeforeRetry = fetcher.mock.calls.filter(([path, args]) => path.endsWith('/support/cases') && args?.method !== 'POST')
    retry.focus()
    fireEvent.click(retry)
    expect(await screen.findByRole('option', { name: wedding.title })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Мои обращения' }))
    expect(screen.getByLabelText<HTMLSelectElement>('Свадьба по обращению').value).toBe(weddingId)
    expect(readWeddings).toBe(3)
    expect(fetcher.mock.calls.filter(([path, args]) => path.endsWith('/support/cases') && args?.method !== 'POST')).toHaveLength(readsBeforeRetry.length)
    fireEvent.click(screen.getByRole('button', { name: 'Отправить обращение' }))
    expect(await screen.findByText('Обращение отправлено')).toBeTruthy()
    const writes = fetcher.mock.calls.filter(([, args]) => args?.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]?.[1]?.body))).toEqual({ subject, message, weddingId })
  })
})
