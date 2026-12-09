import { useState } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { explainError, useApi } from '@/lib/api/useApi'
import { ackVendorUpdate, getVendorUpdates } from '@/lib/api/vendor'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { shortWeddingDate } from '@/lib/weddingDate'

export function VendorUpdatesCard() {
  const updates = useApi(() => navigator.onLine ? getVendorUpdates() : Promise.resolve(null), [])
  const online = useLiveAccess(updates.reload, true)
  const { data } = updates
  const checked = online && ready(updates) && !updates.refreshing && data !== null
  const updateList = checked ? data.filter(update => !update.ackAt) : []
  const [acking, setAcking] = useState<string | null>(null)
  const [ackError, setAckError] = useState<string | null>(null)

  async function ack(id: string) {
    if (!id || acking || !checked) return
    setAcking(id)
    setAckError(null)
    try {
      await ackVendorUpdate(id)
    } catch (error) {
      setAckError(explainError(error))
    } finally {
      updates.reload()
      setAcking(null)
    }
  }

  return (
    <div className="card p-4 mt-3.5">
      <div className="flex items-center gap-2.5">
        <b className="text-[13px]">{t('Обновления от пар')}</b>
        {updateList.length > 0 && <span className="ml-auto text-[9px] font-bold px-2 py-1 rounded-full bg-[var(--sage-soft)] text-[var(--sage-ink)]">{updateList.length}</span>}
      </div>
      {!online ? <p role="status" className="mt-2.5 text-[11px] text-[var(--soft)]">{t('Нет связи с сервером')}</p>
        : updates.refreshing ? <p role="status" className="mt-2.5 text-[11px] text-[var(--soft)]">{t('Проверяем доступ…')}</p>
          : <AsyncState q={updates} forbiddenText={updates.forbiddenText} />}
      {checked && updateList.length === 0 && (
        <p className="text-[11px] text-[var(--soft)] mt-2.5">{t('Новых изменений нет')}</p>
      )}
      <div className="mt-3 space-y-2">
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
