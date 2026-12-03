// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { Documents } from '@/pages/Wedding'
import { VenueCostAudit } from '@/components/VenueCostAudit'
import { saveTokens } from './api/client'
import { setI18nLang } from './i18n'
import { StoreProvider } from './store'
import { estimateVenueCosts } from './venueCostAudit'

afterEach(() => { cleanup(); saveTokens(null); localStorage.clear(); vi.unstubAllGlobals(); setI18nLang('ru') })

it('adds itemized charges using integer kopecks and rounds each fractional charge once', () => {
  expect(estimateVenueCosts({ base: '0,20', service: '2,5', corkageRate: '0,03', guests: '3', extraMinutes: '30', extraHourlyRate: '1,01', equipment: '1.11' })).toMatchObject({
    kind: 'estimate', invalid: [], serviceFee: 1n, corkage: 9n, overtime: 51n, equipment: 111n, extras: 172n, total: 192n,
  })
  expect(estimateVenueCosts({ base: '350 000', service: '10', corkageRate: '500', guests: '60', extraMinutes: '60', extraHourlyRate: '15000', equipment: '20000' })).toMatchObject({
    kind: 'estimate', extras: 10_000_000n, total: 45_000_000n,
  })
})

it('distinguishes a blank base from explicit zero and computes large safe-input totals without loss', () => {
  expect(estimateVenueCosts({})).toEqual({ kind: 'empty', invalid: [] })
  expect(estimateVenueCosts({ base: '0', guests: '3', corkageRate: '0', extraMinutes: '10', extraHourlyRate: '0' })).toMatchObject({ kind: 'estimate', total: 0n })
  const safeLimit = '90071992547409.91'
  expect(estimateVenueCosts({ base: safeLimit, corkageRate: safeLimit, guests: '10000' })).toMatchObject({ kind: 'estimate', total: 9_007_199_254_740_991n * 10_001n })
})

it.each([
  [{ base: '100', guests: '12' }, 'corkageRate'], [{ base: '100', corkageRate: '20' }, 'guests'],
  [{ base: '100', extraMinutes: '15' }, 'extraHourlyRate'], [{ base: '100', extraHourlyRate: '1000' }, 'extraMinutes'],
  [{ base: '100', service: '100.01' }, 'service'], [{ base: '100', equipment: '-1' }, 'equipment'],
  [{ base: '100', guests: '10001' }, 'guests'], [{ base: '100', extraMinutes: '1.5' }, 'extraMinutes'],
  [{ base: '1e3' }, 'base'], [{ base: '90071992547409.92' }, 'base'],
] as const)('withholds an estimate for %o and marks %s', (input, field) => {
  expect(estimateVenueCosts(input)).toMatchObject({ kind: 'invalid', invalid: [field] })
})

it('labels the flagged fields and clears an outdated total until the English estimate is complete', () => {
  setI18nLang('en')
  render(<VenueCostAudit checking={false} />)
  fireEvent.click(screen.getByText('Contract terms and venue charges', { selector: 'summary' }))
  const field = (name: string) => screen.getByRole('textbox', { name })
  fireEvent.change(field('Venue base price, ₽'), { target: { value: '1,000' } })
  expect(field('Venue base price, ₽').getAttribute('aria-invalid')).toBe('true')
  fireEvent.change(field('Venue base price, ₽'), { target: { value: '1000' } })
  expect(screen.getByRole('status').textContent).toContain('1,000 ₽')
  fireEvent.change(field('Guests charged corkage'), { target: { value: '5' } })
  expect(field('Corkage per guest, ₽').getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByRole('status').textContent).not.toContain('Estimated total')
  fireEvent.change(field('Corkage per guest, ₽'), { target: { value: '10' } })
  expect(screen.getByRole('status').textContent).toContain('1,050 ₽')
  const consent = screen.getByRole('checkbox', { name: 'Consent to publish photos and video' })
  fireEvent.click(consent)
  expect(consent).toHaveProperty('checked', true)
})

it('returns keyboard focus to the same field after a successful access check', () => {
  const { rerender } = render(<VenueCostAudit checking={false} />)
  fireEvent.click(screen.getByText('Условия договора и доплаты площадки', { selector: 'summary' }))
  const field = screen.getByRole('textbox', { name: 'Базовая цена площадки, ₽' })
  field.focus()
  fireEvent.change(field, { target: { value: '1000' } })
  rerender(<VenueCostAudit checking />)
  expect(screen.queryByRole('textbox', { name: 'Базовая цена площадки, ₽' })).toBeNull()
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Условия договора и доплаты площадки')
  rerender(<VenueCostAudit checking={false} />)
  expect(document.activeElement).toBe(field)
  expect(field).toHaveProperty('value', '1000')
})

const tokens = (sid: string) => ({ accessToken: `e30.${btoa(JSON.stringify({ sub: sid, sid }))}.fixture`, refreshToken: `fixture-${sid}` })

it('uses the real documents route, acts on a focused access check and clears the form for a new session', async () => {
  let error = false
  saveTokens(tokens('a'))
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input).replace(/^\/api/, '')
    const wedding = { id: 'w1', date: '2027-07-20', title: 'Fixture wedding', role: 'couple' }
    if (path === '/weddings/w1/documents' && error) {
      return new Response(JSON.stringify({ error: { code: 'forbidden', message: 'No document access' } }), { status: 403, headers: { 'content-type': 'application/json' } })
    }
    const response = path === '/weddings' ? [wedding] : path === '/weddings/w1' ? wedding : path === '/users/me' ? { id: 'a' } : []
    return new Response(JSON.stringify(response), { headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetcher)
  render(<MemoryRouter initialEntries={['/wedding/documents']}><StoreProvider><Documents /></StoreProvider></MemoryRouter>)
  const summary = await screen.findByText('Условия договора и доплаты площадки', { selector: 'summary' })
  await waitFor(() => expect(summary.closest('details')).toHaveProperty('hidden', false))
  fireEvent.click(summary)
  const field = screen.getByRole('textbox', { name: 'Базовая цена площадки, ₽' })
  fireEvent.change(field, { target: { value: '100000' } })
  expect(screen.getByRole('status').textContent).toContain('100\u00a0000 ₽')

  error = true
  fireEvent.focus(window)
  expect(await screen.findByText('Документы ведёт пара — у вашей роли к ним доступа нет.')).toBeTruthy()
  expect(screen.queryByText('Условия договора и доплаты площадки', { selector: 'summary' })).toBeNull()

  error = false
  await act(async () => saveTokens(tokens('b')))
  const fresh = await screen.findByText('Условия договора и доплаты площадки', { selector: 'summary' })
  await waitFor(() => expect(fresh.closest('details')).toHaveProperty('hidden', false))
  fireEvent.click(fresh)
  expect(screen.getByRole('textbox', { name: 'Базовая цена площадки, ₽' })).toHaveProperty('value', '')
  expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith('/w1/documents'))).toHaveLength(3)
})
