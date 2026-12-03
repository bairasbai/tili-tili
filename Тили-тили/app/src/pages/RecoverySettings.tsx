import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { TopBar } from '@/components/chrome'
import { api, beginLocalSessionAction, isAuthorized, onSessionChanged, onSessionExpired, url } from '@/lib/api/client'
import { explainError, useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { clearRecoveryLink, recoveryLink, type RecoveryLink } from '@/lib/recoveryLink'
import { copyText } from '@/lib/utils'

const PATH = '/users/me/recovery/setup'
const fieldClass = 'card-s mt-2 w-full rounded-xl px-4 py-3 text-base outline-none focus:ring-2 focus:ring-[var(--rose)]'
const actionClass = 'press mt-5 w-full rounded-full grad px-4 py-3 text-sm font-semibold text-[var(--on-grad)] disabled:opacity-40'
const linkClass = 'press mt-4 inline-block text-sm font-semibold text-[var(--rose-ink)] underline underline-offset-2 disabled:opacity-40'

type Step =
  | { kind: 'address' }
  | { kind: 'phone'; attemptId: string; disable: boolean }
  | { kind: 'email' }
  | { kind: 'confirm'; link: RecoveryLink }
  | { kind: 'save'; attemptId: string; issueId: string; recoveryKey: string }

export default function RecoverySettings() {
  const origin = useRef<ReturnType<typeof beginLocalSessionAction> | null>(null)
  const [retired, setRetired] = useState(false)
  useLayoutEffect(() => {
    const action = beginLocalSessionAction()
    origin.current = action
    const retire = () => {
      clearRecoveryLink()
      setRetired(true)
    }
    const changed = onSessionChanged(retire)
    const expired = onSessionExpired(retire)
    return () => { origin.current = null; action.close(); changed(); expired() }
  }, [])
  const assertCurrent = useCallback(() => {
    if (!origin.current) throw new Error(t('Доступ и данные требуют нового чтения'))
    origin.current.assertCurrent()
  }, [])

  return (
    <main className="mx-auto w-full max-w-md pb-10">
      <TopBar back fallback="/settings" title={t('Резервная почта и восстановление')} wrapTitle />
      <section className="card mx-5 mt-4 rounded-3xl p-5">
        {retired || !isAuthorized() ? (
          <>
            <p role="status">{t('Откройте настройку из исходной сессии аккаунта.')}</p>
            <Link to="/auth" className={linkClass}>{t('Войти')}</Link>
          </>
        ) : <RecoverySettingsEditor assertCurrent={assertCurrent} />}
      </section>
    </main>
  )
}

function RecoverySettingsEditor({ assertCurrent }: { assertCurrent: () => void }) {
  const [step, setStep] = useState<Step>(() => {
    const link = recoveryLink('setup')
    return link ? { kind: 'confirm', link } : { kind: 'address' }
  })
  const binding = useApi(() => api.get(PATH, { assertCurrent }), [assertCurrent])
  const [address, setAddress] = useState('')
  const [code, setCode] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(() =>
    recoveryLink('setup') === null ? 'Ссылка восстановления неверна. Запросите новое письмо.' : null)
  const [error, setError] = useState<string | null>(null)
  const active = useRef<AbortController | null>(null)
  const copyAttempt = useRef<symbol | undefined>(undefined)
  const otp = useRef<HTMLInputElement>(null)
  const keyHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => () => {
    active.current?.abort()
    copyAttempt.current = undefined
  }, [])
  useEffect(() => {
    if (step.kind === 'phone') otp.current?.focus()
    if (step.kind === 'save') keyHeading.current?.focus()
  }, [step.kind])

  type ActionOptions = { signal: AbortSignal; assertCurrent: () => void }
  async function run(action: (options: ActionOptions) => Promise<Step>) {
    if (active.current || binding.refreshing || !binding.data) return
    const controller = new AbortController()
    active.current = controller
    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      const next = await action({ assertCurrent, signal: controller.signal })
      if (!controller.signal.aborted) {
        assertCurrent()
        setStep(next)
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(explainError(failure))
    } finally {
      if (active.current === controller) active.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  function start(disable: boolean) {
    void run(async (options) => {
      const started = await api.post(PATH, disable ? { disable: true } : { email: address.trim() }, options)
      return { kind: 'phone', attemptId: started.attemptId, disable }
    })
  }

  function verify(event: FormEvent<HTMLFormElement>, current: Extract<Step, { kind: 'phone' }>) {
    event.preventDefault()
    if (!/^[0-9]{6}$/.test(code)) return
    void run(async (options) => {
      await api.post(url('/users/me/recovery/setup/{attemptId}/verify-phone', { attemptId: current.attemptId }), { code }, options)
      options.assertCurrent()
      if (options.signal.aborted) return current
      setCode('')
      setAddress('')
      if (!current.disable) return { kind: 'email' }
      binding.reload()
      setNotice('Резервный доступ отключён.')
      return { kind: 'address' }
    })
  }

  function confirm(current: Extract<Step, { kind: 'confirm' }>) {
    void run(async (options) => {
      const issued = await api.post(url('/users/me/recovery/setup/{attemptId}/prepare', { attemptId: current.link.attemptId }),
        { emailProof: current.link.emailProof }, options)
      options.assertCurrent()
      if (options.signal.aborted) return current
      clearRecoveryLink()
      return { kind: 'save', attemptId: current.link.attemptId, issueId: issued.issueId, recoveryKey: issued.recoveryKey }
    })
  }

  function activate(event: FormEvent<HTMLFormElement>, current: Extract<Step, { kind: 'save' }>) {
    event.preventDefault()
    if (!saved) return
    copyAttempt.current = undefined
    void run(async (options) => {
      await api.post(url('/users/me/recovery/setup/{attemptId}/activate', { attemptId: current.attemptId }), { issueId: current.issueId }, options)
      options.assertCurrent()
      if (options.signal.aborted) return current
      setSaved(false)
      binding.reload()
      setNotice('Резервный доступ включён.')
      return { kind: 'address' }
    })
  }

  function restart() {
    clearRecoveryLink()
    copyAttempt.current = undefined
    setStep({ kind: 'address' })
    setCode('')
    setAddress('')
    setSaved(false)
    setNotice(null)
    setError(null)
    binding.reload()
  }

  if (binding.loading || binding.refreshing) return <p role="status">{t('Загружаем…')}</p>
  if (!binding.data) return (
    <>
      <p role="alert">{binding.error ?? t('Настройка резервного доступа пока недоступна')}</p>
      <button type="button" className={linkClass} onClick={binding.reload}>{t('Повторить')}</button>
    </>
  )
  return (
    <>
      {step.kind === 'address' && (
        <>
          {binding.data.email && (
            <p className="break-all text-sm">{t('Подтверждённый адрес')}: <strong>{binding.data.email}</strong></p>
          )}
          {binding.data.email && !binding.data.keyActive && <p className="mt-2 text-sm">{t('Код восстановления использован. Выпустите новый.')}</p>}
          <form className="mt-4" onSubmit={(event) => { event.preventDefault(); if (address.trim()) start(false) }}>
            <label className="block text-sm font-medium">
              {t('Резервная почта')}
              <input className={fieldClass} type="email" autoComplete="email" required maxLength={254} value={address}
                disabled={busy} onChange={event => setAddress(event.target.value)} />
            </label>
            <button type="submit" className={actionClass} disabled={busy}>{t('Подтвердить текущий номер')}</button>
          </form>
          {binding.data.email && <button type="button" className={linkClass} disabled={busy}
            onClick={() => start(true)}>{t('Отключить резервный доступ')}</button>}
        </>
      )}
      {step.kind === 'phone' && (
        <form onSubmit={event => verify(event, step)}>
          <p className="mb-4 text-sm" role="status">{t(step.disable
            ? 'Подтвердите отключение кодом из SMS на текущем номере.'
            : 'Введите код из SMS на текущем номере, чтобы отправить письмо.')}</p>
          <label className="block text-sm font-medium">
            {t('Код из SMS')}
            <input ref={otp} className={fieldClass} type="text" inputMode="numeric" autoComplete="one-time-code" required
              maxLength={6} disabled={busy} value={code} onChange={event => setCode(event.target.value.replace(/[^0-9]/g, ''))} />
          </label>
          <button type="submit" className={actionClass} disabled={busy || code.length !== 6}>
            {t(step.disable ? 'Подтвердить отключение' : 'Отправить письмо')}
          </button>
        </form>
      )}
      {step.kind === 'email' && <p role="status">{t('Откройте письмо в этом браузере, чтобы подтвердить адрес.')}</p>}
      {step.kind === 'confirm' && (
        <button type="button" className={actionClass} disabled={busy} onClick={() => confirm(step)}>
          {t('Подтвердить почту и получить код')}
        </button>
      )}
      {step.kind === 'save' && (
        <form onSubmit={event => activate(event, step)}>
          <h2 ref={keyHeading} tabIndex={-1} className="text-lg font-semibold">{t('Ваш код восстановления')}</h2>
          <p className="mt-2 text-sm">{t('Сохраните этот код вне приложения.')}</p>
          <code className="mt-3 block break-all rounded-xl card-s p-3">{step.recoveryKey}</code>
          <button type="button" className={linkClass} disabled={busy} onClick={() => {
            const attempt = Symbol()
            copyAttempt.current = attempt
            const isCurrent = () => {
              if (copyAttempt.current !== attempt) return false
              try { assertCurrent(); return true } catch { return false }
            }
            void copyText(step.recoveryKey, isCurrent).then(copied => {
              if (isCurrent()) setNotice(copied ? 'Код скопирован.' : 'Скопируйте код вручную.')
            })
          }}>{t('Скопировать код')}</button>
          <label className="mt-4 flex items-center gap-3 text-sm">
            <input type="checkbox" checked={saved} disabled={busy} onChange={event => setSaved(event.target.checked)} />
            {t('Я сохранил код восстановления')}
          </label>
          <button type="submit" className={actionClass} disabled={!saved || busy}>{t('Включить резервный доступ')}</button>
        </form>
      )}
      {step.kind !== 'address' && <button type="button" className={linkClass} disabled={busy} onClick={restart}>{t('Начать заново')}</button>}
      {busy && <p className="mt-4" role="status">{t('Секунду…')}</p>}
      {notice && <p className="mt-4" role="status">{t(notice)}</p>}
      {error && <p className="mt-4 text-[var(--rose-ink)]" role="alert">{error}</p>}
    </>
  )
}
