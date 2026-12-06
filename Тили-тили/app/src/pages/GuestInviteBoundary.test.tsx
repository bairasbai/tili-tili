// @vitest-environment jsdom
import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import Invite from './Invite'
import InviteRedeem from './InviteRedeem'
import { guestToken, saveGuestToken } from '@/lib/api/guest'

const pathOf = (input: RequestInfo | URL) => new URL(String(input), window.location.origin).pathname.replace(/^\/api/, '')
const wedding = { title: 'Анна, Евгений; Тест\\свадьба', date: '2030-06-30', tz: 'Europe/Moscow', venue: 'Зал; вход\\1\r\nЭтаж 2', city: { name: 'Уфа' } }
const rsvp = (guestName: string, date = wedding.date) => Response.json({ guestName, status: 'pending', wedding: { ...wedding, date } })
const defaultResponse = (path: string) => {
  if (path.endsWith('/events')) return Response.json({ events: [] })
  if (path.endsWith('/menu-vote')) return Response.json({ options: [] })
  return Response.json({})
}

afterEach(() => {
  cleanup()
  saveGuestToken(null)
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each(['2030-06-30', '2030-12-31'])('downloads the single all-day event at the boundary of %s with escaped text', async date => {
  saveGuestToken('fixture-guest')
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = pathOf(input)
    return path === '/rsvp/fixture-guest' ? rsvp('Синтетический гость', date) : defaultResponse(path)
  }))
  const capture = vi.fn<(blob: Blob) => string>(() => 'blob:guest-calendar-test')
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: capture, revokeObjectURL: vi.fn() }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

  render(<MemoryRouter initialEntries={['/invite']}><Invite /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть приглашение' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Добавить в календарь (.ics)' }))
  expect(capture).toHaveBeenCalledTimes(1)
  const file = capture.mock.calls[0]![0]
  expect(file.type).toBe('text/calendar;charset=utf-8')
  const calendar = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(file)
  })
  expect(calendar.split('\r\n')).toContain(`DTSTART;VALUE=DATE:${date.replace(/-/g, '')}`)
  expect(calendar).not.toContain('DTEND')
  expect(calendar.split('\r\n')).toContain(String.raw`SUMMARY:Анна\, Евгений\; Тест\\свадьба`)
  expect(calendar.split('\r\n')).toContain(String.raw`LOCATION:Зал\; вход\\1\nЭтаж 2\, Уфа`)
  expect(calendar.endsWith('END:VCALENDAR\r\n')).toBe(true)
})

it.each([503, 200])('keeps a saved invitation separate from a new exchange with unusable HTTP %s', async status => {
  saveGuestToken('old-token')
  let attempts = 0
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const path = pathOf(input)
    if (path === '/invite/new-code') {
      attempts += 1
      if (attempts === 1) return Response.json({}, { status })
      return Response.json({ guestToken: 'new-token' })
    }
    if (path === '/rsvp/old-token') return rsvp('Прежний гость')
    if (path === '/rsvp/new-token') return rsvp('Новый гость')
    return defaultResponse(path)
  })
  vi.stubGlobal('fetch', fetcher)

  render(<StrictMode><MemoryRouter initialEntries={['/i/new-code']}><Routes>
    <Route path="/i/:code" element={<InviteRedeem />} />
    <Route path="/invite" element={<Invite />} />
  </Routes></MemoryRouter></StrictMode>)
  expect((await screen.findByRole('alert')).textContent).toContain('Сервер недоступен')
  expect(attempts).toBe(1)
  expect(guestToken()).toBe('old-token')
  expect(fetcher.mock.calls.some(([path]) => pathOf(path).startsWith('/rsvp/'))).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть приглашение' }))
  expect(attempts).toBe(2)
  expect(guestToken()).toBe('new-token')
  expect(fetcher.mock.calls.some(([path]) => pathOf(path) === '/rsvp/old-token')).toBe(false)
  expect(fetcher.mock.calls.some(([path]) => pathOf(path) === '/rsvp/new-token')).toBe(true)
})
