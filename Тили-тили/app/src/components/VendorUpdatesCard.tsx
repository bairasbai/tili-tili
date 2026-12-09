import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { AsyncState, ready } from '@/components/AsyncState'
import { explainError, useApi } from '@/lib/api/useApi'
import { ackVendorUpdate, getVendorUpdates } from '@/lib/api/vendor'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { shortWeddingDate } from '@/lib/weddingDate'

export function VendorUpdatesCard() {
  const updates = useApi(() => navigator.onLine ? getVendorUpdates() : Promise.resolve(null), [])
  const accessPending = useRef(true)
  const ackPending = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [suspended, setSuspended] = useState(false)
  const [acking, setAcking] = useState<string | null>(null)
  const [ackError, setAckError] = useState<string | null>(null)
  const { data, reload } = updates

  const invalidate = useCallback(() => {
    accessPending.current = true
    if (list.current?.contains(document.activeElement)) heading.current?.focus({ preventScroll: true })
  }, [])
  const recheck = useCallback(() => {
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
    window.addEventListener('pagehide', suspend)
    window.addEventListener('offline', suspend)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('pagehide', suspend)
      window.removeEventListener('offline', suspend)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [invalidate])

  async function ack(id: string) {
    if (!id || accessPending.current || ackPending.current) return
    ackPending.current = true
    setAcking(id)
    setAckError(null)
    try {
      await ackVendorUpdate(id)
    } catch (error) {
      setAckError(explainError(error))
    } finally {
      recheck()
      ackPending.current = false
      setAcking(null)
    }
  }

  return (
    <div className="card p-4 mt-3.5">
      <div className="flex items-center gap-2.5">
        <h2 ref={heading} tabIndex={-1} className="text-[13px] font-bold">{t('Обновления от пар')}</h2>
        {updateList.length > 0 && <span className="ml-auto text-[9px] font-bold px-2 py-1 rounded-full bg-[var(--sage-soft)] text-[var(--sage-ink)]">{updateList.length}</span>}
      </div>
      {!online ? <p role="status" className="mt-2.5 text-[11px] text-[var(--soft)]">{t('Нет связи с сервером')}</p>
        : (suspended || updates.refreshing) ? <p role="status" className="mt-2.5 text-[11px] text-[var(--soft)]">{t('Проверяем доступ…')}</p>
          : <AsyncState q={updates} forbiddenText={updates.forbiddenText} />}
      {checked && updateList.length === 0 && (
        <p className="text-[11px] text-[var(--soft)] mt-2.5">{t('Новых изменений нет')}</p>
      )}
      <div ref={list} className="mt-3 space-y-2">
        {updateList.map(update => (
          <div key={update.id} className="flex items-start gap-3 bg-[var(--bg)] rounded-xl px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="text-[9.5px] font-bold text-[var(--soft2)] uppercase tracking-wide">
                {update.wedding}{update.weddingDate ? ` · ${shortWeddingDate(update.weddingDate)}` : ''}
              </p>
              <p className="text-[11.5px] mt-0.5">{update.text}</p>
            </div>
            <button type="button" onClick={() => void ack(update.id ?? '')} disabled={acking !== null}
              className="press text-[9.5px] font-bold text-[var(--sage-deep)] shrink-0 pt-0.5 disabled:opacity-50">
              {acking === update.id ? t('Секунду…') : t('Учтено')}
            </button>
          </div>
        ))}
      </div>
      {online && ackError && <p role="alert" className="text-[11px] text-[var(--rose-ink)] leading-relaxed mt-2">{ackError}</p>}
    </div>
  )
}
