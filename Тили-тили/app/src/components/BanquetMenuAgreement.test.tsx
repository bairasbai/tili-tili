// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { BanquetMenuAgreement } from './BanquetMenuAgreement'
import { saveTokens } from '@/lib/api/client'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it.each([
  { saved: true, lost: 'headers' },
  { saved: true, lost: 'body' },
  { saved: false, lost: 'headers' },
])('reconciles a lost confirmation response with saved=$saved, missing=$lost', async ({ saved, lost }) => {
  saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: 'venue', sid: 'test' }))}.signature`, refreshToken: 'test' })
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const event = { id: 'banquet', name: 'Банкет', date: '2027-06-16', timeZone: 'Europe/Moscow' }
  const recipient = { id: 'venue', name: 'Площадка' }
  const booking = { dealId: 'booking', event, recipient, isMain: true }
  const current = { id: 'current-menu', event, needsApproval: false, late: false, summary: {
    dishes: [{ id: 'fish', name: 'Рыба', portions: 1 }], confirmedGuests: 1, unselectedGuests: 0, guestsWithDietaryNotes: 1,
  } }
  const previous = { ...current, id: 'previous-menu' }
  const requestKeys = { current: new Map<string, string>() }
  const postKeys: Array<string | null> = []
  let applied = false
  let releaseRead!: () => void
  const pendingRead = new Promise<void>(resolve => { releaseRead = resolve })
  const agreement = () => Response.json({
    role: 'vendor', event, recipient, sendWindow: 'regular', approved: null,
    pending: applied ? null : current, confirmed: applied ? current : previous,
  })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/banquet-menu-bookings')) return Response.json({ bookings: [booking] })
    if (!String(input).endsWith('/banquet-menu/agreement')) throw new Error('Unexpected test route')
    if (init?.method !== 'POST') {
      if (postKeys.length === 1) await pendingRead
      return agreement()
    }
    postKeys.push(new Headers(init.headers).get('Idempotency-Key'))
    if (postKeys.length === 1) {
      applied = saved
      if (lost === 'body') {
        const body = new ReadableStream({
          start(controller) { controller.error(new TypeError('The confirmation body was lost')) },
        })
        return new Response(body, { headers: { 'Content-Type': 'application/json' } })
      }
      throw new TypeError('The confirmation response was lost')
    }
    applied = true
    return agreement()
  }))
  render(<MemoryRouter><BanquetMenuAgreement dealId="booking" requestKeys={requestKeys} /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить меню' }))
  await screen.findByText('Проверяем доступ…')
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => { releaseRead() })
  if (!saved) {
    expect((await screen.findByRole('alert')).textContent).toBe('Сервер недоступен. Попробуйте позже')
    const retry = await screen.findByRole('button', { name: 'Подтвердить меню' })
    expect(requestKeys.current.size).toBe(1)
    fireEvent.click(retry)
  }
  await screen.findByRole('heading', { name: 'Меню подтверждено' })
  expect(screen.queryByRole('button', { name: 'Подтвердить меню' })).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(postKeys).toHaveLength(saved ? 1 : 2)
  expect(postKeys[0]).toBeTruthy()
  if (!saved) expect(postKeys[1]).toBe(postKeys[0])
  expect(requestKeys.current.size).toBe(0)
})

it.each(['visibilitychange', 'pageshow'])('hides the venue summary until access is rechecked on %s', async (eventType) => {
  saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: 'venue', sid: 'test', exp: 2000000000 }))}.signature`, refreshToken: 'test' })
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')

  const event = { id: 'banquet', name: 'Банкет', date: '2027-06-16', timeZone: 'Europe/Moscow' }
  const recipient = { id: 'venue', name: 'Площадка' }
  const booking = { dealId: 'booking', event, recipient, isMain: true }
  let revoked = false
  let release!: () => void
  const recheck = new Promise<void>(resolve => { release = resolve })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).endsWith('/banquet-menu-bookings')) {
      if (!revoked) return Response.json({ bookings: [booking] })
      await recheck
      return Response.json({ error: { code: 'not_found', message: 'Бронь больше недоступна' } }, { status: 404 })
    }
    if (String(input).endsWith('/banquet-menu/agreement')) {
      return Response.json({ role: 'vendor', event, recipient, sendWindow: 'regular', approved: null, confirmed: null,
        pending: { id: 'saved', event, needsApproval: false, late: false, summary: {
          dishes: [{ id: 'fish', name: 'Рыба', portions: 2 }], confirmedGuests: 2, unselectedGuests: 0, guestsWithDietaryNotes: 1,
        } },
      })
    }
    throw new Error(`Unexpected test route: ${String(input)}`)
  }))

  render(<MemoryRouter><BanquetMenuAgreement dealId="booking" requestKeys={{ current: new Map() }} /></MemoryRouter>)
  await screen.findByText('Рыба')
  expect(screen.getByRole('button', { name: 'Подтвердить меню' })).toBeTruthy()

  revoked = true
  if (eventType === 'pageshow') fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }))
  else fireEvent(document, new Event('visibilitychange'))
  expect(screen.queryByText('Рыба')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Подтвердить меню' })).toBeNull()

  release()
  expect((await screen.findByRole('alert')).textContent).toContain('Бронь больше недоступна')
  expect(screen.queryByText('Рыба')).toBeNull()
})

