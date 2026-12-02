// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveTokens } from '@/lib/api/client'
import { VendorCalendarFeed } from './VendorCalendarFeed'

const endpoint = '/api/vendor/calendar/feed'
const revisions = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']
const keys = ['A'.repeat(43), 'B'.repeat(43)]

beforeEach(() => saveTokens({ accessToken: 'vendor', refreshToken: 'refresh' }))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); saveTokens(null); vi.restoreAllMocks() })

function open() {
  const { container } = render(<VendorCalendarFeed disabled={false} />)
  const panel = container.querySelector('details')!
  panel.open = true
  fireEvent(panel, new Event('toggle'))
  return panel
}

function action(name: string) { return screen.getByRole('button', { name }) }

it('creates, replaces and revokes the URL, and only shows the current issued revision', async () => {
  let active = false
  let revision: string | null = null
  let issue = 0
  const request = vi.fn(async (path: string, options?: RequestInit) => {
    if (options?.method === 'PUT') {
      expect(path).toBe(endpoint)
      expect(JSON.parse(String(options.body))).toEqual({ expectedRevision: revision })
      revision = revisions[issue]
      active = true
      return Response.json({ revision, token: keys[issue++] })
    }
    if (options?.method === 'DELETE') {
      expect(path).toBe(endpoint + '/' + revisions[1])
      active = false
      return new Response(null, { status: 204 })
    }
    expect(path).toBe(endpoint)
    return Response.json({ revision, enabled: active })
  })
  vi.stubGlobal('fetch', request)
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { onLine: true, clipboard: { writeText } })

  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Создать ссылку' }))
  const readLink = async () => (await screen.findByRole('textbox', { name: 'Ссылка подписки' }) as HTMLInputElement).value
  expect(await readLink()).toBe(location.origin + '/api/calendar-feed/' + keys[0] + '/availability.ics')
  fireEvent.click(action('Копировать ссылку'))
  await screen.findByText('Ссылка скопирована')
  expect(writeText).toHaveBeenCalledWith(await readLink())

  fireEvent.click(action('Заменить ссылку'))
  fireEvent.click(action('Отмена'))
  expect(issue).toBe(1)
  fireEvent.click(action('Заменить ссылку'))
  fireEvent.click(action('Подтвердить замену'))
  await waitFor(async () => expect(await readLink()).toContain(keys[1]))

  fireEvent.click(action('Отключить подписку'))
  fireEvent.click(action('Подтвердить отключение'))
  await screen.findByText('Подписка отключена')
  expect(screen.queryByRole('textbox', { name: 'Ссылка подписки' })).toBeNull()
})

it('discards the open panel and a delayed issue response when the account changes', async () => {
  let finish!: (response: Response) => void
  const request = vi.fn(async (_path: string, options?: RequestInit) => options?.method === 'PUT'
    ? new Promise<Response>(resolve => { finish = resolve })
    : Response.json({ revision: null, enabled: false }))
  vi.stubGlobal('fetch', request)
  const panel = open()
  fireEvent.click(await screen.findByRole('button', { name: 'Создать ссылку' }))
  await waitFor(() => expect(finish).toBeTypeOf('function'))
  await act(async () => {
    saveTokens({ accessToken: 'second-user', refreshToken: 'other-refresh' })
    finish(Response.json({ revision: revisions[0], token: keys[0] }))
  })
  expect(panel.isConnected).toBe(false)
  expect(screen.queryByRole('textbox', { name: 'Ссылка подписки' })).toBeNull()
})
