import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { EscrowAvailabilityCard } from './EscrowAvailabilityCard'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear() })

it('shows unavailable escrow and opens the existing schedule without a financial request', () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  localStorage.setItem('tt_sync_escrow_milestones_w1', JSON.stringify({ items: [{ id: 'esc-1', amountRub: 100000, status: 'held' }] }))
  render(<MemoryRouter initialEntries={['/wedding/budget']}><Routes>
    <Route path="/wedding/budget" element={<EscrowAvailabilityCard />} />
    <Route path="/wedding/payments" element={<h1>Серверный график</h1>} />
  </Routes></MemoryRouter>)
  expect(screen.getByText(/Безопасная сделка \(эскроу\) недоступна/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Оплатить|выплатить|спор/ })).toBeNull()
  expect(screen.queryByText(/100\s?000|Заморожено/)).toBeNull()
  fireEvent.click(screen.getByRole('link', { name: /График платежей/ }))
  expect(screen.getByRole('heading', { name: 'Серверный график' })).toBeTruthy()
  expect(fetch).not.toHaveBeenCalled()
})
