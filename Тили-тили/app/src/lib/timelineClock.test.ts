import { describe, expect, it } from 'vitest'
import { observationTime, programTime } from './timelineClock'

describe('observationTime', () => {
  const at = '2027-06-15T00:30:00+05:00'
  it('keeps known event-zone formatting and never guesses the device zone', () => {
    expect(observationTime(at, 'Europe/Moscow', 'ru')).toBe(programTime(at, 'Europe/Moscow', 'ru'))
    expect(observationTime(at, 'Europe/Moscow', 'ru')).toBe('14.06.2027 · 22:30')
    expect(observationTime(at, 'Asia/Yekaterinburg', 'en')).toBe('15/06/2027 · 00:30')
  })
  it('labels a readable UTC fallback for a missing or invalid event zone', () => {
    expect(observationTime(at, null, 'ru')).toBe('14.06.2027 · 19:30 UTC')
    expect(observationTime(at, 'not-a-zone', 'en')).toBe('14/06/2027 · 19:30 UTC')
    expect(observationTime(at, '', 'en')).toBe('14/06/2027 · 19:30 UTC')
  })
  it('preserves unparseable source without inventing a UTC label', () => {
    for (const invalid of ['', 'not-a-date', '2027-06-15T00:30:00']) {
      expect(observationTime(invalid, null, 'ru')).toBe(invalid)
    }
  })
})
