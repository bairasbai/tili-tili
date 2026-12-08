import { useEffect, useState } from 'react'
import { isRealIso } from './weddingDate'
import { weddingCivilDateIn } from './weddingCivilTime'

/** Refresh the wedding calendar without polling its API or re-rendering on every tick. */
export function useWeddingStageClock(date?: string | null, tz?: string | null, trackMinutesUntil: number | null = null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!date || !isRealIso(date)) return
    let timer: number | undefined
    function wake() {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = undefined
      if (document.hidden) return
      const current = Date.now()
      const today = weddingCivilDateIn(tz, current)
      setNow(previous => (trackMinutesUntil === null || previous >= trackMinutesUntil) && weddingCivilDateIn(tz, previous) === today ? previous : current)
      // Supported modern timezones roll over on a minute boundary.
      timer = window.setTimeout(wake, 60_000 - current % 60_000 + 25)
    }
    // Reconcile promptly on a new date/zone, after the first painted frame.
    if (!document.hidden) timer = window.setTimeout(wake, 0)
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      if (timer !== undefined) window.clearTimeout(timer)
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [date, tz, trackMinutesUntil])
  return now
}
