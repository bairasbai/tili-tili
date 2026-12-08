import { useEffect, useState, useSyncExternalStore } from 'react'
import { accessTokenForWs } from './api/client'
import { externalProgramNamespace, offlineScope, registeredProgramNamespace, subscribeOfflineChanges } from './offlineAccess'

export function useProgramOnline(reconnect?: () => void, recheckOnResume = false): boolean {
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const on = () => { setOnline(true); reconnect?.() }, off = () => setOnline(false)
    window.addEventListener('online', on); window.addEventListener('offline', off)
    const resume = () => { if (navigator.onLine) on(); else off() }
    const visible = () => { if (document.visibilityState === 'visible') resume() }
    const restore = (event: PageTransitionEvent) => { if (event.persisted) resume() }
    if (recheckOnResume) {
      window.addEventListener('focus', resume)
      document.addEventListener('visibilitychange', visible)
      window.addEventListener('pageshow', restore)
    }
    return () => {
      window.removeEventListener('online', on); window.removeEventListener('offline', off)
      if (recheckOnResume) {
        window.removeEventListener('focus', resume)
        document.removeEventListener('visibilitychange', visible)
        window.removeEventListener('pageshow', restore)
      }
    }
  }, [recheckOnResume, reconnect])
  return online
}

export function useLiveAccess(reload: () => void, recheckOnResume = false): boolean {
  const online = useProgramOnline(reload, recheckOnResume)
  useEffect(() => {
    if (recheckOnResume) return
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [recheckOnResume, reload])
  return online
}

export function useRegisteredProgramNamespace(): string | null {
  return useSyncExternalStore(subscribeOfflineChanges, () => registeredProgramNamespace(offlineScope(accessTokenForWs())))
}

export function useExternalProgramNamespace(token: string): { namespace: string | null; pending: boolean } {
  const [result, setResult] = useState<{ token: string; namespace: string | null } | null>(null)
  useEffect(() => {
    let alive = true
    void externalProgramNamespace(token).then(namespace => { if (alive) setResult({ token, namespace }) })
    return () => { alive = false }
  }, [token])
  return { namespace: result?.token === token ? result.namespace : null, pending: result?.token !== token }
}
