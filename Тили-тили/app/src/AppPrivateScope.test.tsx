// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import App from './App'
import { saveTokens } from '@/lib/api/client'
import { formatWeddingDate } from '@/lib/weddingDate'
import type { Purchase, PurchaseList } from '@/lib/api/purchases'

const credentials = (account: string, session = account, revision = 1) => ({
  accessToken: `header.${btoa(JSON.stringify({ sub: account, sid: session, revision }))}.synthetic`,
  refreshToken: `refresh-${session}-${revision}`,
})
const pathOf = (input: RequestInfo | URL) => new URL(String(input), window.location.origin).pathname.replace(/^\/api/, '')
const deferredResponse = () => {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>(complete => { resolve = complete })
  return { promise, resolve }
}
const writeInOtherTab = (key: string, value: unknown) => {
  const oldValue = localStorage.getItem(key)
  const newValue = value === null ? null : JSON.stringify(value)
  if (newValue === null) localStorage.removeItem(key)
  else localStorage.setItem(key, newValue)
  window.dispatchEvent(Object.assign(new Event('storage'), { key, oldValue, newValue, storageArea: localStorage }))
}

const deals = (coupleName: string) => ({ expected: { amount: 4_000_000, currency: 'RUB' }, items: [{
  id: 'deal-a', coupleName, state: 'booked', weddingDate: '2028-06-14', price: { amount: 4_000_000, currency: 'RUB' },
}] })

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

it.each(['logout', 'account switch', 'same account, new session'] as const)('removes already rendered vendor deals on cross-tab %s', async change => {
  const a = credentials('account-a')
  const b = change === 'same account, new session' ? credentials('account-a', 'replacement') : credentials('account-b')
  const privateName = 'Private couple name from A'
  const replacement = deferredResponse()
  saveTokens(a)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (pathOf(input) !== '/vendor/deals') return Response.json([])
    const bearer = new Headers(init?.headers).get('authorization')
    if (bearer === `Bearer ${a.accessToken}`) return Response.json(deals(privateName))
    if (bearer === `Bearer ${b.accessToken}`) return replacement.promise
    return Response.json({ error: { code: 'unauthorized', message: 'Нужен заголовок Authorization: Bearer' } }, { status: 401 })
  }))
  render(<MemoryRouter initialEntries={['/vendor-app/deals']}><App /></MemoryRouter>)
  await screen.findByText(privateName)

  await act(async () => writeInOtherTab('tt_auth', change === 'logout' ? null : b))
  expect(screen.queryByText(privateName)).toBeNull()
  if (change !== 'logout') {
    await act(async () => replacement.resolve(Response.json(deals('Current couple name'))))
    await screen.findByText('Current couple name')
    expect(screen.queryByText(privateName)).toBeNull()
  }
})

it('does not publish the old response after a session switch', async () => {
  const a = credentials('account-a'), b = credentials('account-b')
  const stale = deferredResponse()
  saveTokens(a)
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (pathOf(input) !== '/vendor/deals') return Response.json([])
    if (new Headers(init?.headers).get('authorization') === `Bearer ${a.accessToken}`) return stale.promise
    return Response.json(deals('Current couple name'))
  })
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter initialEntries={['/vendor-app/deals']}><App /></MemoryRouter>)
  await waitFor(() => expect(fetcher.mock.calls.some(([path]) => pathOf(path) === '/vendor/deals')).toBe(true))
  await act(async () => writeInOtherTab('tt_auth', b))
  await screen.findByText('Current couple name')
  await act(async () => stale.resolve(Response.json(deals('Late private name'))))
  expect(screen.queryByText('Late private name')).toBeNull()
  expect(screen.getByText('Current couple name')).toBeTruthy()
})

const a = { id: 'wedding-a', date: null, title: 'Wedding A', role: 'couple' }
const b = { id: 'wedding-b', date: null, title: 'Wedding B', role: 'helper' }
const chairs: Purchase = { id: 'chairs', version: 7, title: 'Стулья', categoryId: 'rent', status: 'ordered',
  nextStatuses: ['received'], quantity: '4', unit: 'шт', updatedAt: '2027-06-12T12:00:00Z' }
