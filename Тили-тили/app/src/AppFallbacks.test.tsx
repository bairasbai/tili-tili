import { useEffect, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate, useNavigationType } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { setI18nLang } from '@/lib/i18n'

const { profile, renderFailure, compare, notes } = vi.hoisted(() => {
  const hold = () => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    return { pending, finish }
  }
  return {
    profile: { onboarded: false, lang: 'ru', theme: 'light', sessionRevision: 1 },
    renderFailure: vi.fn(), compare: hold(), notes: hold(),
  }
})
vi.mock('@/lib/store', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/store')>(),
  StoreProvider: ({ children }: { children: ReactNode }) => children,
  useStore: () => profile,
}))
vi.mock('@/pages/Home', () => ({ default: () => <h1>Главная тестовой свадьбы</h1> }))
vi.mock('@/pages/Onboarding', () => ({ default: () => <h1>Знакомство с приложением</h1> }))
vi.mock('@/pages/Smart', async () => {
  await compare.pending
  return { Compare: () => <h1>Первый тестовый раздел</h1> }
})
vi.mock('@/pages/Extras', async () => {
  await notes.pending
  return { Notes: () => <h1>Второй тестовый раздел</h1> }
})

function CaptureNavigation({ onNavigation }: { onNavigation: (entry: string, method: string) => void }) {
  const { pathname, search, hash } = useLocation()
  const action = useNavigationType()
  useEffect(() => { onNavigation(pathname + search + hash, action) }, [action, hash, onNavigation, pathname, search])
  return null
}

function BrokenScreen(): never {
  renderFailure()
  throw new Error('Техническая деталь из теста')
}

function OpenNotes() {
  const navigate = useNavigate()
  return <button type="button" onClick={() => void navigate('/notes')}>Открыть второй раздел</button>
}

beforeEach(() => {
  setI18nLang('ru')
  localStorage.clear()
  sessionStorage.clear()
  profile.onboarded = false
  renderFailure.mockClear()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it.each([
  [false, '/', 'Знакомство с приложением'],
  [true, '/home', 'Главная тестовой свадьбы'],
] as const)('explains a replaced unknown address on the safe destination (onboarded: %s)', async (onboarded, destination, heading) => {
  profile.onboarded = onboarded
  const capture = vi.fn()
  const { container } = render(<MemoryRouter basename="/preview" initialEntries={['/preview/unknown-fixture?token=fake-query#fake-fragment']}>
    <App /><CaptureNavigation onNavigation={capture} />
  </MemoryRouter>)
  expect(await screen.findByRole('heading', { name: heading })).toBeTruthy()
  expect(capture).toHaveBeenLastCalledWith(destination, 'REPLACE')
  expect(screen.getByText('Такой страницы больше нет').getAttribute('role')).toBe('status')
  expect(container.textContent).not.toMatch(/unknown-fixture|fake-query|fake-fragment/)
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
  expect(screen.queryByText('Такой страницы больше нет')).toBeNull()
  expect(screen.getByRole('heading', { name: heading })).toBeTruthy()
})

it('starts a fresh neutral wait when navigating away from a pending route', async () => {
  render(<MemoryRouter initialEntries={['/compare']}><OpenNotes /><App /></MemoryRouter>)
  await waitFor(() => expect(screen.getByTestId('route-loading').textContent).toBe('Загружаем…'))
  fireEvent.click(screen.getByRole('button', { name: 'Открыть второй раздел' }))
  expect(screen.getByTestId('route-loading').textContent).toBe('')
  await act(async () => { notes.finish() })
  expect(await screen.findByRole('heading', { name: 'Второй тестовый раздел' })).toBeTruthy()
  await act(async () => { compare.finish() })
  expect(screen.queryByRole('heading', { name: 'Первый тестовый раздел' })).toBeNull()
  expect(screen.queryByTestId('route-loading')).toBeNull()
  expect(screen.getByRole('heading', { name: 'Второй тестовый раздел' })).toBeTruthy()
})

it('keeps a known expired guest invitation on its own error screen', async () => {
  const fetch = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ error: { code: 'gone', message: 'Ссылка истекла' } }), {
    status: 410, headers: { 'content-type': 'application/json' },
  })))
  vi.stubGlobal('fetch', fetch)
  const capture = vi.fn()
  render(<MemoryRouter initialEntries={['/i/TEST-ABCD']}><App /><CaptureNavigation onNavigation={capture} /></MemoryRouter>)
  expect(await screen.findByText('Ссылка больше не действует')).toBeTruthy()
  expect(capture).toHaveBeenLastCalledWith('/i/TEST-ABCD', 'POP')
  expect(screen.queryByText('Такой страницы больше нет')).toBeNull()
})

it('keeps the broken screen retired when leaving and clears a pending bootstrap redirect', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  sessionStorage.setItem('tt_redirect', '/wedding/fixture')
  render(<ErrorBoundary><BrokenScreen /></ErrorBoundary>)
  const heading = screen.getByRole('heading', { name: 'Не удалось открыть страницу' })
  expect(document.activeElement).toBe(heading)
  expect(screen.queryByText('Техническая деталь из теста')).toBeNull()
  const mounted = renderFailure.mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: 'Открыть приложение' }))
  await waitFor(() => expect(sessionStorage.getItem('tt_redirect')).toBeNull())
  expect(renderFailure).toHaveBeenCalledTimes(mounted)
})
