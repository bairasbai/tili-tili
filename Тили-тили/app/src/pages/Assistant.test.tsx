// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useParams } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { Assistant } from './Smart'
import { Chats } from './Us'

vi.mock('@/lib/store', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/store')>(),
  useStore: () => ({ weddingId: 'current-wedding', weddingsState: 'ready', sessionRevision: 1 }),
}))

const chatHere = { id: 'assistant-here', weddingId: 'current-wedding', kind: 'tilly', title: 'Помощник этой свадьбы' }
const anotherChat = { ...chatHere, id: 'assistant-elsewhere', weddingId: 'other-wedding', title: 'Другой помощник' }
const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

function CurrentChat() {
  const { id } = useParams()
  return <h1>{id}</h1>
}

function openAssistant() {
  return render(<MemoryRouter initialEntries={['/home', '/assistant']} initialIndex={1}>
    <Routes>
      <Route path="/home" element={<h1>Главная свадьбы</h1>} />
      <Route path="/assistant" element={<Assistant />} />
      <Route path="/us/chats" element={<Chats />} />
      <Route path="/us/chats/:id" element={<CurrentChat />} />
    </Routes>
  </MemoryRouter>)
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('открывает Тиля выбранной свадьбы, даже если первым пришёл другой чат', async () => {
  const read = vi.fn().mockResolvedValue(response([anotherChat, chatHere]))
  vi.stubGlobal('fetch', read)
  openAssistant()
  expect(await screen.findByRole('heading', { name: chatHere.id })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: anotherChat.id })).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0]?.[1]?.method ?? 'GET').toBe('GET')
})

it('объясняет выход к списку, если нет чата выбранной свадьбы', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(response([anotherChat]))))
  openAssistant()
  expect(await screen.findByText('Не нашли чат с Тилем для выбранной свадьбы.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
  await waitFor(() => expect(screen.queryByText('Не нашли чат с Тилем для выбранной свадьбы.')).toBeNull())
  expect(screen.getByRole('heading', { name: 'Чаты' })).toBeTruthy()
})

it('после сбоя повторяет только чтение списка чатов', async () => {
  const read = vi.fn()
    .mockResolvedValueOnce(response({ error: { code: 'unavailable', message: 'Временный отказ' } }, 503))
    .mockResolvedValueOnce(response([chatHere]))
  vi.stubGlobal('fetch', read)
  openAssistant()
  fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }))
  expect(await screen.findByRole('heading', { name: chatHere.id })).toBeTruthy()
  expect(read).toHaveBeenCalledTimes(2)
  expect(read.mock.calls.map(call => call[1]?.method ?? 'GET')).toEqual(['GET', 'GET'])
})

it('поздний ответ не открывает чат после возврата', async () => {
  let finish!: (value: Response) => void
  const pending = new Promise<Response>(resolve => { finish = resolve })
  vi.stubGlobal('fetch', vi.fn().mockReturnValue(pending))
  openAssistant()
  expect(screen.getByRole('status').textContent).toBe('Открываем переписку…')
  fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
  expect(await screen.findByRole('heading', { name: 'Главная свадьбы' })).toBeTruthy()
  await act(async () => { finish(response([chatHere])); await pending })
  expect(screen.queryByRole('heading', { name: chatHere.id })).toBeNull()
})

