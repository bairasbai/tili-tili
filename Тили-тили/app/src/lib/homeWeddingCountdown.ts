import { isRealIso, type Countdown } from './weddingDate'
import { uniqueWeddingCivilInstant, weddingCivilFormatter, weddingCivilParts, type WeddingCivilTime } from './weddingCivilTime'

/** Existing Home convention; not a scheduled ceremony time. */
const TARGET_HOUR = 16
export const HOME_COUNTDOWN_TIME = `${TARGET_HOUR}:00`
const MINUTE = 60_000
const MINS_PER_DAY = 1_440

export function hasWeddingCountdownZone(tz: string | null | undefined): tz is string {
  return !!tz && weddingCivilFormatter(tz) !== null
}

function validWeddingDate(date: string | null | undefined): WeddingCivilTime | null {
  if (!date || !isRealIso(date)) return null
  return {
    year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)),
    hour: TARGET_HOUR, minute: 0, second: 0,
  }
}

export function weddingCountdownTarget(date: string | null | undefined, tz: string | null | undefined): number | null {
  const wall = validWeddingDate(date)
  const formatter = tz ? weddingCivilFormatter(tz) : null
  return wall && formatter ? uniqueWeddingCivilInstant(formatter, wall) : null
}

/** Calendar months in the wedding zone; hours/minutes are actual elapsed time. */
export function countdownInWeddingZone(
  date: string | null | undefined,
  tz: string | null | undefined,
  now: Date,
): Countdown | null {
  const ms = now.getTime()
  const targetWall = validWeddingDate(date)
  const formatter = tz ? weddingCivilFormatter(tz) : null
  if (!targetWall || !formatter || !Number.isFinite(ms)) return null
  const target = uniqueWeddingCivilInstant(formatter, targetWall)
  if (target === null) return null
  if (ms >= target) return { m: 0, d: 0, h: 0, min: 0 }

  const currentWall = weddingCivilParts(formatter, ms)
  const { year, month, day } = currentWall
  let months = Math.max(0, (targetWall.year - year) * 12 + targetWall.month - month)
  let anchor = ms
  // Only count complete calendar months with an unambiguous anchor. A gap or
  // fold can prevent this month from having the same exact local clock time.
  while (months > 0) {
    const last = new Date(Date.UTC(year, month + months, 0))
    const match = uniqueWeddingCivilInstant(formatter, {
      ...currentWall,
      year: last.getUTCFullYear(), month: last.getUTCMonth() + 1, day: Math.min(day, last.getUTCDate()),
    })
    if (match !== null && match + now.getUTCMilliseconds() <= target) {
      anchor = match + now.getUTCMilliseconds()
      break
    }
    months -= 1
  }
  const rest = Math.floor((target - anchor) / MINUTE)
  return { m: months, d: Math.floor(rest / MINS_PER_DAY), h: Math.floor(rest / 60) % 24, min: rest % 60 }
}
