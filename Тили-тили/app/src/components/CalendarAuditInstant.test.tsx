// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { CalendarAuditInstant } from './CalendarAuditInstant'

afterEach(cleanup)
it('shows a readable UTC instant while keeping the original exact value visible', () => {
  const value = '2026-10-25T12:01:00.123Z'
  const { container } = render(<CalendarAuditInstant value={value} />)
  const time = container.querySelector('time')
  expect(time?.dateTime).toBe(value)
  expect(time?.textContent).toContain('12:01:00')
  expect(time?.textContent).toContain('UTC')
  expect(screen.getByText('(' + value + ')')).toBeTruthy()
})
it('keeps an unexpected historical value as text instead of inventing a date', () => {
  const value = '2026-10-25T12:01:00+03:00'
  const { container } = render(<CalendarAuditInstant value={value} />)
  expect(container.querySelector('time')).toBeNull()
  expect(screen.getByText(value)).toBeTruthy()
})
