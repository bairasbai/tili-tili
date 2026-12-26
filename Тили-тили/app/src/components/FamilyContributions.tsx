import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, newIdempotencyKey, onSessionChanged, onSessionExpired } from '@/lib/api/client'
import { getFamilyContributionHistory, listFamilyContributions, saveFamilyContribution,
  type FamilyContribution, type FamilyContributionSide, type FamilyContributionWrite } from '@/lib/api/familyContributions'
import { explainError, useApi } from '@/lib/api/useApi'
import { getI18nLang, t } from '@/lib/i18n'
import { fmt, parsePaymentRubles, paymentRubles } from '@/lib/money'
import { useLegacyActionScope, type LegacyAction } from '@/lib/useLegacyActionScope'
import { AsyncState, ready } from './AsyncState'

type Draft = { id: string; version: number; label: string; side?: FamilyContributionSide; promised: string; received: string }
const input = 'block min-h-11 w-full rounded-xl bg-[var(--bg)] px-3 text-sm'
const button = 'min-h-11 rounded-xl border border-[var(--line)] px-3 text-xs font-semibold disabled:opacity-50'
const sideLabels = { couple: 'Пара', bride_family: 'Семья невесты', groom_family: 'Семья жениха',
  other: 'Другой источник', unassigned: 'Без группы' } as const
type Group = keyof typeof sideLabels
const sides = ['couple', 'bride_family', 'groom_family', 'other'] as const
const groupOrder = [...sides, 'unassigned'] as const
const edit = (record: FamilyContribution): Draft => ({
  id: record.id, version: record.version, label: record.label,
  promised: record.promised.amount ? paymentRubles(record.promised.amount) : '',
  received: record.received.amount ? paymentRubles(record.received.amount) : '',
})

export function FamilyContributions({ weddingId, checkingAccess = false }: { weddingId: string; checkingAccess?: boolean }) {
  const [open, setOpen] = useState(false)
  const [expired, setExpired] = useState(false)
  useEffect(() => {
    const invalidate = () => setExpired(true)
    const changed = onSessionChanged(invalidate), ended = onSessionExpired(invalidate)
    return () => { changed(); ended() }
  }, [])
  return <details className="card mt-3.5 p-4" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer min-h-11 py-2 font-semibold">{t('Вклад семьи')}</summary>
    {open && (expired
      ? <p role="alert" className="mt-3 text-sm">{t('Сессия изменилась — откройте бюджет заново.')}</p>
      : <FamilyContributionList weddingId={weddingId} checkingAccess={checkingAccess} />)}
  </details>
}

