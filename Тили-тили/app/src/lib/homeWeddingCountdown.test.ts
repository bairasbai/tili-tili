import { describe, expect, it } from 'vitest'
import { uniqueWeddingCivilInstant, weddingCivilDateIn, weddingCivilFormatter } from './weddingCivilTime'
import { countdownInWeddingZone, weddingCountdownTarget } from './homeWeddingCountdown'

describe('Home countdown in the wedding zone', () => {
  it('retains 16:00 as a convention in eastern and western venues, not in the device zone', () => {
    expect(weddingCountdownTarget('2027-01-02', 'Asia/Yekaterinburg')).toBe(Date.parse('2027-01-02T11:00:00Z'))
    expect(weddingCountdownTarget('2027-01-02', 'America/New_York')).toBe(Date.parse('2027-01-02T21:00:00Z'))
    expect(countdownInWeddingZone('2027-01-02', 'Asia/Yekaterinburg', new Date('2027-01-02T12:00:00Z'))).toEqual({ m: 0, d: 0, h: 0, min: 0 })
    expect(countdownInWeddingZone('2027-01-02', 'America/New_York', new Date('2027-01-02T18:00:00Z'))).toEqual({ m: 0, d: 0, h: 3, min: 0 })
  })

  it('resolves 16:00 on the correct side of a DST transition, including a quarter-hour zone', () => {
    const date = '2027-09-25'
    expect(weddingCountdownTarget(date, 'Pacific/Auckland')).toBe(Date.parse('2027-09-25T04:00:00Z'))
    expect(weddingCountdownTarget(date, 'Pacific/Chatham')).toBe(Date.parse('2027-09-25T03:15:00Z'))
    expect(countdownInWeddingZone(date, 'Pacific/Auckland', new Date('2027-09-25T03:30:00Z'))).toEqual({ m: 0, d: 0, h: 0, min: 30 })
    expect(countdownInWeddingZone(date, 'Pacific/Chatham', new Date('2027-09-25T03:00:00Z'))).toEqual({ m: 0, d: 0, h: 0, min: 15 })
    expect(weddingCivilDateIn('Pacific/Chatham', Date.parse('2027-09-25T11:14:59Z'))).toBe('2027-09-25')
    expect(weddingCivilDateIn('Pacific/Chatham', Date.parse('2027-09-25T11:15:00Z'))).toBe('2027-09-26')
  })

  it('does not resolve a missing/repeated local instant or count an ambiguous month anchor', () => {
    const zone = 'America/New_York'
    const formatter = weddingCivilFormatter(zone)!
    expect(uniqueWeddingCivilInstant(formatter, {year:2027, month:3, day:14, hour:2, minute:30, second:0})).toBeNull()
    expect(uniqueWeddingCivilInstant(formatter, {year:2027, month:11, day:7, hour:1, minute:30, second:0})).toBeNull()
    expect(countdownInWeddingZone('2027-03-14', zone, new Date('2027-02-14T07:30:00Z'))).toEqual({ m: 0, d: 28, h: 12, min: 30 })
    expect(countdownInWeddingZone('2027-11-07', zone, new Date('2027-10-07T05:30:00Z'))).toEqual({ m: 0, d: 31, h: 15, min: 30 })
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
