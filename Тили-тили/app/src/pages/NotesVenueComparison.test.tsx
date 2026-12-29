// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveTokens } from '@/lib/api/client'
import { Notes } from './Extras'

const store = vi.hoisted(() => ({ weddingId: 'one' as string | null }))
vi.mock('@/lib/store', () => ({ useStore: () => store }))

beforeEach(() => { store.weddingId = 'one'; saveTokens({ accessToken: 'a', refreshToken: 'r' }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); saveTokens(null); localStorage.removeItem('tt_notes') })

function api() {
  const writes: { path: string; text: string }[] = []
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const text = (JSON.parse(String(init.body)) as { text: string }).text
      writes.push({ path, text })
      return Response.json({ id: 'note', text }, { status: 201 })
    }
    return Response.json(writes.map((record, index) => ({ id: String(index), text: record.text })))
  }))
  return writes
}

function currentScreen() { return <MemoryRouter><Notes /></MemoryRouter> }
const draft = () => screen.getByRole('textbox', { name: 'Новая заметка…' }) as HTMLTextAreaElement
const insert = () => screen.getByRole('button', { name: 'Вставить сравнение в заметку' })

async function fill() {
  fireEvent.click(await screen.findByText('Осмотр площадок', { exact: true }))
  const first = within(screen.getByRole('group', { name: 'Вариант 1' }))
  const second = within(screen.getByRole('group', { name: 'Вариант 2' }))
  fireEvent.change(first.getByLabelText('Название площадки'), { target: { value: 'Ресторан' } })
  fireEvent.change(second.getByLabelText('Название площадки'), { target: { value: 'Шатёр' } })
  fireEvent.change(first.getByLabelText('Парковка для гостей'), { target: { value: 'yes' } })
  fireEvent.change(second.getByLabelText('Парковка для гостей'), { target: { value: 'no' } })
}

it('distinguishes unknown criteria and requires an explicit note save', async () => {
  const writes = api()
  render(currentScreen())
  fireEvent.change(draft(), { target: { value: 'Позвонить в пятницу' } })
  await fill()
  fireEvent.click(insert())
  const text = draft().value
  expect(text).toContain('Позвонить в пятницу\n\nОсмотр площадок')
  expect(text).toContain('Ресторан\nПарковка для гостей — Подтверждено')
  expect(text).toContain('Шатёр\nПарковка для гостей — Недоступно')
  expect(text).toContain('Отопление или кондиционер — Нужно уточнить')
  expect(document.activeElement).toBe(draft())
  expect(draft().selectionStart).toBe(text.length)
  expect(screen.getByText('Черновик')).toBeTruthy()
  expect(writes).toEqual([])
  const updated = text + '\n\nНаписать команде'
  fireEvent.change(draft(), { target: { value: updated } })
  fireEvent.click(insert())
  expect(draft().value).toBe(updated)
  const publish = screen.getByRole('button', { name: 'Добавить' })
  expect(document.getElementById(publish.getAttribute('aria-describedby')!)?.textContent).toBe('Заметки видит вся команда свадьбы')
  fireEvent.click(publish)
  await waitFor(() => expect(writes).toEqual([{ path: '/api/weddings/one/notes', text: updated }]))
  await waitFor(() => expect(draft().value).toBe(''))
  expect(screen.queryByText('Черновик')).toBeNull()
})

it('ranks named venues by confirmed checks without rearranging the form', async () => {
  api()
  render(currentScreen())
  await fill()
  const first = within(screen.getByRole('group', { name: 'Вариант 1' }))
  const second = within(screen.getByRole('group', { name: 'Вариант 2' }))
  const ranking = () => within(screen.getByRole('list', { name: 'Рейтинг площадок' }))
    .getAllByRole('listitem').map(item => item.textContent)

  expect(ranking()[0]).toContain('Ресторан')
  expect(ranking()[0]).toContain('1 из 6')
  expect(ranking()[1]).toContain('0 из 6')
  fireEvent.change(second.getByLabelText('Резервное питание и звук'), { target: { value: 'yes' } })
  expect(ranking()[0]).toContain('Ресторан')
  fireEvent.change(second.getByLabelText('Отопление или кондиционер'), { target: { value: 'yes' } })
  expect(ranking()[0]).toContain('Шатёр')
  expect(ranking()[0]).toContain('2 из 6')
  expect((first.getByLabelText('Название площадки') as HTMLInputElement).value).toBe('Ресторан')
  fireEvent.click(insert())
  expect(draft().value.indexOf('Шатёр')).toBeLessThan(draft().value.indexOf('Ресторан'))
  expect(draft().value).toContain('Подтверждено 2 из 6')
})

