import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { AdminSafeDealActivation } from '@/components/AdminSafeDealActivation'
import { AsyncState, ready } from '@/components/AsyncState'
import { TopBar } from '@/components/chrome'
import { getSafeDealQueue, submitSafeDealOperatorAction, type SafeDealOperatorAction, type SafeDealQueueItem } from '@/lib/api/adminSafeDeals'
import { ApiError } from '@/lib/api/client'
import { explainError, useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { uncertainLegacyCommand } from '@/lib/legacyCommandAttempt'
import { fmt } from '@/lib/money'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { formatSafeDealTime, safeDealPhaseLabels } from '@/lib/safeDealPresentation'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

const actionClass = 'press card-s min-h-11 px-3 py-2 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2'
const fieldClass = 'block w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] p-2'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const receiptLabels = {
  resolve: 'Решение по безопасной сделке записано',
  refund: 'Запрос на возврат обработан',
  'reconcile-payment': 'Сверка платежа завершена',
  'reconcile-transfer': 'Статус операции получен. Повторного перевода не было.',
} as const

const operatorOperationLabels = {
  resolve: 'Решение по безопасной сделке',
  refund: 'Возврат покупателю',
  'reconcile-payment': 'Сверка платежа',
  'reconcile-transfer': 'Поиск отправленной операции',
} as const satisfies Record<SafeDealOperatorAction['action'], string>

export function AdminSafeDeals() {
  const key = useLegacySessionKey('admin-safe-deals')
  return <AdminSafeDealQueue key={key} />
}

function AdminSafeDealQueue() {
  const capture = useLegacyActionScope('admin-safe-deal-queue')
  const q = useApi(() => getSafeDealQueue({ assertCurrent: capture().assertCurrent }), [capture])
  const online = useLiveAccess(q.reload, true)
  const operation = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [blocked, setBlocked] = useState<403 | 503 | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [unconfirmed, setUnconfirmed] = useState<{ dealId: string; action: SafeDealOperatorAction['action'] } | null>(null)
  const canShowOperation = online && blocked !== 403 && !q.forbidden && ![401, 404, 410].includes(q.failure?.status ?? 0)
  const heading = useRef<HTMLHeadingElement>(null)
  const unavailable = blocked === 503 || q.failure?.status === 503
  const items = online && !blocked && ready(q) && !q.refreshing ? q.data?.items : undefined
  const live = q.data?.mode === 'live'
  useEffect(() => () => operation.current?.abort(), [])

  function reload() {
    setBlocked(null)
    setNotice('')
    setError('')
    q.reload()
  }

  async function run(dealId: string, command: SafeDealOperatorAction) {
    if (!items?.some(item => item.dealId === dealId) || !navigator.onLine || operation.current) return
    const session = capture()
    if (!session.isCurrent()) return
    const controller = new AbortController()
    const assertCurrent = () => { session.assertCurrent(); controller.signal.throwIfAborted() }
    operation.current = controller
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const receipt = await submitSafeDealOperatorAction(dealId, command, { assertCurrent, signal: controller.signal })
      assertCurrent()
      if (receipt.ok !== true) throw new Error(t('Нет подтверждения действия'))
      setNotice(t(receiptLabels[command.action]))
      setUnconfirmed(current => current?.dealId === dealId && (current.action === command.action ||
        (current.action === 'refund' && command.action === 'reconcile-transfer' && command.body.kind === 'refund'))
        ? null : current)
      heading.current?.focus()
      q.reload()
    } catch (cause) {
      if (!session.isCurrent() || controller.signal.aborted) return
      heading.current?.focus()
      const refused = cause instanceof ApiError && [401, 403, 404, 410].includes(cause.status)
      const unknown = !refused && (uncertainLegacyCommand(cause) || (cause instanceof ApiError && cause.status === 408))
      if (refused) setUnconfirmed(null)
      else if (unknown) setUnconfirmed({ dealId, action: command.action })
      if (cause instanceof ApiError && (cause.status === 403 || cause.status === 503)) setBlocked(cause.status)
      else {
        if (!unknown) setError(explainError(cause))
        q.reload()
      }
    } finally {
      operation.current = null
      if (session.isCurrent() && !controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <div className="pb-10">
      <TopBar back fallback="/admin" title={t('Оператор безопасных сделок')} />
      <div className="px-5 mt-4 space-y-3">
        <AdminSafeDealActivation />
        <h2 ref={heading} tabIndex={-1} className="font-semibold">{t('Очередь ручной проверки')}</h2>
        {!online ? <p role="status">{t('Нет связи с сервером')}</p>
          : blocked === 403 ? <p role="alert">{t('Раздел для сотрудников платформы')}</p>
          : unavailable ? <p role="alert">{t('Очередь безопасных сделок недоступна')}</p>
            : q.loading ? <p role="status">{t('Загружаем очередь…')}</p>
              : <AsyncState q={q} forbiddenText={t('Раздел для сотрудников платформы')} />}
        {online && !blocked && q.refreshing && <p role="status">{t('Проверяем очередь…')}</p>}
        {canShowOperation && unconfirmed && <div className="card space-y-1 p-4">
          <p role="status" className="font-semibold">{t('Результат операции не подтверждён')}</p>
          <p className="text-sm">{t(operatorOperationLabels[unconfirmed.action])}</p>
          <p className="break-all text-xs text-[var(--ink2)]">{t('Сделка')} {unconfirmed.dealId}</p>
        </div>}
        {online && (items || unavailable) &&
          <button type="button" onClick={reload} disabled={busy} className={actionClass}>{t('Обновить очередь')}</button>}
        {online && !blocked && <p role="status">{busy ? t('Обновляем…') : notice}</p>}
        {online && !blocked && error && <p role="alert" className="text-[var(--rose-ink)]">{error}</p>}
        {items?.length === 0 && <p>{t('В очереди безопасных сделок нет заявок')}</p>}
        {items?.map(item => <SafeDealQueueCard key={item.dealId} item={item} busy={busy} live={live} onAction={command => void run(item.dealId, command)} />)}
      </div>
    </div>
  )
}

function matchingPartialRefund(item: SafeDealQueueItem): number | null {
  if (item.customerRefundMinor === null || item.customerRefundMinor !== item.vendorRefundMinor) return null
  const amount = Number(item.customerRefundMinor)
  return Number.isSafeInteger(amount) && amount > 0 && BigInt(amount) < BigInt(item.amountMinor) ? amount : null
}

function SafeDealQueueCard({ item, busy, live, onAction }: {
  item: SafeDealQueueItem
  busy: boolean
  live: boolean
  onAction: (command: SafeDealOperatorAction) => void
}) {
  const heading = useId()
  const [validation, setValidation] = useState('')
  const [confirmRefund, setConfirmRefund] = useState(false)
  const partialRefund = matchingPartialRefund(item)
  const canResolve = item.phase === 'manual_review' || item.phase === 'disputed'
  const transferKind = item.phase === 'refund_processing' ? 'refund' : item.phase === 'payout_processing' ? 'payout' : null
  const canRefund = item.phase === 'refund_ready' || transferKind === 'refund' && !item.requiresProcessorReview

  function resolve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canResolve || busy) return
    const data = new FormData(event.currentTarget)
    const decision = data.get('decision')
    const reason = String(data.get('reason') ?? '').trim()
    if (!reason || reason.length > 2000) {
      setValidation(t('Укажите причину решения'))
      return
    }
    if (decision === 'release' || decision === 'refund') {
      setValidation('')
      onAction({ action: 'resolve', body: { decision, reason } })
    } else if (decision === 'partial' && partialRefund !== null) {
      setValidation('')
      onAction({ action: 'resolve', body: { decision: 'refund', reason, refundMinor: partialRefund } })
    }
  }

  function reconcile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (item.phase !== 'unpaid' || busy) return
    const providerPaymentId = String(new FormData(event.currentTarget).get('paymentId') ?? '').trim()
    if (!uuid.test(providerPaymentId)) {
      setValidation(t('Укажите UUID платежа'))
      return
    }
    setValidation('')
    onAction({ action: 'reconcile-payment', body: { providerPaymentId } })
  }

  return (
    <section className="card p-4 space-y-3" aria-labelledby={heading}>
      <h3 id={heading} className="font-semibold break-all">{t('Сделка')} {item.dealId}</h3>
      <p>{t(safeDealPhaseLabels[item.phase])}</p>
      {item.requiresProcessorReview && <p>{t('Нужна сверка с платёжным сервисом')}</p>}
      {transferKind && item.requiresProcessorReview && item.canReconcileTransfer && (
        <button type="button" className={actionClass} disabled={busy}
          onClick={() => onAction({ action: 'reconcile-transfer', body: { kind: transferKind } })}>
          {t(transferKind === 'refund' ? 'Найти возврат по сделке' : 'Найти выплату по сделке')}
        </button>
      )}
      {item.checkoutCancellationRequestedAt && <p>{t('Запрошена отмена оплаты')}</p>}
      <dl className="space-y-1 text-sm">
        <dt>{t('Сумма безопасной сделки')}</dt><dd>{fmt(BigInt(item.amountMinor))}</dd>
        {item.reviewDeadline && <><dt>{t('Срок приёмки')}</dt><dd><time dateTime={item.reviewDeadline}>
          {formatSafeDealTime(item.reviewDeadline)}</time></dd></>}
        {item.processorExpiresAt && <><dt>{t('Срок резерва у платёжного сервиса')}</dt><dd><time dateTime={item.processorExpiresAt}>
          {formatSafeDealTime(item.processorExpiresAt)}</time></dd></>}
        {item.disputeReason && item.disputeReason !== item.customerStatement && item.disputeReason !== item.vendorStatement &&
          <><dt>{t('Первичная причина спора')}</dt><dd className="break-words">{item.disputeReason}</dd></>}
        {item.customerStatement && <><dt>{t('Позиция пары')}</dt><dd className="break-words">{item.customerStatement}</dd></>}
        {item.vendorStatement && <><dt>{t('Позиция подрядчика')}</dt><dd className="break-words">{item.vendorStatement}</dd></>}
        {partialRefund !== null && <><dt>{t('Сумма частичного возврата, согласованная обеими сторонами')}</dt>
          <dd>{fmt(partialRefund)}</dd></>}
        {item.resolutionReason && <><dt>{t('Решение поддержки')}</dt><dd className="break-words">{item.resolutionReason}</dd></>}
      </dl>
      {canResolve && <form className="space-y-2" onSubmit={resolve}>
        <label className="block">{t('Решение по безопасной сделке')}
          <select className={fieldClass} name="decision" defaultValue="" required disabled={busy}>
            <option value="" disabled>{t('Выберите решение')}</option>
            <option value="release">{t(live ? 'Разрешить выплату' : 'Разрешить тестовую выплату')}</option>
            <option value="refund">{t('Разрешить полный возврат')}</option>
            {partialRefund !== null && <option value="partial">{t('Разрешить согласованный частичный возврат')} · {fmt(partialRefund)}</option>}
          </select>
        </label>
        <label className="block">{t('Причина решения')}
          <textarea className={fieldClass} name="reason" required maxLength={2000} disabled={busy} />
        </label>
        <button className={actionClass} type="submit" disabled={busy}>{t('Сохранить решение')}</button>
      </form>}
      {canRefund && !live && <button className={actionClass} type="button" disabled={busy} onClick={() => onAction({ action: 'refund' })}>
        {t(item.phase === 'refund_ready' ? 'Запустить возврат в песочнице' : 'Возобновить тестовый возврат')}
      </button>}
      {canRefund && live && (confirmRefund ? <div className="space-y-2">
        <p>{t('ЮKassa обработает согласованный возврат покупателю. Это операция с реальными деньгами.')}</p>
        {item.plannedRefundMinor && <p>{t('Сумма возврата')} {fmt(BigInt(item.plannedRefundMinor))}</p>}
        <button type="button" className={actionClass} disabled={busy} onClick={() => {
          setConfirmRefund(false)
          onAction({ action: 'refund', body: { confirmLive: true } })
        }}>{t('Подтвердить операцию с реальными деньгами')}</button>
        <button type="button" className={actionClass} disabled={busy} onClick={() => setConfirmRefund(false)}>{t('Отмена')}</button>
      </div> : <button className={actionClass} type="button" disabled={busy} onClick={() => setConfirmRefund(true)}>
        {t(item.phase === 'refund_ready' ? 'Подготовить возврат покупателю' : 'Возобновить обработку возврата')}
      </button>)}
      {item.phase === 'unpaid' && <form className="space-y-2" onSubmit={reconcile}>
        <label className="block">{t('UUID платежа из кабинета ЮKassa')}
          <input className={fieldClass} name="paymentId" required maxLength={36} autoComplete="off" spellCheck={false} disabled={busy} />
        </label>
        <button className={actionClass} type="submit" disabled={busy}>{t('Сверить платёж из кабинета')}</button>
      </form>}
      {item.phase === 'unpaid' && item.checkoutCancellationRequestedAt && item.requiresProcessorReview && (
        <button className={actionClass} type="button" disabled={busy} onClick={() => onAction({ action: 'reconcile-payment' })}>
          {t('Найти платёж по сделке')}
        </button>
      )}
      {validation && <p role="alert" className="text-[var(--rose-ink)]">{validation}</p>}
    </section>
  )
}
