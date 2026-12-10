// @vitest-environment jsdom
import { StrictMode, Suspense } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, Link, MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import InviteRedeem from './InviteRedeem'

const key = 'tt_guest_token'
const previous = 'saved-invite'
const fresh = 'new-invite'
const exchange = '/api/invite/FIRST'

function openInvite() {
  render(
    <StrictMode>
      <MemoryRouter initialEntries={['/i/FIRST']}>
        <Link to="/i/SECOND">Вторая ссылка</Link>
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
