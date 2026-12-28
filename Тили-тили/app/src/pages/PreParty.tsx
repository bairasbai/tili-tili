import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { TopBar } from '@/components/chrome'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError } from '@/lib/api/client'
import { getPreParty, savePreParty, type PrePartyPlan } from '@/lib/api/preParty'
import { explainError, noWedding, useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { fmt, parsePaymentRubles, paymentRubles } from '@/lib/money'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { splitPrePartyBudget } from '@/lib/prePartySplit'
import { useStore } from '@/lib/store'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

type Draft = { revision: string; membershipRevision: string; kind: PrePartyPlan['kind']; date: string; venue: string; budget: string; participants: string }
type Feedback = { membershipRevision: string; error?: string; conflict?: boolean; saved?: boolean }
type SavedView = Awaited<ReturnType<typeof getPreParty>>

function draftOf({ revision, membershipRevision, plan }: SavedView): Draft {
  return {
    revision, membershipRevision, kind: plan?.kind ?? 'bachelorette', date: plan?.date ?? '', venue: plan?.venue ?? '',
    budget: plan?.budgetAmount == null ? '' : paymentRubles(plan.budgetAmount),
    participants: plan?.participants == null ? '' : String(plan.participants),
  }
}

function accessDenied(failure: unknown) {
  return failure instanceof ApiError && [401, 403, 404, 410].includes(failure.status)
}

export default function PreParty() {
  const { weddingId } = useStore()
  const session = useLegacySessionKey(weddingId ?? '')
  return <PrePartyEditor key={session} weddingId={weddingId} />
}

function PrePartyEditor({ weddingId }: { weddingId: string | null }) {
  const formId = useId()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [replaceOnRead, setReplaceOnRead] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const writing = useRef(false)
  const savedNotice = useRef<HTMLParagraphElement>(null)
  const focusSavedNotice = useRef(false)
  const capture = useLegacyActionScope('pre-party', weddingId)
  const q = useApi(async () => {
    if (!weddingId) return noWedding()
    if (!navigator.onLine) return null
    const origin = capture()
    try { return await getPreParty(weddingId, origin.assertCurrent) }
    catch (failure) {
      if (origin.isCurrent() && accessDenied(failure)) {
        setDraft(null)
        setReplaceOnRead(null)
        setFeedback(null)
      }
      throw failure
    }
  }, [weddingId, capture])
  const online = useLiveAccess(q.reload)
  const snapshot = online && ready(q) && !q.refreshing ? q.data : null
  const showLatest = !!snapshot && replaceOnRead !== null && replaceOnRead === draft
  const liveDraft = !showLatest && draft?.membershipRevision === snapshot?.membershipRevision ? draft : null
  const liveFeedback = !showLatest && feedback?.membershipRevision === snapshot?.membershipRevision ? feedback : null
  const form = snapshot ? liveDraft ?? draftOf(snapshot) : null
  const confirmedKind = snapshot?.plan?.kind
  const saved = !!form && !!liveFeedback?.saved
  useLayoutEffect(() => {
    if (!saved || !focusSavedNotice.current) return
    focusSavedNotice.current = false
    if (document.activeElement === document.body) savedNotice.current?.focus({ preventScroll: true })
  }, [saved])
  const budget = form?.budget.trim() ? parsePaymentRubles(form.budget, true) : null
  const count = form?.participants && /^[1-9]\d{0,9}$/.test(form.participants) ? Number(form.participants) : null
  const participants = count !== null && count <= 2_147_483_647 ? count : null
  const invalidBudget = !!form?.budget.trim() && budget === null
  const invalidCount = !!form?.participants && participants === null
  const shares = budget !== null && participants !== null ? splitPrePartyBudget(budget, participants) : null

  function change(values: Partial<Draft>) {
    if (!form) return
    setFeedback(null)
    setReplaceOnRead(null)
    setDraft({ ...form, ...values })
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!form || !liveDraft || !weddingId || writing.current || liveFeedback?.conflict || invalidBudget || invalidCount || !navigator.onLine) return
    const origin = capture()
    focusSavedNotice.current = event.currentTarget.contains(document.activeElement)
    writing.current = true
    setBusy(true)
    setFeedback(null)
    try {
      await savePreParty(weddingId, {
        revision: liveDraft.revision,
        plan: { kind: liveDraft.kind, date: liveDraft.date || null, venue: liveDraft.venue.trim() || null, budgetAmount: budget, participants },
      }, origin.assertCurrent)
      origin.assertCurrent()
      setDraft(null)
      setReplaceOnRead(null)
      setFeedback({ membershipRevision: liveDraft.membershipRevision, saved: true })
      q.reload()
    } catch (failure) {
      if (!origin.isCurrent()) return
      setFeedback({ membershipRevision: liveDraft.membershipRevision, error: explainError(failure),
        conflict: failure instanceof ApiError && failure.code === 'stale_pre_party_plan' })
      if (accessDenied(failure)) {
        setDraft(null)
        setReplaceOnRead(null)
        setFeedback(null)
        q.reload()
      }
    } finally {
      writing.current = false
      if (origin.isCurrent()) setBusy(false)
    }
  }

  return <div className="pb-28">
    <TopBar title={t('Девичник и мальчишник')} back />
    <div className="mx-auto max-w-lg space-y-3 px-5 pt-3">
      {!online ? <p role="status">{t('Нет связи с сервером')}</p>
        : q.refreshing ? <p role="status">{t('Проверяем доступ…')}</p> : <AsyncState q={q} />}
      {form && <form className="card space-y-4 p-4" onSubmit={save}>
        <p className="text-sm text-[var(--soft)]">{t('Этот план виден только в вашем аккаунте.')}</p>
        <fieldset disabled={busy || liveFeedback?.conflict} className="grid min-w-0 gap-3 min-[420px]:grid-cols-2">
          <div className="min-w-0 space-y-1 text-sm min-[420px]:col-span-2">
            <label className="block space-y-1">
              <span>{t('Вид вечеринки')}</span>
              <select className="block min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3"
                aria-describedby={`${formId}-saved-kind`} value={form.kind}
                onChange={event => change({ kind: event.target.value === 'bachelor' ? 'bachelor' : 'bachelorette' })}>
                <option value="bachelorette">{t('Девичник')}</option>
                <option value="bachelor">{t('Мальчишник')}</option>
              </select>
            </label>
            <p id={`${formId}-saved-kind`} className="text-xs text-[var(--soft)]">
              {confirmedKind ? <>{t('Сохранённый вид вечеринки')} · {t(confirmedKind === 'bachelor' ? 'Мальчишник' : 'Девичник')}</>
                : t('Личный план ещё не сохранён')}
            </p>
          </div>
          <label className="block min-w-0 space-y-1 text-sm">
            <span>{t('Дата')}</span>
            <Input className="min-h-11 min-w-0" type="date" value={form.date} onChange={event => change({ date: event.target.value })} />
          </label>
          <label className="block min-w-0 space-y-1 text-sm">
            <span>{t('Место вечеринки')}</span>
            <Input className="min-h-11" value={form.venue} maxLength={240} onChange={event => change({ venue: event.target.value })} />
          </label>
          <div className="block min-w-0 space-y-1 text-sm">
            <label className="block" htmlFor={`${formId}-budget`}>{t('Общий бюджет, ₽')}</label>
            <Input id={`${formId}-budget`} className="min-h-11" inputMode="decimal" value={form.budget} maxLength={24} aria-invalid={invalidBudget}
              aria-describedby={invalidBudget ? `${formId}-budget-error` : undefined}
              onChange={event => change({ budget: event.target.value })} />
            {invalidBudget && <p id={`${formId}-budget-error`} className="text-[var(--rose-ink)]">{t('Введите сумму в рублях и копейках.')}</p>}
          </div>
          <div className="block min-w-0 space-y-1 text-sm">
            <label className="block" htmlFor={`${formId}-participants`}>{t('Число участников')}</label>
            <Input id={`${formId}-participants`} className="min-h-11" inputMode="numeric" value={form.participants} maxLength={10} aria-invalid={invalidCount}
              aria-describedby={invalidCount ? `${formId}-participants-error` : undefined}
              onChange={event => change({ participants: event.target.value })} />
            {invalidCount && <p id={`${formId}-participants-error`} className="text-[var(--rose-ink)]">{t('Введите целое положительное число участников.')}</p>}
          </div>
        </fieldset>
        {shares && <output className="block rounded-xl bg-[var(--bg)] p-3 text-sm">
          <span className="font-semibold">{t('Доли участников')}</span>
          <span className="mt-1 block break-words">{shares.map(share => `${share.people} × ${fmt(share.amount)}`).join(' · ')}</span>
          <span className="mt-1 block text-xs text-[var(--soft)]">{t('Справочное деление бюджета')}</span>
        </output>}
        {liveFeedback?.error && <p role="alert" className="text-sm text-[var(--rose-ink)]">{liveFeedback.error}</p>}
        {saved && <p ref={savedNotice} tabIndex={-1} role="status" className="text-sm">{t('Личный план сохранён.')}</p>}
        {liveFeedback?.conflict ? <div className="space-y-2">
          <p className="text-sm">{t('Загрузка актуального плана заменит введённые данные.')}</p>
          <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => {
            setReplaceOnRead(liveDraft)
            q.reload()
          }}>{t('Загрузить актуальную версию')}</Button>
        </div> : <Button type="submit" className="min-h-11 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] hover:bg-[var(--primary-action)]"
          disabled={!liveDraft || busy || invalidBudget || invalidCount}>{t('Сохранить личный план')}</Button>}
      </form>}
    </div>
  </div>
}
