import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { SafeDealLivePayout } from '@/components/SafeDealLivePayout'
import { getSafeDeal, updateSafeDeal, type SafeDealView } from '@/lib/api/safeDeal'
import { ApiError } from '@/lib/api/client'
import { useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { formatSafeDealTime, safeDealPhaseLabels } from '@/lib/safeDealPresentation'
import { fmt, parsePaymentRubles } from '@/lib/money'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { uncertainLegacyCommand } from '@/lib/legacyCommandAttempt'
import { useLegacyActionScope } from '@/lib/useLegacyActionScope'

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]'
const actionClass = 'press card-s min-h-11 px-3 py-2 disabled:opacity-50 ' + focus
const fieldClass = 'block w-full min-w-0 rounded-xl border p-2 ' + focus

function safeDealCheckoutUrl(value: string | null | undefined) {
  const link = value && URL.parse(value)
  if (!link || link.protocol !== 'https:' || link.port || link.username || link.password ||
      !['yookassa.ru', 'yoomoney.ru'].includes(link.hostname)) return null
  return link.href
}

type Action = Parameters<typeof updateSafeDeal>[1]

const operationLabels = {
  checkout: 'Создание ссылки для оплаты',
  'cancel-checkout': 'Отмена оплаты',
  sync: 'Сверка безопасной сделки',
  dispute: 'Сообщение по спору',
  'partial-consent': 'Согласие на частичный возврат',
  payout: 'Выплата исполнителю',
} as const satisfies Record<Action['name'], string>


type SafeDealPanelProps = {
  dealId: string
  claimPaymentReturn?: (() => boolean) | undefined
  onPhaseChanged?: (() => void) | undefined
}

