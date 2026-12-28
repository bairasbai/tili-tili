import { useId, useLayoutEffect, useRef, useState } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { ApiError } from '@/lib/api/client'
import { getReceivedGifts, saveReceivedGift, type ReceivedGift, type ReceivedGiftWrite } from '@/lib/api/receivedGifts'
import { explainError, useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { fmt } from '@/lib/money'
import { parsePaymentRubles, paymentRubles } from '@/lib/paymentAmount'
import { useLegacyActionScope, type LegacyAction } from '@/lib/useLegacyActionScope'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'
import { copyText } from '@/lib/utils'

type Draft = {
  id: string
  version: number
  giverName: string
  giftName: string
  rubles: string
  thanked: boolean
  archived: boolean
}

const actionClass = 'press min-h-11 rounded-[8px] border border-[var(--line)] px-3 py-2 font-semibold disabled:opacity-50'
const primaryClass = 'press min-h-12 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] px-4 py-2 font-semibold disabled:opacity-50'
const inputClass = 'block w-full rounded-xl border border-[var(--line)] bg-transparent p-2'

function draftOf(gift?: ReceivedGift): Draft {
  return {
    id: gift?.id ?? crypto.randomUUID(), version: gift?.version ?? 0,
    giverName: gift?.giverName ?? '', giftName: gift?.giftName ?? '',
    rubles: gift?.cash ? paymentRubles(gift.cash.amount) : '',
    thanked: gift?.thanked ?? false, archived: gift?.archived ?? false,
  }
}

type JournalProps = { weddingId: string; checkingAccess: boolean; onAccessReady?: (section: HTMLElement) => void }

export function ReceivedGifts({ weddingId, checkingAccess, onAccessReady }: JournalProps) {
  const id = useId()
  const [disclosure, setDisclosure] = useState<'initial' | 'open' | 'closed'>('initial')
  const open = disclosure === 'open'
  return (
    <section className="card-s p-4 mt-4 text-sm">
      <button type="button" className="press w-full text-left font-semibold"
        aria-expanded={open} aria-controls={id} onClick={() => setDisclosure(open ? 'closed' : 'open')}>
        {t('Полученные подарки')}
      </button>
      <div id={id} hidden={!open || checkingAccess}>
        {disclosure !== 'initial' && <GiftJournal weddingId={weddingId} checkingAccess={checkingAccess} onAccessReady={open ? onAccessReady : undefined} />}
      </div>
    </section>
  )
}

function GiftJournal({ weddingId, checkingAccess, onAccessReady }: JournalProps) {
  const fieldId = useId()
  const capture = useLegacyActionScope(JSON.stringify([weddingId, checkingAccess]), weddingId)
  const q = useApi(() => checkingAccess ? Promise.resolve(null) : getReceivedGifts(weddingId, capture()), [weddingId, capture, checkingAccess])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [triggerGiftId, setTriggerGiftId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<{ text: string; id: string; version: number } | null>(null)
  const pending = useRef(false)
  const retry = useRef<{ fingerprint: string; operationId: string } | null>(null)
  const journal = useRef<HTMLDivElement>(null)
  const statusTarget = useRef<HTMLParagraphElement>(null)
  const focusAfterSave = useRef(false)
  const data = ready(q) ? q.data : null
  const disabled = busy || checkingAccess || q.refreshing || !data
  const show = !checkingAccess && !!data && !q.refreshing

  useLayoutEffect(() => {
    if (show && journal.current) onAccessReady?.(journal.current)
  }, [show, onAccessReady])

  useLayoutEffect(() => {
    if (!status || !focusAfterSave.current) return
    focusAfterSave.current = false
    if (document.activeElement === document.body) statusTarget.current?.focus()
  }, [status])
  const { triggerRef, fieldRef, fallbackRef } = useInlineFormFocus(draft !== null)

  function openDraft(gift?: ReceivedGift) {
    setTriggerGiftId(gift?.id ?? null)
    setDraft(draftOf(gift))
    setError(null)
    setStatus(null)
  }

  async function run(action: (scope: LegacyAction) => Promise<void>) {
    if (disabled || pending.current) return
    const scope = capture()
    if (!scope.isCurrent()) return
    pending.current = true
    setBusy(true)
    setError(null)
    setStatus(null)
    try {
      await action(scope)
    } catch (reason) {
      if (!scope.isCurrent()) return
      setError(explainError(reason))
      if (reason instanceof ApiError && ([401, 403, 404, 410].includes(reason.status) || reason.code === 'received_gifts_not_open')) {
        setDraft(null)
        retry.current = null
        q.reload()
      } else if (reason instanceof ApiError && reason.code === 'stale_received_gift') {
        q.reload()
      }
    } finally {
      pending.current = false
      setBusy(false)
      if (!scope.isCurrent()) q.reload()
    }
  }

  function save(next: Draft) {
    const startedWithFocus = journal.current?.contains(document.activeElement)
    void run(async scope => {
      const giverName = next.giverName.trim()
      const giftName = next.giftName.trim() || null
      const amount = parsePaymentRubles(next.rubles)
      if (!giverName || (!giftName && amount === null) || (next.rubles.trim() && amount === null)) {
        setError(t('Укажите дарителя и подарок или положительную сумму с точностью до копейки.'))
        return
      }
      const values: Omit<ReceivedGiftWrite, 'operationId'> = {
        version: next.version, giverName, giftName, cash: amount === null ? null : { amount, currency: 'RUB' },
        thanked: next.thanked, archived: next.archived,
      }
      const fingerprint = JSON.stringify([next.id, values])
      if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, operationId: crypto.randomUUID() }
      const saved = await saveReceivedGift(weddingId, next.id, { ...values, operationId: retry.current.operationId }, scope)
      if (!scope.isCurrent()) return
      retry.current = null
      focusAfterSave.current = !!startedWithFocus
      setDraft(null)
      setStatus({ text: t('Запись о подарке сохранена'), id: saved.id, version: saved.version })
      q.reload()
    })
  }

  function copyThanks(gift: ReceivedGift) {
    void run(async scope => {
      const current = await getReceivedGifts(weddingId, scope)
      if (!scope.isCurrent()) return
      if (!current.items.some(item => item.id === gift.id && item.version === gift.version && !item.archived)) {
        setError(t('Запись о подарке изменилась. Выберите её снова.'))
        q.reload()
        return
      }
      const copied = await copyText(t('Спасибо за подарок и за то, что разделили с нами этот день!'), scope.isCurrent)
      if (scope.isCurrent()) setStatus({
        text: t(copied ? 'Текст благодарности скопирован' : 'Не удалось скопировать текст благодарности'),
        id: gift.id, version: gift.version,
      })
    })
  }

  if (checkingAccess) return null
  const latestDraft = draft && data?.items.find(item => item.id === draft.id)
  const staleDraft = !!draft && draft.version > 0 && latestDraft?.version !== draft.version
  const statusGift = show && status && data.items.find(gift => gift.id === status.id && gift.version === status.version)

  function renderGift(gift: ReceivedGift) {
    const context = fieldId + '-entry-' + gift.id
    return <li key={gift.id} className="border-t border-[var(--line)] py-3">
      <div id={context} className="[overflow-wrap:anywhere]">
        <p className="font-semibold">{gift.giverName}</p>
        <p>{[gift.giftName, gift.cash ? fmt(gift.cash.amount) : null].filter(Boolean).join(' · ')}</p>
      </div>
      <p>{t(gift.thanked ? 'Благодарность отмечена' : 'Благодарность не отмечена')}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button ref={triggerGiftId === gift.id ? triggerRef : undefined} aria-describedby={context} type="button" className={actionClass} disabled={disabled || !!draft} onClick={() => openDraft(gift)}>{t('Редактировать')}</button>
        <button type="button" aria-describedby={context} className={actionClass} disabled={disabled || !!draft}
          onClick={() => save({ ...draftOf(gift), archived: !gift.archived })}>{t(gift.archived ? 'Вернуть запись' : 'В архив')}</button>
        {!gift.archived && <button type="button" aria-describedby={context} className={actionClass} disabled={disabled || !!draft}
          onClick={() => copyThanks(gift)}>{t('Скопировать благодарность')}</button>}
      </div>
    </li>
  }

  return <div ref={journal} className="mt-3 space-y-3" aria-busy={q.refreshing}>
    <AsyncState q={q} forbiddenText={q.forbiddenText} />
    {error && <p role="alert">{error}</p>}
    {status && <p ref={statusTarget} tabIndex={-1} role="status" className="rounded-lg bg-[var(--sage-soft)] p-3 [overflow-wrap:anywhere]">
      {status.text}
      {statusGift && <span className="block text-sm">{[statusGift.giverName, statusGift.giftName, statusGift.cash ? fmt(statusGift.cash.amount) : null].filter(Boolean).join(' · ')}</span>}
    </p>}
    {show && <>
      <dl className="grid gap-2 sm:grid-cols-3">
        <div><dt>{t('Получено подарков')}</dt><dd className="font-semibold">{data.activeCount}</dd></div>
        <div><dt>{t('Известная сумма конвертов')}</dt><dd className="font-semibold">{data.cash ? fmt(data.cash.amount) : t('Суммы не указаны')}</dd></div>
        <div><dt>{t('Отмечено благодарностей')}</dt><dd className="font-semibold">{data.thankedCount}</dd></div>
      </dl>
      {draft ? (
        <form className="grid gap-2" onSubmit={event => { event.preventDefault(); if (!staleDraft) save(draft) }}>
          <label>{t('От кого подарок')}<input id={fieldId + '-giver'} ref={fieldRef} className={inputClass} required maxLength={120} value={draft.giverName} disabled={disabled}
            onChange={event => setDraft({ ...draft, giverName: event.target.value })} /></label>
          <label>{t('Что подарили')}<input id={fieldId + '-gift'} className={inputClass} maxLength={200} value={draft.giftName} disabled={disabled}
            onChange={event => setDraft({ ...draft, giftName: event.target.value })} /></label>
          <label>{t('Сумма конверта в рублях')}<input id={fieldId + '-sum'} className={inputClass} inputMode="decimal" maxLength={26} value={draft.rubles} disabled={disabled}
            onChange={event => setDraft({ ...draft, rubles: event.target.value })} /></label>
          <label className="flex items-center gap-2"><input id={fieldId + '-thanked'} type="checkbox" checked={draft.thanked} disabled={disabled}
            onChange={event => setDraft({ ...draft, thanked: event.target.checked })} />{t('Уже поблагодарили')}</label>
          {staleDraft && <p role="alert">{t('Запись о подарке изменилась. Выберите её снова.')}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primaryClass} disabled={disabled || staleDraft}>{t('Сохранить подарок')}</button>
            <button type="button" className={actionClass} disabled={busy} onClick={() => { setDraft(null); setError(null) }}>{t('Отмена')}</button>
          </div>
        </form>
      ) : <button ref={triggerGiftId === null ? triggerRef : undefined} type="button" className={primaryClass} disabled={disabled} onClick={() => openDraft()}>{t('Записать подарок')}</button>}
      {data.activeCount === 0 && <p>{t('Полученные подарки пока не записаны')}</p>}
      <ul>{data.items.filter(gift => !gift.archived).map(renderGift)}</ul>
      {data.items.some(gift => gift.archived) && <details>
        <summary ref={fallbackRef} className="cursor-pointer font-semibold">{t('Архив полученных подарков')}</summary>
        <ul>{data.items.filter(gift => gift.archived).map(renderGift)}</ul>
      </details>}
    </>}
  </div>
}
