// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrganizerSeasonBoard } from '@/components/OrganizerSeasonBoard'
import { saveTokens } from './api/client'
import { earliestSeasonTask } from './organizerSeason'

const memberships = [
  { id: 'w2', role: 'coordinator', title: 'Вторая свадьба', date: null },
  { id: 'w1', role: 'coordinator', title: 'Первая свадьба', date: '2027-06-14' },
  { id: 'w3', role: 'helper', title: 'Чужая свадьба', date: '2027-06-01' },
  { id: 'w4', role: 'couple', title: 'Собственная свадьба', date: '2027-04-04' },
]

const tasks = [
  { id: 'later', title: 'Второй срок', due: '2027-06-06', done: false },
  { id: 'excluded', title: 'Исключена', due: '2027-06-01', done: false, applicability: { reason: 'Не нужно', revision: '1' } },
  { id: 'done', title: 'Готова', due: '2027-06-02', done: true },
  { id: 'open', title: 'Подтвердить зал', due: '2027-06-04', done: false },
  { id: 'unscheduled', title: 'Без срока', due: null, done: false },
]

beforeEach(() => saveTokens({ accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh' }))
afterEach(() => { cleanup(); saveTokens(null); vi.unstubAllGlobals() })

it('uses the first unfinished due task from the real checklist without modifying it', () => {
  expect(earliestSeasonTask(tasks)?.id).toBe('open')
  expect(tasks[0]?.id).toBe('later')
  expect(earliestSeasonTask(tasks.filter(task => !['open', 'later'].includes(task.id)))).toBeNull()
})

it('shows only the signed-in coordinator’s weddings and fetches only the selected checklist', async () => {
  const requested: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    requested.push(path)
    return Response.json(path === '/api/weddings' ? memberships : tasks)
  }))
  render(<MemoryRouter><OrganizerSeasonBoard assertOrigin={() => undefined} /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Свадьбы сезона' }))
  expect(await screen.findAllByRole('button', { name: /свадьба/ })).toHaveLength(2)
  expect((await screen.findAllByRole('button', { name: /свадьба/ }))[0]?.textContent).toContain('Первая свадьба')
  expect(requested).toEqual(['/api/weddings'])
  fireEvent.click(screen.getByRole('button', { name: /первая свадьба/i }))
  expect((await screen.findByRole('link', { name: 'Открыть задачу' })).getAttribute('href')).toBe('/wedding/checklist?wedding=w1&task=open')
  expect(requested).toEqual(['/api/weddings', '/api/weddings/w1/tasks', '/api/weddings'])
  expect(screen.queryByText('Собственная свадьба')).toBeNull()
})

it('discards successful task data if coordinator access changes before showing it', async () => {
  let calls = 0
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (path !== '/api/weddings') return Response.json(tasks)
    calls++
    return Response.json(calls === 1 ? memberships : [{ ...memberships[1], role: 'helper' }])
  }))
  render(<MemoryRouter><OrganizerSeasonBoard assertOrigin={() => undefined} /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Свадьбы сезона' }))
  fireEvent.click(screen.getByRole('button', { name: /первая свадьба/i }))
  expect((await screen.findByRole('alert')).textContent).toContain('Сроки доступны координатору этой свадьбы.')
  await waitFor(() => expect(screen.queryByRole('button', { name: /первая свадьба/i })).toBeNull())
  expect(screen.queryByRole('link', { name: 'Открыть задачу' })).toBeNull()
  expect(screen.queryByText(/подтвердить зал/i)).toBeNull()
})

it('keeps keyboard focus and permits retry when rechecking the board fails', async () => {
  let refuse = false
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (path !== '/api/weddings') return Response.json(tasks)
    return refuse ? new Response(null, { status: 503 }) : Response.json(memberships)
  }))
  render(<MemoryRouter><OrganizerSeasonBoard assertOrigin={() => undefined} /></MemoryRouter>)
  const board = await screen.findByRole('button', { name: 'Свадьбы сезона' })
  fireEvent.click(board)
  fireEvent.click(screen.getByRole('button', { name: /первая свадьба/i }))
  const task = await screen.findByRole('link', { name: 'Открыть задачу' })
  task.focus()
  refuse = true
  fireEvent.focus(window)
  const retry = await screen.findByRole('button', { name: 'Повторить' })
  expect(document.activeElement).toBe(board)
  expect(screen.queryByRole('link', { name: 'Открыть задачу' })).toBeNull()
  refuse = false
  retry.focus()
  fireEvent.click(retry)
  expect(document.activeElement).toBe(board)
  expect(await screen.findByRole('link', { name: 'Открыть задачу' })).toBeTruthy()
})

it('offers a retry if the task response has no checklist body', async () => {
  let emptyResponse = true
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (path === '/api/weddings') return Response.json(memberships)
    return emptyResponse ? new Response(null, { status: 204 }) : Response.json(tasks)
  }))
  render(<MemoryRouter><OrganizerSeasonBoard assertOrigin={() => undefined} /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Свадьбы сезона' }))
  const wedding = screen.getByRole('button', { name: /первая свадьба/i })
  fireEvent.click(wedding)
  const retry = await screen.findByRole('button', { name: 'Повторить' })
  expect(screen.queryByText('У открытых задач пока нет сроков.')).toBeNull()
  emptyResponse = false
  retry.focus()
  fireEvent.click(retry)
  expect(await screen.findByRole('link', { name: 'Открыть задачу' })).toBeTruthy()
  expect(document.activeElement).toBe(wedding)
})
