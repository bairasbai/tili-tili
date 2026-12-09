// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
