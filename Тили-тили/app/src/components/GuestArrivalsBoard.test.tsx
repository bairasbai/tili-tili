// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GuestArrivalsBoard } from './GuestArrivalsBoard'
import { saveTokens } from '@/lib/api/client'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear() })

it('retries an uncertain save with the same key and deletes the saved arrival', async () => {
  const weddingId = 'w1', partyId = 'p1', itemId = 'a1'
  localStorage.setItem('tt_wedding_id', JSON.stringify(weddingId))
  saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: 'u1', sid: 'test', exp: 2000000000 }))}.signature`, refreshToken: 'fixture' })
  const path = `/api/weddings/${weddingId}/dayx/guest-arrivals`
  const attempts: Array<{ key: string | null; body: object }> = []
  let item: object | null = null
  let deletes = 0
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === path && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      attempts.push({ key: new Headers(init.headers).get('idempotency-key'), body })
      item = { id: itemId, ...body }
      if (attempts.length === 1) return Response.json({ error: { code: 'unavailable', message: 'retry fixture' } }, { status: 503 })
      return Response.json({ id: itemId }, { status: 201 })
    }
    if (String(input) === `${path}/${itemId}` && init?.method === 'DELETE') {
      deletes += 1
      item = null
      return new Response(null, { status: 204 })
    }
    return Response.json({ timeZone: 'Asia/Yekaterinburg', parties: [{ id: partyId, label: 'Семья Орловых' }], items: item ? [item] : [] })
  }))
  const view = render(<GuestArrivalsBoard weddingId={weddingId} active />)
  fireEvent.change(await screen.findByLabelText('Гость или семья'), { target: { value: partyId } })
  fireEvent.change(screen.getByLabelText(/Дата и время встречи/), { target: { value: '2027-06-14T15:30' } })
  fireEvent.change(screen.getByLabelText('Рейс или поезд'), { target: { value: 'Рейс 456' } })
  fireEvent.click(screen.getByRole('button', { name: 'Добавить встречу' }))
  view.rerender(<GuestArrivalsBoard weddingId={weddingId} active={false} />)
  expect(screen.queryByRole('region', { name: 'Табло встреч гостей' })).toBeNull()
  await act(async () => {})
  view.rerender(<GuestArrivalsBoard weddingId={weddingId} active />)
  fireEvent.click(await screen.findByRole('button', { name: 'Повторить сохранение встречи' }))
  expect(await screen.findByText('Рейс 456')).toBeTruthy()
  expect(attempts).toEqual([{
    key: expect.any(String), body: { partyId, arrivesAt: '2027-06-14T10:30:00.000Z', timeZone: 'Asia/Yekaterinburg', transport: 'Рейс 456', greeter: '' },
  }, attempts[0]])
  const opener = await screen.findByRole('button', { name: /Удалить встречу · Семья Орловых/ })
  fireEvent.click(opener)
  expect(deletes).toBe(0)
  expect(screen.getByText('Рейс 456')).toBeTruthy()
  const cancel = screen.getByRole('button', { name: 'Отмена' })
  expect(document.activeElement).toBe(cancel)
  fireEvent.click(cancel)
  expect(deletes).toBe(0)
  const restored = screen.getByRole('button', { name: /Удалить встречу · Семья Орловых/ })
  expect(document.activeElement).toBe(restored)
  fireEvent.click(restored)
  expect(deletes).toBe(0)
  fireEvent.click(screen.getByRole('button', { name: /Удалить · Семья Орловых/ }))
  expect(await screen.findByText('Встреч пока нет')).toBeTruthy()
  expect(deletes).toBe(1)
})
