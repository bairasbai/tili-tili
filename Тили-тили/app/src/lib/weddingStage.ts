import { isRealIso } from './weddingDate'
import { weddingCivilDateIn } from './weddingCivilTime'

export type WeddingStage = 'early' | 'mid' | 'final'
export type WeddingStageRecommendation = WeddingStage | 'past' | null

/** Compare calendar dates in the wedding's zone, not elapsed hours on the device. */
export function weddingCalendarDaysUntil(
  date: string | null | undefined,
  tz: string | null | undefined,
  now: Date,
): number | null {
  if (!date || !isRealIso(date) || !Number.isFinite(now.getTime())) return null
  const today = weddingCivilDateIn(tz, now.getTime())
  if (!today || !isRealIso(today)) return null
  return (Date.parse(date) - Date.parse(today)) / 86_400_000
}

export function recommendWeddingStage(days: number | null): WeddingStageRecommendation {
  if (days === null) return null
  if (days < 0) return 'past'
  if (days <= 30) return 'final'
  if (days <= 90) return 'mid'
  return 'early'
}
