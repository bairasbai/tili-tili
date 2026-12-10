import { describe, expect, it } from 'vitest'
import { recommendWeddingStage, weddingCalendarDaysUntil } from './weddingStage'

const stage = (...args: Parameters<typeof weddingCalendarDaysUntil>) => recommendWeddingStage(weddingCalendarDaysUntil(...args))

describe('recommendWeddingStage', () => {
  const now = new Date('2027-01-01T12:00:00Z')

  it.each([
    ['2027-01-01', 'final'],
    ['2027-01-31', 'final'],
    ['2027-02-01', 'mid'],
    ['2027-04-01', 'mid'],
    ['2027-04-02', 'early'],
    ['2026-12-31', 'past'],
    ['2027-02-30', null],
    ['2027-2-01', null],
    [null, null],
  ] as const)('maps %s to %s', (date, expected) => {
    expect(stage(date, 'UTC', now)).toBe(expected)
  })

  it('uses the wedding calendar date even when the device is on the previous day', () => {
    const beforeMidnightUTC = new Date('2027-01-01T20:00:00Z')
    expect(stage('2027-02-01', 'UTC', beforeMidnightUTC)).toBe('mid')
    expect(stage('2027-02-01', 'Asia/Yekaterinburg', beforeMidnightUTC)).toBe('final')
  })

  it.each([null, undefined, 'invalid/zone'])('does not infer the stage from the device when the wedding zone is %s', zone => {
    expect(stage('2027-02-01', zone, new Date('2027-01-01T20:00:00Z'))).toBeNull()
  })

  it('uses calendar days over a daylight saving transition', () => {
    const beforeDST = new Date('2027-03-12T19:00:00Z')
    expect(stage('2027-04-12', 'America/New_York', beforeDST)).toBe('mid')
  })

  it('does not recommend a stage with an invalid current time', () => {
    expect(stage('2027-01-31', 'UTC', new Date(NaN))).toBeNull()
  })
})
