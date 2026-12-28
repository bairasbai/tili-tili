// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Speech from '@/pages/Speech'
import { saveTokens } from './api/client'
import { setI18nLang } from './i18n'

const download = vi.hoisted(() => vi.fn<(options: { title: string; body: string; isCurrent: () => boolean }) => Promise<boolean>>())
vi.mock('./localPdf', () => ({ downloadTextPdf: download }))

beforeEach(() => {
  localStorage.clear()
  download.mockReset().mockResolvedValue(true)
})
afterEach(() => { cleanup(); setI18nLang('ru'); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

function open() {
  render(<MemoryRouter initialEntries={['/tools/speech']}><Speech /></MemoryRouter>)
}

it('keeps the drafts separate for each speaker and assembles written paragraphs', async () => {
  open()
  const rehearsal = screen.getByRole('button', { name: 'Телесуфлёр' }) as HTMLButtonElement
  expect(rehearsal.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Как вы познакомились'), { target: { value: 'Мы встретились летом' } })
  fireEvent.change(screen.getByLabelText('Что вы обещаете друг другу'), { target: { value: 'Обещаю быть рядом' } })
  expect(screen.getByText('Примерно 3 сек. при темпе 120 слов в минуту.')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Родители' }))
  expect(rehearsal.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Ваше пожелание'), { target: { value: 'Цените каждый день' } })
  fireEvent.click(screen.getByRole('radio', { name: 'Друзья и свидетели' }))
  expect((screen.getByLabelText('Ваше пожелание') as HTMLTextAreaElement).value).toBe('')
  fireEvent.click(screen.getByRole('radio', { name: 'Жених' }))
  expect((screen.getByLabelText('Как вы познакомились') as HTMLTextAreaElement).value).toBe('')
  fireEvent.click(screen.getByRole('radio', { name: 'Невеста' }))
  fireEvent.click(rehearsal)
  const dialog = await screen.findByRole('dialog', { name: 'Телесуфлёр' })
  expect(within(dialog).getByRole('region', { name: 'Текст для репетиции' }).textContent)
    .toBe('Мы встретились летом\n\nОбещаю быть рядом')
  fireEvent.keyDown(dialog, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(rehearsal))
})

it('downloads plain text and cancels an old PDF when the text changes', async () => {
  setI18nLang('en')
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  download.mockImplementationOnce(async ({ isCurrent }) => { await pending; return isCurrent() })
  open()
  const field = screen.getByLabelText('How you met')
  const button = screen.getByRole('button', { name: 'Download text as PDF' })
  fireEvent.change(field, { target: { value: '<strong>just text</strong>' } })
  fireEvent.click(button)
  await waitFor(() => expect(download).toHaveBeenCalledOnce())
  const first = download.mock.calls[0][0]
  expect(first).toMatchObject({ title: 'Vow', body: '<strong>just text</strong>', filename: 'tili-speech.pdf' })
  fireEvent.change(field, { target: { value: 'A new draft' } })
  expect(first.isCurrent()).toBe(false)
  finish()
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button)
  await waitFor(() => expect(download).toHaveBeenCalledTimes(2))
  expect(download.mock.calls[1][0].body).toBe('A new draft')
})

it('warns before leaving and exports only the selected speech after rehearsal', async () => {
  const record = 'Александра-Елизавета Константинопольская ' + 'ДлиннаяФамилия'.repeat(12)
  render(<MemoryRouter initialEntries={['/tools/speech']}><Routes>
    <Route path="/tools/speech" element={<Speech />} />
    <Route path="/us" element={<h1>Профиль</h1>} />
  </Routes></MemoryRouter>)
  fireEvent.change(screen.getByLabelText('Как вы познакомились'), { target: { value: 'Начало невесты' } })
  fireEvent.click(screen.getByRole('radio', { name: 'Жених' }))
  const field = screen.getByLabelText('Как вы познакомились')
  field.focus()
  fireEvent.change(field, { target: { value: record } })
  fireEvent.click(screen.getByRole('button', { name: 'Телесуфлёр' }))
  const prompter = await screen.findByRole('dialog', { name: 'Телесуфлёр' })
  expect(within(prompter).getByRole('region').textContent).toBe(record)
  fireEvent.click(within(prompter).getByRole('button', { name: 'Вернуться к тексту' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: 'Скачать текст в PDF' }))
  await waitFor(() => expect(download.mock.calls[0]?.[0].body).toBe(record))
  fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
  const warning = await screen.findByRole('alertdialog', { name: 'Черновик речи не скачан' })
  expect(within(warning).getByText('Клятва · Жених')).toBeTruthy()
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)

  const create = vi.fn(() => 'blob:long-speech-test')
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL { static createObjectURL = create; static revokeObjectURL = revoke })
  const parts: BlobPart[] = []
  vi.stubGlobal('Blob', class extends Blob {
    constructor(chunks: BlobPart[], options?: BlobPropertyBag) { super(chunks, options); parts.push(...chunks) }
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  vi.useFakeTimers()
  fireEvent.click(within(warning).getByRole('button', { name: 'Скачать TXT' }))
  expect(parts).toEqual([record])
  vi.advanceTimersByTime(1000)
  expect(revoke).toHaveBeenCalledWith('blob:long-speech-test')
  vi.useRealTimers()

  fireEvent.click(within(warning).getByRole('button', { name: 'Продолжить редактирование' }))
  await waitFor(() => expect(document.activeElement).toBe(field))
  expect(field).toHaveProperty('value', record)
  fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Выйти из редактора' }))
  expect(await screen.findByRole('heading', { name: 'Профиль' })).toBeTruthy()
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
})

it('clears private draft text when the session changes', async () => {
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  download.mockImplementationOnce(async ({ isCurrent }) => { await pending; return isCurrent() })
  saveTokens({ accessToken: 'a', refreshToken: 'r' })
  open()
  fireEvent.change(screen.getByLabelText('Как вы познакомились'), { target: { value: 'Личный текст' } })
  expect((screen.getByLabelText('Как вы познакомились') as HTMLTextAreaElement).value).toBe('Личный текст')
  fireEvent.click(screen.getByRole('button', { name: 'Скачать текст в PDF' }))
  await waitFor(() => expect(download).toHaveBeenCalledOnce())
  await act(async () => { saveTokens(null) })
  await waitFor(() => expect((screen.getByLabelText('Как вы познакомились') as HTMLTextAreaElement).value).toBe(''))
  expect(download.mock.calls[0][0].isCurrent()).toBe(false)
  await act(async () => { finish() })
})

it('exports Unicode as TXT and excludes punctuation-only tokens from the estimate', () => {
  vi.useFakeTimers()
  const create = vi.fn(() => 'blob:speech-test')
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL { static createObjectURL = create; static revokeObjectURL = revoke })
  const parts: BlobPart[] = []
  vi.stubGlobal('Blob', class extends Blob {
    constructor(chunks: BlobPart[], options?: BlobPropertyBag) { super(chunks, options); parts.push(...chunks) }
  })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe('tili-speech.txt')
  })
  open()
  fireEvent.change(screen.getByLabelText('Как вы познакомились'), { target: { value: 'Я — рядом. 💖' } })
  expect(screen.getByText('Примерно 1 сек. при темпе 120 слов в минуту.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Скачать TXT' }))
  expect(parts).toEqual(['Я — рядом. 💖'])
  expect(click).toHaveBeenCalledOnce()
  vi.runAllTimers()
  expect(revoke).toHaveBeenCalledWith('blob:speech-test')
})
