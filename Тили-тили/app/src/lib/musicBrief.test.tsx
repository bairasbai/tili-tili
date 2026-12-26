// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MusicBriefCard } from '@/components/MusicBriefCard'
import { saveTokens } from './api/client'
import { setI18nLang } from './i18n'
import { musicBriefBody, musicBriefKey, parseMusicBrief } from './musicBrief'

const renderPdf = vi.hoisted(() => vi.fn<(options: {
  beforeDownload: () => Promise<unknown>; isCurrent: () => boolean;
}) => Promise<boolean>>())
vi.mock('@/lib/localPdf', () => ({ downloadTextPdf: renderPdf }))

function session(userId: string, weddingId = 'w1') {
  localStorage.setItem('tt_wedding_id', JSON.stringify(weddingId))
  saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: userId, sid: 'synthetic' }))}.signature`, refreshToken: 'synthetic' })
}

function open() { fireEvent.click(screen.getByText('Музыкальный бриф для DJ и ведущего')) }

function add(label: string, track: string) {
  const input = screen.getByRole('textbox', { name: label })
  fireEvent.change(input, { target: { value: track } })
  fireEvent.submit(input.closest('form')!)
}

afterEach(() => {
  cleanup()
  saveTokens(null)
  localStorage.clear()
  setI18nLang('ru')
  renderPdf.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('restores both lists, preserves host notes and isolates accounts and weddings', () => {
  session('a')
  const view = render(<MusicBriefCard weddingId="w1" refreshing={false} />)
  open()
  // The mounted planner keeps its wedding even if another tab changes the remembered one.
  localStorage.setItem('tt_wedding_id', JSON.stringify('selected-in-another-tab'))
  add('Трек для списка «Включить»', 'Песня А')
  add('Трек для списка «Включить»', 'Песня А')
  add('Трек для списка «Не включать»', 'Песня Б')
  fireEvent.change(screen.getByRole('textbox', { name: 'Пожелания ведущему' }), { target: { value: 'Без конкурсов' } })
  expect(parseMusicBrief(localStorage.getItem(musicBriefKey('a', 'w1')))).toEqual({ play: ['Песня А'], skip: ['Песня Б'], notes: 'Без конкурсов' })
  act(() => session('b'))
  open()
  expect(screen.queryByText('Песня А')).toBeNull()
  act(() => session('a', 'w2'))
  view.rerender(<MusicBriefCard weddingId="w2" refreshing={false} />)
  open()
  expect(screen.queryByText('Песня Б')).toBeNull()
  act(() => session('a'))
  view.rerender(<MusicBriefCard weddingId="w1" refreshing={false} />)
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Удалить трек. Песня Б' }))
  fireEvent.click(screen.getByRole('button', { name: 'Удалить. Песня Б' }))
  expect(parseMusicBrief(localStorage.getItem(musicBriefKey('a', 'w1')))).toEqual({ play: ['Песня А'], skip: [], notes: 'Без конкурсов' })
})

it('asks before removing a local music track, and cancellation keeps the draft', () => {
  session('a')
  render(<MusicBriefCard weddingId="w1" refreshing={false} />)
  open()
  add('Трек для списка «Включить»', 'Тест А')
  add('Трек для списка «Включить»', 'Тест Б')
  const key = musicBriefKey('a', 'w1')
  const before = localStorage.getItem(key)
  const opener = screen.getByRole('button', { name: 'Удалить трек. Тест А' })
  fireEvent.click(opener)
  expect(localStorage.getItem(key)).toBe(before)
  const cancel = screen.getByRole('button', { name: 'Отмена. Тест А' })
  expect(document.activeElement).toBe(cancel)
  fireEvent.click(cancel)
  expect(document.activeElement).toBe(opener)
  expect(localStorage.getItem(key)).toBe(before)
  fireEvent.click(opener)
  fireEvent.keyDown(screen.getByRole('button', { name: 'Отмена. Тест А' }), { key: 'Escape' })
  expect(document.activeElement).toBe(opener)
  expect(localStorage.getItem(key)).toBe(before)
  fireEvent.click(opener)
  opener.focus()
  expect(document.activeElement).toBe(opener)
  fireEvent.keyDown(opener, { key: 'Escape' })
  expect(screen.queryByRole('button', { name: 'Удалить. Тест А' })).toBeNull()
  expect(document.activeElement).toBe(opener)
  expect(localStorage.getItem(key)).toBe(before)
  fireEvent.click(opener)
  fireEvent.click(screen.getByRole('button', { name: 'Удалить. Тест А' }))
  expect(parseMusicBrief(localStorage.getItem(key)).play).toEqual(['Тест Б'])
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Трек для списка «Включить»' }))
})

it('does not replace the form with malformed storage and formats the PDF locally', () => {
  const draft = parseMusicBrief('{"play":[" Song ",42,"Song",{}],"skip":["Pause"],"notes":" Music cue "}')
  expect(draft).toEqual({ play: ['Song'], skip: ['Pause'], notes: ' Music cue ' })
  expect(parseMusicBrief('{')).toEqual({ play: [], skip: [], notes: '' })
  setI18nLang('en')
  expect(musicBriefBody(draft)).toBe('Must-play tracks\n1. Song\n\nDo-not-play tracks\n1. Pause\n\nNotes for the host\nMusic cue')
})

it('keeps the active draft in memory if device storage refuses writes', () => {
  session('a')
  const setItem = Storage.prototype.setItem
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key.startsWith('tt_music_brief:')) throw new DOMException('Storage disabled', 'QuotaExceededError')
    setItem.call(this, key, value)
  })
  render(<MusicBriefCard weddingId="w1" refreshing={false} />)
  open()
  add('Трек для списка «Включить»', 'Песня А')
  add('Трек для списка «Не включать»', 'Песня Б')
  expect(screen.getByText('Песня А')).toBeTruthy()
  expect(screen.getByText('Песня Б')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('Хранилище недоступно')
})

it('checks timeline access before PDF generation and reports a refusal', async () => {
  session('a')
  const request = vi.fn(async (path: string) => {
    expect(path).toBe('/api/weddings/w1/timeline')
    return new Response(JSON.stringify({ code: 'forbidden', message: 'No access' }), { status: 403 })
  })
  vi.stubGlobal('fetch', request)
  render(<MusicBriefCard weddingId="w1" refreshing={false} />)
  open()
  add('Трек для списка «Включить»', 'Песня А')
  localStorage.setItem('tt_wedding_id', JSON.stringify('selected-in-another-tab'))
  fireEvent.click(screen.getByRole('button', { name: 'Скачать музыкальный бриф в PDF' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Не удалось сохранить PDF'))
  expect(request).toHaveBeenCalledTimes(1)
  expect(renderPdf).not.toHaveBeenCalled()
})

it('retires a PDF when a second access check fails or another tab changes the draft before the click', async () => {
  session('a')
  const denied = () => new Response(JSON.stringify({ code: 'forbidden', message: 'No access' }), { status: 403 })
  const allowed = () => Response.json([])
  const request = vi.fn(async () => allowed()).mockImplementationOnce(async () => allowed()).mockImplementationOnce(async () => denied())
  vi.stubGlobal('fetch', request)
  const click = vi.fn()
  renderPdf.mockImplementationOnce(async ({ beforeDownload, isCurrent }) => {
    await beforeDownload()
    if (isCurrent()) click()
    return isCurrent()
  }).mockImplementationOnce(async ({ beforeDownload, isCurrent }) => {
    await beforeDownload()
    localStorage.setItem(musicBriefKey('a', 'w1'), JSON.stringify({ play: ['Новый трек'], skip: [], notes: '' }))
    if (isCurrent()) click()
    return isCurrent()
  })
  render(<MusicBriefCard weddingId="w1" refreshing={false} />)
  open()
  add('Трек для списка «Включить»', 'Песня А')
  const button = () => screen.getByRole('button', { name: 'Скачать музыкальный бриф в PDF' })
  fireEvent.click(button())
  await screen.findByRole('alert')
  expect(request).toHaveBeenCalledTimes(2)
  expect(click).not.toHaveBeenCalled()
  fireEvent.click(button())
  await waitFor(() => expect(request).toHaveBeenCalledTimes(4))
  expect(await renderPdf.mock.results[1]?.value).toBe(false)
  expect(click).not.toHaveBeenCalled()
})
