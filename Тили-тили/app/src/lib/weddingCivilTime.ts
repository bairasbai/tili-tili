/** Civil-time utilities for the Home wedding clock. No locale-formatted strings are parsed. */
const DAY_MS = 86_400_000

export interface WeddingCivilTime {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

export function weddingCivilFormatter(zone?: string | null): Intl.DateTimeFormat | null {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: zone ?? undefined, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
  } catch { return null }
}

export function weddingCivilParts(formatter: Intl.DateTimeFormat, timestamp: number): WeddingCivilTime {
  const values = new Map(formatter.formatToParts(timestamp).map(part => [part.type, part.value]))
  return {
    year: Number(values.get('year')), month: Number(values.get('month')), day: Number(values.get('day')),
    hour: Number(values.get('hour')), minute: Number(values.get('minute')), second: Number(values.get('second')),
  }
}

function wallAsUtc(wall: WeddingCivilTime): number {
  const date = new Date(0)
  date.setUTCFullYear(wall.year, wall.month - 1, wall.day)
  date.setUTCHours(wall.hour, wall.minute, wall.second, 0)
  return date.getTime()
}

export function weddingCivilDateIn(zone: string | null | undefined, timestamp: number): string | null {
  if (!Number.isFinite(timestamp)) return null
  // Keep the existing stage calendar fallback when the optional venue zone is missing/unavailable.
  const formatter = weddingCivilFormatter(zone) ?? weddingCivilFormatter()
  if (!formatter) return null
  const { year, month, day } = weddingCivilParts(formatter, timestamp)
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * Find exact instants for a venue wall time. Check both sides of nearby offset
 * changes, then round-trip each offset: the offset at the naive UTC guess can
 * be on the other side of a transition (Auckland, Chatham).
 * A missing or repeated local time is not an exact single instant.
 */
export function uniqueWeddingCivilInstant(formatter: Intl.DateTimeFormat, wall: WeddingCivilTime): number | null {
  const guess = wallAsUtc(wall)
  if (!Number.isFinite(guess)) return null
  const offsets = new Set<number>()
  for (const days of [-2, -1, 0, 1, 2]) {
    const at = guess + days * DAY_MS
    offsets.add(wallAsUtc(weddingCivilParts(formatter, at)) - at)
  }
  const matches = new Set<number>()
  for (const offset of offsets) {
    const candidate = guess - offset
    const actual = weddingCivilParts(formatter, candidate)
    if (actual.year === wall.year && actual.month === wall.month && actual.day === wall.day
      && actual.hour === wall.hour && actual.minute === wall.minute && actual.second === wall.second) matches.add(candidate)
  }
  return matches.size === 1 ? matches.values().next().value ?? null : null
}
