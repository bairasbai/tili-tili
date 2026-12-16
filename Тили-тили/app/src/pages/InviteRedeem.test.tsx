// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { StrictMode, Suspense } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, Link, MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import InviteRedeem from './InviteRedeem'

const key = 'tt_guest_token'
const previous = 'saved-invite'
const fresh = 'new-invite'
const exchange = '/api/invite/FIRST'

function openInvite(code = 'FIRST') {
  render(
    <StrictMode>
      <MemoryRouter initialEntries={[`/i/${code}`]}>
        <Link to="/i/SECOND">Вторая ссылка</Link>
        <Link to={`/i/${code}?again=1#latest`}>Та же ссылка с новым адресом</Link>
        <Link to="/elsewhere">Уйти со страницы</Link>
        <Routes>
          <Route path="/i/:code" element={<InviteRedeem />} />
          <Route path="/invite" element={<h1>Гостевое приглашение</h1>} />
          <Route path="/elsewhere" element={<h1>Другая страница</h1>} />
        </Routes>
      </MemoryRouter>
    </StrictMode>,
  )
}

function holdResponse() {
  let release!: (response: Response) => void
  const promise = new Promise<Response>(resolve => { release = resolve })
  return { promise, release }
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  localStorage.clear()
  localStorage.setItem(key, previous)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  window.history.replaceState(null, '', '/')
})

it.each([
  ['отсутствует', undefined],
  ['пустой', ''],
  ['состоит из пробелов', '  '],
  ['число', 42],
])('остаётся на гостевой ссылке и повторяет её, если токен %s', async (_description, invalid) => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ guestToken: invalid }))
    .mockResolvedValueOnce(Response.json({ guestToken: fresh }))
  vi.stubGlobal('fetch', fetcher)
  openInvite()

  expect((await screen.findByRole('alert')).textContent).toContain('Сервер недоступен')
  expect(localStorage.getItem(key)).toBe(previous)
  expect(screen.queryByRole('heading', { name: 'Гостевое приглашение' })).toBeNull()
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([exchange])

  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  expect(await screen.findByRole('heading', { name: 'Гостевое приглашение' })).toBeTruthy()
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([exchange, exchange])
  expect(localStorage.getItem(key)).toBe(fresh)
})

it('открывает вторую ссылку, даже если обмен первой ещё ждёт ответа', async () => {
  const first = holdResponse()
  const fetcher = vi.fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(Response.json({ guestToken: fresh }))
  vi.stubGlobal('fetch', fetcher)
  openInvite()
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce())

  fireEvent.click(screen.getByRole('link', { name: 'Вторая ссылка' }))
  expect(await screen.findByRole('heading', { name: 'Гостевое приглашение' })).toBeTruthy()
  await act(async () => { first.release(Response.json({ guestToken: 'late-first-invite' })) })

  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([exchange, '/api/invite/SECOND'])
  expect(localStorage.getItem(key)).toBe(fresh)
})

it('поздний результат после ухода с гостевой ссылки не сохраняется', async () => {
  const first = holdResponse()
  const fetcher = vi.fn().mockReturnValueOnce(first.promise)
  vi.stubGlobal('fetch', fetcher)
  openInvite()
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce())

  fireEvent.click(screen.getByRole('link', { name: 'Уйти со страницы' }))
  expect(await screen.findByRole('heading', { name: 'Другая страница' })).toBeTruthy()
  await act(async () => { first.release(Response.json({ guestToken: fresh })) })

  expect(screen.getByRole('heading', { name: 'Другая страница' })).toBeTruthy()
  expect(localStorage.getItem(key)).toBe(previous)
})

it.each([
  { scenario: 'загрузка предыдущего экрана', forward: false },
  { scenario: 'возврат по кнопке «Вперёд»', forward: true },
])('после «Назад» поздний ответ не заменяет маршрут: $scenario', async ({ forward }) => {
  const first = holdResponse()
  const slow = holdResponse()
  let finished = false
  const fetcher = vi.fn().mockReturnValueOnce(first.promise)
  vi.stubGlobal('fetch', fetcher)
  window.history.replaceState({ idx: 0 }, '', '/preview/elsewhere')
  window.history.pushState({ idx: 1, key: 'invite' }, '', '/preview/i/FIRST')

  function SlowPage() {
    if (!finished) throw slow.promise
    return <h1>Другая страница</h1>
  }

  render(
    <BrowserRouter basename="/preview">
      <Suspense fallback={<p>Загрузка страницы</p>}>
        <Routes>
          <Route path="/i/:code" element={<InviteRedeem />} />
          <Route path="/invite" element={<h1>Гостевое приглашение</h1>} />
          <Route path="/elsewhere" element={<SlowPage />} />
        </Routes>
      </Suspense>
    </BrowserRouter>,
  )
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce())

  window.history.back()
  await waitFor(() => expect(window.location.pathname).toBe('/preview/elsewhere'))
  expect(screen.getByRole('status').textContent).toContain('Открываем приглашение')
  await act(async () => { first.release(Response.json({ guestToken: fresh })) })

  expect(localStorage.getItem(key)).toBe(previous)
  expect(window.location.pathname).toBe('/preview/elsewhere')
  if (forward) {
    window.history.forward()
    expect(await screen.findByRole('heading', { name: 'Гостевое приглашение' })).toBeTruthy()
    expect(localStorage.getItem(key)).toBe(fresh)
    expect(fetcher).toHaveBeenCalledOnce()
    return
  }

  finished = true
  await act(async () => { slow.release(Response.json(null)) })
  expect(await screen.findByRole('heading', { name: 'Другая страница' })).toBeTruthy()
})

