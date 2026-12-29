// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { setI18nLang } from '@/lib/i18n'
import { ApiError } from '@/lib/api/client'
import type { ReceivedGift } from '@/lib/api/receivedGifts'
import { ReceivedGifts } from './ReceivedGifts'

const { read, save, copy } = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), copy: vi.fn() }))
vi.mock('@/lib/api/receivedGifts', () => ({ getReceivedGifts: read, saveReceivedGift: save }))
vi.mock('@/lib/utils', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/utils')>(), copyText: copy }))

const blank = { items: [], cash: null, knownCashCount: 0, activeCount: 0, thankedCount: 0 }
const entry: ReceivedGift = { id: 'gift-1', version: 1, giverName: 'Синтетический даритель', giftName: 'Книга',
  cash: { currency: 'RUB', amount: 12345 }, thanked: false, archived: false, recordedAt: '2026-12-03T06:00:00Z' }
const filled = { items: [entry], cash: entry.cash, knownCashCount: 1, activeCount: 1, thankedCount: 0 }
const paint = (checkingAccess = false) => <MemoryRouter><ReceivedGifts weddingId="wedding" checkingAccess={checkingAccess} /></MemoryRouter>
const reveal = () => fireEvent.click(screen.getByRole('button', { name: 'Полученные подарки' }))

beforeEach(() => {
  setI18nLang('ru')
  localStorage.clear()
  read.mockReset().mockResolvedValue(blank)
  save.mockReset()
  copy.mockReset().mockResolvedValue(true)
})
afterEach(cleanup)

it('keeps draft, identity and repeat key across collapse and an unconfirmed save', async () => {
  render(paint())
  expect(read).not.toHaveBeenCalled()
  reveal()
  fireEvent.click(await screen.findByRole('button', { name: 'Записать подарок' }))
  const giver = screen.getByRole('textbox', { name: 'От кого подарок' })
  expect(document.activeElement).toBe(giver)
  fireEvent.change(giver, { target: { value: entry.giverName } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Сумма конверта в рублях' }), { target: { value: '123,45' } })
  let reject!: (reason: Error) => void
  save.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
  const submit = screen.getByRole('button', { name: 'Сохранить подарок' })
  submit.focus()
  fireEvent.click(submit)
  reveal()
  reveal()
  expect(screen.getByRole('textbox', { name: 'От кого подарок' })).toBe(giver)
  expect((submit as HTMLButtonElement).disabled).toBe(true)
  await act(async () => reject(new ApiError('http', 502, 'missing_gift_receipt', 'Запись не подтверждена. Обновите список или повторите сохранение.')))
  await screen.findByRole('alert')
  expect((giver as HTMLInputElement).value).toBe(entry.giverName)
  save.mockResolvedValueOnce(entry)
  read.mockResolvedValue(filled)
  fireEvent.click(submit)
  const status = await screen.findByText('Запись о подарке сохранена')
  expect(document.activeElement).toBe(status)
  expect(await screen.findByText('123,45 ₽')).toBeTruthy()
  expect(screen.getByText('Книга · 123,45 ₽')).toBeTruthy()
  expect(save).toHaveBeenCalledTimes(2)
  expect(save.mock.calls[0].slice(0, 3)).toEqual(save.mock.calls[1].slice(0, 3))
  expect(save.mock.calls[1][2]).toMatchObject({ cash: { currency: 'RUB', amount: 12345 }, thanked: false })
})

it('cancels a late copy during access refresh and waits for the new authorized list', async () => {
  read.mockResolvedValue(filled)
  const ui = render(paint())
  reveal()
  const copyButton = await screen.findByRole('button', { name: 'Скопировать благодарность' })
  let resolve!: (value: typeof filled) => void
  read.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  fireEvent.click(copyButton)
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  ui.rerender(paint(true))
  await act(async () => resolve(filled))
  expect(copy).not.toHaveBeenCalled()
  expect(screen.queryByText(entry.giverName)).toBeNull()
  read.mockResolvedValue(blank)
  ui.rerender(paint())
  expect(await screen.findByText('Полученные подарки пока не записаны')).toBeTruthy()
  expect(screen.queryByText(entry.giverName)).toBeNull()
})

it('distinguishes two gifts from the same giver and identifies only the selected entry after copying', async () => {
  const other = { ...entry, id: 'gift-2', giftName: 'Чайник', cash: null }
  read.mockResolvedValue({ ...filled, activeCount: 2, items: [entry, other] })
  render(paint())
  reveal()
  const edit = await screen.findByRole('button', { name: 'Редактировать', description: /Чайник/ })
  fireEvent.click(edit)
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Что подарили' }).value).toBe('Чайник')
  fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
  expect(document.activeElement).toBe(edit)
  fireEvent.click(screen.getByRole('button', { name: 'Скопировать благодарность', description: /Чайник/ }))
  const status = await screen.findByRole('status')
  expect(status.textContent).toContain('Синтетический даритель · Чайник')
  expect(status.textContent).not.toContain('Книга')
  expect(copy).toHaveBeenCalledTimes(1)
  expect(copy.mock.calls[0][0]).toBe('Спасибо за подарок и за то, что разделили с нами этот день!')
  expect(save).not.toHaveBeenCalled()
})

it('copies a neutral note without changing the record', async () => {
  read.mockResolvedValue(filled)
  render(paint())
  reveal()
  fireEvent.click(await screen.findByRole('button', { name: 'Скопировать благодарность' }))
  expect(await screen.findByText('Текст благодарности скопирован')).toBeTruthy()
  expect(copy.mock.calls[0][0]).toBe('Спасибо за подарок и за то, что разделили с нами этот день!')
  expect(save).not.toHaveBeenCalled()
})
