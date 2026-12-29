// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import PreParty from './PreParty'
import { saveTokens } from '@/lib/api/client'
import type { PrePartyWrite } from '@/lib/api/preParty'
import { splitPrePartyBudget } from '@/lib/prePartySplit'

vi.mock('@/lib/store', () => ({ useStore: () => ({ weddingId: 'w1' }) }))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear() })

const membershipRevision = 'c'.repeat(64)
const initial = { revision: 'a'.repeat(64), membershipRevision, plan: null }
const confirmed = { revision: 'b'.repeat(64), membershipRevision, plan: {
  kind: 'bachelor', date: '2027-06-10', venue: 'Новый зал', budgetAmount: 1000, participants: 3,
} }

function open() {
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: 'u1', sid: 'test', exp: 2000000000 }))}.signature`, refreshToken: 'fixture' })
  render(<MemoryRouter><PreParty /></MemoryRouter>)
}

it('splits to the kopeck, including a one-kopeck total and a large valid budget', () => {
  expect(splitPrePartyBudget(1000, 3)).toEqual([{ people: 2, amount: 333 }, { people: 1, amount: 334 }])
  expect(splitPrePartyBudget(1, 3)).toEqual([{ people: 2, amount: 0 }, { people: 1, amount: 1 }])
  const total = Number.MAX_SAFE_INTEGER
  const shares = splitPrePartyBudget(total, 7)
  expect(shares.reduce((sum, share) => sum + BigInt(share.amount) * BigInt(share.people), 0n)).toBe(BigInt(total))
})

it('keeps a stale private draft until the user loads the latest revision', async () => {
  const writes: PrePartyWrite[] = []
  let failedRead = false
  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      writes.push(JSON.parse(String(init.body)))
      return Response.json({ error: { code: 'stale_pre_party_plan', message: 'План изменился. Загрузите актуальную версию.' } }, { status: 409 })
    }
    if (writes.length && !failedRead) {
      failedRead = true
      return Response.json({ error: { code: 'server_unavailable', message: 'Тестовый сбой чтения' } }, { status: 503 })
    }
    return Response.json(writes.length ? confirmed : initial)
  }))
  open()
  const venue = await screen.findByLabelText('Место вечеринки')
  expect(venue).toHaveProperty('value', '')
  expect(screen.getByLabelText('Общий бюджет, ₽')).toHaveProperty('value', '')
  expect(screen.queryByText('Доли участников')).toBeNull()
  fireEvent.change(venue, { target: { value: 'Мой черновик' } })
  fireEvent.change(screen.getByLabelText('Общий бюджет, ₽'), { target: { value: '10,00' } })
  fireEvent.change(screen.getByLabelText('Число участников'), { target: { value: '3' } })
  expect(screen.getByText('2 × 3,33 ₽ · 1 × 3,34 ₽')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить личный план' }))
  const reload = await screen.findByRole('button', { name: 'Загрузить актуальную версию' })
  expect(venue).toHaveProperty('value', 'Мой черновик')
  expect(writes).toEqual([{ revision: initial.revision, plan: {
    kind: 'bachelorette', date: null, venue: 'Мой черновик', participants: 3, budgetAmount: 1000,
  } }])
  fireEvent.click(reload)
  expect(screen.queryByLabelText('Место вечеринки')).toBeNull()
  const retry = await screen.findByRole('button', { name: 'Повторить' })
  expect(failedRead).toBe(true)
  expect(screen.queryByDisplayValue('Мой черновик')).toBeNull()
  fireEvent.click(retry)
  expect(await screen.findByDisplayValue('Новый зал')).toBeTruthy()
  expect(writes).toHaveLength(1)
})

it('keeps the saved party kind until an explicit save and hides it after an account switch', async () => {
  let saved = false
  let changedUser = false
  const writes: PrePartyWrite[] = []
  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      writes.push(JSON.parse(String(init.body)))
      saved = true
    }
    return Response.json(changedUser ? initial : saved ? {
      ...confirmed, revision: 'd'.repeat(64), plan: { ...confirmed.plan, kind: 'bachelorette', budgetAmount: 10000 },
    } : confirmed)
  }))
  open()
  const kind = await screen.findByLabelText('Вид вечеринки')
  expect(screen.getByText('Сохранённый вид вечеринки · Мальчишник')).toBeTruthy()
  fireEvent.change(kind, { target: { value: 'bachelorette' } })
  fireEvent.change(screen.getByLabelText('Общий бюджет, ₽'), { target: { value: '100,00' } })
  expect(screen.getByText('Сохранённый вид вечеринки · Мальчишник')).toBeTruthy()
  expect(screen.getByText('2 × 33,33 ₽ · 1 × 33,34 ₽')).toBeTruthy()
  expect(writes).toEqual([])
  const save = screen.getByRole('button', { name: 'Сохранить личный план' })
  save.focus()
  fireEvent.click(save)
  const receipt = await screen.findByText('Личный план сохранён.')
  await waitFor(() => expect(document.activeElement).toBe(receipt))
  expect(screen.getByText('Сохранённый вид вечеринки · Девичник')).toBeTruthy()
  expect(writes[0]).toMatchObject({ revision: confirmed.revision, plan: { kind: 'bachelorette', budgetAmount: 10000, participants: 3 } })
  changedUser = true
  act(() => saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: 'u2', sid: 'next' }))}.signature`, refreshToken: 'next' }))
  expect(await screen.findByText('Личный план ещё не сохранён')).toBeTruthy()
  expect(screen.queryByText('Сохранённый вид вечеринки · Девичник')).toBeNull()
  expect(screen.getByLabelText('Место вечеринки')).toHaveProperty('value', '')
  expect(writes).toHaveLength(1)
})

