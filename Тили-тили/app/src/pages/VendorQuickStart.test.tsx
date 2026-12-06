// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveTokens } from '@/lib/api/client'
import { setI18nLang } from '@/lib/i18n'
import { StoreProvider } from '@/lib/store'
import { VendorDashboard, VendorProfileWizard } from './VendorApp'

const draft = {
  id: 'vendor-quick-start-1', name: 'Студия «Пример»', categoryId: 'photo', city: 'Уфа',
  published: false, blocked: false, verified: false, mediaRights: true, moderated: false,
  completeness: { pct: 50, missing: ['phone', 'packages'] }, packages: [], gallery: [], media: [],
}
const published = { ...draft, published: true, verified: true }
const secondOwner = { ...draft, id: 'vendor-quick-start-2', name: 'Другая студия' }
const catalogueStatus = 'Анкета опубликована — вы в каталоге'
const draftStatus = 'Анкета не опубликована — пары её не видят'
const sharingTools = 'Ссылка на анкету и ответы парам'
const publishLabel = 'Опубликовать анкету ✨'
const firstTokens = { accessToken: 'vendor-quick-start-owner-a', refreshToken: 'vendor-quick-start-refresh-a' }
const secondTokens = { accessToken: 'vendor-quick-start-owner-b', refreshToken: 'vendor-quick-start-refresh-b' }

type Call = { method: string; path: string; authorization: string | null; body: unknown }

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

function deferredResponse() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>(callback => { resolve = callback })
  return { promise, resolve }
}

function serve(profileRequest: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), window.location.origin).pathname.replace(/^\/api(?=\/)/, '')
    const call = {
      path,
      method: init?.method ?? 'GET',
      authorization: new Headers(init?.headers).get('authorization'),
      body: init?.body ? JSON.parse(String(init.body)) as unknown : null,
    }
    calls.push(call)
    if (path === '/vendor/profile' || path === '/vendor/profile/publish') return profileRequest(call)
    if (path === '/catalog/categories') return json([{ id: 'photo', title: 'Фотограф', icon: '📷' }])
    if (path === '/vendor/profile/videos' || path === '/media/uploads') return json({ items: [] })
    return json([])
  }))
  return calls
}

function mount() {
  return render(
    <MemoryRouter initialEntries={['/vendor-app']}>
      <StoreProvider>
        <Routes>
          <Route path="/vendor-app" element={<VendorDashboard />} />
          <Route path="/vendor-app/profile" element={<VendorProfileWizard />} />
        </Routes>
      </StoreProvider>
    </MemoryRouter>,
  )
}

function setOnline(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
  fireEvent(window, new Event(online ? 'online' : 'offline'))
}

beforeEach(() => {
  localStorage.clear()
  saveTokens(firstTokens)
  setI18nLang('ru')
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
})

