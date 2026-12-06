// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveTokens } from '@/lib/api/client'
import { GuestInviteShare } from './GuestInviteShare'

const url = 'https://tili-tili.ru/i/AAAA-BBBB'
const props = { weddingId: 'w1', guestId: 'g1', guestName: 'Анна', issuedUrl: url }
const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

beforeEach(() => {
  saveTokens({ accessToken: 'couple-a', refreshToken: 'a' })
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
})
afterEach(() => {
  cleanup()
  saveTokens(null)
  localStorage.removeItem('tt_wedding_id')
  if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function blankTab() {
  const popup = {
    opener: window,
    closed: false,
    close: vi.fn(() => { popup.closed = true }),
    location: { replace: vi.fn() },
  }
  const open = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
  return { popup, open }
}

function api(role = 'couple', guests: unknown[] = [{ id: 'g1', inviteUrl: url }]) {
  const request = vi.fn(async (path: string) => path === '/api/weddings'
    ? Response.json([{ id: 'w1', role }])
    : Response.json(guests))
  vi.stubGlobal('fetch', request)
  return request
}

const share = (channel = 'WhatsApp') => fireEvent.click(screen.getByRole('button', { name: `Открыть в ${channel}: Анна` }))

it.each([
  ['WhatsApp', `https://wa.me/?text=${encodeURIComponent(url)}`],
  ['Telegram', `https://t.me/share/url?url=${encodeURIComponent(url)}`],
])('opens %s with the verified link and reads only role and roster', async (channel, target) => {
  const request = api('couple', [{ id: 'g1', inviteUrl: url, inviteUrlUsed: true, phone: '+79170001111' }])
  const { popup, open } = blankTab()
  render(<GuestInviteShare {...props} />)
  share(channel)
  expect(open).toHaveBeenCalledExactlyOnceWith('about:blank', '_blank')
  expect(popup.opener).toBeNull()
  expect(popup.location.replace).not.toHaveBeenCalled()
  await waitFor(() => expect(popup.location.replace).toHaveBeenCalledExactlyOnceWith(target))
  expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/weddings', '/api/weddings/w1/guests'])
  expect(popup.close).not.toHaveBeenCalled()
  expect(screen.queryByRole('status')).toBeNull()
})

it.each(['helper', 'coordinator', 'absent'])('checks current couple access before reading the roster (%s)', async role => {
  const request = api(role)
  const { popup } = blankTab()
  render(<GuestInviteShare {...props} />)
  share()
  expect((await screen.findByRole('alert')).textContent).toBe('Поделиться именной ссылкой может только пара.')
  expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/weddings'])
  expect(popup.close).toHaveBeenCalledOnce()
  expect(popup.location.replace).not.toHaveBeenCalled()
})

it.each([
  ['missing', [], url],
  ['expired or revoked', [{ id: 'g1', inviteUrl: null }], url],
  ['changed', [{ id: 'g1', inviteUrl: 'https://tili-tili.ru/i/AAAA-DDDD' }], url],
  ['nonprimary', [{ id: 'g1', isPrimary: false, inviteUrl: url }], url],
  ['foreign origin', [{ id: 'g1', inviteUrl: 'https://unsafe.example/i/AAAA-BBBB' }], 'https://unsafe.example/i/AAAA-BBBB'],
  ['noncanonical path', [{ id: 'g1', inviteUrl: 'https://tili-tili.ru/foo/../i/AAAA-BBBB' }], 'https://tili-tili.ru/foo/../i/AAAA-BBBB'],
] as const)('keeps the link private when the current roster link is %s', async (_, guests, issuedUrl) => {
  api('couple', [...guests])
  const { popup } = blankTab()
  const onRefresh = vi.fn()
  render(<GuestInviteShare {...props} issuedUrl={issuedUrl} onRefresh={onRefresh} />)
  share()
  expect((await screen.findByRole('alert')).textContent).toBe('Именная ссылка изменилась. Обновите список гостей.')
  expect(popup.close).toHaveBeenCalledOnce()
  expect(popup.location.replace).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Обновить список гостей' }))
  expect(onRefresh).toHaveBeenCalledOnce()
})

it('reports a blocked popup without requesting the private guest roster', () => {
  const request = api()
  vi.spyOn(window, 'open').mockReturnValue(null)
  render(<GuestInviteShare {...props} />)
  share()
  expect(screen.getByRole('alert').textContent).toContain('Не удалось открыть вкладку')
  expect(request).not.toHaveBeenCalled()
})

it('copies only a live link, then refuses a second copy after the link is revoked', async () => {
  const guests = [{ id: 'g1', inviteUrl: url as string | null }]
  const request = api('couple', guests)
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  render(<GuestInviteShare {...props} />)
  fireEvent.click(screen.getByRole('button', { name: 'Копировать' }))
  expect(writeText).not.toHaveBeenCalled()
  const copied = await screen.findByRole('button', { name: 'Скопировано' })
  expect(writeText).toHaveBeenCalledExactlyOnceWith(url)
  guests[0]!.inviteUrl = null
  fireEvent.click(copied)
  expect((await screen.findByRole('alert')).textContent).toBe('Именная ссылка изменилась. Обновите список гостей.')
  expect(writeText).toHaveBeenCalledOnce()
  expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/weddings', '/api/weddings/w1/guests', '/api/weddings', '/api/weddings/w1/guests'])
  expect(screen.queryByRole('button', { name: 'Скопировано' })).toBeNull()
})

it('does not report copied if both clipboard methods are unavailable', async () => {
  api()
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
  render(<GuestInviteShare {...props} />)
  fireEvent.click(screen.getByRole('button', { name: 'Копировать' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Не удалось скопировать именную ссылку.')
  expect(screen.queryByRole('button', { name: 'Скопировано' })).toBeNull()
})

it.each(['cancel', 'close tab', 'wedding', 'session', 'unmount'])('drops a late response on %s', async change => {
  const { popup } = blankTab()
  let finish!: (response: Response) => void
  vi.stubGlobal('fetch', vi.fn(async (path: string) => path === '/api/weddings'
    ? Response.json([{ id: 'w1', role: 'couple' }])
    : new Promise<Response>(resolve => { finish = resolve })))
  const view = render(<GuestInviteShare {...props} />)
  share()
  await waitFor(() => expect(finish).toBeTypeOf('function'))
  if (change === 'cancel') {
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
  } else if (change === 'close tab') {
    popup.close()
  } else if (change === 'wedding') {
    localStorage.setItem('tt_wedding_id', JSON.stringify('w2'))
    view.rerender(<GuestInviteShare {...props} weddingId="w2" />)
  } else if (change === 'session') {
    act(() => saveTokens({ accessToken: 'other', refreshToken: 'other' }))
  } else {
    view.unmount()
  }
  await act(async () => finish(Response.json([{ id: 'g1', inviteUrl: url }])))
  expect(popup.location.replace).not.toHaveBeenCalled()
  expect(popup.closed).toBe(true)
  expect(screen.queryByRole('status')).toBeNull()
})
