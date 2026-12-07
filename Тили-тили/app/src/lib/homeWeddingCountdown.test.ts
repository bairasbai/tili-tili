import { describe, expect, it } from 'vitest'
import { countdownInWeddingZone, weddingCountdownTarget } from './homeWeddingCountdown'

describe('Home countdown in the wedding zone', () => {
  it('retains 16:00 as a convention in eastern and western venues, not in the device zone', () => {
    expect(weddingCountdownTarget('2027-01-02', 'Asia/Yekaterinburg')).toBe(Date.parse('2027-01-02T11:00:00Z'))
    expect(weddingCountdownTarget('2027-01-02', 'America/New_York')).toBe(Date.parse('2027-01-02T21:00:00Z'))
    expect(countdownInWeddingZone('2027-01-02', 'Asia/Yekaterinburg', new Date('2027-01-02T12:00:00Z'))).toEqual({ m: 0, d: 0, h: 0, min: 0 })
    expect(countdownInWeddingZone('2027-01-02', 'America/New_York', new Date('2027-01-02T18:00:00Z'))).toEqual({ m: 0, d: 0, h: 3, min: 0 })
  })

  it('does not assume a time zone, a normalized invalid date, or an invalid clock', () => {
    const now = new Date('2027-01-01T12:00:00Z')
    expect(countdownInWeddingZone('2027-02-01', null, now)).toBeNull()
    expect(countdownInWeddingZone('2027-02-01', 'Invalid/Zone', now)).toBeNull()
    expect(countdownInWeddingZone('2027-02-30', 'UTC', now)).toBeNull()
    expect(countdownInWeddingZone('2027-02-01', 'UTC', new Date(NaN))).toBeNull()
  })

  it('keeps calendar months across DST and clamps the end-of-month anchor', () => {
    expect(countdownInWeddingZone('2027-04-15', 'America/New_York', new Date('2027-02-15T21:00:00Z'))).toEqual({ m: 2, d: 0, h: 0, min: 0 })
    expect(countdownInWeddingZone('2027-03-30', 'UTC', new Date('2027-01-31T16:00:00Z'))).toEqual({ m: 1, d: 30, h: 0, min: 0 })
  })
})