it('hides an open draft while rechecking access and retires it after a refusal', async () => {
  let reread = false
  let finish!: (response: Response) => void
  const next = new Promise<Response>(resolve => { finish = resolve })
  vi.stubGlobal('fetch', vi.fn(async () => reread ? next : Response.json(confirmed)))
  open()
  const venue = await screen.findByLabelText('Место вечеринки')
  fireEvent.change(venue, { target: { value: 'Скрытый черновик' } })
  reread = true
  fireEvent.focus(window)
  expect(screen.queryByLabelText('Место вечеринки')).toBeNull()
  await act(async () => finish(Response.json({ error: { code: 'forbidden', message: 'Недостаточно прав' } }, { status: 403 })))
  expect(screen.queryByDisplayValue('Скрытый черновик')).toBeNull()
  expect(await screen.findByRole('alert')).toBeTruthy()
})

it('discards an old private draft after an intervening removal and re-invitation', async () => {
  let readmitted = false
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(readmitted
    ? { ...initial, revision: 'd'.repeat(64), membershipRevision: 'e'.repeat(64) }
    : initial)))
  open()
  fireEvent.change(await screen.findByLabelText('Место вечеринки'), { target: { value: 'Старый личный зал' } })
  readmitted = true
  fireEvent.focus(window)
  const fresh = await screen.findByLabelText('Место вечеринки')
  expect(fresh).toHaveProperty('value', '')
  expect(screen.getByRole('button', { name: 'Сохранить личный план' })).toHaveProperty('disabled', true)
})

it('associates each field error with its input and keeps the label stable while correcting it', async () => {
  const fetchMock = vi.fn(async () => Response.json(initial))
  vi.stubGlobal('fetch', fetchMock)
  open()
  const budget = await screen.findByLabelText('Общий бюджет, ₽')
  const participants = screen.getByLabelText('Число участников')
  expect(budget.getAttribute('aria-describedby')).toBeNull()
  expect(participants.getAttribute('aria-describedby')).toBeNull()
  fireEvent.change(budget, { target: { value: 'abc' } })
  fireEvent.change(participants, { target: { value: '0' } })
  const budgetError = budget.getAttribute('aria-describedby')
  const countError = participants.getAttribute('aria-describedby')
  expect(budgetError).toBeTruthy()
  expect(countError).toBeTruthy()
  expect(budgetError).not.toBe(countError)
  expect(document.getElementById(budgetError!)?.textContent).toBe('Введите сумму в рублях и копейках.')
  expect(document.getElementById(countError!)?.textContent).toBe('Введите целое положительное число участников.')
  expect(screen.getByLabelText('Общий бюджет, ₽')).toBe(budget)
  expect(screen.getByLabelText('Число участников')).toBe(participants)
  expect(budget.getAttribute('aria-invalid')).toBe('true')
  expect(participants.getAttribute('aria-invalid')).toBe('true')
  fireEvent.change(budget, { target: { value: '10,00' } })
  expect(budget.getAttribute('aria-describedby')).toBeNull()
  expect(document.getElementById(budgetError!)).toBeNull()
  expect(participants.getAttribute('aria-describedby')).toBe(countError)
  fireEvent.change(participants, { target: { value: '3' } })
  expect(participants.getAttribute('aria-describedby')).toBeNull()
  expect(document.getElementById(countError!)).toBeNull()
  expect(budget.getAttribute('aria-invalid')).toBe('false')
  expect(participants.getAttribute('aria-invalid')).toBe('false')
})
