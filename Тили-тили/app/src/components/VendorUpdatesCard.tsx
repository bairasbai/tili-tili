import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { AsyncState, ready } from '@/components/AsyncState'
import { useApi } from '@/lib/api/useApi'
import { getVendorUpdates } from '@/lib/api/vendor'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { shortWeddingDate } from '@/lib/weddingDate'

export type VendorUpdateAcknowledgment = { pendingId: string | null; revision: number; error: string | null }

export function VendorUpdatesCard({ ack, onAcknowledge }: {
  ack: VendorUpdateAcknowledgment
  onAcknowledge: (id: string) => Promise<void>
}) {
  const updates = useApi(() => navigator.onLine ? getVendorUpdates() : Promise.resolve(null), [ack.revision])
  const accessPending = useRef(true)
  const pageInHistory = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [suspended, setSuspended] = useState(() => document.visibilityState === 'hidden')
  const { data, reload } = updates

  const invalidate = useCallback(() => {
    accessPending.current = true
    if (list.current?.contains(document.activeElement)) heading.current?.focus({ preventScroll: true })
  }, [])
  const recheck = useCallback(() => {
    if (pageInHistory.current || document.visibilityState === 'hidden') return
    invalidate()
    reload()
    setSuspended(false)
  }, [invalidate, reload])
  const online = useLiveAccess(recheck, true)
  const checked = online && !suspended && ready(updates) && !updates.refreshing && data !== null
  const updateList = checked ? data.filter(update => !update.ackAt) : []

  useLayoutEffect(() => { accessPending.current = !checked }, [checked])
  useEffect(() => {
    const suspend = () => {
      invalidate()
      // Commit before the browser can freeze and later restore this document.
      flushSync(() => setSuspended(true))
    }
    const visibility = () => { if (document.visibilityState === 'hidden') suspend() }
    const hidePage = () => {
      pageInHistory.current = true
      suspend()
    }
    const showPage = (event: PageTransitionEvent) => {
      if (!event.persisted || !pageInHistory.current) return
      pageInHistory.current = false
      if (navigator.onLine) recheck()
    }
    window.addEventListener('pagehide', hidePage)
    window.addEventListener('pageshow', showPage)
    window.addEventListener('offline', suspend)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('pagehide', hidePage)
      window.removeEventListener('pageshow', showPage)
      window.removeEventListener('offline', suspend)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [invalidate, recheck])

  function acknowledge(id: string) {
    if (!id || accessPending.current || ack.pendingId !== null) return
    invalidate()
    void onAcknowledge(id)
  }

  return (
    <div className="card p-4 mt-3.5">
      <div className="flex items-center gap-2.5">
        <h2 ref={heading} tabIndex={-1} className="text-[13px] font-bold">{t('Обновления от пар')}</h2>
        {updateList.length > 0 && <span className="ml-auto text-[11.5px] font-bold px-2 py-1 rounded-full bg-[var(--sage-soft)] text-[var(--sage-ink)]">{updateList.length}</span>}
      </div>
      {!online ? <p role="status" className="mt-2.5 text-[11px] text-[var(--soft)]">{t('Нет связи с сервером')}</p>
        : (suspended || updates.refreshing) ? <p role="status" className="mt-2.5 text-[11px] text-[var(--soft)]">{t('Проверяем доступ…')}</p>
          : <AsyncState q={updates} forbiddenText={updates.forbiddenText} />}
      {checked && updateList.length === 0 && (
        <p className="text-[11px] text-[var(--soft)] mt-2.5">{t('Новых изменений нет')}</p>
      )}
      <div ref={list} className="mt-3 space-y-2">
        {updateList.map(update => (
          <div key={update.id} className="flex flex-wrap items-start gap-3 bg-[var(--bg)] rounded-xl px-3 py-2.5">
            <div className="min-w-0 flex-1 basis-32">
              <p className="text-[11.5px] break-words font-bold text-[var(--soft2)] uppercase tracking-wide">
                {update.wedding}{update.weddingDate ? ` · ${shortWeddingDate(update.weddingDate)}` : ''}
              </p>
              <p className="text-[11.5px] mt-0.5 break-words">{update.text}</p>
            </div>
            <button type="button" onClick={() => acknowledge(update.id ?? '')} disabled={ack.pendingId !== null}
              className="press inline-flex min-h-11 min-w-11 max-w-full items-center justify-center px-2 text-[11.5px] font-bold text-[var(--sage-deep)] shrink-0 break-words disabled:opacity-50">
              {ack.pendingId === update.id ? t('Секунду…') : t('Учтено')}
            </button>
          </div>
        ))}
      </div>
      {online && !suspended && ack.error && <p role="alert" className="text-[11px] text-[var(--rose-ink)] leading-relaxed mt-2">{ack.error}</p>}
    </div>
  )
}
