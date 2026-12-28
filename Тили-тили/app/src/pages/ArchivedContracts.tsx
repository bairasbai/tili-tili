import { Link, useSearchParams } from 'react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { ContractAttachments, type ArchivedAttachmentPosition } from '@/components/ContractAttachments'
import { TopBar } from '@/components/chrome'
import { getArchivedContracts } from '@/lib/api/contractAttachments'
import { useApi } from '@/lib/api/useApi'
import { getI18nLang, t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

export default function ArchivedContracts({ vendor = false }: { vendor?: boolean }) {
  const [params] = useSearchParams()
  const before = params.get('before')
  const scope = JSON.stringify([vendor, before])
  const key = useLegacySessionKey(scope)
  return <ArchiveReader key={key} scope={scope} vendor={vendor} before={before} />
}

function ArchiveReader({ scope, vendor, before }: { scope: string; vendor: boolean; before: string | null }) {
  const capture = useLegacyActionScope(scope)
  const q = useApi(() => getArchivedContracts(vendor ? 'vendor' : 'couple', before,
    { assertCurrent: capture().assertCurrent }), [vendor, before, capture])
  const region = useRef<HTMLDivElement>(null)
  const lastFileAction = useRef<{ dealId: string; position: ArchivedAttachmentPosition; opener: HTMLButtonElement } | null>(null)
  const [returning, setReturning] = useState<typeof lastFileAction.current>(null)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const { reload } = q
  const refresh = useCallback(() => {
    const point = lastFileAction.current
    if (point && (document.activeElement === document.body || document.activeElement === point.opener)) setReturning(point)
    reload()
  }, [reload])
  const finishReturn = useCallback(() => { lastFileAction.current = null; setReturning(null) }, [])
  const previewCheck = useRef<ReturnType<typeof window.setInterval> | null>(null)
  const stopPreviewCheck = useCallback(() => {
    if (previewCheck.current === null) return
    window.clearInterval(previewCheck.current)
    previewCheck.current = null
  }, [])
  useEffect(() => stopPreviewCheck, [stopPreviewCheck])
  function rememberFile(dealId: string, position: ArchivedAttachmentPosition, opener: HTMLButtonElement, preview?: Window) {
    const point = { dealId, position, opener }
    lastFileAction.current = point
    stopPreviewCheck()
    if (preview) {
      previewCheck.current = window.setInterval(() => {
        if (!preview.closed) return
        stopPreviewCheck()
        if (lastFileAction.current === point) refresh()
      }, 350)
    }
  }
  const online = useLiveAccess(refresh)
  const data = online && ready(q) && !q.refreshing ? q.data : null
  useEffect(() => {
    if (!returning || !online || q.loading || q.refreshing || data?.items.some(item => item.dealId === returning.dealId)) return
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) region.current?.focus()
      finishReturn()
    })
    return () => cancelAnimationFrame(frame)
  }, [data, finishReturn, online, q.loading, q.refreshing, returning])
  const path = vendor ? '/vendor-app/archived-contracts' : '/archived-contracts'
  const locale = getI18nLang() === 'en' ? 'en-GB' : 'ru-RU'
  return <div ref={region} tabIndex={-1} className="pb-28">
    <TopBar back fallback={vendor ? '/vendor-app/deals' : '/settings'} title={t('Архив договоров')} />
    <div className="px-5 space-y-3">
      {online ? <AsyncState q={q} forbiddenText={q.forbiddenText} />
        : <p role="status" className="text-sm text-[var(--soft)]">{t('Нет связи с сервером')}</p>}
      {online && q.refreshing && <p role="status" className="text-sm text-[var(--soft)]">{t('Обновляем…')}</p>}
      {data?.archiveRetentionDays != null && <p className="text-sm text-[var(--soft)]">
        {t('Срок хранения архива — {days} дн.').replace('{days}', new Intl.NumberFormat(locale).format(data.archiveRetentionDays))}
      </p>}
      {data && !data.items.length && <p className="text-sm text-[var(--soft)]">{t('В архиве нет доступных договоров')}</p>}
      {data?.items.map(item => <article key={item.dealId} className="card-s p-4">
        <h2 className="font-semibold break-words">{item.weddingTitle}</h2>
        {item.performerName && <p className="text-sm break-words">{item.performerName}</p>}
        <p className="text-xs text-[var(--soft)]">{t('Дата архивации')} · <time dateTime={item.archivedAt}>
          {new Date(item.archivedAt).toLocaleDateString(locale)}
        </time></p>
        {item.cleanupEligible && <p className="text-xs text-[var(--rose-deep)]">{t('Срок хранения истёк. Архив может быть удалён при ближайшей очистке.')}</p>}
        <ContractAttachments dealId={item.dealId} archivedOnly archiveReading={{
          open: expanded.has(item.dealId),
          onOpenChange: open => setExpanded(previous => {
            if (previous.has(item.dealId) === open) return previous
            const next = new Set(previous)
            if (open) next.add(item.dealId)
            else next.delete(item.dealId)
            return next
          }),
          onFileAction: (position, opener, preview) => rememberFile(item.dealId, position, opener, preview),
          returnTo: returning?.dealId === item.dealId ? returning.position : undefined,
          onReturn: finishReturn,
        }} />
      </article>)}
      {data?.nextCursor && <Link to={`${path}?${new URLSearchParams({ before: data.nextCursor })}`}
        className="press inline-flex min-h-11 items-center text-sm underline">{t('Следующая страница')}</Link>}
      {before && <Link to={path} className="press inline-flex min-h-11 items-center text-sm underline">{t('К началу архива')}</Link>}
    </div>
  </div>
}