export function SafeDealPanel({ dealId, claimPaymentReturn, onPhaseChanged }: SafeDealPanelProps) {
  const capture = useLegacyActionScope('safe-deal:' + dealId)
  const q = useApi(() => getSafeDeal(dealId, { assertCurrent: capture().assertCurrent }), [dealId, capture])
  const { data, reload } = q
  const online = useLiveAccess(reload, true)
  const [latest, setLatest] = useState<{ basedOn: SafeDealView; view: SafeDealView } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unconfirmed, setUnconfirmed] = useState<{ dealId: string; action: Action['name'] } | null>(null)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  const view = online && ready(q) && !q.refreshing
    ? latest && latest.basedOn === data ? latest.view : data
    : null
  const pendingAction = unconfirmed?.dealId === dealId && online && !q.forbidden &&
    ![401, 404, 410].includes(q.failure?.status ?? 0) ? unconfirmed.action : null
  const live = (view?.mode ?? data?.mode) === 'live'
  const title = t(view && !live ? 'Безопасная сделка · песочница' : 'Безопасная сделка')
  const checkoutLink = view?.phase === 'payment_pending' && !view.checkoutCancellationPending ? safeDealCheckoutUrl(view.checkoutUrl) : null
  const liveAccountId = live && view?.payoutAccountId && /^\d{3,20}$/.test(view.payoutAccountId) ? view.payoutAccountId : null

  const run = useCallback(async (action: Action) => {
    if (!view || !data || !navigator.onLine || pending.current) return
    const session = capture(), controller = new AbortController()
    const assertCurrent = () => { session.assertCurrent(); controller.signal.throwIfAborted() }
    const current = () => session.isCurrent() && !controller.signal.aborted
    if (!current()) return
    pending.current = controller
    setBusy(true)
    setError(null)
    try {
      const next = await updateSafeDeal(dealId, action, { assertCurrent, signal: controller.signal })
      assertCurrent()
      if (!next?.phase || !(next.phase in safeDealPhaseLabels)) throw new Error('Missing safe deal status')
      setUnconfirmed(null)
      setLatest({ basedOn: data, view: next })
      if (action.name !== 'checkout' && view.phase !== next.phase) onPhaseChanged?.()
      if (action.name === 'checkout' && !safeDealCheckoutUrl(next.checkoutUrl)) {
        setError(t(live ? 'Ссылка для оплаты недоступна' : 'Ссылка для тестовой оплаты недоступна'))
      }
    } catch (cause) {
      if (!current()) return
      const refused = cause instanceof ApiError && [401, 403, 404, 410].includes(cause.status)
      if (refused) setUnconfirmed(null)
      else if (uncertainLegacyCommand(cause) || (cause instanceof ApiError && cause.status === 408)) {
        setUnconfirmed({ dealId, action: action.name })
      }
      // Error details may contain submitted payout data.
      setError(t('Действие не подтверждено. Сверьте статус безопасной сделки.'))
      reload()
    } finally {
      if (pending.current === controller) pending.current = null
      if (current()) setBusy(false)
    }
  }, [capture, dealId, onPhaseChanged, data, reload, view, live])

  useEffect(() => {
    if (!view || !navigator.onLine || !claimPaymentReturn?.()) return
    if (view.phase === 'payment_pending' && view.canSync === true) void run({ name: 'sync' })
  }, [claimPaymentReturn, run, view])

  function submitDispute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim()
    if (view?.canDispute && reason) void run({ name: 'dispute', body: { reason } })
  }

  function submitConsent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!view?.canConsentToPartialRefund) return
    const refundMinor = parsePaymentRubles(String(new FormData(event.currentTarget).get('refund') ?? ''))
    if (refundMinor === null || view.amountMinor === null || refundMinor >= view.amountMinor - view.refundedMinor) {
      setError(t('Введите сумму частичного возврата в рублях'))
      return
    }
    void run({ name: 'partial-consent', body: { refundMinor } })
  }

  function submitPayout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!view?.canPayout || live || pending.current) return
    const form = event.currentTarget
    const payoutToken = String(new FormData(form).get('payoutToken') ?? '').trim()
    form.reset()
    if (!/^[A-Za-z0-9_:.=+/-]{1,2048}$/.test(payoutToken) || /^[\d-]+$/.test(payoutToken)) {
      setError(t('Нужен токен выплаты из песочницы'))
      return
    }
    void run({ name: 'payout', body: { payoutToken } })
  }

  return (
    <section aria-label={title} className="space-y-3 rounded-xl border border-[var(--line)] p-3">
      <h3 className="font-semibold">{title}</h3>
      {online ? <AsyncState q={q} /> : <p role="status">{t('Нет связи с сервером')}</p>}
      {online && q.refreshing && <p role="status">{t('Обновляем…')}</p>}
      {pendingAction && <div className="space-y-2 rounded-xl border border-[var(--line)] p-3">
        <p role="status" className="font-semibold">{t('Результат операции не подтверждён')}</p>
        <p className="text-sm">{t(operationLabels[pendingAction])}</p>
        <p className="break-all text-xs text-[var(--ink2)]">{t('Сделка')} {dealId}</p>
        <button type="button" onClick={reload} disabled={busy || q.loading || q.refreshing}
          className={actionClass}>{t('Обновить статус сделки')}</button>
      </div>}

      {view && (
        <>
          <p role="status">{t(safeDealPhaseLabels[view.phase])}</p>
          {view.requiresProcessorReview && <p role="status">{t('Нужна сверка с поддержкой. Повторять перевод не нужно.')}</p>}
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1">
            {view.amountMinor !== null && <><dt>{t('Сумма безопасной сделки')}</dt><dd>{fmt(view.amountMinor)}</dd></>}
            <dt>{t('Возвращено по безопасной сделке')}</dt><dd>{fmt(view.refundedMinor)}</dd>
            {view.plannedDeliveryAt && <><dt>{t('Срок сдачи')}</dt><dd><time dateTime={view.plannedDeliveryAt}>
              {formatSafeDealTime(view.plannedDeliveryAt)}</time></dd></>}
            {view.reviewDeadline && <><dt>{t('Срок приёмки')}</dt><dd><time dateTime={view.reviewDeadline}>
              {formatSafeDealTime(view.reviewDeadline)}</time></dd></>}
            {view.processorExpiresAt && <><dt>{t('Срок резерва у платёжного сервиса')}</dt><dd><time dateTime={view.processorExpiresAt}>
              {formatSafeDealTime(view.processorExpiresAt)}</time></dd></>}
            {view.disputeReason && view.disputeReason !== view.customerStatement && view.disputeReason !== view.vendorStatement &&
              <><dt>{t('Первичная причина спора')}</dt><dd className="min-w-0 break-words">{view.disputeReason}</dd></>}
            {view.ownPartialConsentMinor != null && <><dt>{t('Сумма частичного возврата, на которую вы согласились')}</dt>
              <dd>{fmt(view.ownPartialConsentMinor)}</dd></>}
            {view.agreedPartialRefundMinor != null && <><dt>{t('Сумма частичного возврата, согласованная обеими сторонами')}</dt>
              <dd>{fmt(view.agreedPartialRefundMinor)}</dd></>}
            {view.customerStatement && <><dt>{t('Позиция пары')}</dt><dd>{view.customerStatement}</dd></>}
            {view.vendorStatement && <><dt>{t('Позиция подрядчика')}</dt><dd>{view.vendorStatement}</dd></>}
            {view.resolutionReason && <><dt>{t('Решение поддержки')}</dt><dd>{view.resolutionReason}</dd></>}
          </dl>
          {view.canCheckout && <p>{t('Принять результат сможет тот, кто начнёт оплату.')}</p>}
          {view.checkoutCancellationPending && <p role="status">{t('Запрос на отмену получен. Проверяем, что произошло с оплатой.')}</p>}
          <div className="flex flex-wrap gap-2">
            {view.canCheckout && <button type="button" className={actionClass} disabled={busy}
              onClick={() => void run({ name: 'checkout', body: {} })}>{t(live ? 'Создать ссылку для оплаты' : 'Создать ссылку для тестовой оплаты')}</button>}
            {view.canCancelCheckout && <button type="button" className={actionClass} disabled={busy}
              onClick={() => void run({ name: 'cancel-checkout' })}>{t(live ? 'Запросить отмену оплаты' : 'Запросить отмену тестовой оплаты')}</button>}
            {!busy && checkoutLink && <a className={actionClass} href={checkoutLink} target="_blank" rel="noopener noreferrer">
              {t(live ? 'Открыть оплату в новой вкладке' : 'Открыть тестовую оплату в новой вкладке')}</a>}
            {(view.canSync ?? (view.phase !== 'unavailable')) && <button type="button" className={actionClass} disabled={busy}
              onClick={() => void run({ name: 'sync' })}>{t('Сверить статус безопасной сделки')}</button>}
          </div>
          {view.canDispute && <form className="space-y-2" onSubmit={submitDispute}>
            {view.phase !== 'disputed' && <p>{t('После открытия спора выплата приостанавливается до решения.')}</p>}
            <label className="block">{t('Причина спора')}
              <textarea className={fieldClass} name="reason" maxLength={2000} required disabled={busy} />
            </label>
            <button type="submit" className={actionClass} disabled={busy}>{t(view.phase === 'disputed' ? 'Добавить позицию по спору' : 'Открыть финансовый спор')}</button>
          </form>}
          {view.canConsentToPartialRefund && <form className="space-y-2" onSubmit={submitConsent}>
            <label className="block">{t('Сумма частичного возврата в рублях')}
              <input className={fieldClass} name="refund" inputMode="decimal" required disabled={busy} />
            </label>
            <button type="submit" className={actionClass} disabled={busy}>{t('Согласиться на частичный возврат')}</button>
          </form>}
          {view.canPayout && pendingAction !== 'payout' && live && (liveAccountId
            ? <SafeDealLivePayout key={dealId + ':' + liveAccountId} accountId={liveAccountId} busy={busy}
              onPayout={payoutToken => void run({ name: 'payout', body: { payoutToken } })} />
            : <p>{t('Форма выплаты недоступна')}</p>)}
          {view.canPayout && pendingAction !== 'payout' && !live && <form className="space-y-2" autoComplete="off" onSubmit={submitPayout}>
            <label className="block">{t('Токен выплаты из песочницы')}
              <input className={fieldClass} name="payoutToken" type="password" autoComplete="off" maxLength={2048} required disabled={busy} />
            </label>
            <button type="submit" className={actionClass} disabled={busy}>{t('Отправить тестовую выплату')}</button>
          </form>}
        </>
      )}
      {online && busy && <p role="status">{t('Обновляем…')}</p>}
      {online && error && !pendingAction && <p role="alert" className="text-[var(--rose-ink)]">{error}</p>}
    </section>
  )
}
