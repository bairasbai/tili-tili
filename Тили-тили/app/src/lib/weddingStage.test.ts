import { describe, expect, it } from 'vitest'
import { detectWeddingStage } from './weddingStage'

describe('preparation stage uses wedding calendar days', () => {
  const noon = Date.parse('2027-01-01T12:00:00Z')
  it('keeps 30 and 90 day boundaries explicit', () => {
    expect(detectWeddingStage('2027-01-31', noon, 'UTC')).toBe('final')
    expect(detectWeddingStage('2027-02-01', noon, 'UTC')).toBe('mid')
    expect(detectWeddingStage('2027-04-01', noon, 'UTC')).toBe('mid')
    expect(detectWeddingStage('2027-04-02', noon, 'UTC')).toBe('early')
  })
  it('does not assign a stage for missing/invalid/past dates or an unknown zone', () => {
    for (const date of [null, '', '2027-02-29', '2027-13-01', '2026-12-31']) {
      expect(detectWeddingStage(date, noon, 'UTC')).toBeNull()
    }
    expect(detectWeddingStage('2027-02-01', noon, null)).toBeNull()
    expect(detectWeddingStage('2027-02-01', noon, 'Not/A_Zone')).toBeNull()
    expect(detectWeddingStage('2027-02-01', NaN, 'UTC')).toBeNull()
  })
  it('uses the date at the wedding location on opposite sides of midnight', () => {
    const instant = Date.parse('2027-01-01T21:30:00Z')
    expect(detectWeddingStage('2027-02-01', instant, 'Europe/Moscow')).toBe('final')
    expect(detectWeddingStage('2027-02-01', instant, 'America/New_York')).toBe('mid')
  })
  it('handles leap days and daylight saving without shortening a calendar day', () => {
    expect(detectWeddingStage('2028-02-29', Date.parse('2028-01-30T12:00:00Z'), 'UTC')).toBe('final')
    expect(detectWeddingStage('2027-04-13', Date.parse('2027-03-13T16:00:00Z'), 'America/New_York')).toBe('mid')
  })
})
