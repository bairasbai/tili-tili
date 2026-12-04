// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveGuestToken } from '@/lib/api/guest'
import { setI18nLang } from '@/lib/i18n'
import { GuestTelegram } from './GuestTelegram'

const token = 'current-synthetic-invitation'
const link = 'https://t.me/TiliFixtureBot?start=tt_' + 'a'.repeat(40)
const until = new Date(Date.now() + 10 * 60_000).toISOString()
type View = { available: boolean; connected: boolean; pendingUntil: string | null; canConfirm: boolean }
const inactive: View = { available: true, connected: false, pendingUntil: null, canConfirm: false }
let state: View, requests: { path: string; method: string; body?: unknown }[]

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const blank = () => new Response(null, { status: 204 })
const ui = (blocked = false) => <MemoryRouter><GuestTelegram token={token} blocked={blocked} /></MemoryRouter>
const action = (name: string) => screen.findByRole('button', { name })

beforeEach(() => {
  localStorage.clear()
  setI18nLang('ru')
  saveGuestToken(token)
  state = { ...inactive }
  requests = []
  vi.stubGlobal('fetch', vi.fn(async (target: string | URL, init?: RequestInit) => {
    const path = String(target), method = init?.method ?? 'GET'
    requests.push({ path, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
    if (method === 'GET') return json(state)
    if (path.endsWith('/link') && method === 'POST') {
      state = { ...inactive, pendingUntil: until }
      return json({ url: link, expiresAt: until }, 201)
    }
    if (path.endsWith('/confirm') && method === 'POST') {
      state = { ...inactive, connected: true }
      return blank()
    }
    state = { ...inactive }
    return blank()
  }))
})

afterEach(() => { cleanup(); vi.unstubAllGlobals(); saveGuestToken(null) })

it('requires opt-in, verifies the bot callback and disconnects visibly', async () => {
  render(ui())
  const issue = await action('Получить ссылку бота') as HTMLButtonElement
  expect(issue.disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(issue)
  expect((await screen.findByRole('link', { name: 'Открыть бота Telegram' })).getAttribute('href')).toBe(link)
  expect(screen.getByRole('link', { name: 'Открыть бота Telegram' }).getAttribute('rel')).toContain('noreferrer')
  expect(requests.find(item => item.path.endsWith('/link'))?.body).toEqual({ consent: true })
  expect(screen.queryByLabelText('Код из Telegram')).toBeNull()
  state.canConfirm = true
  fireEvent.click(await action('Проверить код в Telegram'))
  fireEvent.change(await screen.findByLabelText('Код из Telegram'), { target: { value: '123456' } })
  fireEvent.click(await action('Подключить уведомления'))
  await screen.findByText('Telegram подключён к этому приглашению')
  expect(requests.find(item => item.path.endsWith('/confirm'))?.body).toEqual({ code: '123456' })
  fireEvent.click(await action('Отключить Telegram'))
  expect((await action('Получить ссылку бота') as HTMLButtonElement).disabled).toBe(true)
  expect(requests.filter(item => item.method === 'DELETE')).toHaveLength(1)
})

it('does not show an issuable link returned after the invitation was replaced', async () => {
  const fetcher = vi.mocked(fetch)
  const view = render(ui())
  const issue = await action('Получить ссылку бота')
  fireEvent.click(screen.getByRole('checkbox'))
  let resolve!: (response: Response) => void
  fetcher.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  fireEvent.click(issue)
  await waitFor(() => expect(resolve).toBeTypeOf('function'))
  saveGuestToken('another-synthetic-invitation')
  view.rerender(ui(true))
  await act(async () => resolve(json({ url: link, expiresAt: until }, 201)))
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Подключить уведомления' })).toBeNull()
})