afterEach(() => {
  cleanup()
  saveTokens(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('hides the old publication and sharing status until the owner profile reloads after reconnecting', async () => {
  const reconnect = deferredResponse()
  let gets = 0
  serve(() => ++gets === 1 ? json(published) : reconnect.promise)
  mount()

  const card = within(await screen.findByRole('region', { name: 'Быстрый старт' }))
  expect(card.getByText(catalogueStatus)).toBeTruthy()
  expect(screen.getAllByText('Заполненность анкеты')).toHaveLength(1)
  expect(screen.getAllByText('Вы проверены')).toHaveLength(1)
  expect(screen.getByText(sharingTools)).toBeTruthy()

  setOnline(false)
  expect(card.getByText('Нет связи с сервером')).toBeTruthy()
  expect(card.queryByText(catalogueStatus)).toBeNull()
  expect(screen.queryByText(sharingTools)).toBeNull()
  expect(gets).toBe(1)

  setOnline(true)
  await waitFor(() => expect(gets).toBe(2))
  expect(card.getByText('Обновляем…')).toBeTruthy()
  expect(card.queryByRole('link')).toBeNull()
  expect(screen.queryByText(sharingTools)).toBeNull()

  await act(async () => reconnect.resolve(json({ ...draft, blocked: true })))
  expect(card.getByRole('alert').textContent).toContain('публикация закрыта')
  expect(card.queryByText(catalogueStatus)).toBeNull()
  expect(card.getByRole('link', { name: 'Статус верификации' }).getAttribute('href')).toBe('/vendor-app/verification')
  expect(screen.queryByRole('button', { name: 'Показать QR' })).toBeNull()
})

it('only offers profile creation after a current 404', async () => {
  const reconnect = deferredResponse()
  let reads = 0
  const noProfile = () => json({ error: { code: 'not_found', message: 'Анкета ещё не создана' } }, 404)
  serve(() => ++reads === 1 ? noProfile() : reconnect.promise)
  mount()
  expect(await screen.findByText('Анкеты ещё нет')).toBeTruthy()

  setOnline(false)
  expect(screen.getByText('Нет связи с сервером')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Заполнить анкету' })).toBeNull()

  setOnline(true)
  await waitFor(() => expect(reads).toBe(2))
  expect(screen.getByText('Обновляем…')).toBeTruthy()
  expect(screen.queryByText('Анкеты ещё нет')).toBeNull()

  await act(async () => reconnect.resolve(json(draft)))
  expect(screen.getByText(draftStatus)).toBeTruthy()
  expect(screen.queryByText('Анкеты ещё нет')).toBeNull()
})

it('keeps profile creation closed after an invalid successful response', async () => {
  serve(() => json({ published: true, blocked: false }))
  mount()

  expect(await screen.findByText('Что-то пошло не так')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Заполнить анкету' })).toBeNull()
  expect(screen.queryByText(catalogueStatus)).toBeNull()
})

it('discards the previous owner profile request before it can refresh another session', async () => {
  const previous = deferredResponse()
  const calls = serve(call => call.authorization === `Bearer ${secondTokens.accessToken}` ? json(secondOwner) : previous.promise)
  mount()
  await waitFor(() => expect(calls.some(call => call.path === '/vendor/profile' && call.authorization === `Bearer ${firstTokens.accessToken}`)).toBe(true))

  act(() => saveTokens(secondTokens))
  expect(await screen.findByRole('heading', { name: secondOwner.name })).toBeTruthy()
  await act(async () => previous.resolve(json({ error: { code: 'unauthorized', message: 'Token expired' } }, 401)))

  expect(calls.filter(call => call.path === '/auth/refresh')).toHaveLength(0)
  expect(screen.queryByText(draft.name)).toBeNull()
  expect(screen.getByText(draftStatus)).toBeTruthy()
})

it('uses the existing wizard to save, reports a refused publication, and shows the next successful outcome', async () => {
  const rejected = deferredResponse()
  let owner = draft
  let attempts = 0
  const calls = serve(call => {
    if (call.path === '/vendor/profile/publish') {
      if (++attempts === 1) return rejected.promise
      owner = published
      return json({ status: 'moderation' })
    }
    return json(owner)
  })
  mount()
  fireEvent.click(await screen.findByRole('link', { name: 'Продолжить заполнение анкеты' }))
  for (let step = 1; step < 5; step++) {
    fireEvent.click(await screen.findByRole('button', { name: 'Далее' }))
    await screen.findByText(new RegExp(`Шаг ${step + 1} из 5`))
  }

  fireEvent.click(screen.getByRole('button', { name: publishLabel }))
  await waitFor(() => expect(attempts).toBe(1))
  const writes = calls.filter(call => call.path.startsWith('/vendor/profile') && call.method !== 'GET')
  expect(writes.at(-2)).toMatchObject({ method: 'PUT', path: '/vendor/profile', body: { name: draft.name, mediaRights: true } })
  expect(writes.at(-1)).toMatchObject({ method: 'POST', path: '/vendor/profile/publish', body: {} })
  expect(screen.queryByText('Анкета опубликована!')).toBeNull()

  await act(async () => rejected.resolve(json({ error: { code: 'publish_unavailable', message: 'Публикация недоступна' } }, 503)))
  expect(await screen.findByText('Сервер недоступен. Попробуйте позже')).toBeTruthy()
  expect(screen.queryByText('Анкета опубликована!')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: publishLabel }))
  expect(await screen.findByRole('heading', { name: 'Анкета опубликована!' })).toBeTruthy()
  expect(attempts).toBe(2)
  fireEvent.click(screen.getByRole('button', { name: 'В кабинет' }))
  expect(await screen.findByText(catalogueStatus)).toBeTruthy()
})
