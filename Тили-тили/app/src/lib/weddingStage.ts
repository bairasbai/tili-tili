import { key } from './i18n'
import { isRealIso, todayIn } from './weddingDate'

export type WeddingStageId = 'early' | 'mid' | 'final' | 'all'

/** Recommendations only: the chosen stage never restricts access to an app route. */
export const WEDDING_STAGES = [
  { id: 'early', title: key('Старт и база'), range: key('Больше 90 дней'), links: [
    { label: key('Бюджет'), to: '/wedding/budget' },
    { label: key('Выбор площадки'), to: '/venues' },
    { label: key('Гости и приглашения'), to: '/wedding/guests' },
  ] },
  { id: 'mid', title: key('Детали и зал'), range: key('От 31 до 90 дней'), links: [
    { label: key('Рассадка'), to: '/wedding/seating' },
    { label: key('Меню банкета'), to: '/wedding/catering' },
    { label: key('Личная вечеринка'), to: '/wedding/pre-party' },
  ] },
  { id: 'final', title: key('Финиш и День X'), range: key('От 0 до 30 дней'), links: [
    { label: key('Тайминг'), to: '/wedding/timeline' },
    { label: key('Речи и клятвы'), to: '/tools/speech' },
    { label: key('День X'), to: '/dayx' },
  ] },
] as const

/** Count calendar days in the wedding's time zone, not 24-hour periods across DST. */
export function detectWeddingStage(dateIso: string | null | undefined, now: number, timeZone: string | null): Exclude<WeddingStageId, 'all'> | null {
  if (!dateIso || !isRealIso(dateIso) || !Number.isFinite(now) || !timeZone) return null
  try { new Intl.DateTimeFormat('en', { timeZone }).format(now) } catch { return null }
  const today = todayIn(timeZone, now)
  if (!isRealIso(today)) return null
  const days = Math.round((Date.parse(`${dateIso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
  if (days < 0) return null
  return days <= 30 ? 'final' : days <= 90 ? 'mid' : 'early'
}
