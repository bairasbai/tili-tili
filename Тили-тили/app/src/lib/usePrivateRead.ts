import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ready } from '@/components/AsyncState'
import type { AsyncData } from './api/useApi'
import { useLiveAccess } from './offlineProgramHooks'

/** Keep a private response out of the restored document until the server confirms access. */
export function usePrivateRead<T>(query: AsyncData<T>, reloadRelated?: () => void) {
  const { reload } = query
  const region = useRef<HTMLDivElement>(null)
  const inHistory = useRef(false)
  const rechecking = useRef(false)
  const [suspended, setSuspended] = useState(() => document.visibilityState === 'hidden')
  const keepFocus = useCallback(() => {
    const target = region.current
    if (target && document.activeElement !== target && target.contains(document.activeElement)) {
      target.focus({ preventScroll: true })
    }
  }, [])

  const recheck = useCallback(() => {
    if (inHistory.current || rechecking.current || document.visibilityState === 'hidden') return
    rechecking.current = true
    keepFocus()
    reload()
    reloadRelated?.()
    setSuspended(false)
  }, [keepFocus, reload, reloadRelated])
  const online = useLiveAccess(recheck, true)

  useLayoutEffect(() => {
    if (!query.loading && !query.refreshing) rechecking.current = false
  }, [query.data, query.error, query.failure, query.loading, query.refreshing])

  useEffect(() => {
    const suspend = () => {
      rechecking.current = false
      keepFocus()
      // The browser may freeze this document immediately after pagehide.
      flushSync(() => setSuspended(true))
    }
    const hide = () => {
      inHistory.current = true
      suspend()
    }
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted || !inHistory.current) return
      inHistory.current = false
      if (navigator.onLine) recheck()
    }
    const visibility = () => { if (document.visibilityState === 'hidden') suspend() }
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', restore)
    window.addEventListener('offline', suspend)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('offline', suspend)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [keepFocus, recheck])

  const checking = suspended || query.refreshing
  return { region, online, checking, data: online && !checking && ready(query) ? query.data : null }
}
