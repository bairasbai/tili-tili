import { useCallback, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { TopBar } from '@/components/chrome'
import { servicePlanName } from '@/lib/servicePlanNames'
import { api, ApiError, beginLocalSessionAction, onSessionChanged, onSessionExpired, SESSION_EXPIRED, url } from '@/lib/api/client'
import type { components } from '@/lib/api/schema'
import { explainError, useApi } from '@/lib/api/useApi'
import { getI18nLang, t } from '@/lib/i18n'
import { fmt, rub } from '@/lib/money'
import { useProgramOnline } from '@/lib/offlineProgramHooks'
import { ManualServiceReview } from '@/components/ManualServiceReview'

type AdminPlan = components['schemas']['AdminServicePlanCatalog']['plans'][number]
export function AdminServicePlans() {
  const origin = useRef<ReturnType<typeof beginLocalSessionAction> | null>(null)
  const [retired, setRetired] = useState(false)
  const online = useProgramOnline()
  const assertOrigin = useCallback(() => {
    if (!origin.current) throw new Error(t(SESSION_EXPIRED))
    origin.current.assertCurrent()
  }, [])
  useLayoutEffect(() => {
    const current = beginLocalSessionAction()
    origin.current = current
    const retire = () => { current.close(); setRetired(true) }
    const unsubscribeChange = onSessionChanged(retire)
    const unsubscribeExpiry = onSessionExpired(retire)
    return () => { origin.current = null; current.close(); unsubscribeChange(); unsubscribeExpiry() }
  }, [])
  return (
    <div className="pb-28">
      <TopBar back fallback="/admin" title={t('Тарифы сервиса')} />
      <div className="px-5 mt-4">
        {retired ? <p role="alert">{t('Доступ и данные требуют нового чтения')}</p> : (
          online ? <AdminPriceManagement assertOrigin={assertOrigin} /> : <p role="status">{t('Нет связи с сервером')}</p>
        )}
      </div>
    </div>
  )
}

function AdminPriceManagement({ assertOrigin }: { assertOrigin: () => void }) {
  const [denial, setDenial] = useState<string | null>(null)
  const [catalogChecked, setCatalogChecked] = useState(false)
  const onAccessDenied = useCallback((cause: unknown) => {
    if (!(cause instanceof ApiError) || cause.status !== 403) return false
    setDenial(cause.message)
    return true
  }, [])
  const q = useApi(() => api.get('/admin/service-plans', { assertCurrent: assertOrigin }).catch(cause => {
    onAccessDenied(cause)
    throw cause
  }), [assertOrigin, onAccessDenied])
  useProgramOnline(denial === null ? q.reload : undefined, true)
  // Повтор чтения каталога после сбоя не должен закрыть открытый заказ.
  if (!catalogChecked && !q.loading) setCatalogChecked(true)
  if (denial !== null) return <p role="alert">{t(denial)}</p>
  if (!catalogChecked) return <AsyncState q={q} />

  return (
    <div className="space-y-8">
      <ManualServiceReview assertOrigin={assertOrigin} onAccessDenied={onAccessDenied} />
      <section className="border-t border-[var(--line)] pt-5 space-y-4" aria-label={t('Цены тарифов')}>
        <h2 className="font-serif-d text-[24px] leading-tight">{t('Цены тарифов')}</h2>
        <AsyncState q={q} />
        {ready(q) && q.data?.plans.length === 0 && <p className="text-sm">{t('Тарифов пока нет')}</p>}
        {ready(q) && q.data?.plans.map(plan => (
          <PriceForm key={plan.code + (plan.latestVersionId ?? '')} plan={plan} assertOrigin={assertOrigin}
            reload={q.reload} refreshing={q.refreshing} onAccessDenied={onAccessDenied} />
        ))}
      </section>
    </div>
  )
}

function dateTime(value: string): string {
  return new Intl.DateTimeFormat(getI18nLang(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

function PriceForm({ plan, assertOrigin, reload, refreshing, onAccessDenied }: {
  plan: AdminPlan
  assertOrigin: () => void
  reload: () => void
  refreshing: boolean
  onAccessDenied: (cause: unknown) => boolean
}) {
  const formId = useId()
  const [rubles, setRubles] = useState('')
  const [start, setStart] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const active = plan.history.find(item => item.id === plan.activeVersionId)
  const scheduled = plan.history.find(item => item.id === plan.scheduledVersionId)
  const amount = /^[0-9]+$/.test(rubles) ? rub(Number(rubles)) : null
  const validAmount = amount !== null && amount >= 100 && amount <= 2147483600
  const requestedStart = start ? new Date(start) : null

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current || refreshing || !validAmount) return
    if (requestedStart && !(requestedStart.getTime() > Date.now())) {
      setError(t('Укажите будущую дату или опубликуйте сейчас'))
      return
    }
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await api.post(url('/admin/service-plans/{code}/prices', { code: plan.code }), {
        amount, effectiveAt: requestedStart?.toISOString() ?? null, expectedVersionId: plan.latestVersionId,
        expectedActiveVersionId: plan.activeVersionId,
      }, { assertCurrent: assertOrigin })
      assertOrigin()
      reload()
    } catch (cause) {
      if (!onAccessDenied(cause)) setError(explainError(cause))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return (
    <section className="card p-4 space-y-3" aria-labelledby={formId}>
      <h3 className="font-semibold" id={formId}>{t(servicePlanName[plan.code])}</h3>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div className="rounded-lg bg-[var(--sage-soft)] p-3">
          <dt>{t('Действующая цена')}</dt>
          <dd className="font-semibold text-base">{active ? fmt(active.amount) : plan.activeVersionId ? t('Нет данных') : t('Цена ещё не опубликована')}</dd>
          {active && <dd>{t('Действует с')} {dateTime(active.effectiveAt)}</dd>}
        </div>
        {plan.scheduledVersionId && <div className="rounded-lg border border-[var(--line)] p-3">
          <dt>{t('Запланированная цена')}</dt>
          <dd className="font-semibold text-base">{scheduled ? fmt(scheduled.amount) : t('Нет данных')}</dd>
          {scheduled && <dd>{t('Действует с')} {dateTime(scheduled.effectiveAt)}</dd>}
        </div>}
      </dl>
      <form onSubmit={publish} className="space-y-3">
        <label className="block space-y-1">
          <span>{t('Новая цена в рублях')}</span>
          <input className="block w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] p-2"
            inputMode="numeric" value={rubles} onChange={event => setRubles(event.target.value)} maxLength={8} required />
        </label>
        <label className="block space-y-1">
          <span>{t('Дата начала по времени устройства')}</span>
          <input className="block w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] p-2"
            type="datetime-local" value={start} onChange={event => setStart(event.target.value)} />
        </label>
        <p className="text-sm text-[var(--soft)]">{t('Пустая дата означает публикацию сейчас.')}</p>
        {plan.scheduledVersionId && <p className="text-sm font-semibold">{t('Публикация заменит запланированную цену.')}</p>}
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy || refreshing || !validAmount} aria-describedby={formId}
          className="press min-h-12 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] px-4 py-2 font-semibold disabled:opacity-50">
          {busy ? t('Сохраняем…') : start ? t('Запланировать цену') : t('Применить цену сейчас')}
        </button>
        {error && <button type="button" onClick={reload} className="press px-3 py-2">{t('Обновить тарифы')}</button>}
      </form>
      {plan.history.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold">{t('Последние публикации')}</summary>
          <ul className="mt-2 space-y-2">
            {plan.history.map(item => (
              <li key={item.id} className="border-t border-[var(--line)] pt-2 [overflow-wrap:anywhere]">
                <p className="font-semibold">{fmt(item.amount)}</p>
                <p>{t('Действует с')} {dateTime(item.effectiveAt)}</p>
                <p>{t('Опубликовано')} · {dateTime(item.publishedAt)}</p>
                <p className="text-[var(--soft)]">{t('Автор')} · {item.publishedBy ?? t('Профиль автора недоступен')}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