const list: PurchaseList = { readOnly: false, categories: [{ id: 'rent', label: 'Инвентарь' }], members: [], events: [], deals: [], items: [chairs] }
const modifyChairs = 'Изменить покупку · Стулья'
const savePurchase = 'Сохранить покупку'

it.each(['idle editor', 'save in flight'] as const)('switches the selected wedding and retires the %s from another tab', async state => {
  const account = credentials('account-a')
  saveTokens(account)
  localStorage.setItem('tt_wedding_id', JSON.stringify(a.id))
  const writes: string[] = []
  const heldWrite = deferredResponse()
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input)
    if (path === '/weddings') return Response.json([a, b])
    if (path === `/weddings/${a.id}`) return Response.json(a)
    if (path === `/weddings/${b.id}`) return Response.json(b)
    if (path === `/weddings/${a.id}/purchases`) return Response.json(list)
    if (path === `/weddings/${b.id}/purchases`) return Response.json({ ...list, readOnly: true, items: [{ ...chairs, id: 'linens', title: 'Скатерти' }] })
    if (init?.method === 'PUT') {
      writes.push(path)
      if (state === 'save in flight' && writes.length === 1) return heldWrite.promise
      return Response.json({ ...chairs, version: 8 })
    }
    return Response.json([])
  }))
  render(<MemoryRouter initialEntries={['/wedding/purchases']}><App /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: modifyChairs }))
  const original = screen.getByRole('button', { name: savePurchase })
  await act(async () => writeInOtherTab('tt_auth', credentials('account-a', 'account-a', 2)))
  expect(screen.getByRole('button', { name: savePurchase })).toBe(original)
  expect(original.getAttribute('aria-disabled')).toBe('false')
  if (state === 'save in flight') {
    fireEvent.click(original)
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(original.getAttribute('aria-disabled')).toBe('true')
  }

  await act(async () => writeInOtherTab('tt_wedding_id', b.id))
  await screen.findByText('Скатерти')
  expect(screen.queryByRole('button', { name: savePurchase })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Изменить покупку · Скатерти' })).toBeNull()
  expect(screen.queryByText('Стулья')).toBeNull()
  await act(async () => heldWrite.resolve(Response.json({ ...chairs, version: 8 })))
  expect(screen.queryByText('Стулья')).toBeNull()

  await act(async () => writeInOtherTab('tt_wedding_id', a.id))
  fireEvent.click(await screen.findByRole('button', { name: modifyChairs }))
  fireEvent.click(screen.getByRole('button', { name: savePurchase }))
  await waitFor(() => expect(screen.queryByRole('button', { name: savePurchase })).toBeNull())
  const path = `/weddings/${a.id}/purchases/${chairs.id}`
  expect(writes).toEqual(state === 'save in flight' ? [path, path] : [path])
})

it('preserves the new account’s verified wedding after a delayed auth event', async () => {
  const previous = credentials('account-a'), next = credentials('account-b')
  const preferred = { ...b, id: 'wedding-b-selected' }
  saveTokens(previous)
  localStorage.setItem('tt_wedding_id', JSON.stringify(a.id))
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input)
    if (path === '/weddings') {
      const isNew = new Headers(init?.headers).get('authorization') === `Bearer ${next.accessToken}`
      return Response.json(isNew ? [{ ...b, role: 'couple' }, preferred] : [a])
    }
    if (path === `/weddings/${a.id}`) return Response.json(a)
    if (path === `/weddings/${preferred.id}`) return Response.json(preferred)
    if (path === `/weddings/${a.id}/purchases`) return Response.json(list)
    if (path === `/weddings/${preferred.id}/purchases`) return Response.json({ ...list, readOnly: true, items: [{ ...chairs, title: 'Новые скатерти' }] })
    return Response.json([])
  }))
  render(<MemoryRouter initialEntries={['/wedding/purchases']}><App /></MemoryRouter>)
  await screen.findByRole('button', { name: modifyChairs })

  await act(async () => {
    const oldValue = localStorage.getItem('tt_auth')
    const newValue = JSON.stringify(next)
    localStorage.setItem('tt_auth', newValue)
    localStorage.setItem('tt_wedding_id', JSON.stringify(preferred.id))
    window.dispatchEvent(Object.assign(new Event('storage'), { key: 'tt_auth', oldValue, newValue, storageArea: localStorage }))
  })
  await screen.findByText('Новые скатерти')
  expect(localStorage.getItem('tt_wedding_id')).toBe(JSON.stringify(preferred.id))
  expect(screen.queryByText('Стулья')).toBeNull()
})

