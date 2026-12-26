import { describe, expect, it } from 'vitest'
import { formatAuditInstantUtc } from './formatAuditInstantUtc'

describe('calendar audit instant display', () => {
  it.each(['ru', 'en'])('uses explicit UTC for %s irrespective of browser zone', language => {
    const value = formatAuditInstantUtc('2026-10-25T23:59:58.123Z', language)
    expect(value).toContain('23:59:58')
    expect(value?.endsWith(' UTC')).toBe(true)
    expect(formatAuditInstantUtc('2026-10-26T00:00:00Z', language)).toContain('00:00:00')
  })
  it.each(['2026-10-25T12:01:00Z', '2026-10-25T12:01:00.5Z', '2026-10-25T12:01:00.12Z'])('formats a canonical instant %s', value => {
    expect(formatAuditInstantUtc(value, 'ru')).toContain('12:01:00')
  })
  it.each(['', '2026-02-30T00:00:00Z', '2026-10-25T12:01:00', '2026-10-25T12:01:00+03:00',
    '2026-10-25T12:01:00Z\n', '2026-10-25T24:00:00Z', '2026-10-25'])('does not reinterpret invalid/non-UTC input %s', value => {
    expect(formatAuditInstantUtc(value, 'ru')).toBeNull()
  })
})
