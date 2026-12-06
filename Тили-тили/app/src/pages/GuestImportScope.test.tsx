// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveTokens } from '@/lib/api/client'
import { setI18nLang } from '@/lib/i18n'
import { Guests } from './Wedding'

const selection = vi.hoisted(() => ({ weddingId: '' }))
vi.mock('@/lib/store', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/store')>(),
  useStore: () => selection,
}))

const id = (number: number) => `73000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const firstWedding = id(1)
const secondWedding = id(2)
const tokens = (user: number, sid: number) => ({
  accessToken: `header.${btoa(JSON.stringify({ sub: id(user), sid: id(sid) }))}.synthetic`,
  refreshToken: `synthetic-guest-import-refresh-${sid}`,
})
const firstAccount = tokens(10, 20)
const secondAccount = tokens(11, 21)
const firstName = 'Гость из старой области'
const firstPhone = '+70000000000'
const nextName = 'Гость из текущей области'
const editLabel = 'Список гостей'
const panelLabel = 'Добавить списком'
const pdfLabel = 'Список гостей PDF'

type Call = { method: string; path: string; authorization: string | null; body: unknown }

function deferredResponse() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>(callback => { resolve = callback })
  return { promise, resolve }
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

function weddingList() {
  return json([firstWedding, secondWedding].map(weddingId => ({ id: weddingId, role: 'couple' })))
}

function importResult(name: string, number: number) {
  return json({ created: [{ id: id(number), name }], skipped: [] })
}

function serve({ membership = weddingList, write = () => importResult(nextName, 50) }: {
  membership?: () => Response | Promise<Response>
  write?: (call: Call, attempt: number) => Response | Promise<Response>
} = {}) {
  const calls: Call[] = []
  const imports = () => calls.filter(call => call.method === 'POST' && call.path.endsWith('/guests/import'))
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), window.location.origin).pathname.replace(/^\/api(?=\/)/, '')
    const call = {
      path,
      method: init?.method ?? 'GET',
      authorization: new Headers(init?.headers).get('authorization'),
      body: init?.body ? JSON.parse(String(init.body)) as unknown : null,
    }
    calls.push(call)
    if (path === '/weddings') return membership()
    if (call.method === 'POST' && path.endsWith('/guests/import')) return write(call, imports().length)
    return json([])
  }))
  return { calls, imports, guestReads: () => calls.filter(call => call.method === 'GET' && call.path.endsWith('/guests')) }
}

function chooseWedding(weddingId: string) {
  selection.weddingId = weddingId
  localStorage.setItem('tt_wedding_id', JSON.stringify(weddingId))
}

function guestsRoute() {
  return <MemoryRouter initialEntries={['/wedding/guests']}><Guests /></MemoryRouter>
}

async function openPanel() {
  await screen.findByText('Список пуст — добавьте первого гостя')
  fireEvent.click(screen.getByRole('button', { name: panelLabel }))
  return screen.findByRole<HTMLTextAreaElement>('textbox', { name: editLabel })
}

function submitDraft(area: HTMLTextAreaElement, value: string) {
  fireEvent.change(area, { target: { value } })
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Добавить 1 гостя' })
  expect(button.disabled).toBe(false)
  fireEvent.click(button)
}

beforeEach(() => {
  localStorage.clear()
  saveTokens(firstAccount)
  chooseWedding(firstWedding)
  setI18nLang('ru')
})

afterEach(() => {
  cleanup()
  saveTokens(null)
  vi.unstubAllGlobals()
})

it('waits for the confirmed role before mounting an editable import draft', async () => {
  const membership = deferredResponse()
  const server = serve({ membership: () => membership.promise })
  render(guestsRoute())
  await screen.findByText('Список пуст — добавьте первого гостя')
  fireEvent.click(screen.getByRole('button', { name: panelLabel }))

  expect(screen.getByRole('status').textContent).toBe('Загружаем…')
  expect(screen.queryByRole('textbox', { name: editLabel })).toBeNull()
  expect(screen.queryByLabelText('Выбрать CSV или TXT')).toBeNull()
  expect(server.imports()).toHaveLength(0)

  await act(async () => membership.resolve(weddingList()))
  submitDraft(await screen.findByRole<HTMLTextAreaElement>('textbox', { name: editLabel }), `${nextName}, ${firstPhone}`)
  await screen.findByText('Добавлено 1 · пропущено 0')
  expect(server.imports()[0]).toMatchObject({ body: { guests: [{ name: nextName, phone: firstPhone }] } })
})

it.each(['wedding', 'account', 'account A→B→A'] as const)(
  'retires the pending import after a %s change without blocking or updating the current draft',
  async change => {
    const original = deferredResponse()
    const current = deferredResponse()
    const server = serve({ write: (_call, attempt) => attempt === 1 ? original.promise : current.promise })
    const view = render(guestsRoute())

    submitDraft(await openPanel(), `${firstName}, ${firstPhone}`)
    await waitFor(() => expect(server.imports()).toHaveLength(1))
    expect(server.imports()[0]).toMatchObject({
      path: `/weddings/${firstWedding}/guests/import`,
      authorization: `Bearer ${firstAccount.accessToken}`,
      body: { guests: [{ name: firstName, phone: firstPhone }] },
    })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: pdfLabel }).disabled).toBe(true)

    if (change === 'wedding') {
      chooseWedding(secondWedding)
      view.rerender(guestsRoute())
    } else {
      act(() => {
        saveTokens(secondAccount)
        if (change === 'account A→B→A') saveTokens(firstAccount)
      })
    }
    expect(screen.queryByRole('textbox', { name: editLabel })).toBeNull()
    expect(screen.queryByText(new RegExp(firstName))).toBeNull()
    const newArea = await openPanel()
    expect(newArea.value).toBe('')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: pdfLabel }).disabled).toBe(false)

    submitDraft(newArea, nextName)
    await waitFor(() => expect(server.imports()).toHaveLength(2))
    expect(server.imports()[1]).toMatchObject({
      path: `/weddings/${change === 'wedding' ? secondWedding : firstWedding}/guests/import`,
      authorization: `Bearer ${change === 'account' ? secondAccount.accessToken : firstAccount.accessToken}`,
      body: { guests: [{ name: nextName }] },
    })

    const readsBeforeOldResponse = server.guestReads().length
    const oldResponse = change === 'account A→B→A'
      ? json({ error: { code: 'unauthorized', message: 'Synthetic expired access' } }, 401)
      : importResult(firstName, 51)
    await act(async () => original.resolve(oldResponse))
    await waitFor(() => expect(oldResponse.bodyUsed || oldResponse.body?.locked).toBeTruthy())
    expect(server.imports()).toHaveLength(2)
    expect(server.calls.filter(call => call.path === '/auth/refresh')).toHaveLength(0)
    expect(server.guestReads()).toHaveLength(readsBeforeOldResponse)
    expect(screen.queryByText('Добавлено 1 · пропущено 0')).toBeNull()
    expect(newArea.value).toBe(nextName)
    expect(screen.queryByText(new RegExp(firstName))).toBeNull()
    expect(view.container.textContent).not.toContain(firstPhone)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: pdfLabel }).disabled).toBe(true)

    await act(async () => current.resolve(importResult(nextName, 52)))
    expect(await screen.findByText('Добавлено 1 · пропущено 0')).toBeTruthy()
    expect(newArea.value).toBe('')
    expect(server.imports()).toHaveLength(2)
  },
)