function FamilyContributionList({ weddingId, checkingAccess }: { weddingId: string; checkingAccess: boolean }) {
  const capture = useLegacyActionScope(JSON.stringify([weddingId, checkingAccess]), weddingId)
  const captureRead = useLegacyActionScope(weddingId, weddingId)
  const q = useApi(() => listFamilyContributions(weddingId, captureRead().assertCurrent), [weddingId, captureRead])
  const { reload } = q
  const [draft, setDraft] = useState<Draft | null>(null)
  const [archive, setArchive] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pending = useRef<LegacyAction | null>(null)
  const privateContent = useRef<HTMLDivElement>(null)
  const checkingStatus = useRef<HTMLParagraphElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const verifying = checkingAccess || q.refreshing
  const supportsSide = q.data?.supportsSide === true
  const savedRecord = draft ? q.data?.items.find(record => record.id === draft.id && record.version === draft.version) : undefined
  const savedSide = savedRecord?.side ?? null
  const groupUnavailable = !supportsSide && draft?.side !== undefined
  const refresh = useCallback(() => {
    const focused = document.activeElement
    if (focused instanceof HTMLElement && privateContent.current?.contains(focused)) previousFocus.current = focused
    reload()
  }, [reload])

  useLayoutEffect(() => {
    const focused = previousFocus.current
    if (!focused) return
    if (verifying) {
      if (document.activeElement === focused || document.activeElement === document.body) checkingStatus.current?.focus()
    } else {
      previousFocus.current = null
      if (focused.isConnected && (document.activeElement === checkingStatus.current || document.activeElement === document.body)) focused.focus()
    }
  }, [verifying])

  useEffect(() => {
    const refreshVisible = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) refresh()
    }
    const restore = (event: PageTransitionEvent) => { if (event.persisted && navigator.onLine) refresh() }
    window.addEventListener('focus', refreshVisible)
    window.addEventListener('online', refreshVisible)
    window.addEventListener('offline', refresh)
    window.addEventListener('pageshow', restore)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      window.removeEventListener('focus', refreshVisible)
      window.removeEventListener('online', refreshVisible)
      window.removeEventListener('offline', refresh)
      window.removeEventListener('pageshow', restore)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [refresh])

  function start(next: Draft | null) {
    setDraft(next)
    setArchive(null)
    setStale(false)
    setError(null)
  }

  async function write(id: string, body: FamilyContributionWrite) {
    if (pending.current || checkingAccess || q.refreshing || stale) return
    const request = capture()
    pending.current = request
    setBusy(true)
    setError(null)
    try {
      await saveFamilyContribution(weddingId, id, body, request.assertCurrent)
      request.assertCurrent()
      if (pending.current !== request || !request.isCurrent()) return
      start(null)
      q.reload()
    } catch (cause) {
      if (pending.current !== request || !request.isCurrent()) return
      if (cause instanceof ApiError && ['stale_family_contribution', 'family_side_not_confirmed'].includes(cause.code)) {
        setStale(Boolean(draft || archive))
        q.reload()
      } else if (cause instanceof ApiError && [401, 403, 404, 410].includes(cause.status)) {
        start(null)
        q.reload()
      } else if (cause instanceof ApiError && cause.status === 422 && body.side !== undefined) {
        refresh()
      }
      setError(explainError(cause))
    } finally {
      if (pending.current === request) {
        pending.current = null
        setBusy(false)
        if (!request.isCurrent()) q.reload()
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || groupUnavailable) return
    const promised = draft.promised.trim() ? parsePaymentRubles(draft.promised, true) : 0
    const received = draft.received.trim() ? parsePaymentRubles(draft.received, true) : 0
    if (!draft.label.trim() || promised === null || received === null || (promised === 0 && received === 0)) {
      setError(t('Введите название и хотя бы одну сумму вклада.'))
      return
    }
    void write(draft.id, { version: draft.version, label: draft.label.trim(), ...(draft.side !== undefined ? { side: draft.side } : {}),
      promised: { amount: promised, currency: 'RUB' }, received: { amount: received, currency: 'RUB' }, archived: false })
  }

  function setArchived(record: FamilyContribution, archived: boolean) {
    void write(record.id, { version: record.version, label: record.label,
      promised: record.promised, received: record.received, archived })
  }

  const blocked = busy || q.refreshing
  const formError = groupUnavailable ? t('Сервер не подтвердил группу вклада. Обновите список.') : error
  return <>
    <p ref={checkingStatus} tabIndex={-1} hidden={!verifying} className="mt-3 text-sm" role="status">{t('Проверяем доступ…')}</p>
    {!verifying && <AsyncState q={q} forbiddenText={q.forbiddenText} />}
    {ready(q) && q.data && <div ref={privateContent} hidden={verifying} inert={verifying} className="mt-3 space-y-3">
    <dl className="grid grid-cols-2 gap-2 text-xs">
      <div><dt>{t('Получено от семьи')}</dt><dd className="tabular font-semibold">{fmt(q.data.received.amount)}</dd></div>
      <div><dt>{t('Ещё обещано')}</dt><dd className="tabular font-semibold">{fmt(q.data.outstanding.amount)}</dd></div>
    </dl>
    {supportsSide && <FamilyContributionGroups items={q.data.items} />}
    {formError && <p role="alert" className="text-xs text-[var(--rose-ink)]">{formError}</p>}
    {draft ? <form onSubmit={submit} className="space-y-2">
      <fieldset disabled={blocked || stale || groupUnavailable} className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs sm:col-span-2">{t('Название записи')}
          <input className={input} maxLength={120} value={draft.label}
            onChange={event => setDraft({ ...draft, label: event.target.value })} />
        </label>
        {supportsSide && <label className="text-xs sm:col-span-2">{t('Группа вклада')}
          <select className={input} value={(draft.side === undefined ? savedSide : draft.side) ?? ''} onChange={event => {
            const side = sides.find(value => value === event.target.value) ?? null
            setDraft({ ...draft, side: side === savedSide ? undefined : side })
          }}>
            <option value="">{t(sideLabels.unassigned)}</option>
            {sides.map(side => <option key={side} value={side}>{t(sideLabels[side])}</option>)}
          </select>
        </label>}
        <label className="text-xs">{t('Обещанная сумма, ₽')}
          <input className={input} inputMode="decimal" value={draft.promised}
            onChange={event => setDraft({ ...draft, promised: event.target.value })} />
        </label>
        <label className="text-xs">{t('Полученная сумма, ₽')}
          <input className={input} inputMode="decimal" value={draft.received}
            onChange={event => setDraft({ ...draft, received: event.target.value })} />
        </label>
        <button type="submit" className={button}>{busy ? t('Сохраняем…') : t('Сохранить вклад')}</button>
      </fieldset>
      <button type="button" className={button} disabled={busy} onClick={() => start(null)}>{t('Отмена')}</button>
    </form> : <button type="button" className={button} disabled={blocked} onClick={() => start({
      id: newIdempotencyKey(), version: 0, label: '', promised: '', received: '',
    })}>{t('Добавить вклад')}</button>}
    {q.data.items.map(record => <div key={record.id} className="space-y-2 border-t border-[var(--line)] pt-2 text-xs">
      <p className="font-semibold break-words">{record.label}</p>
      {supportsSide && <p className="text-[var(--soft)]">{t(sideLabels[record.side ?? 'unassigned'])}</p>}
      {record.archived && <p className="text-[var(--soft)]">{t('Запись в архиве')}</p>}
      <ContributionAmounts record={record} />
      <div className="flex flex-wrap gap-2">
        {record.archived
          ? <button type="button" className={button} disabled={blocked || stale} onClick={() => setArchived(record, false)}>{t('Восстановить вклад')}</button>
          : <button type="button" className={button} disabled={blocked} onClick={() => start(edit(record))}>{t('Исправить вклад')}</button>}
        {!record.archived && archive !== record.id && <button type="button" className={button} disabled={blocked}
          onClick={() => { start(null); setArchive(record.id) }}>{t('Убрать вклад в архив')}</button>}
      </div>
      {archive === record.id && <div className="space-y-1">
        <p>{t('Убрать этот вклад из сводки? Запись останется в истории.')}</p>
        <button type="button" className={button} disabled={blocked || stale} onClick={() => setArchived(record, true)}>{t('Убрать в архив')}</button>
        <button type="button" className={button} disabled={busy} onClick={() => start(null)}>{t('Отмена')}</button>
      </div>}
      {record.version > 1 && <ContributionHistory key={record.version} weddingId={weddingId} id={record.id} supportsSide={supportsSide} />}
    </div>)}
    </div>}
  </>
}

