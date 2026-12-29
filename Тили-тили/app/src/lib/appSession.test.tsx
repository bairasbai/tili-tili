import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from '@/App'
import { saveTokens } from './api/client'
import { EMPTY_QUIZ_DRAFT, writeQuizDraft } from './quizDraftStorage'

const makeSession = (userId: string, sessionId: string, refreshToken: string) => ({
  accessToken: `header.${btoa(JSON.stringify({ sub: userId, sid: sessionId }))}.${refreshToken}`,
  refreshToken,
})
const accountA = makeSession('account-a', 'session-a', 'initial-a')
const accountB = makeSession('account-b', 'session-b', 'initial-b')
const accountANewSession = makeSession('account-a', 'session-new-a', 'new-a')

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
})
const conciergePage = (label: string, nextCursor?: string) => ({
  items: [{ id: label, categoryName: label, phone: '+70000000000' }], nextCursor,
})

function pendingResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>(finish => { resolve = finish })
  return { promise, resolve }
}

function mount(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>)
}

function changeSessionInOtherTab(tokens: ReturnType<typeof makeSession>) {
  const oldValue = localStorage.getItem('tt_auth')
  const newValue = JSON.stringify(tokens)
  localStorage.setItem('tt_auth', newValue)
  const event = new Event('storage')
  Object.assign(event, { key: 'tt_auth', storageArea: localStorage, oldValue, newValue })
  window.dispatchEvent(event)
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
})

it('clears every loaded concierge page on a cross-tab account switch and ignores the previous account’s pending page', async () => {
  const lateA = pendingResponse()
  const firstB = pendingResponse()
  const queueReads = vi.fn((token: string | null, cursor: string | null) => {
    if (token === `Bearer ${accountB.accessToken}`) return firstB.promise
    if (cursor === 'pending-a') return lateA.promise
    if (cursor === 'second-a') return Promise.resolve(json(conciergePage('Вторая страница А', 'pending-a')))
    return Promise.resolve(json(conciergePage('Первая страница А', 'second-a')))
  })
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname.endsWith('/admin/concierge')) {
      return queueReads(new Headers(init?.headers).get('Authorization'), url.searchParams.get('cursor'))
    }
    return json([])
  })
  saveTokens(accountA)
  mount('/ADMIN/CONCIERGE/')

  expect(await screen.findByText('Первая страница А', {}, { timeout: 4000 })).toBeDefined()
  act(() => saveTokens(makeSession('account-a', 'session-a', 'renewed-a')))
  expect(screen.getByText('Первая страница А')).toBeDefined()
  expect(queueReads).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }))
  expect(await screen.findByText('Вторая страница А')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }))
  expect(queueReads).toHaveBeenLastCalledWith(expect.any(String), 'pending-a')

  try {
    act(() => changeSessionInOtherTab(accountB))
    expect(screen.queryByText('Первая страница А')).toBeNull()
    expect(screen.queryByText('Вторая страница А')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull()
    expect(queueReads).toHaveBeenLastCalledWith(`Bearer ${accountB.accessToken}`, null)

    await act(async () => lateA.resolve(json(conciergePage('Запоздавшая страница А'))))
    expect(screen.queryByText('Запоздавшая страница А')).toBeNull()
    await act(async () => firstB.resolve(json(conciergePage('Первая страница Б'))))
    expect(screen.getByText('Первая страница Б')).toBeDefined()
    expect(screen.queryByText('Вторая страница А')).toBeNull()
  } finally {
    lateA.resolve(json({ items: [] }))
    firstB.resolve(json({ items: [] }))
  }
})

it('reloads an open private route after logout and after a new sign-in to the same account', async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes('/admin/concierge')) return json([])
    const token = new Headers(init?.headers).get('Authorization')
    if (!token) return json({ error: { code: 'unauthorized', message: 'Войдите снова' } }, 401)
    return json(conciergePage(token === `Bearer ${accountANewSession.accessToken}` ? 'Новая сессия А' : 'Первая сессия А'))
  })
  saveTokens(accountA)
  mount('/admin/concierge')

  expect(await screen.findByText('Первая сессия А', {}, { timeout: 4000 })).toBeDefined()
  act(() => saveTokens(null))
  expect(screen.queryByText('Первая сессия А')).toBeNull()
  act(() => saveTokens(accountANewSession))
  expect(await screen.findByText('Новая сессия А')).toBeDefined()
})

it('keeps the stored quiz draft when initial membership data arrives', async () => {
  const membership = pendingResponse()
  const requests = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://localhost').pathname
    if (path.endsWith('/weddings')) return membership.promise
    if (path.endsWith('/users/me')) return json({ name: 'Имя из профиля' })
    return json([])
  })
  vi.stubGlobal('fetch', requests)
  saveTokens(accountA)
  writeQuizDraft({ userId: 'account-a', sessionId: 'session-a' }, {
    ...EMPTY_QUIZ_DRAFT, step: 8, ownEdit: 'Имя из черновика', partner: 'Партнёр из черновика',
  })
  mount('/quiz')

  const name = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Ваше имя' })
  expect(name.value).toBe('Имя из черновика')
  await waitFor(() => expect(requests).toHaveBeenCalledWith(expect.stringMatching(/\/weddings$/), expect.anything()))
  await act(async () => membership.resolve(json([])))

  expect(screen.getByRole('textbox', { name: 'Ваше имя' })).toBe(name)
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Имя партнёра' }).value).toBe('Партнёр из черновика')
})
