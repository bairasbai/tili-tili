import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ready } from '@/components/AsyncState'
import { isAuthorized } from './api/client'
import type { AsyncData } from './api/useApi'
import { useLiveAccess } from './offlineProgramHooks'
import { useLegacySessionKey } from './useLegacyActionScope'

export function usePrivateReadSession(scope: string) {
  const page = useRef<HTMLDivElement>(null)
  const focusSignIn = useRef(false)
  const rememberFocus = useCallback(() => {
    focusSignIn.current = !isAuthorized() && page.current?.contains(document.activeElement) === true
  }, [])
  const key = useLegacySessionKey(scope, rememberFocus)
  const signIn = useCallback((link: HTMLAnchorElement | null) => {
    if (!link || !focusSignIn.current) return
    focusSignIn.current = false
    if (document.activeElement === document.body) link.focus({ preventScroll: true })
  }, [])
  return { key, page, signIn }
}

/** Keep a private response out of the restored document until the server confirms access. */
export function usePrivateRead<T>(query: AsyncData<T>, reloadRelated?: () => void, suspendOnBlur = false) {
  const { reload } = query
  const region = useRef<HTMLDivElement>(null)
  const inHistory = useRef(false)
  const blurred = useRef(false)
  const rechecking = useRef(false)
  const [suspended, setSuspended] = useState(() => document.visibilityState === 'hidden')
  const keepFocus = useCallback(() => {
    const target = region.current
    if (target && document.activeElement !== target && target.contains(document.activeElement)) {
      target.focus({ preventScroll: true })
    }
  }, [])

  const refresh = useCallback(() => {
    keepFocus()
    reload()
    reloadRelated?.()
  }, [keepFocus, reload, reloadRelated])

  const recheck = useCallback(() => {
    if (inHistory.current || blurred.current || rechecking.current || document.visibilityState === 'hidden') return
    rechecking.current = true
    refresh()
    setSuspended(false)
  }, [refresh])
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
    const blur = () => {
      blurred.current = true
      suspend()
    }
    const focus = () => {
      if (!blurred.current) return
      blurred.current = false
      if (navigator.onLine) recheck()
    }
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', restore)
    window.addEventListener('offline', suspend)
    if (suspendOnBlur) {
      window.addEventListener('blur', blur)
      window.addEventListener('focus', focus)
    }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('offline', suspend)
      if (suspendOnBlur) {
        window.removeEventListener('blur', blur)
        window.removeEventListener('focus', focus)
      }
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [keepFocus, recheck, suspendOnBlur])

  const checking = suspended || query.refreshing
  return { region, online, checking, keepFocus, refresh, data: online && !checking && ready(query) ? query.data : null }
}
