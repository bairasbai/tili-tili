// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setI18nLang } from '@/lib/i18n'
import { WeddingMicrositeSettings } from './WeddingMicrositeSettings'

const { read, copy, renderQr } = vi.hoisted(() => ({ read: vi.fn(), copy: vi.fn(), renderQr: vi.fn() }))
vi.mock('@/lib/api/weddingMicrosite', () => ({ getWeddingMicrosite: read, publishWeddingMicrosite: vi.fn(), revokeWeddingMicrosite: vi.fn() }))
vi.mock('@/lib/utils', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/utils')>(), copyText: copy }))
vi.mock('@/lib/qrPng', () => ({ loadQrPngRenderer: async () => renderQr }))

const site = { revision: 'active', publication: { url: 'https://preview.example/w/synthetic', title: 'Весенний день', date: null, city: null, story: null } }
const snapshot = { etag: '"active"', data: site }

beforeEach(() => {
  setI18nLang('ru')
  localStorage.clear()
  read.mockReset().mockResolvedValue(snapshot)
  copy.mockReset().mockResolvedValue(true)
  renderQr.mockReset().mockReturnValue('data:image/png;base64,fixture')
})
afterEach(cleanup)

async function open() {
  render(<WeddingMicrositeSettings weddingId="wedding" />)
  const details = screen.getByText('Сайт свадьбы', { selector: 'summary' }).closest('details')!
  details.open = true
  fireEvent(details, new Event('toggle'))
  await screen.findByText('Сайт опубликован')
}

it('clears a displayed QR when the wedding screen loses focus', async () => {
  await open()
  fireEvent.click(screen.getByRole('button', { name: 'Показать QR' }))
  await screen.findByRole('img', { name: 'QR-код сайта свадьбы' })
  fireEvent(window, new Event('blur'))
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.getByRole('button', { name: 'Показать QR' })).toBeTruthy()
})

it('discards an old copy when reconnect confirms the publication was revoked first', async () => {
  await open()
  let oldRead!: (result: typeof snapshot) => void
  read.mockImplementationOnce(() => new Promise(resolve => { oldRead = resolve }))
  fireEvent.click(screen.getByRole('button', { name: 'Скопировать ссылку' }))
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  read.mockResolvedValueOnce({ etag: '"revoked"', data: { revision: 'revoked', publication: null } })
  fireEvent(window, new Event('offline'))
  fireEvent(window, new Event('online'))
  await screen.findByText('Сайт не опубликован')
  await act(async () => oldRead(snapshot))
  expect(copy).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Скопировать ссылку' })).toBeNull()
})
