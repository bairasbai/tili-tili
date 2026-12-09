import { useRef, useState } from 'react'
import { AsyncState } from '@/components/AsyncState'
import { getShuttleRequests, resolveShuttleRequest, type ShuttleChange, type ShuttleDecision } from '@/lib/api/shuttleChanges'
import { explainError, useApi } from '@/lib/api/useApi'
import { key, t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { usePrivateRead } from '@/lib/usePrivateRead'

const statuses = {
  pending: key('Ожидает решения'),
  approved: key('Перенос подтверждён'),
  declined: key('Перенос отклонён'),
  withdrawn: key('Запрос закрыт'),
} satisfies Record<ShuttleChange['status'], string>

export function ShuttleRequestSummary({ request }: { request: ShuttleChange }) {
  return <p className="break-words">
    {request.fromLabel} → {request.toLabel} · {t(statuses[request.status])}
  </p>
}

type ShuttleRequestListProps = { weddingId: string; open: boolean; onChanged: () => void }

export function ShuttleRequestList(props: ShuttleRequestListProps) {
  const scope = useLegacySessionKey(props.weddingId)
  return <ScopedShuttleRequestList key={scope} scope={scope} {...props} />
}

function ScopedShuttleRequestList({ weddingId, open, onChanged, scope }: ShuttleRequestListProps & { scope: string }) {
  const capture = useLegacyActionScope(scope, weddingId)
  const q = useApi(async () => open && navigator.onLine ? getShuttleRequests(weddingId, capture()) : null, [open, weddingId, capture])
  const { data, online, checking, region, keepFocus, refresh } = usePrivateRead(q)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const decide = async (requestId: string, decision: ShuttleDecision) => {
    if (!open || !data || pending.current || !navigator.onLine || document.visibilityState === 'hidden') return
    const action = capture()
    if (!action.isCurrent()) return
    pending.current = true
    keepFocus()
    setBusy(true)
    setError(null)
    try {
      await resolveShuttleRequest(weddingId, requestId, decision, action)
      action.assertCurrent()
      refresh()
      onChanged()
    } catch (cause) {
      if (!action.isCurrent()) return
      setError(explainError(cause))
      refresh()
    } finally {
      pending.current = false
      if (action.isCurrent()) setBusy(false)
    }
  }

  if (!open) return null

  return <div ref={region} role="region" aria-label={t('Запросы на перенос рейса')} tabIndex={-1} className="card p-4 space-y-3">
    {!online ? <p role="status" className="text-[12px] text-[var(--soft)]">{t('Нет связи с сервером')}</p>
      : checking ? <p role="status" className="text-[12px] text-[var(--soft)]">{t('Проверяем доступ…')}</p>
        : <AsyncState q={q} forbiddenText={q.forbiddenText} />}
    {data && error && <p role="alert" className="text-[12px] text-[var(--rose-ink)]">{error}</p>}
    {data && (data.requests.length ? (
      <ul className="space-y-2">{data.requests.map(request => (
        <li key={request.id} className="rounded-xl bg-[var(--bg)] p-3 space-y-2 text-[12px]">
          <b>{request.passengerName}</b>
          <ShuttleRequestSummary request={request} />
          {request.status === 'pending' && <div className="flex flex-wrap gap-2">
            <button disabled={busy} onClick={() => void decide(request.id, 'approved')}
              className="press rounded-xl card-s px-3 py-2">{t('Подтвердить перенос')}</button>
            <button disabled={busy} onClick={() => void decide(request.id, 'declined')}
              className="press rounded-xl card-s px-3 py-2">{t('Отклонить перенос')}</button>
          </div>}
        </li>
      ))}</ul>
    ) : <p className="text-[12px] text-[var(--soft)]">{t('Запросов на перенос пока нет')}</p>)}
  </div>
}