it('обменивает ссылку в подпапке с завершающими слешами', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ guestToken: fresh }))
  vi.stubGlobal('fetch', fetcher)
  window.history.replaceState(null, '', '/PREVIEW/i/FIRST//?from=link#start')

  render(
    <BrowserRouter basename="/preview">
      <Routes>
        <Route path="/i/:code" element={<InviteRedeem />} />
        <Route path="/invite" element={<h1>Гостевое приглашение</h1>} />
      </Routes>
    </BrowserRouter>,
  )

  expect(await screen.findByRole('heading', { name: 'Гостевое приглашение' })).toBeTruthy()
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([exchange])
  expect(localStorage.getItem(key)).toBe(fresh)
})

it('оставляет повтор доступным, если браузер не сохранил новый токен', async () => {
  const fetcher = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ guestToken: fresh })))
  vi.stubGlobal('fetch', fetcher)
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage blocked') })
  openInvite()

  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(localStorage.getItem(key)).toBe(previous)
  expect(screen.queryByRole('heading', { name: 'Гостевое приглашение' })).toBeNull()
  storage.mockRestore()
  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  expect(await screen.findByRole('heading', { name: 'Гостевое приглашение' })).toBeTruthy()
  expect(localStorage.getItem(key)).toBe(fresh)
})

const A = 'AAAA-1234'
const B = 'BBBB-2345'
const permitA = 'permit-for-wedding-a'
const permitB = 'permit-for-wedding-b'
const restorePath = '/api/invite/restore'
const saved = () => screen.findByRole('button', { name: 'Открыть сохранённое приглашение' })
const gone = () => Response.json({ error: { code: 'gone', message: 'Ссылка больше не действует' } }, { status: 410 })
const restored = () => new Response(null, { status: 204 })

async function openBoth() {
  const fetcher = vi.fn<(path: string, options?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({ guestToken: permitA, guestName: 'PRIVATE-GUEST-A', wedding: { title: 'PRIVATE-WEDDING-A' } }))
    .mockResolvedValueOnce(Response.json({ guestToken: permitB }))
  vi.stubGlobal('fetch', fetcher)
  for (const [code, token] of [[A, permitA], [B, permitB]]) {
    openInvite(code)
    await screen.findByRole('heading', { name: 'Гостевое приглашение' })
    expect(localStorage.getItem(key)).toBe(token)
    cleanup()
  }
  return fetcher
}

it('старый допуск связывает с этой ссылкой после 410 и открывает только после отдельной проверки по кнопке', async () => {
  const fetcher = vi.fn<(path: string, options?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(gone()).mockResolvedValueOnce(restored()).mockResolvedValueOnce(restored())
  vi.stubGlobal('fetch', fetcher)
  openInvite(A)
  await saved()
  expect(screen.queryByRole('heading', { name: 'Гостевое приглашение' })).toBeNull()
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual([`/api/invite/${A}`, restorePath])
  expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({ shareCode: A, guestToken: previous })
  expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).has('authorization')).toBe(false)
  expect(localStorage.getItem(key)).toBe(previous)
  expect(JSON.stringify(Object.entries(localStorage))).not.toContain(A)

  cleanup()
  openInvite(A)
  const open = await saved()
  expect(fetcher).toHaveBeenCalledTimes(2)
  fireEvent.click(open)
  await screen.findByRole('heading', { name: 'Гостевое приглашение' })
  expect(fetcher.mock.calls[2]?.[0]).toBe(restorePath)
  expect(fetcher.mock.calls[2]?.[1]?.body).toBe(fetcher.mock.calls[1]?.[1]?.body)
  expect(localStorage.getItem(key)).toBe(previous)
})

