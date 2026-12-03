// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WeddingMoodboard } from '@/components/WeddingMoodboard'
import { ApiError, saveTokens } from './api/client'
import { getNotes } from './api/notes'
import { setI18nLang } from './i18n'
import { readReferences, referenceStorageKey, referenceUrl } from './weddingMoodboard'

const mockWedding = vi.hoisted(() => vi.fn())
vi.mock('./api/weddingData', async original => ({ ...await original<object>(), getWedding: mockWedding }))

const token = (user = 'u1') => ({ accessToken: `e30.${btoa(JSON.stringify({ sub: user, sid: 's1' }))}.fixture`, refreshToken: `refresh-${user}` })
const role = (name: string) => ({ user: { id: 'u1' }, role: name })
const wedding = { id: 'w1', members: [role('couple')] }
const storage = referenceStorageKey('registered:["u1","s1"]', 'w1')
const image = 'https://photos.example.com/ref.jpg?width=800'

beforeEach(() => {
  saveTokens(token())
  mockWedding.mockResolvedValue(wedding)
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
})
afterEach(() => { cleanup(); saveTokens(null); sessionStorage.clear(); localStorage.clear(); vi.unstubAllGlobals(); mockWedding.mockReset(); setI18nLang('ru') })

it.each([
  'http://photos.example.com/a.jpg', 'https://me:secret@photos.example.com/a.jpg', 'https://photos.example.com:8443/a.jpg',
  'https://127.0.0.1/a.jpg', 'https://2130706433/a.jpg', 'https://[::1]/a.jpg', 'https://a.local/a.jpg',
  'https://photos.example.com/a.jpg?apiKey=private', 'https://photos.example.com/a.jpg?%74oken=private', 'javascript:void(0)',
])('rejects non-public or credential-bearing references %s', candidate => expect(referenceUrl(candidate)).toBeNull())

it('normalizes a public image URL and ignores bad persisted rows', () => {
  expect(referenceUrl(` ${image}#Discard `)).toBe(image)
  const known = { id: 'r1', category: 'decor', url: image, note: 'Тёплый свет' }
  const wrong = [{ ...known, id: 'x', category: 'unrecognized' }, { ...known, id: 'y', url: 'https://x.local/file' }]
  expect(readReferences(JSON.stringify([...wrong, known, known]))).toEqual([known])
  expect(readReferences('{broken')).toEqual([])
})

async function open() {
  const view = render(<WeddingMoodboard weddingId="w1" />)
  const summary = screen.getByText('Доска референсов', { selector: 'summary' })
  fireEvent.click(summary)
  const input = await screen.findByRole('textbox', { name: 'Ссылка на изображение' })
  return { ...view, summary, input }
}

function add(input: HTMLElement, url: string, note = 'Тёплый свет') {
  fireEvent.change(input, { target: { value: url } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Подпись к референсу' }), { target: { value: note } })
  fireEvent.click(screen.getByRole('button', { name: 'Добавить референс' }))
}

it('checks access on expansion and loads only the explicitly selected preview', async () => {
  const { input } = await open()
  expect(mockWedding).toHaveBeenCalledOnce()
  add(input, 'https://photos.example.com/a?accessToken=private')
  expect(screen.getByRole('alert').textContent).toContain('HTTPS')
  fireEvent.change(screen.getByRole('combobox', { name: 'Раздел референса' }), { target: { value: 'bouquet' } })
  add(input, image)
  const card = within(screen.getByRole('region', { name: 'Букет' }))
  expect(card.getByText('Тёплый свет')).toBeTruthy()
  expect(card.queryByRole('img')).toBeNull()
  expect(document.activeElement).toBe(input)
  const preview = card.getByRole('button', { name: 'Показать изображение' })
  preview.focus(); fireEvent.click(preview)
  const photo = card.getByRole('img', { name: 'Тёплый свет' })
  expect(photo.getAttribute('src')).toBe(image)
  expect(photo.getAttribute('referrerpolicy')).toBe('no-referrer')
  expect(photo.hasAttribute('crossorigin')).toBe(false)
  expect(document.activeElement).toBe(preview)
  fireEvent.error(photo)
  expect(card.getByRole('status').textContent).toContain('Изображение не загрузилось')
  expect(card.getByRole('link').getAttribute('rel')).toBe('noopener noreferrer')
})

it('restores the same-tab board with previews closed and removes one reference', async () => {
  const { input, unmount } = await open()
  add(input, image)
  fireEvent.click(screen.getByRole('button', { name: 'Показать изображение' }))
  expect(screen.getByRole('img')).toBeTruthy()
  unmount()
  await open()
  expect(screen.getByText('Тёплый свет')).toBeTruthy()
  expect(screen.queryByRole('img')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Удалить референс · Тёплый свет' }))
  expect(screen.queryByText('Тёплый свет')).toBeNull()
  expect(readReferences(sessionStorage.getItem(storage))).toEqual([])
})

it('blocks the detached account’s external actions before a cross-tab event is delivered', async () => {
  const { input } = await open()
  add(input, image)
  localStorage.setItem('tt_auth', JSON.stringify(token('u2')))
  fireEvent.click(screen.getByRole('button', { name: 'Показать изображение' }))
  expect(screen.queryByRole('img')).toBeNull()
  expect(fireEvent.click(screen.getByRole('link'))).toBe(false)
})

it('removes only the refused wedding’s draft on access denial and purges board drafts on sign-out', async () => {
  const { input } = await open()
  add(input, image)
  const elsewhere = referenceStorageKey('registered:["u1","s1"]', 'w2')
  sessionStorage.setItem(elsewhere, '[]')
  sessionStorage.setItem('unrelated-draft', 'keep')
  mockWedding.mockRejectedValueOnce(new ApiError('http', 403, 'forbidden', 'ACCESS REMOVED'))
  fireEvent.focus(window)
  await waitFor(() => expect(sessionStorage.getItem(storage)).toBeNull())
  expect(screen.queryByText('Тёплый свет')).toBeNull()
  expect(sessionStorage.getItem(elsewhere)).toBe('[]')
  await act(async () => saveTokens(null))
  expect(sessionStorage.getItem(elsewhere)).toBeNull()
  expect(sessionStorage.getItem('unrelated-draft')).toBe('keep')
})

it('leaves unauthorized members outside the editor', async () => {
  setI18nLang('en')
  mockWedding.mockResolvedValueOnce({ id: 'w1', members: [role('vendor')] })
  render(<WeddingMoodboard weddingId="w1" />)
  const summary = screen.getByText('Reference board', { selector: 'summary' })
  fireEvent.click(summary)
  expect(await screen.findByText('The board is available to the wedding team.')).toBeTruthy()
  expect(screen.queryByRole('textbox', { name: 'Image URL' })).toBeNull()
})

it('purges the matching draft if the notes entry point refuses access before the board can mount', async () => {
  const other = referenceStorageKey('registered:["u1","s1"]', 'w2')
  sessionStorage.setItem(storage, '[]')
  sessionStorage.setItem(other, '[]')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 'forbidden', message: 'No access' }), { status: 403 })))
  await expect(getNotes('w1')).rejects.toMatchObject({ status: 403 })
  expect(sessionStorage.getItem(storage)).toBeNull()
  expect(sessionStorage.getItem(other)).toBe('[]')
})
