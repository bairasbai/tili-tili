// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setI18nLang } from '@/lib/i18n'
import { ApiError } from '@/lib/api/client'
import { VendorProfileShare } from './VendorProfileShare'

const { profile, copy, qr, session } = vi.hoisted(() => ({
  profile: vi.fn(), copy: vi.fn(), qr: vi.fn(), session: { current: true },
}))
vi.mock('@/lib/api/vendor', () => ({ getVendorProfile: profile }))
vi.mock('@/lib/utils', () => ({ copyText: copy }))
vi.mock('@/lib/qrPng', () => ({ loadQrPngRenderer: async () => qr }))
vi.mock('@/lib/useLegacyActionScope', () => ({
  useLegacySessionKey: (scope: string) => scope,
  useLegacyActionScope: () => () => ({ isCurrent: () => session.current, assertCurrent: () => {
    if (!session.current) throw new Error('session changed')
  } }),
}))

const props = { vendorId: 'vendor-id', published: true, blocked: false, online: true }
const confirmed = { id: props.vendorId, published: true, blocked: false }
const url = `${window.location.origin}/vendor/${props.vendorId}`

beforeEach(() => {
  profile.mockReset().mockResolvedValue(confirmed)
  copy.mockReset().mockResolvedValue(true)
  qr.mockReset().mockReturnValue('data:image/png;base64,preview')
  session.current = true
  setI18nLang('ru')
})
afterEach(cleanup)

function open() {
  screen.getByText('Ссылка на анкету и ответы парам', { selector: 'summary' }).closest('details')!.open = true
}

it('shows QR and copies the canonical link only after reading the active profile', async () => {
  render(<VendorProfileShare {...props} />)
  open()
  expect(screen.queryByLabelText('Ссылка на опубликованную анкету')).toBeNull()
  expect(profile).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Показать QR' }))
  expect(await screen.findByRole('img', { name: 'QR опубликованной анкеты' })).toBeTruthy()
  expect(screen.getByLabelText('Ссылка на опубликованную анкету')).toHaveProperty('value', url)
  expect(profile).toHaveBeenCalledTimes(1)
  expect(qr).toHaveBeenCalledWith(url)
  fireEvent.click(screen.getByRole('button', { name: 'Скопировать ссылку' }))
  expect(await screen.findByText('Скопировано')).toBeTruthy()
  expect(profile).toHaveBeenCalledTimes(2)
  expect(copy).toHaveBeenCalledExactlyOnceWith(url)
})

it('revokes visible sharing when a later read finds an unpublished profile and supports explicit refresh', async () => {
  render(<VendorProfileShare {...props} />)
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Показать QR' }))
  await screen.findByRole('img')
  profile.mockResolvedValueOnce({ ...confirmed, published: false })
  const download = screen.getByRole('button', { name: 'Скачать QR в PNG' })
  download.focus()
  fireEvent.click(download)
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Анкета подрядчика недоступна')
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByLabelText('Ссылка на опубликованную анкету')).toBeNull()
  expect(document.activeElement).toBe(screen.getByText('Ссылка на анкету и ответы парам', { selector: 'summary' }))
  fireEvent.click(screen.getByRole('button', { name: 'Обновить статус анкеты' }))
  expect(await screen.findByRole('button', { name: 'Скопировать ссылку' })).toBeTruthy()
})

it('leaves profiles unpublished, blocked or offline out of sharing and reports a failed template copy', async () => {
  const view = render(<VendorProfileShare {...props} published={false} />)
  open()
  expect(screen.queryByRole('button', { name: 'Показать QR' })).toBeNull()
  copy.mockResolvedValueOnce(false)
  fireEvent.click(screen.getByRole('button', { name: 'Скопировать ответ · Уточнить дату и формат' }))
  expect((await screen.findByRole('alert')).textContent).toContain('скопируйте вручную')
  expect(copy.mock.calls[0]?.[0]).toContain('Я проверю доступность')
  view.rerender(<VendorProfileShare {...props} blocked />)
  open()
  expect(screen.queryByLabelText('Ссылка на опубликованную анкету')).toBeNull()
  view.rerender(<VendorProfileShare {...props} online={false} />)
  open()
  expect(screen.queryByLabelText('Ссылка на опубликованную анкету')).toBeNull()
  expect(profile).not.toHaveBeenCalled()
})

it('returns focus to the QR toggle when a temporary server error removes the download', async () => {
  render(<VendorProfileShare {...props} />)
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Показать QR' }))
  await screen.findByRole('img')
  profile.mockRejectedValueOnce(new ApiError('http', 503, 'unavailable', 'Server offline'))
  const download = screen.getByRole('button', { name: 'Скачать QR в PNG' })
  download.focus()
  fireEvent.click(download)
  await screen.findByRole('alert')
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Показать QR' }))
})

it('does not complete a copy if the session changed while reading the profile', async () => {
  let respond!: (profile: typeof confirmed) => void
  profile.mockImplementationOnce(() => new Promise(resolve => { respond = resolve }))
  render(<VendorProfileShare {...props} />)
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Скопировать ссылку' }))
  await waitFor(() => expect(profile).toHaveBeenCalledOnce())
  session.current = false
  await act(async () => respond(confirmed))
  expect(copy).not.toHaveBeenCalled()
})
