import { isRealIso, isoAtWeddingTime, todayIn, type Countdown } from './weddingDate'

/** Existing Home convention; not a scheduled ceremony time. */
export const HOME_COUNTDOWN_TIME = '16:00'
const MINUTE = 60_000
const DAY = 86_400_000

export function hasWeddingCountdownZone(tz: string | null | undefined): tz is string {
  if (!tz) return false
  try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return true } catch { return false }
}

export function weddingCountdownTarget(date: string | null | undefined, tz: string | null | undefined): number | null {
  if (!date || !isRealIso(date) || !hasWeddingCountdownZone(tz)) return null
  const iso = isoAtWeddingTime(date, HOME_COUNTDOWN_TIME, tz)
  return iso ? Date.parse(iso) : null
}

/** Calendar months in the wedding zone; hours/minutes are actual elapsed time. */
export function countdownInWeddingZone(
  date: string | null | undefined,
  tz: string | null | undefined,
  now: Date,
): Countdown | null {
  const ms = now.getTime()
  if (!date || !tz || !Number.isFinite(ms)) return null
  const target = weddingCountdownTarget(date, tz)
  if (target === null) return null
  if (ms >= target) return { m: 0, d: 0, h: 0, min: 0 }

  const [year, month, day] = todayIn(tz, ms).split('-').map(Number)
  const [targetYear, targetMonth] = date.split('-').map(Number)
  if (year === undefined || month === undefined || day === undefined || targetYear === undefined || targetMonth === undefined) return null
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(now)
  const anchorFor = (months: number) => {
    if (months <= 0) return ms
    const last = new Date(Date.UTC(year, month + months, 0))
    const anchorDay = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(day, last.getUTCDate())))
    const anchor = isoAtWeddingTime(anchorDay.toISOString().slice(0, 10), time, tz)
    return anchor ? Date.parse(anchor) + now.getUTCSeconds() * 1_000 + now.getUTCMilliseconds() : NaN
  }
  let months = Math.max(0, (targetYear - year) * 12 + targetMonth - month)
  let anchor = anchorFor(months)
  if (anchor > target) anchor = anchorFor(--months)
  if (!Number.isFinite(anchor)) return null
  const rest = Math.floor((target - anchor) / MINUTE)
  const minsPerDay = DAY / MINUTE
  return { m: months, d: Math.floor(rest / minsPerDay), h: Math.floor(rest / 60) % 24, min: rest % 60 }
}
