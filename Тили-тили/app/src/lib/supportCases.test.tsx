import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StaffSupport, SupportCases, SupportCaseScreen } from '@/pages/SupportCases'
import { saveTokens } from '@/lib/api/client'

const id = 'b4ca72e0-1708-4f7a-ab10-fcf3299e1558'
const weddingId = '38fe8bd1-1708-4f7a-ab10-fcf3299e1558'
const subject = 'Личная тема', message = 'Личный текст автора'
const createdAt = '2026-11-10T10:30:00Z'
const detail = { id, subject, createdAt, assigned: true, status: 'in_progress', weddingId,
  history: [{ id, kind: 'opened', message, createdAt }] }

const tokens = (sub: string) => ({ accessToken: `e30.${btoa(JSON.stringify({ sub, sid: sub + '-session' }))}.test`, refreshToken: 'local-test' })
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
const error = (status: number, code: string, message: string) => reply({ error: { code, message } }, status)

describe('интерфейс поддержки', () => {
  beforeEach(() => { localStorage.clear(); saveTokens(tokens('owner')) })
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); saveTokens(null); localStorage.clear() })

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
