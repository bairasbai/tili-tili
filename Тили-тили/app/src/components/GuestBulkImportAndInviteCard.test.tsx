// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, saveTokens } from '@/lib/api/client'
import { GUEST_IMPORT_FILE_MAX, parseBulkGuestList, previewBulkGuests } from '@/lib/guestBulkImport'
import { GuestBulkImportAndInviteCard } from './GuestBulkImportAndInviteCard'

type Props = ComponentProps<typeof GuestBulkImportAndInviteCard>
type Receipt = Awaited<ReturnType<Props['onImport']>>

beforeEach(() => {
  saveTokens({ accessToken: 'couple-a', refreshToken: 'a' })
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
})
afterEach(() => {
  cleanup()
  saveTokens(null)
  localStorage.removeItem('tt_wedding_id')
  vi.restoreAllMocks()
})

function props(overrides: Partial<Props> = {}): Props {
  return { weddingId: 'w1', guests: [], canImportPhone: true, onImport: vi.fn(), onClose: vi.fn(), ...overrides }
}

const area = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Список гостей' })
const selectFile = (file: File) => fireEvent.change(screen.getByLabelText('Выбрать CSV или TXT'), { target: { files: [file] } })
const paste = (value: string) => fireEvent.change(area(), { target: { value } })
const submit = (name = 'Добавить 1 гостя') => fireEvent.click(screen.getByRole('button', { name }))
const imported: Receipt = { created: [{ id: 'g1', name: 'Анна' }], skipped: [] }

it('parses spreadsheet quoting, CRLF, BOM and duplicate phones, preserving the plain-text list format', () => {
  const draft = parseBulkGuestList('\uFEFFТелефон;Имя;+1\r\n8 917 000-11-22;"Аня; Петрова";да\r\n;"Иван ""Друг""\r\nИванов";нет\r\n+79170001122;Марк;0')
  expect(draft.rows.map(row => [row.name, row.phone, row.plusOne])).toEqual([
    ['Аня; Петрова', '8 917 000-11-22', true],
    ['Иван "Друг" Иванов', undefined, false],
    ['Марк', '+79170001122', false],
  ])
  expect(previewBulkGuests(draft.rows, [{ name: '  ИВАН "Друг"   ИВАНОВ  ' }], true).map(row => row.duplicate)).toEqual([false, true, true])
  const plain = parseBulkGuestList('1. Анна, +1\r2) Марк\n• Лиза\t89171112233')
  expect(plain.rows.map(row => [row.name, row.plusOne])).toEqual([['Анна', true], ['Марк', false], ['Лиза', false]])
})

it('blocks unknown or duplicate CSV columns and malformed quoting before submission', () => {
  const onImport = vi.fn<Props['onImport']>()
  render(<GuestBulkImportAndInviteCard {...props({ onImport })} />)
  for (const value of [
    'Имя;Телефон;Сторона;Ограничения\nАня;;Невеста;Особое меню',
    'Аня;;Невеста;Особое меню',
    'Имя;Имя\nАня;Иван',
  ]) {
    paste(value)
    expect(screen.getByRole('alert').textContent).toContain('Удалите лишние или повторяющиеся столбцы')
    submit('Добавить 0 гостей')
  }
  paste('Имя,Телефон\n"Аня,9171112233')
  expect(screen.getByRole('alert').textContent).toContain('Проверьте разделители и кавычки')
  expect(onImport).not.toHaveBeenCalled()
})

it.each([true, false])('does not import a phone as a guest name (may import phones: %s)', async canImportPhone => {
  const onImport = vi.fn<Props['onImport']>()
  render(<GuestBulkImportAndInviteCard {...props({ onImport, canImportPhone })} />)
  selectFile(new File(['Телефон\n+79170001111'], 'phone-column.csv'))
  expect((await screen.findByRole('alert')).textContent).toBe('Добавьте в CSV столбец «Имя».')
  submit('Добавить 0 гостей')
  selectFile(new File(['+79170001111'], 'phone-only.csv'))
  await screen.findByText('нет имени')
  submit('Добавить 0 гостей')
  expect(onImport).not.toHaveBeenCalled()
})

it('reads a local CSV and uses the one server result before enabling the invitations shortcut', async () => {
  let settle!: (result: Receipt) => void
  const onImport = vi.fn<Props['onImport']>((_, assertCurrent) => {
    assertCurrent()
    return new Promise<Receipt>(resolve => { settle = resolve })
  })
  const onInvitations = vi.fn()
  render(<GuestBulkImportAndInviteCard {...props({ onImport, onInvitations, guests: [{ name: 'Марк' }] })} />)
  selectFile(new File(['Имя;Телефон;+1\n"Анна, Петрова";9171112233;да\nМарк;;нет'], 'guest.csv'))
  await screen.findByText('Анна, Петрова · 9171112233 · с +1')
  expect(screen.getByText('уже в списке')).toBeTruthy()
  const button = screen.getByRole('button', { name: 'Добавить 1 гостя' })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(onImport).toHaveBeenCalledExactlyOnceWith([{ name: 'Анна, Петрова', phone: '9171112233', plusOne: true }], expect.any(Function))
  expect(screen.queryByText('Добавлено 1 · пропущено 0')).toBeNull()
  expect(screen.queryByText('К именным приглашениям')).toBeNull()
  await act(async () => settle(imported))
  expect(screen.getByRole('status').textContent).toContain('Добавлено 1 · пропущено 0')
  fireEvent.click(screen.getByRole('button', { name: 'К именным приглашениям' }))
  expect(onInvitations).toHaveBeenCalledOnce()
  expect(localStorage.getItem('bulk_guest_invites')).toBeNull()
})

