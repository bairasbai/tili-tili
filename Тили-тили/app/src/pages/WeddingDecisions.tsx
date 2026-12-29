import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { TopBar } from '@/components/chrome'
import { ApiError } from '@/lib/api/client'
import { createCoupleDecision, getCoupleDecisions, proposeCoupleDecision, respondCoupleDecision } from '@/lib/api/coupleDecisions'
import type { CoupleDecision, CoupleDecisionCreate } from '@/lib/api/coupleDecisions'
import { explainError, noWedding, useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { useStore } from '@/lib/store'
import { useLegacyActionScope, useLegacySessionKey, type LegacyAction } from '@/lib/useLegacyActionScope'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'

type Answer = NonNullable<CoupleDecision['proposal']['myResponse']>
type Save = (action: (origin: LegacyAction) => Promise<unknown>) => Promise<boolean>
const fieldClass = 'min-h-11 w-full rounded-xl border border-[var(--line)] bg-transparent px-3 py-2 text-sm'
const actionClass = 'press min-h-11 rounded-xl bg-[var(--sage-soft)] px-4 py-2 text-sm font-semibold disabled:opacity-50'
const submitClass = 'press min-h-12 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] px-4 py-2 text-sm font-semibold disabled:opacity-50'
const answerLabel = (answer: Answer | null) => answer === 'approved' ? t('Согласие получено')
  : answer === 'rejected' ? t('Предложение отклонено') : t('Ответа пока нет')

export function DecisionCard({ item, weddingId, disabled, save }: {
  item: CoupleDecision; weddingId: string; disabled: boolean; save: Save
}) {
  const current = item.proposal
  const [editingVersion, setEditingVersion] = useState<number | null>(null)
  const [draft, setDraft] = useState(item.proposal.text)
  const draftId = useId()
  const editing = editingVersion !== null
  const needsReview = editing && editingVersion !== current.version
  const { triggerRef, fieldRef } = useInlineFormFocus<HTMLTextAreaElement>(editing)
  const agreed = item.effective?.version === current.version
  const waitingForPartner = !agreed && item.partnerAvailable && !disabled && current.partnerResponse === null
  const reply = (response: Answer) => void save(origin =>
    respondCoupleDecision(weddingId, item.id, { version: current.version, response }, origin))
  const propose = async (event: FormEvent) => {
    event.preventDefault()
    if (disabled || editingVersion !== current.version || !draft.trim() || draft.trim() === current.text) return
    if (await save(origin => proposeCoupleDecision(weddingId, item.id,
      { expectedVersion: current.version, proposal: draft.trim() }, origin))) setEditingVersion(null)
  }
  return <article className="card min-w-0 space-y-3 p-4">
    <h2 className="break-words text-lg font-bold">{item.title}</h2>
    <section className="space-y-2">
      <h3 className="font-semibold">{agreed ? t('Уже решили') : t('Обсуждаем')}</h3>
      <p className="text-sm text-[var(--soft)]">{t(agreed ? 'Действующая версия {version}' : 'Предложение, версия {version}').replace('{version}', String(current.version))}</p>
      <p className="whitespace-pre-wrap break-words text-sm">{current.text}</p>
      <dl className="grid grid-cols-1 gap-2 border-t border-[var(--line)] pt-3 text-sm sm:grid-cols-2">
        <div><dt className="font-semibold">{t('Ваш ответ')}</dt><dd>{answerLabel(current.myResponse)}</dd></div>
        <div className="min-w-0"><dt className="break-words font-semibold">{item.partnerName?.trim() || t('Ответ партнёра')}</dt>
          <dd>{waitingForPartner ? t('Ждём ответа') : answerLabel(current.partnerResponse)}</dd>
        </div>
      </dl>
    </section>
    {!agreed && (item.effective ? <section className="space-y-1 rounded-xl bg-[var(--sage-soft)] p-3 text-sm">
      <h3 className="font-semibold">{t('Уже решили')}</h3>
      <p>{t('Действующая версия {version}').replace('{version}', String(item.effective.version))}</p>
      <p className="whitespace-pre-wrap break-words">{item.effective.text}</p>
    </section> : <p className="text-sm text-[var(--soft)]">{t('Пока нет согласованной версии')}</p>)}
    {!item.partnerAvailable ? <p className="text-sm">{t('Партнёр больше не может согласовать это решение')}</p> : <>
      {!agreed && <div className="flex flex-wrap gap-2">
        <button type="button" className={actionClass} disabled={disabled || current.myResponse === 'approved'} onClick={() => reply('approved')}>{t('Согласиться')}</button>
        <button type="button" className={actionClass} disabled={disabled || current.myResponse === 'rejected'} onClick={() => reply('rejected')}>{t('Отклонить предложение')}</button>
      </div>}
      {editing ? <form onSubmit={propose} className="space-y-2">
        {needsReview && <p role="status" className="text-sm break-words">{t('Предложение изменилось. Сравните новую версию выше со своим черновиком и решите, продолжить или отменить.')}</p>}
        <label htmlFor={draftId} className="block text-sm font-semibold">{t(needsReview ? 'Ваш черновик' : 'Новый вариант')}</label>
        <textarea ref={fieldRef} id={draftId} className={fieldClass} rows={3} maxLength={2000} value={draft} readOnly={needsReview} onChange={event => setDraft(event.target.value)} required />
        <div className="flex flex-wrap gap-2">
          {needsReview ? <button type="button" className={actionClass} disabled={disabled} onClick={event => { event.preventDefault(); setEditingVersion(current.version) }}>{t('Продолжить редактирование')}</button>
            : <button type="submit" className={submitClass} disabled={disabled || !draft.trim() || draft.trim() === current.text}>{t('Отправить на согласование')}</button>}
          <button type="button" className="press min-h-11 px-3 text-sm" onClick={() => setEditingVersion(null)}>{t('Отмена')}</button>
        </div>
      </form> : <button ref={triggerRef} type="button" className={actionClass} disabled={disabled} onClick={() => { setDraft(current.text); setEditingVersion(current.version) }}>{t('Предложить новый вариант')}</button>}
    </>}
  </article>
}

export default function WeddingDecisions() {
  const { weddingId } = useStore()
  const scope = useLegacySessionKey(weddingId ?? '')
  return <DecisionBoard key={scope} scope={scope} weddingId={weddingId} />
}

function DecisionBoard({ scope, weddingId }: { scope: string; weddingId: string | null }) {
  const capture = useLegacyActionScope(scope, weddingId)
  const q = useApi(() => weddingId ? getCoupleDecisions(weddingId, capture()) : noWedding(), [weddingId, capture])
  const [title, setTitle] = useState('')
  const [proposal, setProposal] = useState('')
  const [partner, setPartner] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fieldId = useId()
  const pending = useRef(false)
  const lastCreate = useRef<CoupleDecisionCreate | null>(null)
  const reload = q.reload
  useEffect(() => {
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])

  const save: Save = async action => {
    if (pending.current) return false
    const origin = capture()
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await action(origin)
      if (!origin.isCurrent()) return false
      reload()
      return true
    } catch (cause) {
      if (origin.isCurrent()) {
        setError(explainError(cause))
        if (cause instanceof ApiError && cause.status === 409) reload()
      }
      return false
    } finally {
      pending.current = false
      if (origin.isCurrent()) setBusy(false)
    }
  }
  const data = ready(q) ? q.data : null
  const partnerId = partner || (data?.partners.length === 1 ? data.partners[0]!.userId : '')
  const selectedPartner = data?.partners.some(person => person.userId === partnerId) ? partnerId : ''
  const create = async (event: FormEvent) => {
    event.preventDefault()
    if (!weddingId || !selectedPartner || !title.trim() || !proposal.trim()) return
    const draft = { title: title.trim(), proposal: proposal.trim(), partnerId: selectedPartner }
    const previous = lastCreate.current
    const requestId = previous && previous.title === draft.title && previous.proposal === draft.proposal && previous.partnerId === draft.partnerId
      ? previous.requestId : crypto.randomUUID()
    const body = { ...draft, requestId }
    lastCreate.current = body
    if (await save(origin => createCoupleDecision(weddingId, body, origin))) {
      lastCreate.current = null
      setTitle('')
      setProposal('')
    }
  }
  const disabled = busy || q.refreshing || Boolean(data?.readOnly)
  return <div className="pb-28">
    <TopBar back title={t('Согласования')} />
    <div className="space-y-4 px-5">
      <AsyncState q={q} />
      {error && <p role="alert" className="card p-3 text-sm">{error}</p>}
      {weddingId && data && <>
        <button type="button" className={actionClass} disabled={busy || q.refreshing} onClick={reload}>{q.refreshing ? t('Обновляем…') : t('Обновить')}</button>
        {data.readOnly ? <p className="card p-4 text-sm">{t('Свадьба отменена')}</p>
          : data.partners.length === 0 ? <p className="card p-4 text-sm">{t('Пригласите второго партнёра, чтобы согласовать решение')}</p>
            : <form className="card space-y-3 p-4" onSubmit={create}>
              <div className="space-y-1">
                <label htmlFor={`${fieldId}-title`} className="block text-sm font-semibold">{t('Решение')}</label>
                <input id={`${fieldId}-title`} className={fieldClass} maxLength={120} value={title} onChange={event => setTitle(event.target.value)} required />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${fieldId}-proposal`} className="block text-sm font-semibold">{t('Предложенный вариант')}</label>
                <textarea id={`${fieldId}-proposal`} className={fieldClass} rows={3} maxLength={2000} value={proposal} onChange={event => setProposal(event.target.value)} required />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${fieldId}-partner`} className="block text-sm font-semibold">{t('Партнёр для согласования')}</label>
                <select id={`${fieldId}-partner`} className={fieldClass} value={selectedPartner} onChange={event => setPartner(event.target.value)} required>
                  <option value="">{t('Выберите партнёра')}</option>
                  {data.partners.map((person, index) => <option key={person.userId} value={person.userId}>{person.name || `${t('Партнёр')} ${index + 1}`}</option>)}
                </select>
              </div>
              <button className={submitClass} disabled={disabled || !title.trim() || !proposal.trim() || !selectedPartner}>{t('Отправить на согласование')}</button>
            </form>}
        {data.items.length === 0 && <p className="text-sm text-[var(--soft)]">{t('Согласований пока нет')}</p>}
        {data.items.map(item => <DecisionCard key={item.id} item={item} weddingId={weddingId} disabled={disabled} save={save} />)}
      </>}
    </div>
  </div>
}
