// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveTokens } from '@/lib/api/client'
import { dayXContactCards, dayXContacts } from '@/lib/dayXContacts'
import { DayXContactDownload } from './DayXContactDownload'

const json = (value: unknown, status = 200) => Response.json(value, { status })
const buttons = ['Скачать контакты (.vcf)', 'Проверяем контакты…']
const wedding = (role: string) => ({ id: 'dayx', members: [{ user: { id: 'actor' }, role }] })
const slot = (name: string, phone: string | null, state = 'booked') => ({
  deal: { state, externalName: name, externalPhone: phone },
}) as Parameters<typeof dayXContacts>[0][number]

beforeEach(() => {
  saveTokens({ accessToken: 'actor-token', refreshToken: 'refresh' })
  localStorage.setItem('tt_wedding_id', JSON.stringify('dayx'))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); saveTokens(null); localStorage.clear() })

function downloadRecorder() {
  const parts: BlobPart[] = []
  const create = vi.fn(() => 'blob:contacts')
  vi.stubGlobal('URL', class extends URL { static createObjectURL = create; static revokeObjectURL = vi.fn() })
  vi.stubGlobal('Blob', class extends Blob {
    constructor(chunks: BlobPart[], options?: BlobPropertyBag) {
      super(chunks, options)
      parts.push(...chunks)
    }
  })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe('tili-day-contacts.vcf')
  })
  return { create, click, parts }
}

it('folds escaped Cyrillic and emoji without splitting an octet sequence', () => {
  const name = 'Свет, звук; команда\n' + '🎷'.repeat(25)
  const contacts = dayXContacts([
    slot(name, '+7\u00a0(900)\u00a0000-00-00'), slot(name, '+79000000000', 'paid_deposit'),
    slot('Expired', '+79001111111', 'cancelled'), slot('Without phone', null),
    slot('Malformed', '+7;fake=1'), slot('Local\u000bcrew', '8 901 000 00 00', 'done'),
  ])
  expect(contacts).toEqual([{ name, phone: '+79000000000' }, { name: 'Local crew', phone: '89010000000' }])
  const vcf = dayXContactCards(contacts)
  expect(vcf.split('\r\n').every(line => new TextEncoder().encode(line).length <= 75)).toBe(true)
  const unfolded = vcf.replaceAll('\r\n ', '')
  expect(unfolded).toContain('FN:Свет\\, звук\\; команда\\n' + '🎷'.repeat(25) + '\r\n')
  expect(unfolded).toContain('TEL;VALUE=text;TYPE=work:+79000000000')
  expect(unfolded.match(/^BEGIN:VCARD\r?$/gm)).toHaveLength(2)
})

it('checks membership around the fresh slots request before saving', async () => {
  const paths: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    paths.push(path)
    return path.endsWith('/slots') ? json([slot('Студия', '+79000000000')]) : json(wedding('helper'))
  }))
  const download = downloadRecorder()
  render(<DayXContactDownload weddingId="dayx" actorId="actor" role="helper" />)
  fireEvent.click(screen.getByRole('button', { name: buttons[0] }))
  await waitFor(() => expect(download.click).toHaveBeenCalledOnce())
  expect(paths).toEqual(['/api/weddings/dayx', '/api/weddings/dayx/slots', '/api/weddings/dayx'])
  expect(download.parts).toEqual([expect.stringContaining('FN:Студия\r\n')])
})

it('discards the result if membership changes or the session ends', async () => {
  let count = 0
  vi.stubGlobal('fetch', vi.fn(async (path: string) => path.endsWith('/slots')
    ? json([slot('Private', '+79000000000')])
    : json(wedding(++count === 1 ? 'couple' : 'vendor'))))
  const download = downloadRecorder()
  const view = render(<DayXContactDownload weddingId="dayx" actorId="actor" role="couple" />)
  fireEvent.click(screen.getByRole('button', { name: buttons[0] }))
  await screen.findByRole('alert')
  expect(download.create).not.toHaveBeenCalled()
  view.unmount()

  let finish!: (response: Response) => void
  const request = vi.fn(async (path: string) => path.endsWith('/slots')
    ? new Promise<Response>(resolve => { finish = resolve })
    : json(wedding('couple')))
  vi.stubGlobal('fetch', request)
  render(<DayXContactDownload weddingId="dayx" actorId="actor" role="couple" />)
  fireEvent.click(screen.getByRole('button', { name: buttons[0] }))
  await screen.findByRole('button', { name: buttons[1] })
  await waitFor(() => expect(finish).toBeTypeOf('function'))
  await act(async () => {
    saveTokens(null)
    finish(json([slot('Private', '+79000000000')]))
  })
  expect(request).toHaveBeenCalledTimes(2)
  expect(download.create).not.toHaveBeenCalled()
})

it('allows a new export after retiring a queued cross-tab account switch', async () => {
  let finish!: (response: Response) => void
  let slotsReads = 0
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (!path.endsWith('/slots')) return json(wedding('couple'))
    return ++slotsReads === 1
      ? new Promise<Response>(resolve => { finish = resolve })
      : json([slot('Current', '+79000000000')])
  }))
  const download = downloadRecorder()
  render(<DayXContactDownload weddingId="dayx" actorId="actor" role="couple" />)
  fireEvent.click(screen.getByRole('button', { name: buttons[0] }))
  await waitFor(() => expect(finish).toBeTypeOf('function'))
  const original = localStorage.getItem('tt_auth')
  const other = JSON.stringify({ accessToken: 'other-token', refreshToken: 'other-refresh' })
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'tt_auth', storageArea: localStorage, oldValue: original, newValue: other }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'tt_auth', storageArea: localStorage, oldValue: other, newValue: original }))
    finish(json([slot('Retired', '+79001111111')]))
  })
  fireEvent.click(screen.getByRole('button', { name: buttons[0] }))
  await waitFor(() => expect(download.click).toHaveBeenCalledOnce())
  expect(download.parts).toEqual([expect.stringContaining('FN:Current\r\n')])
})