it.each([
  { selectedWedding: 'wedding', requireCurrentSelection: true },
  { selectedWedding: 'other-wedding', requireCurrentSelection: false },
])('keeps the banquet draft with selected wedding $selectedWedding until access or menu changes', async ({
  selectedWedding, requireCurrentSelection,
}) => {
  saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: 'couple', sid: 'test', exp: 2000000000 }))}.signature`, refreshToken: 'test' })
  localStorage.setItem('tt_wedding_id', JSON.stringify(selectedWedding))
  const event = { id: 'banquet', name: 'Дополнительный банкет', date: '2027-06-16', timeZone: 'Europe/Moscow' }
  const recipient = { id: 'venue', name: 'Площадка' }
  const booking = { dealId: 'booking', event, recipient, isMain: false }
  const otherEvent = { ...event, id: 'other', name: 'Второй банкет' }
  const otherBooking = { ...booking, event: otherEvent }
  let menu = { revision: 'first', options: [{ name: 'Рыба' }] }
  let holdAccess = false
  let denied = false
  let refuseWrite = false
  let mixedReadErrors = false
  let release!: () => void
  let releaseLateRefusal!: () => void
  const pendingAccess = new Promise<void>(resolve => { release = resolve })
  let pendingRefusal = new Promise<void>(resolve => { releaseLateRefusal = resolve })
  const refusal = () => Response.json({ error: { code: 'forbidden', message: 'Бронь недоступна' } }, { status: 403 })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    if (path.endsWith('/banquet-menu-bookings')) {
      if (holdAccess) await pendingAccess
      if (denied) return refusal()
      return Response.json({ bookings: [booking, otherBooking] })
    }
    if (path.endsWith('/agreement') && mixedReadErrors) return Response.json(
      { error: { code: 'unavailable', message: 'Временный сбой' } }, { status: 503 },
    )
    if (path.endsWith('/agreement')) return Response.json({
      role: 'couple', event: path.includes('/other/') ? otherEvent : event,
      recipient, sendWindow: 'regular', approved: null, confirmed: null, pending: null,
    })
    if (path.endsWith('/preview')) return Response.json({
      revision: 'preview', summary: { dishes: [], confirmedGuests: 0, unselectedGuests: 0, guestsWithDietaryNotes: 0 },
    })
    if (path.endsWith('/banquet-menu')) {
      if (init?.method === 'PUT' && refuseWrite) return refusal()
      if (mixedReadErrors) {
        await pendingRefusal
        return refusal()
      }
      return Response.json(path.includes('/other/')
        ? { revision: menu.revision, options: [{ name: 'Десерт' }] } : menu)
    }
    throw new Error(`Unexpected test route: ${path}`)
  }))

  render(<MemoryRouter><BanquetMenuAgreement weddingId="wedding" requireCurrentSelection={requireCurrentSelection}
    requestKeys={{ current: new Map() }} /></MemoryRouter>)
  const label = 'Блюда дополнительного банкета, по одному на строку'
  fireEvent.change(await screen.findByRole('textbox', { name: label }), { target: { value: 'Черновик' } })
  holdAccess = true
  fireEvent.focus(window)
  expect(screen.queryByRole('textbox', { name: label })).toBeNull()
  release()
  expect((await screen.findByRole('textbox', { name: label }) as HTMLTextAreaElement).value).toBe('Черновик')

  menu = { revision: 'second', options: [{ name: 'Овощи' }] }
  fireEvent.focus(window)
  const updated = await screen.findByRole('textbox', { name: label }) as HTMLTextAreaElement
  expect(updated.value).toBe('Овощи')

  menu = { revision: 'first', options: [{ name: 'Рыба' }] }
  fireEvent.focus(window)
  expect((await screen.findByRole('textbox', { name: label }) as HTMLTextAreaElement).value).toBe('Рыба')
  menu = { revision: 'second', options: [{ name: 'Овощи' }] }
  fireEvent.focus(window)
  fireEvent.change(await screen.findByRole('textbox', { name: label }), { target: { value: 'Второй черновик' } })

  denied = true
  fireEvent.focus(window)
  await screen.findByRole('alert')
  expect(screen.queryByRole('textbox', { name: label })).toBeNull()
  denied = false
  fireEvent.focus(window)
  const restored = await screen.findByRole('textbox', { name: label }) as HTMLTextAreaElement
  expect(restored.value).toBe('Овощи')
  fireEvent.change(restored, { target: { value: 'Черновик первого банкета' } })
  const picker = screen.getByRole('combobox', { name: 'Банкет и площадка' })
  fireEvent.change(picker, { target: { value: 'booking/other' } })
  expect((await screen.findByRole('textbox', { name: label }) as HTMLTextAreaElement).value).toBe('Десерт')
  fireEvent.change(picker, { target: { value: 'booking/banquet' } })
  const current = await screen.findByRole('textbox', { name: label }) as HTMLTextAreaElement
  expect(current.value).toBe('Овощи')

  refuseWrite = true
  fireEvent.change(current, { target: { value: 'Черновик до отказа записи' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить блюда' }))
  await screen.findByRole('alert')
  expect((await screen.findByRole('textbox', { name: label }) as HTMLTextAreaElement).value).toBe('Овощи')

  fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value: 'Черновик до отказа чтения' } })
  mixedReadErrors = true
  fireEvent.focus(window)
  await screen.findByText('Сервер недоступен. Попробуйте позже')
  await act(async () => releaseLateRefusal())
  mixedReadErrors = false
  fireEvent.focus(window)
  expect((await screen.findByRole('textbox', { name: label }) as HTMLTextAreaElement).value).toBe('Овощи')

  pendingRefusal = new Promise<void>(resolve => { releaseLateRefusal = resolve })
  mixedReadErrors = true
  fireEvent.focus(window)
  await screen.findByText('Сервер недоступен. Попробуйте позже')
  mixedReadErrors = false
  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  const afterRetry = await screen.findByRole('textbox', { name: label }) as HTMLTextAreaElement
  fireEvent.change(afterRetry, { target: { value: 'Новый черновик после повтора' } })
  await act(async () => releaseLateRefusal())
  expect(afterRetry.value).toBe('Новый черновик после повтора')
})
