import { describe, expect, it } from 'vitest'
import { formatManualSubmissionDate } from './manualSubmissionDate'

describe('manual request timestamp presentation', () => {
  it.each(['2026-10-24T13:23:45Z', '2026-10-24T23:59:59+03:00'])('uses explicit locale in the device zone for %s', iso => {
    const instant = new Date(iso)
    expect(formatManualSubmissionDate(iso, 'en')).toBe(instant.toLocaleString('en-GB'))
    expect(formatManualSubmissionDate(iso, 'en')).not.toBe(instant.toLocaleString('en-US'))
    expect(formatManualSubmissionDate(iso, 'ru')).toBe(instant.toLocaleString('ru-RU'))
  })
})
