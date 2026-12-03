// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveTokens } from '@/lib/api/client'
import { DayXKit } from './DayXKit'

const pdf = vi.hoisted(() => vi.fn<(options: { body: string; filename: string; isCurrent: () => boolean }) => Promise<boolean>>())
vi.mock('@/lib/localPdf', () => ({ downloadTextPdf: pdf }))

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('tt_wedding_id', JSON.stringify('first'))
  saveTokens({ accessToken: 'a', refreshToken: 'r' })
  pdf.mockReset().mockResolvedValue(true)
})
afterEach(() => { cleanup(); saveTokens(null); localStorage.clear(); vi.restoreAllMocks() })

function open() {
  fireEvent.click(screen.getByText('Сумка дня X и памятки', { exact: true }))
}

function documents() { return screen.getByRole('checkbox', { name: 'Документы и кольца' }) as HTMLInputElement }

it('keeps packing marks per wedding and account even when toggled offline', () => {
  const view = render(<DayXKit weddingId="first" userId="a" online={false} />)
  open()
  fireEvent.click(documents())
  expect(documents().checked).toBe(true)
  expect((screen.getByRole('button', { name: 'Скачать памятку дня X' }) as HTMLButtonElement).disabled).toBe(true)
  expect(pdf).not.toHaveBeenCalled()
  view.rerender(<DayXKit weddingId="first" userId="b" online={false} />)
  open()
  expect(documents().checked).toBe(false)
  localStorage.setItem('tt_wedding_id', JSON.stringify('second'))
  view.rerender(<DayXKit weddingId="second" userId="a" online={false} />)
  open()
  expect(documents().checked).toBe(false)
  localStorage.setItem('tt_wedding_id', JSON.stringify('first'))
  view.rerender(<DayXKit weddingId="first" userId="a" online={false} />)
  open()
  expect(documents().checked).toBe(true)
})

it('exports the chosen guide and abandons an in-flight PDF when its marks change', async () => {
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  pdf.mockImplementationOnce(async ({ isCurrent }) => { await pending; return isCurrent() })
  render(<DayXKit weddingId="first" userId="a" online />)
  open()
  fireEvent.change(screen.getByRole('combobox', { name: 'Памятка для' }), { target: { value: 'driver' } })
  fireEvent.click(documents())
  fireEvent.click(screen.getByRole('button', { name: 'Скачать памятку дня X' }))
  await waitFor(() => expect(pdf).toHaveBeenCalledOnce())
  const original = pdf.mock.calls[0][0]
  expect(original.filename).toBe('tili-day-kit.pdf')
  expect(original.body).toContain('Водитель\nПодтвердите адрес')
  expect(original.body).toContain('[x] Документы и кольца')
  fireEvent.click(documents())
  expect(original.isCurrent()).toBe(false)
  await act(async () => { finish() })
  fireEvent.click(screen.getByRole('button', { name: 'Скачать памятку дня X' }))
  await waitFor(() => expect(pdf).toHaveBeenCalledTimes(2))
  expect(pdf.mock.calls[1][0].body).toContain('[ ] Документы и кольца')
})

it('preserves the open checklist and selected guide while access is rechecked', () => {
  const view = render(<DayXKit weddingId="first" userId="a" online />)
  open()
  const select = screen.getByRole('combobox', { name: 'Памятка для' }) as HTMLSelectElement
  fireEvent.change(select, { target: { value: 'photographer' } })
  view.rerender(<DayXKit weddingId="first" userId="a" online checking />)
  expect(screen.getByText('Сумка дня X и памятки').closest('details')?.getAttribute('aria-busy')).toBe('true')
  expect(select.disabled).toBe(true)
  expect(select.value).toBe('photographer')
  view.rerender(<DayXKit weddingId="first" userId="a" online />)
  expect(screen.queryByRole('status')).toBeNull()
  expect(select.disabled).toBe(false)
  expect(select.value).toBe('photographer')
})

it('reports the storage failure and keeps the on-screen mark in the PDF', async () => {
  render(<DayXKit weddingId="first" userId="a" online />)
  open()
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new DOMException('Full', 'QuotaExceededError') })
  fireEvent.click(documents())
  expect(documents().checked).toBe(true)
  expect(screen.getByText('Часть отметок осталась только на открытой странице.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Скачать памятку дня X' }))
  await waitFor(() => expect(pdf).toHaveBeenCalledOnce())
  expect(pdf.mock.calls[0][0].body).toContain('[x] Документы и кольца')
})
