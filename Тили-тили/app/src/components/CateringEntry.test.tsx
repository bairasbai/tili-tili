// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { lazy, Suspense } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { saveTokens } from '@/lib/api/client'
import { CateringEntry } from './CateringEntry'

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
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).endsWith('/weddings')) throw Error(`Unexpected test route ${String(input)}`)
    const bearer = new Headers(init?.headers).get('Authorization')
    const role = bearer === `Bearer ${couple.accessToken}` ? 'couple' : 'helper'
    scopes.push(role)
    return Promise.resolve(Response.json([{ id: wedding, role }]))
  }))
  const ApprovedMenu = vi.fn(() => <p>Меню из уведомления</p>)
  let releaseMenu!: (module: { default: typeof ApprovedMenu }) => void
  const module = new Promise<{ default: typeof ApprovedMenu }>(resolve => { releaseMenu = resolve })
  const requestedMenu = vi.fn(() => module)
  const LazyMenu = lazy(requestedMenu)
  const route = () => <MemoryRouter initialEntries={[`/wedding/catering?wedding=${wedding}`]}>
    <Suspense fallback={<p>Загрузка страницы</p>}>
      <CateringEntry renderMenu={() => <LazyMenu />} />
    </Suspense>
  </MemoryRouter>

  const rendered = render(route())
  await waitFor(() => expect(requestedMenu).toHaveBeenCalledOnce())
  const oldValue = localStorage.getItem('tt_auth')
  const newValue = JSON.stringify(helper)
  localStorage.setItem('tt_auth', newValue)
  if (notifyTab) {
    const storageChanged = new StorageEvent('storage', { key: 'tt_auth', oldValue, newValue })
    Object.defineProperty(storageChanged, 'storageArea', { value: localStorage })
    fireEvent(window, storageChanged)
  }
  rendered.rerender(route())
  await act(async () => releaseMenu({ default: ApprovedMenu }))

  expect(ApprovedMenu).not.toHaveBeenCalled()
  expect(await screen.findByText('Свадьба не найдена')).toBeTruthy()
  expect(scopes).toEqual(['couple', 'helper'])
})