it.each(['legacy date', 'other wedding date', 'matching wedding date'] as const)('on a fresh tab, reads only a matching cached date (%s)', async cache => {
  saveTokens(credentials('date-account'))
  localStorage.setItem('tt_onboarded', '1')
  localStorage.setItem('tt_wedding_id', JSON.stringify(b.id))
  const oldDate = '2032-10-22', currentDate = '2032-08-28'
  const value = cache === 'legacy date' ? oldDate : cache === 'other wedding date'
    ? { weddingId: a.id, date: oldDate } : { weddingId: b.id, date: currentDate }
  const cacheKey = cache === 'legacy date' ? 'tt_wedding_date' : 'tt_wedding_date_v2'
  localStorage.setItem(cacheKey, JSON.stringify(value))
  let failRead!: () => void
  const held = new Promise<void>(resolve => { failRead = resolve })
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const path = pathOf(input)
    if (path === '/weddings') return Response.json([a, b])
    if (path === `/weddings/${b.id}`) {
      await held
      return Response.json({ error: { code: 'unavailable' } }, { status: 503 })
    }
    return Response.json([])
  })
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter initialEntries={['/home']}><App /></MemoryRouter>)
  await waitFor(() => expect(fetcher.mock.calls.some(([path]) => pathOf(path) === `/weddings/${b.id}`)).toBe(true))
  function checkDate() {
    expect(screen.queryByText(text => text.includes(formatWeddingDate(oldDate)))).toBeNull()
    const known = screen.queryByText(text => text.includes(formatWeddingDate(currentDate)))
    if (cache === 'matching wedding date') expect(known).toBeTruthy()
    else expect(known).toBeNull()
  }
  checkDate()
  await act(async () => failRead())
  checkDate()
  expect(localStorage.getItem(cacheKey)).toBe(JSON.stringify(value))
})

it('stores the new scoped date separately from the legacy PWA key and purges both on logout', async () => {
  saveTokens(credentials('date-account'))
  localStorage.setItem('tt_onboarded', '1')
  localStorage.setItem('tt_wedding_id', JSON.stringify(b.id))
  const legacyDate = '2032-10-22'
  const currentDate = '2032-08-28'
  localStorage.setItem('tt_wedding_date', JSON.stringify(legacyDate))
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = pathOf(input)
    if (path === '/weddings') return Response.json([b])
    if (path === `/weddings/${b.id}`) return Response.json({ ...b, date: currentDate })
    return Response.json([])
  }))
  render(<MemoryRouter initialEntries={['/home']}><App /></MemoryRouter>)
  await screen.findByText(text => text.includes(formatWeddingDate(currentDate)))
  expect(JSON.parse(localStorage.getItem('tt_wedding_date_v2')!)).toEqual({ weddingId: b.id, date: currentDate })
  expect(JSON.parse(localStorage.getItem('tt_wedding_date')!)).toBe(legacyDate)
  await act(async () => saveTokens(null))
  expect(localStorage.getItem('tt_wedding_date')).toBeNull()
  expect(localStorage.getItem('tt_wedding_date_v2')).toBeNull()
})
