import { useEffect, useState, useSyncExternalStore } from 'react'
import { RefreshCw } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './ui/dialog'
import { pendingUpdate, requestUpdate, subscribeUpdate, UPDATE_WAIT_MS } from '@/lib/serviceWorkerUpdate'
import { t } from '@/lib/i18n'

export function AppUpdate() {
  const worker = useSyncExternalStore(subscribeUpdate, pendingUpdate)
  const [shownWorker, setShownWorker] = useState(worker)
  const [open, setOpen] = useState(false)
  const [attempt, setAttempt] = useState<'pending' | 'timeout' | 'error' | null>(null)
  const busy = attempt === 'pending'
  if (worker !== shownWorker) {
    setShownWorker(worker)
    setOpen(false)
    setAttempt(null)
  }
  useEffect(() => {
    if (!busy) return
    const timeout = window.setTimeout(() => setAttempt('timeout'), UPDATE_WAIT_MS)
    return () => window.clearTimeout(timeout)
  }, [busy])
  if (!worker) return null
  const update = () => {
    if (busy) return
    try {
      setAttempt(requestUpdate(worker) ? 'pending' : 'error')
    } catch { setAttempt('error') }
  }
  return <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-[13px] bg-[var(--card)] text-[var(--ink)] border-b border-[var(--line)]">
    <span role="status">{t('Доступно обновление')}</span>
    <Dialog open={open} onOpenChange={next => { if (!busy) { setOpen(next); setAttempt(null) } }}>
      <DialogTrigger asChild>
        <button type="button" aria-label={t('Обновить приложение')} className="inline-flex min-h-11 items-center gap-2 px-2 font-semibold"><RefreshCw size={16} aria-hidden="true" />{t('Обновить')}</button>
      </DialogTrigger>
      <DialogContent className="bg-[var(--card)] text-[var(--ink)]" showCloseButton={!busy}>
        <DialogTitle>{t('Обновить приложение')}</DialogTitle>
        <DialogDescription>{t('Открытые вкладки приложения могут перезагрузиться. Несохранённые изменения могут быть потеряны. Проверьте результат незавершённых действий перед обновлением.')}</DialogDescription>
        {attempt === 'error' && <p role="alert">{t('Не удалось применить обновление. Попробуйте ещё раз.')}</p>}
        {attempt === 'timeout' && <p role="alert">{t('Обновление пока не подтверждено. Можно попробовать ещё раз.')}</p>}
        {busy && <span role="status" className="sr-only">{t('Обновляем…')}</span>}
        <div className="flex flex-wrap justify-end gap-3">
          <button type="button" disabled={busy} onClick={() => { setOpen(false); setAttempt(null) }} className="min-h-11 px-3 disabled:opacity-50">{t('Позже')}</button>
          <button type="button" aria-disabled={busy} onClick={update} className="press inline-flex min-h-11 items-center gap-2 rounded-full bg-[var(--primary-action)] px-4 font-semibold text-[var(--primary-action-ink)] aria-disabled:opacity-50"><RefreshCw size={16} aria-hidden="true" />{busy ? t('Обновляем…') : t('Обновить')}</button>
        </div>
      </DialogContent>
    </Dialog>
  </div>
}