it('keeps a full note intact and drops a venue draft when the wedding changes', async () => {
  const writes = api(), view = render(currentScreen())
  const original = 'А'.repeat(1999)
  fireEvent.change(draft(), { target: { value: original } })
  await fill()
  fireEvent.click(insert())
  expect(screen.getByRole('alert').textContent).toContain('Сократите сравнение или текст заметки')
  expect(draft().value).toBe(original)
  store.weddingId = 'two'
  view.rerender(currentScreen())
  expect(draft().value).toBe('')
  fireEvent.click(await screen.findByText('Осмотр площадок', { exact: true }))
  const first = within(screen.getByRole('group', { name: 'Вариант 1' }))
  expect((first.getByLabelText('Название площадки') as HTMLInputElement).value).toBe('')
  expect(writes).toEqual([])
})

it('blocks unfinished options and restores the keyboard target when removed', async () => {
  api()
  render(currentScreen())
  await fill()
  fireEvent.click(screen.getByRole('button', { name: 'Добавить вариант' }))
  const added = within(screen.getByRole('group', { name: 'Вариант 3' }))
  expect(document.activeElement).toBe(added.getByLabelText('Название площадки'))
  fireEvent.change(added.getByLabelText('Комментарий к цене'), { target: { value: 'Уточнить условия' } })
  expect(screen.getByRole('status').textContent).toContain('Назовите заполненные варианты')
  expect((insert() as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(added.getByRole('button', { name: 'Убрать вариант' }))
  expect(document.activeElement).toBe(within(screen.getByRole('group', { name: 'Вариант 2' })).getByLabelText('Название площадки'))
  expect((insert() as HTMLButtonElement).disabled).toBe(false)
})

it('cannot submit the previous session draft while its storage event is still pending', async () => {
  const writes = api()
  render(currentScreen())
  await fill()
  fireEvent.click(insert())
  localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'b', refreshToken: 'new-refresh' }))
  fireEvent.click(screen.getByRole('button', { name: 'Добавить' }))
  expect(writes).toEqual([])
})

it('keeps text entered while a previous note is being saved', async () => {
  let complete!: (response: Response) => void
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init?: RequestInit) => init?.method === 'POST'
    ? new Promise<Response>(resolve => { complete = resolve })
    : Response.json([])))
  render(currentScreen())
  await fill()
  fireEvent.click(insert())
  fireEvent.click(screen.getByRole('button', { name: 'Добавить' }))
  await waitFor(() => expect(complete).toBeTypeOf('function'))
  fireEvent.change(draft(), { target: { value: 'Следующая идея' } })
  await act(async () => { complete(Response.json({ id: 'saved' }, { status: 201 })) })
  expect(draft().value).toBe('Следующая идея')
})

it('stops transferring after a wedding change and shows the notes still on the device', async () => {
  const sent: Array<{ path: string; text: string }> = []
  let confirm!: (response: Response) => void
  localStorage.setItem('tt_notes', JSON.stringify([{ text: 'Newer' }, { text: 'Middle' }, { text: 'Older' }]))
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json([])
    sent.push({ path, text: JSON.parse(String(init.body)).text })
    return sent.length === 1
      ? new Promise<Response>(resolve => { confirm = resolve })
      : Response.json({ id: 'unexpected' }, { status: 201 })
  }))
  const view = render(currentScreen())
  fireEvent.click(screen.getByRole('button', { name: 'Перенести на сервер' }))
  await waitFor(() => expect(confirm).toBeTypeOf('function'))
  store.weddingId = 'two'
  view.rerender(currentScreen())
  await act(async () => { confirm(Response.json({ id: 'first' }, { status: 201 })) })
  expect(await screen.findByText('На этом устройстве остались заметки прежней версии: 2')).toBeTruthy()
  expect(localStorage.getItem('tt_notes')).toBe(JSON.stringify([{ text: 'Newer' }, { text: 'Middle' }]))
  expect(sent).toEqual([{ path: '/api/weddings/one/notes', text: 'Older' }])
  expect(screen.queryByText('Older')).toBeNull()
})

it('records confirmed legacy progress even when the notes screen is closed', async () => {
  const sent: string[] = []
  let confirm!: (response: Response) => void
  localStorage.setItem('tt_notes', JSON.stringify([{ text: 'Newer' }, { text: 'Older' }]))
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json([])
    sent.push(JSON.parse(String(init.body)).text)
    return sent.length === 1
      ? Response.json({ id: 'first' }, { status: 201 })
      : new Promise<Response>(resolve => { confirm = resolve })
  }))
  const view = render(currentScreen())
  fireEvent.click(screen.getByRole('button', { name: 'Перенести на сервер' }))
  await waitFor(() => expect(confirm).toBeTypeOf('function'))
  expect(localStorage.getItem('tt_notes')).toBe(JSON.stringify([{ text: 'Newer' }]))
  view.unmount()
  await act(async () => { confirm(Response.json({ id: 'next' }, { status: 201 })) })
  await waitFor(() => expect(localStorage.getItem('tt_notes')).toBeNull())
  render(currentScreen())
  expect(screen.queryByRole('button', { name: 'Перенести на сервер' })).toBeNull()
  expect(sent).toEqual(['Older', 'Newer'])
})