function FamilyContributionGroups({ items }: { items: FamilyContribution[] }) {
  const groups = new Map<Group, { promised: bigint; received: bigint }>()
  let totalPromised = 0n
  for (const item of items) {
    if (item.archived) continue
    const group = item.side ?? 'unassigned'
    const totals = groups.get(group) ?? { promised: 0n, received: 0n }
    const promised = BigInt(item.promised.amount)
    totals.promised += promised
    totals.received += BigInt(item.received.amount)
    totalPromised += promised
    groups.set(group, totals)
  }
  if (!groups.size) return null
  return <section className="space-y-2" aria-label={t('Сводка по группам вкладов')}>
    <h3 className="font-semibold text-sm">{t('Сводка по группам вкладов')}</h3>
    <dl className="grid gap-2 sm:grid-cols-2 text-xs">
      {groupOrder.map(group => {
        const totals = groups.get(group)
        if (!totals) return null
        const share = totalPromised > 0n ? (totals.promised * 200n + totalPromised) / (2n * totalPromised) : null
        return <div key={group} className="rounded-xl bg-[var(--bg)] p-2.5">
          <dt className="font-semibold">{t(sideLabels[group])}</dt>
          <dd>{t('Обещано')} {fmt(totals.promised)}{share === null ? '' : ' · ' + share + '%'}</dd>
          <dd>{t('Получено')} {fmt(totals.received)}</dd>
        </div>
      })}
    </dl>
  </section>
}

function ContributionAmounts({ record }: { record: FamilyContribution }) {
  return <dl className="flex flex-wrap gap-x-3">
    <div><dt className="inline">{t('Обещанная сумма')}</dt>{' '}<dd className="inline tabular">{fmt(record.promised.amount)}</dd></div>
    <div><dt className="inline">{t('Полученная сумма')}</dt>{' '}<dd className="inline tabular">{fmt(record.received.amount)}</dd></div>
  </dl>
}

function ContributionHistory({ weddingId, id, supportsSide }: { weddingId: string; id: string; supportsSide: boolean }) {
  const [open, setOpen] = useState(false)
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer min-h-11 py-2 font-semibold">{t('История вклада')}</summary>
    {open && <ContributionVersions key={String(supportsSide)} weddingId={weddingId} id={id} supportsSide={supportsSide} />}
  </details>
}

function ContributionVersions({ weddingId, id, supportsSide }: { weddingId: string; id: string; supportsSide: boolean }) {
  const capture = useLegacyActionScope(id, weddingId)
  const q = useApi(() => getFamilyContributionHistory(weddingId, id, capture().assertCurrent), [weddingId, id, capture])
  const time = new Intl.DateTimeFormat(getI18nLang(), { dateStyle: 'short', timeStyle: 'short' })
  if (!ready(q) || !q.data) return <AsyncState q={q} />
  return <ul className="mt-2 space-y-2">
    {q.data.items.map(record => <li key={record.version}>
      <p className="text-[var(--soft)] break-words">{time.format(new Date(record.recordedAt))} · {record.label}</p>
      {supportsSide && <p>{t(sideLabels[record.side ?? 'unassigned'])}</p>}
      <ContributionAmounts record={record} />
      {record.archived && <p>{t('Запись в архиве')}</p>}
    </li>)}
  </ul>
}
