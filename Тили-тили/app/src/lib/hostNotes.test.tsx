// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HostNotes } from '@/components/HostNotes'
import { saveTokens } from './api/client'
import { setI18nLang } from './i18n'

const mocks = vi.hoisted(() => ({ wedding: vi.fn(), pdf: vi.fn(), txt: vi.fn(), click: vi.fn(), revoke: vi.fn() }))
vi.mock('./api/weddingData', async importOriginal => ({ ...await importOriginal<object>(), getWedding: mocks.wedding }))
vi.mock('./localPdf', () => ({ downloadTextPdf: mocks.pdf, downloadPlainText: mocks.txt }))

const own = { id: 'w1', members: [{ role: 'couple', user: { id: 'u1' } }] }
const helper = { id: 'w1', members: [{ role: 'helper', user: { id: 'u1' } }] }

const simulatedDownload = async ({ beforeDownload, isCurrent }: { beforeDownload: () => Promise<unknown>; isCurrent: () => boolean }) => {
  if (!isCurrent()) return false
  await beforeDownload()
  if (isCurrent()) mocks.click()
  return isCurrent()
}

beforeEach(() => {
  mocks.wedding.mockResolvedValue(own)
  mocks.pdf.mockImplementation(simulatedDownload)
  mocks.txt.mockImplementation(simulatedDownload)
})
afterEach(() => { cleanup(); saveTokens(null); localStorage.clear(); vi.resetAllMocks(); setI18nLang('ru') })

function open(checking = false) {
  const minted = render(<HostNotes weddingId="w1" userId="u1" checking={checking} onAccessRevoked={mocks.revoke} />)
  fireEvent.click(screen.getByText('Памятка ведущему', { selector: 'summary' }))
  return minted
}

function add(name: string, note?: string, preference?: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Как представить гостя' }), { target: { value: name } })
  if (note) fireEvent.change(screen.getByRole('textbox', { name: 'Личная подсказка' }), { target: { value: note } })
  if (preference) fireEvent.change(screen.getByRole('combobox', { name: 'Приглашение к тосту' }), { target: { value: preference } })
  fireEvent.click(screen.getByRole('button', { name: 'Добавить гостя в памятку' }))
}

const download = () => screen.getByRole('button', { name: 'Скачать памятку ведущему в PDF' })

it('redacts private notes by default and exports the chosen note after two couple checks', async () => {
  open()
  add('Анна', 'Подсказка только для пары', 'ready')
  add('Илья', '<b>Показать ведущему</b>', 'decline')
  add('Ольга')
  const choices = screen.getAllByRole('checkbox', { name: 'Включить подсказку в скачанный файл' })
  expect(choices.every(choice => !(choice as HTMLInputElement).checked)).toBe(true)
  fireEvent.click(choices[1]!)
  fireEvent.click(download())
  await waitFor(() => expect(mocks.click).toHaveBeenCalledOnce())
  expect(mocks.wedding).toHaveBeenCalledTimes(2)
  const body = mocks.pdf.mock.calls[0]![0].body
  expect(body).toContain('Анна\nМожно пригласить к тосту')
  expect(body).toContain('Илья\nНе приглашать к тосту\n<b>Показать ведущему</b>')
  expect(body).toContain('Ольга\nУточнить перед тостом')
  expect(body).not.toContain('Подсказка только для пары')
  expect(document.querySelector('li b b')).toBeNull()
})

it('withholds the PDF when the role changed before generation or before the final download', async () => {
  mocks.wedding.mockResolvedValueOnce(helper).mockResolvedValueOnce(own).mockResolvedValueOnce(helper)
  const first = open()
  add('Анна')
  fireEvent.click(download())
  await waitFor(() => expect(mocks.revoke).toHaveBeenCalledTimes(1))
  expect(mocks.pdf).not.toHaveBeenCalled()
  expect(screen.queryByText('Анна')).toBeNull()
  first.unmount()
  open()
  add('Илья')
  fireEvent.click(download())
  await waitFor(() => expect(mocks.revoke).toHaveBeenCalledTimes(2))
  expect(mocks.pdf).toHaveBeenCalledOnce()
  expect(mocks.click).not.toHaveBeenCalled()
})

