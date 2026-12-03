// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SeatingFloorPrint } from '@/components/SeatingFloorPrint'
import { saveTokens } from './api/client'
import { offlineGeneration } from './offlineAccess'
import type { FloorNode } from './seatingFloor'

const mock = vi.hoisted(() => ({ read: vi.fn(), download: vi.fn(), delivered: vi.fn(), reload: vi.fn() }))
vi.mock('./useSeating', async imported => ({ ...await imported<object>(), readSeating: mock.read }))
vi.mock('./localPdf', () => ({ downloadSeatingFloorPdf: mock.download }))

const nodes: FloorNode[] = [{ id: 't1', name: 'Семья', x: 120, y: 120, shape: 'round', seated: 1, capacity: 8 }]
const fixture = { tables: [{ id: 't1', name: 'Семья', capacity: 8 }], guests: [{ id: 'g1', tableId: 't1', status: 'yes', name: 'PRIVATE_NAME', phone: 'PRIVATE_PHONE' }] }
const label = 'Скачать схему зала A3'
const open = (layoutUnchanged = () => true, visibleNodes = nodes) => render(<SeatingFloorPrint weddingId="w1" generation={offlineGeneration()}
  nodes={visibleNodes} layoutUnchanged={layoutUnchanged} reload={mock.reload} />)

beforeEach(() => {
  saveTokens({ accessToken: `e30.${btoa(JSON.stringify({ sub: 'u1', sid: 's1' }))}.fixture`, refreshToken: 'fixture' })
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  mock.read.mockResolvedValue(fixture)
  mock.download.mockImplementation(async ({ beforeDownload, isCurrent }: { beforeDownload: () => Promise<unknown>; isCurrent: () => boolean }) => {
    if (!isCurrent()) return false
    await beforeDownload()
    if (isCurrent()) mock.delivered()
    return isCurrent()
  })
})
afterEach(() => { cleanup(); saveTokens(null); localStorage.clear(); vi.resetAllMocks() })

it('checks the tab wedding twice and only sends table information to the PDF generator', async () => {
  open()
  fireEvent.click(screen.getByRole('button', { name: label }))
  await waitFor(() => expect(mock.delivered).toHaveBeenCalledOnce())
  expect(mock.read.mock.calls.map(([id]) => id)).toEqual(['w1', 'w1'])
  expect(mock.download.mock.calls[0]![0].nodes).toEqual(nodes)
  expect(JSON.stringify(mock.download.mock.calls[0]![0].nodes)).not.toContain('PRIVATE')
})

it('reloads changed table data and holds the file when the second seating read differs', async () => {
  mock.read.mockResolvedValueOnce(fixture).mockResolvedValueOnce({ ...fixture, guests: [] })
  open()
  fireEvent.click(screen.getByRole('button', { name: label }))
  await screen.findByRole('alert')
  expect(mock.reload).toHaveBeenCalledOnce()
  expect(mock.read).toHaveBeenCalledTimes(2)
  expect(mock.delivered).not.toHaveBeenCalled()
})

it('cancels an in-flight layout immediately if its positions change', async () => {
  let unchanged = true
  let finish: () => void = () => {}
  const hold = new Promise<void>(resolve => { finish = resolve })
  mock.read.mockImplementationOnce(async () => { await hold; return fixture })
  open(() => unchanged)
  fireEvent.click(screen.getByRole('button', { name: label }))
  await waitFor(() => expect(mock.read).toHaveBeenCalledOnce())
  unchanged = false
  finish()
  await screen.findByRole('button', { name: label })
  expect(mock.download).not.toHaveBeenCalled()
})

it('retires a pending A3 request when the active wedding changes in another tab', async () => {
  let finish: () => void = () => {}
  const hold = new Promise<void>(resolve => { finish = resolve })
  mock.read.mockImplementationOnce(async () => { await hold; return fixture })
  open()
  fireEvent.click(screen.getByRole('button', { name: label }))
  await waitFor(() => expect(mock.read).toHaveBeenCalledOnce())
  localStorage.setItem('tt_wedding_id', JSON.stringify('w2'))
  finish()
  await screen.findByRole('button', { name: label })
  expect(mock.download).not.toHaveBeenCalled()
})

it('disables a drawing with overlapping tables before reading or generating anything', () => {
  open(() => true, [nodes[0]!, { ...nodes[0]!, id: 't2', name: 'Друзья' }])
  const button = screen.getByRole('button', { name: label })
  expect(button).toHaveProperty('disabled', true)
  expect(screen.getByText(/Разведите перекрытые столы для печати/)).toBeTruthy()
  fireEvent.click(button)
  expect(mock.read).not.toHaveBeenCalled()
})
