import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { WishlistManage } from '@/pages/Wishlist'
import { BudgetCurrencyEstimate } from './BudgetCurrencyEstimate'
import { estimateRubleMinor } from '@/lib/currencyEstimate'
import { parseSbpGiftLink } from '@/lib/sbpGiftLink'

const { qr } = vi.hoisted(() => ({ qr: vi.fn(() => 'data:image/png;base64,mock') }))
vi.mock('@/lib/qrPng', () => ({ loadQrPngRenderer: async () => qr }))
vi.mock('@/lib/store', () => ({ useStore: () => ({ weddingId: 'w1' }) }))
const bankLink = 'https://qr.nspk.ru/AS1000EXAMPLE00000000000000000000?type=01'

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'test-access', refreshToken: 'test-refresh' }))
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  qr.mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

type Role = 'couple' | 'helper'

function showWishlist(role: Role | (() => Role)) {
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const data = String(input).endsWith('/wishlist') ? { gifts: [], funds: [], antiGifts: [] } : [{ id: 'w1', role: typeof role === 'function' ? role() : role }]
    return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter><WishlistManage /></MemoryRouter>)
  return fetcher
}

it('limits bank links to the NSPK HTTPS QR endpoint', () => {
  expect(parseSbpGiftLink(bankLink)).toBe(bankLink)
  for (const href of [bankLink.replace('https:', 'http:'), bankLink.replace('qr.nspk.ru', 'qr.nspk.ru.other.test'),
    bankLink.replace('qr.nspk.ru', 'example.test@qr.nspk.ru'), bankLink + '#other', 'https://qr.nspk.ru/']) {
    expect(parseSbpGiftLink(href)).toBeNull()
  }
})

it('leaves the QR disabled without requesting additional permissions', async () => {
  vi.stubEnv('VITE_WISHLIST_SBP_ENABLED', '')
  const fetcher = showWishlist('couple')
  await screen.findByText('Пока пусто — добавьте первое желание')
  expect(screen.queryByText('QR СБП для денежного подарка')).toBeNull()
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(qr).not.toHaveBeenCalled()
})

it('shows the QR to the couple and keeps the accepted link on the device', async () => {
  vi.stubEnv('VITE_WISHLIST_SBP_ENABLED', 'true')
  const openBank = vi.fn()
  vi.stubGlobal('open', openBank)
  const fetcher = showWishlist('couple')
  const field = await screen.findByLabelText('Ссылка СБП')
  fireEvent.change(field, { target: { value: bankLink } })
  fireEvent.click(screen.getByRole('button', { name: 'Создать QR СБП' }))
  await screen.findByAltText('QR-код для перевода СБП')
  expect(qr).toHaveBeenCalledWith(bankLink)
  fireEvent.click(screen.getByRole('button', { name: 'Открыть ссылку в банке' }))
  expect(openBank).toHaveBeenCalledWith(bankLink, '_blank', 'noopener,noreferrer')
  expect(localStorage.getItem('tt_sbp_url_w1')).toBe(bankLink)
  fireEvent.change(field, { target: { value: '' } })
  expect(screen.queryByRole('button', { name: 'Открыть ссылку в банке' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Удалить ссылку СБП' }))
  expect(localStorage.getItem('tt_sbp_url_w1')).toBeNull()
  expect(fetcher.mock.calls.map(([path]) => String(path)).sort()).toEqual(['/api/weddings', '/api/weddings/w1/wishlist'])
})

it('keeps the enabled QR hidden from an assistant', async () => {
  vi.stubEnv('VITE_WISHLIST_SBP_ENABLED', 'true')
  const fetcher = showWishlist('helper')
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
  expect(screen.queryByText('QR СБП для денежного подарка')).toBeNull()
  expect(qr).not.toHaveBeenCalled()
})

it('replaces and removes an existing code after changes in another tab', async () => {
  vi.stubEnv('VITE_WISHLIST_SBP_ENABLED', 'true')
  const openBank = vi.fn()
  vi.stubGlobal('open', openBank)
  const key = 'tt_sbp_url_w1'
  localStorage.setItem(key, bankLink)
  showWishlist('couple')
  await screen.findByAltText('QR-код для перевода СБП')
  const updated = bankLink.replace('AS1000', 'AS2000')
  localStorage.setItem(key, updated)
  const change = new StorageEvent('storage', { key, oldValue: bankLink, newValue: updated })
  Object.defineProperty(change, 'storageArea', { value: localStorage })
  fireEvent(window, change)
  await waitFor(() => expect(qr).toHaveBeenCalledWith(updated))
  const link = screen.getByRole('button', { name: 'Открыть ссылку в банке' })
  localStorage.removeItem(key)
  fireEvent.click(link)
  expect(openBank).not.toHaveBeenCalled()
  expect(screen.queryByAltText('QR-код для перевода СБП')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Открыть ссылку в банке' })).toBeNull()
})

it('hides the QR while checking renewed access and keeps it hidden after a role change', async () => {
  vi.stubEnv('VITE_WISHLIST_SBP_ENABLED', 'true')
  localStorage.setItem('tt_sbp_url_w1', bankLink)
  let role: Role = 'couple'
  const fetcher = showWishlist(() => role)
  await screen.findByAltText('QR-код для перевода СБП')
  role = 'helper'
  fireEvent(window, new Event('focus'))
  expect(screen.queryByAltText('QR-код для перевода СБП')).toBeNull()
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3))
  expect(screen.queryByRole('button', { name: 'Открыть ссылку в банке' })).toBeNull()
})

it('estimates in whole kopecks without a network request', () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  expect(estimateRubleMinor('100,01', '100,125')).toBe(1001350n)
  expect(estimateRubleMinor('0,01', '0,5')).toBe(1n)
  expect(estimateRubleMinor('100', '0')).toBeNull()
  render(<BudgetCurrencyEstimate />)
  fireEvent.change(screen.getByLabelText('Сумма в валюте'), { target: { value: '10,50' } })
  fireEvent.change(screen.getByLabelText('Курс, ₽ за единицу'), { target: { value: '100' } })
  fireEvent.click(screen.getByRole('button', { name: 'Посчитать в рублях' }))
  expect(screen.getByText(/Ориентир в рублях/).textContent?.replace(/[\u00a0\u202f]/g, ' ')).toBe('Ориентир в рублях: 1 050 ₽')
  expect(fetcher).not.toHaveBeenCalled()
})