it('несовпавший старый допуск не связывает с новой ссылкой и оставляет активный токен', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(gone()).mockResolvedValueOnce(gone())
  vi.stubGlobal('fetch', fetcher)
  openInvite(B)
  expect((await screen.findByRole('alert')).textContent).toBe('Ссылка больше не действует')
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual([`/api/invite/${B}`, restorePath])
  expect(screen.queryByRole('button', { name: 'Открыть сохранённое приглашение' })).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Гостевое приглашение' })).toBeNull()
  expect(localStorage.getItem(key)).toBe(previous)
  expect(Object.keys(localStorage).filter(name => name.startsWith('tt_guest_invite_grant:'))).toEqual([])
})

it('активный допуск с известной ссылкой B не отправляет для незнакомой просроченной ссылки', async () => {
  const fetcher = await openBoth()
  fetcher.mockResolvedValueOnce(gone())
  openInvite('CCCC-3456')
  expect((await screen.findByRole('alert')).textContent).toBe('Ссылка больше не действует')
  expect(fetcher.mock.calls.slice(2).map(([path]) => path)).toEqual(['/api/invite/CCCC-3456'])
  expect(localStorage.getItem(key)).toBe(permitB)
})

it('без Web Crypto сохраняет обычный прямой обмен без сопоставления', async () => {
  vi.stubGlobal('crypto', undefined)
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ guestToken: permitA }))
  vi.stubGlobal('fetch', fetcher)
  openInvite(A)
  await screen.findByRole('heading', { name: 'Гостевое приглашение' })
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual([`/api/invite/${A}`])
  expect(localStorage.getItem(key)).toBe(permitA)
  expect(Object.keys(localStorage).filter(name => name.startsWith('tt_guest_invite_grant:'))).toEqual([])
})

it('сохраняет четыре последних допуска и не трогает другие данные устройства', async () => {
  const codes = [A, B, 'CCCC-3456', 'DDDD-4567', 'EEEE-5678']
  const fetcher = vi.fn().mockImplementation(async (path: string) => Response.json({ guestToken: `token-${codes.indexOf(path.slice('/api/invite/'.length))}` }))
  vi.stubGlobal('fetch', fetcher)
  localStorage.setItem('tt_lang', 'ru')
  const baseTime = Date.now()
  const clock = vi.spyOn(Date, 'now')
  for (const [index, code] of codes.entries()) {
    clock.mockReturnValue(baseTime + index)
    openInvite(code)
    await screen.findByRole('heading', { name: 'Гостевое приглашение' })
    cleanup()
  }
  expect(Object.keys(localStorage).filter(name => name.startsWith('tt_guest_invite_grant:'))).toHaveLength(4)
  expect(localStorage.getItem('tt_lang')).toBe('ru')
  fetcher.mockResolvedValueOnce(gone())
  openInvite(A)
  await screen.findByRole('alert')
  expect(fetcher.mock.calls[5]?.[0]).toBe(`/api/invite/${A}`)
  expect(screen.queryByRole('button', { name: 'Открыть сохранённое приглашение' })).toBeNull()
  expect(localStorage.getItem(key)).toBe('token-4')
})

it.each([0, 11 * 60_000])('после A → B возвращает A только после проверки его допуска через %i мс', async elapsed => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const fetcher = await openBoth()
  clock.mockReturnValue(now + elapsed)
  fetcher.mockResolvedValueOnce(restored())
  const stored = JSON.stringify(Object.entries(localStorage))
  expect(stored).not.toContain(A)
  expect(stored).not.toContain(B)
  expect(stored).not.toContain('PRIVATE-GUEST-A')
  expect(stored).not.toContain('PRIVATE-WEDDING-A')
  openInvite(A.toLowerCase())
  const open = await saved()
  expect(localStorage.getItem(key)).toBe(permitB)
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual([`/api/invite/${A}`, `/api/invite/${B}`])
  fireEvent.click(open)
  await screen.findByRole('heading', { name: 'Гостевое приглашение' })
  expect(localStorage.getItem(key)).toBe(permitA)
  expect(fetcher.mock.calls[2]?.[0]).toBe(restorePath)
  const options = fetcher.mock.calls[2]?.[1]
  expect(options?.method).toBe('POST')
  expect(JSON.parse(String(options?.body))).toEqual({ shareCode: A, guestToken: permitA })
  expect(new Headers(options?.headers).has('authorization')).toBe(false)
})