it('rejects an oversized file and retires file reads when the input is edited', async () => {
  render(<GuestBulkImportAndInviteCard {...props()} />)
  selectFile(new File([new Uint8Array(GUEST_IMPORT_FILE_MAX + 1)], 'guest.csv'))
  expect(screen.getByRole('alert').textContent).toContain('256 КиБ')
  const readFile = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer').mockImplementation(() => undefined)
  selectFile(new File(['Анна'], 'guest.txt'))
  expect(screen.getByRole('status').textContent).toBe('Читаем файл…')
  paste('Мария')
  const late = readFile.mock.contexts[0] as FileReader
  Object.defineProperty(late, 'result', { value: new TextEncoder().encode('Анна').buffer })
  await act(async () => { late.dispatchEvent(new Event('loadend')) })
  expect(area().value).toBe('Мария')
  expect(screen.queryByRole('status')).toBeNull()
})

it('keeps restricted and invalid rows while adding the eligible guest', async () => {
  const onImport = vi.fn<Props['onImport']>().mockResolvedValue(imported)
  render(<GuestBulkImportAndInviteCard {...props({ onImport, canImportPhone: false })} />)
  paste('Имя;Телефон;+1\nАнна;;да\nИван;9171234567;нет\nОльга;;несколько')
  expect(screen.getByText('Телефоны может импортировать только пара')).toBeTruthy()
  expect(screen.getByText('Проверьте значение «+1»')).toBeTruthy()
  submit()
  await screen.findByText('Добавлено 1 · пропущено 0')
  expect(onImport).toHaveBeenCalledExactlyOnceWith([{ name: 'Анна', plusOne: true }], expect.any(Function))
  expect(area().value).toBe('Имя;Телефон;+1\nИван;9171234567;нет\nОльга;;несколько')
})

it('keeps unrecognized fields for correction while still supporting phone-first lists', async () => {
  const onImport = vi.fn<Props['onImport']>().mockResolvedValue(imported)
  render(<GuestBulkImportAndInviteCard {...props({ onImport })} />)
  const rejected = 'Анна, стол жениха\nИван, 89170001122, 89170001133\nМария, Невеста 89170001122'
  paste(`${rejected}\n8 917 000-11-44; Борис, +1`)
  expect(screen.getAllByText('Проверьте лишние поля в строке')).toHaveLength(3)
  submit()
  await screen.findByText('Добавлено 1 · пропущено 0')
  expect(onImport).toHaveBeenCalledExactlyOnceWith([{ name: 'Борис', phone: '8 917 000-11-44', plusOne: true }], expect.any(Function))
  expect(area().value).toBe(rejected)
})

it('shows a server refusal and withholds the receipt when the response is malformed', async () => {
  const onImport = vi.fn<Props['onImport']>()
    .mockRejectedValueOnce(new ApiError('http', 403, 'consent_outdated', 'Подтвердите новую редакцию соглашения'))
    .mockResolvedValueOnce({ created: [], skipped: [] })
  render(<GuestBulkImportAndInviteCard {...props({ onImport, onInvitations: vi.fn() })} />)
  paste('Анна')
  submit()
  expect((await screen.findByRole('alert')).textContent).toBe('Подтвердите новую редакцию соглашения')
  submit()
  expect((await screen.findByRole('alert')).textContent).toBe('Что-то пошло не так')
  expect(area().value).toBe('Анна')
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText('К именным приглашениям')).toBeNull()
})

it.each(['close', 'wedding', 'session', 'role'])('invalidates an in-flight import on %s', async change => {
  let settle!: (result: Receipt) => void
  const onImport = vi.fn<Props['onImport']>(() => new Promise(resolve => { settle = resolve }))
  const onInvitations = vi.fn()
  const original = props({ onImport, onInvitations })
  const view = render(<GuestBulkImportAndInviteCard {...original} />)
  paste('Анна')
  submit()
  const assertCurrent = onImport.mock.calls[0]![1]
  if (change === 'close') {
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    view.unmount()
  } else if (change === 'wedding') {
    localStorage.setItem('tt_wedding_id', JSON.stringify('w2'))
    view.rerender(<GuestBulkImportAndInviteCard {...original} weddingId="w2" />)
  } else if (change === 'role') {
    view.rerender(<GuestBulkImportAndInviteCard {...original} canImportPhone={false} />)
  } else {
    act(() => saveTokens({ accessToken: 'couple-b', refreshToken: 'b' }))
  }
  expect(assertCurrent).toThrow()
  await act(async () => settle(imported))
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText('К именным приглашениям')).toBeNull()
  if (change !== 'close') expect(area().value).toBe('')
})
