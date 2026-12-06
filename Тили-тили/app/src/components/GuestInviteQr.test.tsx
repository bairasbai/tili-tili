// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveTokens } from '@/lib/api/client'
import { GuestInviteQr } from './GuestInviteQr'

const encode = vi.hoisted(() => vi.fn())
vi.mock('bwip-js/browser', () => ({ qrcode: encode }))

const url = 'https://tili-tili.ru/i/AAAA-BBBB'
const png = 'data:image/png;base64,dGVzdA=='

beforeEach(() => {
  saveTokens({ accessToken: 'a', refreshToken: 'r' })
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  encode.mockReset()
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(png)
})
afterEach(() => { cleanup(); saveTokens(null); localStorage.removeItem('tt_wedding_id'); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function open(onRefresh?: () => void) {
  render(<GuestInviteQr weddingId="w1" guestId="g1" guestName="Гость" issuedUrl={url} onRefresh={onRefresh} />)
  fireEvent.click(screen.getByRole('button', { name: 'Показать QR: Гость' }))
}

function api() {
  const state = { role: 'couple', inviteUrl: url, used: false, paths: [] as string[] }
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    state.paths.push(path)
    return path.endsWith('/weddings')
      ? Response.json([{ id: 'w1', role: state.role }])
      : Response.json([{ id: 'g1', inviteUrl: state.inviteUrl, inviteUrlUsed: state.used }])
  }))
  return state
}

it('encodes the current URL and rechecks it for explicit download', async () => {
  const state = api()
  state.used = true
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe('tili-invitation-qr.png')
    expect(this.getAttribute('href')).toBe(png)
  })
  open()
  const picture = await screen.findByRole('img', { name: 'QR именного приглашения' })
  expect(picture.getAttribute('src')).toBe(png)
  expect(encode).toHaveBeenCalledOnce()
  expect(encode.mock.calls[0][1]).toMatchObject({ bcid: 'qrcode', text: url, paddingwidth: 4, paddingheight: 4 })
  expect(click).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Скачать QR в PNG' }))
  await waitFor(() => expect(click).toHaveBeenCalledOnce())
  expect(state.paths).toEqual(['/api/weddings', '/api/weddings/w1/guests', '/api/weddings', '/api/weddings/w1/guests'])
})

it('hides an already drawn QR when the invitation is replaced before download', async () => {
  const state = api(), click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  const refresh = vi.fn()
  open(refresh)
  await screen.findByRole('img')
  state.inviteUrl = 'https://tili-tili.ru/i/AAAA-CCCC'
  fireEvent.click(screen.getByRole('button', { name: 'Скачать QR в PNG' }))
  await screen.findByText('Именная ссылка изменилась. Обновите список гостей.')
  expect(screen.queryByRole('img')).toBeNull()
  expect(click).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Обновить список гостей' }))
  expect(refresh).toHaveBeenCalledOnce()
})

it.each(['helper', 'coordinator'])('checks role %s before reading the guest link', async role => {
  const state = api()
  state.role = role
  open()
  await screen.findByText('QR именного приглашения доступен паре.')
  expect(state.paths).toEqual(['/api/weddings'])
  expect(encode).not.toHaveBeenCalled()
})

it('retires a late response when the session changes', async () => {
  let finish!: (response: Response) => void
  const request = vi.fn(async (path: string) => path.endsWith('/weddings')
    ? Response.json([{ id: 'w1', role: 'couple' }])
    : new Promise<Response>(resolve => { finish = resolve }))
  vi.stubGlobal('fetch', request)
  open()
  await waitFor(() => expect(finish).toBeTypeOf('function'))
  await act(async () => {
    saveTokens(null)
    finish(Response.json([{ id: 'g1', inviteUrl: url }]))
  })
  expect(screen.queryByRole('img')).toBeNull()
  expect(encode).not.toHaveBeenCalled()
})

it.each(['show', 'download'])('retires a pending QR %s after the active wedding changes in storage', async action => {
  let hold = action === 'show'
  let finish!: (response: Response) => void
  const reply = () => Response.json([{ id: 'g1', inviteUrl: url }])
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (path.endsWith('/weddings')) return Response.json([{ id: 'w1', role: 'couple' }])
    return hold ? new Promise<Response>(resolve => { finish = resolve }) : reply()
  }))
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  open()
  if (action === 'download') {
    await screen.findByRole('img')
    hold = true
    fireEvent.click(screen.getByRole('button', { name: 'Скачать QR в PNG' }))
  }
  await waitFor(() => expect(finish).toBeTypeOf('function'))
  await act(async () => {
    localStorage.setItem('tt_wedding_id', JSON.stringify('w2'))
    finish(reply())
  })
  expect(encode).toHaveBeenCalledTimes(action === 'show' ? 0 : 1)
  expect(click).not.toHaveBeenCalled()
})