it('checks access for text twice and retains names and notes verbatim', async () => {
  open()
  add('李雷', 'Передать 🎤')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Включить подсказку в скачанный файл' }))
  fireEvent.click(screen.getByRole('button', { name: 'Скачать памятку ведущему в TXT' }))
  await waitFor(() => expect(mocks.click).toHaveBeenCalledOnce())
  expect(mocks.wedding).toHaveBeenCalledTimes(2)
  expect(mocks.txt.mock.calls[0]![0].text).toContain('李雷\nУточнить перед тостом\nПередать 🎤')
  expect(mocks.pdf).not.toHaveBeenCalled()
})

it('invalidates a pending PDF synchronously when the parallel text export confirms a role change', async () => {
  let finishPdf: () => void = () => {}
  const hold = new Promise<void>(resolve => { finishPdf = resolve })
  mocks.pdf.mockImplementationOnce(async ({ isCurrent }: { isCurrent: () => boolean }) => {
    await hold
    if (isCurrent()) mocks.click()
    return isCurrent()
  })
  mocks.wedding.mockResolvedValueOnce(own).mockResolvedValueOnce(helper)
  let pdfStillAllowed: boolean | undefined
  mocks.revoke.mockImplementationOnce(() => {
    pdfStillAllowed = mocks.pdf.mock.calls[0]![0].isCurrent()
    finishPdf()
  })
  open()
  add('Анна')
  fireEvent.click(download())
  await waitFor(() => expect(mocks.pdf).toHaveBeenCalledOnce())
  fireEvent.click(screen.getByRole('button', { name: 'Скачать памятку ведущему в TXT' }))
  await waitFor(() => expect(mocks.revoke).toHaveBeenCalledOnce())
  expect(pdfStillAllowed).toBe(false)
  await expect(mocks.pdf.mock.results[0]!.value).resolves.toBe(false)
  expect(mocks.click).not.toHaveBeenCalled()
})

it('verifies the wedding displayed in the tab when another tab selected a different one', async () => {
  saveTokens({ accessToken: `e30.${btoa(JSON.stringify({ sub: 'u1', sid: 's1' }))}.fixture`, refreshToken: 'fixture' })
  localStorage.setItem('tt_wedding_id', JSON.stringify('w2'))
  open()
  add('Анна')
  fireEvent.click(download())
  await waitFor(() => expect(mocks.click).toHaveBeenCalledOnce())
  expect(mocks.wedding.mock.calls.map(([id]) => id)).toEqual(['w1', 'w1'])
})

it('retains a focused draft across temporary access checks and returns focus after a deletion', () => {
  const { rerender } = open()
  add('Анна')
  const name = screen.getByRole('textbox', { name: 'Как представить гостя' })
  expect(document.activeElement).toBe(name)
  fireEvent.change(name, { target: { value: 'Илья' } })
  rerender(<HostNotes weddingId="w1" userId="u1" checking onAccessRevoked={mocks.revoke} />)
  expect(screen.queryByRole('textbox', { name: 'Как представить гостя' })).toBeNull()
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Памятка ведущему')
  rerender(<HostNotes weddingId="w1" userId="u1" checking={false} onAccessRevoked={mocks.revoke} />)
  expect(document.activeElement).toBe(name)
  expect(name).toHaveProperty('value', 'Илья')
  fireEvent.click(screen.getByRole('button', { name: 'Убрать из памятки Анна (1)' }))
  expect(screen.queryByRole('button', { name: 'Скачать памятку ведущему в PDF' })).toBeNull()
  expect(document.activeElement).toBe(name)
})

it('renders the English defaults with no assumption about a guest giving a toast', () => {
  setI18nLang('en')
  render(<HostNotes weddingId="w1" userId="u1" checking={false} onAccessRevoked={mocks.revoke} />)
  fireEvent.click(screen.getByText('Host briefing sheet', { selector: 'summary' }))
  expect(screen.getByRole('combobox', { name: 'Toast preference' })).toHaveProperty('value', 'ask')
  expect(screen.getByRole('button', { name: 'Add guest to briefing' })).toHaveProperty('disabled', true)
})