it('ожидает сети и сохраняет допуск после 503 до явного повтора', async () => {
  const fetcher = await openBoth()
  fetcher.mockResolvedValueOnce(Response.json({ error: { code: 'unavailable', message: 'Временный сбой' } }, { status: 503 }))
    .mockResolvedValueOnce(restored())
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  openInvite(A)
  const open = await saved() as HTMLButtonElement
  expect(open.disabled).toBe(true)
  expect(screen.getByText('Нет связи с сервером')).toBeTruthy()
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(localStorage.getItem(key)).toBe(permitB)
  online.mockReturnValue(true)
  fireEvent(window, new Event('online'))
  await waitFor(() => expect(open.disabled).toBe(false))
  fireEvent.click(open)
  await screen.findByRole('alert')
  expect(localStorage.getItem(key)).toBe(permitB)
  fireEvent.click(await saved())
  await screen.findByRole('heading', { name: 'Гостевое приглашение' })
  expect(localStorage.getItem(key)).toBe(permitA)
  expect(fetcher.mock.calls.slice(2).map(([path]) => path)).toEqual([restorePath, restorePath])
})

it('отзыв A удаляет его допуск и оставляет действующее B', async () => {
  const fetcher = await openBoth()
  fetcher.mockResolvedValueOnce(gone()).mockResolvedValueOnce(gone())
  openInvite(A)
  fireEvent.click(await saved())
  await screen.findByRole('alert')
  expect(screen.queryByRole('button', { name: 'Открыть сохранённое приглашение' })).toBeNull()
  expect(localStorage.getItem(key)).toBe(permitB)
  cleanup()
  openInvite(A)
  await screen.findByRole('alert')
  expect(screen.queryByRole('button', { name: 'Открыть сохранённое приглашение' })).toBeNull()
  expect(fetcher.mock.calls.slice(2).map(([path]) => path)).toEqual([restorePath, `/api/invite/${A}`])
  cleanup()
  openInvite(B)
  expect(await saved()).toBeTruthy()
})

it('«Забыть» во время проверки A не даёт позднему ответу активировать A или удалить B', async () => {
  const fetcher = await openBoth()
  const held = holdResponse()
  fetcher.mockReturnValueOnce(held.promise).mockResolvedValueOnce(gone())
  openInvite(A)
  fireEvent.click(await saved())
  await waitFor(() => expect(fetcher.mock.calls[2]?.[0]).toBe(restorePath))
  fireEvent.click(screen.getByRole('button', { name: 'Забыть' }))
  await screen.findByText('Приглашение забыто')
  await act(async () => { held.release(restored()) })
  expect(localStorage.getItem(key)).toBe(permitB)
  expect(screen.queryByRole('heading', { name: 'Гостевое приглашение' })).toBeNull()
  cleanup()
  openInvite(A)
  await screen.findByRole('alert')
  expect(fetcher.mock.calls[3]?.[0]).toBe(`/api/invite/${A}`)
  cleanup()
  openInvite(B)
  expect(await saved()).toBeTruthy()
})

it('смена адреса той же ссылки отменяет прежнюю проверку и разрешает новую', async () => {
  const fetcher = await openBoth()
  const first = holdResponse()
  const next = holdResponse()
  fetcher.mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise)
  openInvite(A)
  fireEvent.click(await saved())
  await waitFor(() => expect(fetcher.mock.calls[2]?.[0]).toBe(restorePath))
  const firstSignal = fetcher.mock.calls[2]?.[1]?.signal
  expect(firstSignal?.aborted).toBe(false)

  fireEvent.click(screen.getByRole('link', { name: 'Та же ссылка с новым адресом' }))
  await waitFor(() => expect(firstSignal?.aborted).toBe(true))
  const open = await saved() as HTMLButtonElement
  await waitFor(() => expect(open.disabled).toBe(false))
  fireEvent.click(open)
  await waitFor(() => expect(fetcher.mock.calls[3]?.[0]).toBe(restorePath))
  await act(async () => { first.release(restored()) })
  expect(open.disabled).toBe(true)
  expect(localStorage.getItem(key)).toBe(permitB)
  await act(async () => { next.release(restored()) })
  await screen.findByRole('heading', { name: 'Гостевое приглашение' })
  expect(localStorage.getItem(key)).toBe(permitA)
})

it('«Забыть» деактивирует именно текущее A', async () => {
  const fetcher = await openBoth()
  fetcher.mockResolvedValueOnce(restored())
  openInvite(A)
  fireEvent.click(await saved())
  await screen.findByRole('heading', { name: 'Гостевое приглашение' })
  expect(localStorage.getItem(key)).toBe(permitA)
  cleanup()
  openInvite(A)
  await saved()
  fireEvent.click(screen.getByRole('button', { name: 'Забыть' }))
  await screen.findByText('Приглашение забыто')
  expect(localStorage.getItem(key) || null).toBeNull()
  cleanup()
  openInvite(B)
  expect(await saved()).toBeTruthy()
})
