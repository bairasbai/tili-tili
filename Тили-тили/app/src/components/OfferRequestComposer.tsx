import { useLayoutEffect, useRef, useState } from 'react'
import type { ShortlistEntry } from '@/lib/api/shortlist'
import { ApiError, newIdempotencyKey, type ProgramEventPrecondition } from '@/lib/api/client'
import { requestOffers, type OfferRequestInput, type OfferRequestResult } from '@/lib/api/offers'
import { explainError } from '@/lib/api/useApi'
import { parseWholeRubles, rub } from '@/lib/money'
import { t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'
import { formatWeddingDate } from '@/lib/weddingDate'

function resultFromError(error: unknown): OfferRequestResult[] | null {
  if (!(error instanceof ApiError) || error.code !== 'no_request_sent') return null
  const results = error.details.results
  return Array.isArray(results) ? results as OfferRequestResult[] : null
}

function resultText(status: OfferRequestResult['status']): string {
  if (status === 'sent') return t('Запрос отправлен')
  if (status === 'busy') return t('Дата занята')
  if (status === 'already_open') return t('Запрос уже открыт')
  if (status === 'unavailable') return t('Анкета недоступна')
  if (status === 'category_changed') return t('Подрядчик сменил категорию')
  return t('Больше не в кандидатах')
}

function requestDraft(entries: ShortlistEntry[], wishes: string, budget: string):
  { ok: true; body: OfferRequestInput } | { ok: false; error: string } {
  const budgetRubles = budget.trim() ? parseWholeRubles(budget) : null
  if (budget.trim() && (budgetRubles === null || budgetRubles <= 0)) {
    return { ok: false, error: t('Введите бюджет целым числом рублей больше нуля') }
  }
  return { ok: true, body: {
    entryIds: entries.map(entry => entry.id),
    ...(wishes.trim() ? { wishes: wishes.trim() } : {}),
    ...(budgetRubles === null ? {} : { budgetHint: { amount: rub(budgetRubles), currency: 'RUB' } }),
  } }
}

/** Форма одной попытки пары; используется и на месте, и в анкете кандидата. */
type ComposerProps = {
  weddingId: string
  slotId: string
  entries: ShortlistEntry[]
  currentWeddingDate?: string | null
  weddingTz?: string | null
  eventContextKey?: string
  programEventContext?: ProgramEventPrecondition
  forArtist?: boolean
  canRequest?: boolean
  disabled?: boolean
  onChanged: () => void
}

export function OfferRequestComposer(props: ComposerProps) {
  const scope = JSON.stringify([props.weddingId, props.slotId, props.entries, props.currentWeddingDate, props.weddingTz, props.canRequest ?? true, props.eventContextKey, props.programEventContext, props.forArtist])
  const key = useLegacySessionKey(scope)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const open = openKey === key
  if (openKey !== null && !open) setOpenKey(null)
  const focus = useInlineFormFocus<HTMLTextAreaElement>(open)
  return <OfferRequestForm key={key} {...props} scope={scope} open={open}
    setOpen={next => setOpenKey(next ? key : null)} focus={focus} />
}

function OfferRequestForm({
  weddingId,
  slotId,
  entries,
  currentWeddingDate,
  forArtist = false,
  onChanged,
  canRequest = true,
  disabled = false,
  scope,
  programEventContext,
  open,
  setOpen,
  focus,
}: ComposerProps & {
  scope: string
  open: boolean
  setOpen: (open: boolean) => void
  focus: ReturnType<typeof useInlineFormFocus<HTMLTextAreaElement>>
}) {
  const [wishes, setWishes] = useState('')
  const [budget, setBudget] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<OfferRequestResult[]>([])
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null)
  const draft = requestDraft(entries, wishes, budget)
  const draftFingerprint = draft.ok ? JSON.stringify(draft.body) : null
  useLayoutEffect(() => {
    if (attempt.current?.fingerprint !== draftFingerprint) attempt.current = null
  }, [draftFingerprint])
  const capture = useLegacyActionScope(JSON.stringify([scope, wishes, budget]), weddingId)
  const names = Object.fromEntries(entries.map(entry => [entry.id, entry.vendor?.name ?? t('Анкета недоступна')]))
  const invitationDate = forArtist ? formatWeddingDate(currentWeddingDate ?? null) : ''

  const submit = async () => {
    if (!canRequest || disabled || busyRef.current || entries.length < 1 || entries.length > 3) return
    if (!draft.ok) { setError(draft.error); return }
    const body = draft.body
    const fingerprint = JSON.stringify(body)
    const action = capture()
    if (!action.isCurrent()) return
    if (!attempt.current || attempt.current.fingerprint !== fingerprint) {
      attempt.current = { fingerprint, key: newIdempotencyKey() }
    }
    busyRef.current = true
    setBusy(true)
    setError(null)
    setResults([])
    try {
      const response = await requestOffers(weddingId, slotId, body, attempt.current.key, { assertCurrent: action.assertCurrent, programEventContext })
      if (!action.isCurrent()) return
      setResults(response.results)
      attempt.current = null
      setOpen(false)
      onChanged()
    } catch (cause) {
      if (!action.isCurrent()) return
      const failed = resultFromError(cause)
      if (failed) {
        setResults(failed)
        setError(t('Ни одному кандидату запрос не отправлен'))
        onChanged()
      } else {
        setError(explainError(cause))
      }
    } finally {
      if (action.isCurrent()) { busyRef.current = false; setBusy(false) }
    }
  }

  return (
    <div className="mt-3" onChangeCapture={() => { busyRef.current = false; setBusy(false) }}>
      {!open && (
        <button
          ref={focus.triggerRef}
          type="button"
          disabled={disabled || !canRequest || entries.length < 1 || entries.length > 3}
          onClick={() => { setOpen(true); setError(null); setResults([]) }}
          className="press w-full min-h-11 px-2 py-3 rounded-[16px] grad text-[var(--on-grad)] text-[12px] font-semibold break-words [overflow-wrap:anywhere] disabled:opacity-50"
        >{forArtist ? t('Пригласить артиста') : entries.length > 1 ? `${t('Запросить предложение')} (${entries.length})` : t('Запросить предложение')}</button>
      )}
      {open && (
        <div className="card-s rounded-[16px] p-3 space-y-2.5">
          {invitationDate && <p className="text-[12px] font-semibold">{t('Дата выступления')} · {invitationDate}</p>}
          <p className="text-[11px] text-[var(--soft)] leading-relaxed">{t('Пожелания и ориентир увидят только выбранные кандидаты')}</p>
          <textarea
            ref={focus.fieldRef}
            value={wishes}
            onChange={event => setWishes(event.target.value)}
            maxLength={2000}
            aria-label={t('Пожелания к предложению (необязательно)')}
            placeholder={t('Пожелания к предложению (необязательно)')}
            className="w-full min-h-20 rounded-[14px] bg-[var(--bg)] px-3 py-2.5 text-[12px] resize-y"
          />
          <input
            value={budget}
            onChange={event => setBudget(event.target.value)}
            inputMode="numeric"
            placeholder={t('Ориентир бюджета, ₽ (необязательно)')}
            aria-label={t('Ориентир бюджета, ₽ (необязательно)')}
            className="w-full h-11 rounded-[14px] bg-[var(--bg)] px-3 text-[12px]"
          />
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => setOpen(false)} className="press flex-1 min-w-0 min-h-11 px-2 py-2 rounded-full bg-[var(--track)] text-[11px] font-semibold break-words [overflow-wrap:anywhere] disabled:opacity-50">{t('Отмена')}</button>
            <button type="button" disabled={busy || disabled || !canRequest} onClick={() => void submit()} className="press flex-1 min-w-0 min-h-11 px-2 py-2 rounded-full grad text-[var(--on-grad)] text-[11px] font-semibold break-words [overflow-wrap:anywhere] disabled:opacity-50">{busy ? t('Отправляем…') : t('Отправить запрос')}</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-[11px] text-[var(--rose-ink)]">{error}</p>}
      {results.length > 0 && (
        <div role="status" className="mt-2 space-y-1">
          {results.map(result => (
            <p key={result.entryId} className="text-[11px] text-[var(--ink2)]">
              <b>{names[result.entryId] ?? t('Кандидат')}:</b> {resultText(result.status)}
            </p>
          ))}
        </div>
      )}
    </div>
  )
}
