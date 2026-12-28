// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setI18nLang } from '@/lib/i18n'
import { WeddingMicrositeSettings } from './WeddingMicrositeSettings'

const { read, publish, copy, renderQr } = vi.hoisted(() => ({ read: vi.fn(), publish: vi.fn(), copy: vi.fn(), renderQr: vi.fn() }))
vi.mock('@/lib/api/weddingMicrosite', () => ({ getWeddingMicrosite: read, publishWeddingMicrosite: publish, revokeWeddingMicrosite: vi.fn() }))
vi.mock('@/lib/utils', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/utils')>(), copyText: copy }))
vi.mock('@/lib/qrPng', () => ({ loadQrPngRenderer: async () => renderQr }))

const site = { revision: 'active', publication: { url: 'https://preview.example/w/synthetic', title: 'Весенний день', date: null, city: null, story: null } }
const snapshot = { etag: '"active"', data: site }

beforeEach(() => {
  setI18nLang('ru')
  localStorage.clear()
  read.mockReset().mockResolvedValue(snapshot)
  publish.mockReset()
  copy.mockReset().mockResolvedValue(true)
  renderQr.mockReset().mockReturnValue('data:image/png;base64,fixture')
})
afterEach(cleanup)

async function open(status = 'Сайт опубликован') {
  render(<WeddingMicrositeSettings weddingId="wedding" />)
  const details = screen.getByText('Сайт свадьбы', { selector: 'summary' }).closest('details')!
  details.open = true
  fireEvent(details, new Event('toggle'))
  await screen.findByText(status)
}

it('previews a public story without a date, response form or QR before publication', async () => {
  read.mockResolvedValue({ etag: '"draft"', data: { revision: 'draft', publication: null } })
  await open('Сайт не опубликован')
  const story = 'Наша история. '.repeat(80).trim()
  fireEvent.change(screen.getByLabelText('Заголовок страницы'), { target: { value: 'Летний день' } })
  fireEvent.change(screen.getByLabelText('Текст страницы'), { target: { value: story } })
  const preview = screen.getByRole('region', { name: 'Предпросмотр сайта' })
  expect(preview.textContent).toContain(story)
  expect(preview.textContent).toContain('Если личного приглашения пока нет, попросите пару прислать его вам.')
  expect(preview.querySelector('time, a, button, form')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Показать QR' })).toBeNull()
  expect(publish).not.toHaveBeenCalled()
  expect(renderQr).not.toHaveBeenCalled()
})

it('clears a displayed QR when the wedding screen loses focus', async () => {
  await open()
  expect(screen.getByText('Общий QR-код сайта свадьбы. Для ответа нужно личное приглашение.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Показать QR' }))
  await screen.findByRole('img', { name: 'QR-код сайта свадьбы' })
  expect(renderQr).toHaveBeenCalledWith(site.publication.url)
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
  expect(screen.queryByText(/Общий QR-код сайта свадьбы/)).toBeNull()
  expect(screen.queryByText('Весенний день')).toBeNull()
})
