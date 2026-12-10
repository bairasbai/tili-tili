import { useEffect, useId, useRef, useState } from 'react'
import { ready } from '@/components/AsyncState'
import { getSafeDealActivation, setSafeDealActivation, verifySafeDealActivation, type SafeDealActivation } from '@/lib/api/adminSafeDealActivation'
import { ApiError } from '@/lib/api/client'
import { useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope } from '@/lib/useLegacyActionScope'

const actionClass = 'press card-s px-3 py-2 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2'
const modes: Record<SafeDealActivation['mode'], string> = {
  unconfigured: 'Провайдер не подключён',
  sandbox: 'Песочница',
  live: 'Реальные расчёты',
}
const statuses: Record<SafeDealActivation['status'], string> = {
  unconfigured: 'Подключение не настроено',
  configured: 'Подключение ещё не проверено',
  verified: 'Подключение проверено',
  unreachable: 'Не удалось проверить подключение',
}

export function AdminSafeDealActivation() {
  const heading = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const enableButton = useRef<HTMLButtonElement>(null)
  const confirmationId = useId()
  const capture = useLegacyActionScope('admin-safe-deal-activation')
  const q = useApi(() => getSafeDealActivation({ assertCurrent: capture().assertCurrent }), [capture])
  const online = useLiveAccess(q.reload, true)
  const pending = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [blocked, setBlocked] = useState<403 | 503 | null>(null)
  const [result, setResult] = useState<{ from: SafeDealActivation; current: SafeDealActivation } | null>(null)
  const [confirmation, setConfirmation] = useState<{ mode: SafeDealActivation['mode']; revision: number } | null>(null)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  useEffect(() => () => pending.current?.abort(), [])

  const denied = blocked === 403 || q.forbidden
  const unavailable = blocked === 503 || !!q.error
  const view = online && !denied && !unavailable && ready(q) && !q.refreshing
    ? result && result.from === q.data ? result.current : q.data : null
  const canVerify = !!(view?.canManage && view.mode !== 'unconfigured' && view.status !== 'unconfigured')
  const canEnable = canVerify && view?.status === 'verified' && !view.acceptingNew
  const canDisable = !!(view?.canManage && view.acceptingNew)
  const confirming = !!(canEnable && view && confirmation?.mode === view.mode && confirmation.revision === view.revision)

  function readAgain() {
    setBlocked(null)
    setConfirmation(null)
    setFeedback('')
    setError('')
    q.reload()
  }

  async function run(command: 'verify' | 'enable' | 'disable') {
    if (!view || !q.data || !navigator.onLine || pending.current) return
    if (command === 'verify' ? !canVerify : command === 'enable' ? !confirming : !canDisable) return
    const session = capture()
    if (!session.isCurrent()) return
    const controller = new AbortController()
    const assertCurrent = () => { session.assertCurrent(); controller.signal.throwIfAborted() }
    pending.current = controller
    headingRef.current?.focus()
    setConfirmation(null)
    setBusy(true)
    setFeedback('')
    setError('')
    try {
      const options = { assertCurrent, signal: controller.signal }
      const current = command === 'verify' ? await verifySafeDealActivation(options)
        : await setSafeDealActivation(command === 'enable', view.revision, options)
      assertCurrent()
      setResult({ from: q.data, current })
      setFeedback(t(command === 'verify' ? 'Состояние подключения обновлено' : 'Режим приёма обновлён'))
    } catch (cause) {
      if (!session.isCurrent() || controller.signal.aborted) return
      if (cause instanceof ApiError && (cause.status === 403 || cause.status === 503)) {
        setBlocked(cause.status)
      } else {
        setError(t(cause instanceof ApiError && cause.status === 409
          ? 'Настройки изменились. Проверьте текущий режим перед повтором.'
          : 'Действие не подтверждено. Проверьте текущий режим.'))
        q.reload()
      }
    } finally {
      pending.current = null
      if (session.isCurrent() && !controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <section className="card p-4 space-y-3" aria-labelledby={heading}>
      <h2 id={heading} ref={headingRef} tabIndex={-1} className="font-semibold">{t('Приём новых безопасных сделок')}</h2>
      {!online ? <p role="status">{t('Нет связи с сервером')}</p>
        : denied ? <p role="alert">{t('Настройки приёма доступны сотрудникам платформы')}</p>
        : unavailable ? <p role="alert">{t('Состояние приёма сделок недоступно')}</p>
        : (q.loading || q.refreshing) && <p role="status">{t('Проверяем состояние приёма сделок…')}</p>}
      {online && !denied && unavailable &&
        <button type="button" className={actionClass} onClick={readAgain}>{t('Повторить чтение состояния приёма')}</button>}
      {view && <>
        <dl className="space-y-1 text-sm">
          <dt>{t('Режим платёжного провайдера')}</dt><dd>{t(modes[view.mode])}</dd>
          <dt>{t('Состояние подключения')}</dt><dd>{t(statuses[view.status])}</dd>
          <dt>{t('Новые безопасные сделки')}</dt><dd>{t(view.acceptingNew ? 'Принимаются' : 'Приостановлены')}</dd>
        </dl>
        {canDisable && <p>{t('Отключение остановит приём новых сделок. Операции по текущим сделкам останутся доступны.')}</p>}
        <div className="flex flex-wrap gap-2">
          {canVerify && <button type="button" className={actionClass} disabled={busy}
            onClick={() => void run('verify')}>{t('Проверить подключение')}</button>}
          {canEnable && <button ref={enableButton} type="button" className={actionClass} disabled={busy} aria-expanded={confirming}
            aria-controls={confirmationId} onClick={() => setConfirmation({ mode: view.mode, revision: view.revision })}>
            {t('Включить приём новых сделок')}
          </button>}
          {canDisable && <button type="button" className={actionClass} disabled={busy}
            onClick={() => void run('disable')}>{t('Остановить приём новых сделок')}</button>}
        </div>
        <div id={confirmationId}>
          {confirming && <div className="space-y-2 rounded-lg border border-[var(--line)] p-3">
            <p>{t(view.mode === 'live'
              ? 'Включится приём новых безопасных сделок с реальными расчётами через ЮKassa.'
              : 'Включится приём новых тестовых безопасных сделок в песочнице.')}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={actionClass} disabled={busy} onClick={() => void run('enable')}>
                {t(view.mode === 'live' ? 'Подтвердить приём реальных сделок' : 'Подтвердить приём тестовых сделок')}
              </button>
              <button type="button" className={actionClass} onClick={() => { setConfirmation(null); enableButton.current?.focus() }}>
                {t('Отмена')}
              </button>
            </div>
          </div>}
        </div>
      </>}
      {online && !denied && !unavailable && <p role="status">{busy ? t('Обновляем…') : feedback}</p>}
      {online && !denied && !unavailable && error && <p role="alert" className="text-[var(--rose-ink)]">{error}</p>}
    </section>
  )
}
