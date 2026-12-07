import { act, fireEvent, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useWeddingStageClock } from './useWeddingStageClock'
import { recommendWeddingStage, weddingCalendarDaysUntil } from './weddingStage'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const date = '2027-02-01'
const tz = 'Asia/Yekaterinburg'
function useStage() {
  const timestamp = useWeddingStageClock(date, tz)
  const days = weddingCalendarDaysUntil(date, tz, new Date(timestamp))
  return { days, stage: recommendWeddingStage(days) }
}

describe('useWeddingStageClock', () => {
  it('updates countdown minutes until 16:00 and not afterward while the calendar day stays the same', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-02-01T10:58:59Z'))
    const target = Date.parse('2027-02-01T11:00:00Z')
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const { result, unmount } = renderHook(() => useWeddingStageClock(date, tz, target))
    act(() => { vi.advanceTimersByTime(1_025) })
    expect(result.current).toBe(Date.parse('2027-02-01T10:59:00.025Z'))
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(result.current).toBe(target + 25)
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(result.current).toBe(target + 25)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('changes both day count and recommendation over wedding midnight without reopening', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-01T18:59:59Z'))
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const { result, unmount } = renderHook(useStage)
    expect(result.current).toEqual({ days: 31, stage: 'mid' })
    act(() => { vi.advanceTimersByTime(1_025) })
    expect(result.current).toEqual({ days: 30, stage: 'final' })
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('pauses while hidden, resynchronizes when visible, and removes listeners on teardown', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-01T18:59:59Z'))
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const { result, unmount } = renderHook(useStage)
    hidden.mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
    expect(vi.getTimerCount()).toBe(0)
    act(() => { vi.advanceTimersByTime(120_000) })
    expect(result.current.days).toBe(31)
    hidden.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    expect(result.current).toEqual({ days: 30, stage: 'final' })
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    fireEvent(window, new Event('focus'))
    expect(vi.getTimerCount()).toBe(0)
  })
})
