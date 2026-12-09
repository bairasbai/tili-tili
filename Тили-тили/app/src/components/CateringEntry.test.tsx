// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { lazy, Suspense } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { saveTokens } from '@/lib/api/client'
import Catering from '@/pages/Catering'
import { CateringEntry } from './CateringEntry'

vi.mock('@/lib/store', () => ({ useStore: () => ({ weddingId: 'other-wedding' }) }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it.each([true, false])('проверяет новый аккаунт при загрузке меню из уведомления (событие хранилища: %s)', async notifyTab => {
  const wedding = '019b0000-0000-7000-8000-000000000001'
  const sessionTokens = (id: string) => ({
    accessToken: `header.${btoa(JSON.stringify({ sub: id, sid: id, exp: 2100000000 }))}.signature`,
    refreshToken: id,
  })
  const couple = sessionTokens('couple')
  const helper = sessionTokens('helper')
  saveTokens(couple)
  const scopes: string[] = []
  const menuReads: string[] = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    const bearer = new Headers(init?.headers).get('Authorization')
    const role = bearer === `Bearer ${couple.accessToken}` ? 'couple' : 'helper'
    if (path.endsWith('/weddings')) {
      scopes.push(role)
      return Promise.resolve(Response.json([{ id: wedding, role }]))
    }
    menuReads.push(role)
    return Promise.resolve(Response.json({ error: { code: 'unexpected', message: 'Меню ещё недоступно' } }, { status: 403 }))
  }))
  let releaseMenu!: (module: { default: typeof Catering }) => void
  const module = new Promise<{ default: typeof Catering }>(resolve => { releaseMenu = resolve })
  const requestedMenu = vi.fn(() => module)
  const LazyMenu = lazy(requestedMenu)
  const route = () => <MemoryRouter initialEntries={[`/wedding/catering?wedding=${wedding}`]}>
    <Suspense fallback={<p>Загрузка страницы</p>}>
      <CateringEntry renderMenu={(weddingId, verifiedSession) => <LazyMenu targetWeddingId={weddingId} verifiedSession={verifiedSession} />} />
    </Suspense>
  </MemoryRouter>

  render(route())
  await waitFor(() => expect(requestedMenu).toHaveBeenCalledOnce())
  const oldValue = localStorage.getItem('tt_auth')
  const newValue = JSON.stringify(helper)
  localStorage.setItem('tt_auth', newValue)
  if (notifyTab) {
    const storageChanged = new StorageEvent('storage', { key: 'tt_auth', oldValue, newValue })
    Object.defineProperty(storageChanged, 'storageArea', { value: localStorage })
    fireEvent(window, storageChanged)
  }
  await act(async () => releaseMenu({ default: Catering }))

  expect(menuReads).toEqual([])
  expect(await screen.findByText('Свадьба не найдена')).toBeTruthy()
  expect(scopes).toEqual(['couple', 'helper'])
})
