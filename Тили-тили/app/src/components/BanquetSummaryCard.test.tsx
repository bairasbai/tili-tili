import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setI18nLang } from '@/lib/i18n'
import { BanquetSummaryCard } from './BanquetSummaryCard'

const stubs = vi.hoisted(() => ({ menu: vi.fn(), guests: vi.fn(), download: vi.fn() }))
vi.mock('@/lib/api/wedding', () => ({ listMyWeddings: async () => [{ id: 'banquet', role: 'couple' }] }))
vi.mock('@/lib/api/weddingData', () => ({
  getGuests: stubs.guests,
  getBanquetMenuSummary: stubs.menu,
}))
vi.mock('@/lib/api/weddingWrite', () => ({ getTables: async () => [] }))
vi.mock('@/lib/api/banquetMenus', () => ({ getWeddingBanquetBookings: async () => ({ bookings: [] }) }))
vi.mock('@/lib/offlineProgramHooks', () => ({ useLiveAccess: () => true }))
vi.mock('@/lib/localPdf', () => ({ downloadTextPdf: stubs.download }))

beforeEach(() => {
  setI18nLang('ru')
  stubs.menu.mockReset()
  stubs.guests.mockReset().mockResolvedValue([])
  stubs.download.mockReset().mockResolvedValue(true)
})
afterEach(cleanup)

function openSummary() {
  render(<MemoryRouter><BanquetSummaryCard weddingId="banquet" /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: 'Сводка для ресторана' }))
}

it('shows portions and people without a chosen dish in the existing summary', async () => {
  stubs.menu.mockResolvedValue({
    confirmedGuests: 3, guestsWithDietaryNotes: 0, unselectedGuests: 1,
    dishes: [{ id: 'fish', name: 'Рыба', portions: 2 }],
  })
  openSummary()
  const dish = await screen.findByText('Рыба')
  expect(dish.nextElementSibling?.textContent).toBe('2')
  expect(screen.getByText('Подтвердили участие').nextElementSibling?.textContent).toBe('3')
  expect(screen.getByText('Гостей без выбранного блюда · 1')).toBeTruthy()
})

it('retries the portions separately and keeps the existing export available', async () => {
  stubs.menu.mockRejectedValueOnce(new Error('Не удалось рассчитать порции')).mockResolvedValue({
    confirmedGuests: 3, guestsWithDietaryNotes: 0, unselectedGuests: 3, dishes: [],
  })
  openSummary()
  await screen.findByRole('alert')
  fireEvent.click(await screen.findByRole('button', { name: 'Скачать PDF для ресторана' }))
  await waitFor(() => expect(stubs.download).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  expect(await screen.findByText('Блюда пока не добавлены')).toBeTruthy()
  expect(screen.getByText('Гостей без выбранного блюда · 3')).toBeTruthy()
})

it('keeps the portions visible when the PDF source cannot be loaded', async () => {
  stubs.guests.mockRejectedValue(new Error('Не удалось загрузить гостей'))
  stubs.menu.mockResolvedValue({ confirmedGuests: 0, guestsWithDietaryNotes: 0, unselectedGuests: 0, dishes: [] })
  openSummary()
  await screen.findByRole('alert')
  expect(await screen.findByText('Гостей без выбранного блюда · 0')).toBeTruthy()
})
