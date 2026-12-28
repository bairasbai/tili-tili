import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { TopBar } from '@/components/chrome'
import { api, ApiError, onSessionChanged, onSessionExpired, url } from '@/lib/api/client'
import { useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { normalizeRuPhone } from '@/lib/guestsImport'
import { clearRecoveryLink, recoveryLink } from '@/lib/recoveryLink'

const inputClass = 'card-s mt-2 w-full rounded-xl px-4 py-3 text-base outline-none focus:ring-2 focus:ring-[var(--rose)]'
const primaryClass = 'press mt-5 min-h-11 w-full rounded-[8px] bg-[var(--primary-action)] px-4 py-2 text-sm font-semibold text-[var(--primary-action-ink)] disabled:opacity-40'
const linkClass = 'press mt-2 inline-flex min-h-11 items-center text-left text-sm font-semibold text-[var(--rose-ink)] underline underline-offset-2 disabled:opacity-40'

function recoveryError(failure: unknown): string {
  if (failure instanceof ApiError) {
    switch (failure.code) {
      case 'not_configured': return t('Резервное восстановление пока недоступно')
      case 'unauthorized': return t('Подтверждение недействительно или истекло. Проверьте данные или начните восстановление заново.')
      case 'recovery_phone_unavailable': return t('Укажите другой номер для восстановления.')
      case 'too_many_requests': return t('Слишком много попыток. Попробуйте позже.')
      case 'sms_failed': return t('Не удалось отправить SMS. Попробуйте ещё раз.')
    }
    if (failure.isDown) return t('Сервер недоступен. Попробуйте позже')
  }
  return t('Не удалось завершить восстановление доступа.')
}

type Step = 'email' | 'requested' | 'factors' | 'sms' | 'complete'

export default function AccountRecovery() {
  const availability = useApi(() => api.get('/auth/recovery/availability', { auth: false }), [])
  const [link, setLink] = useState(recoveryLink)
  const [step, setStep] = useState<Step>(() => link ? 'factors' : 'email')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [key, setKey] = useState('')
  const [code, setCode] = useState('')
  const targetPhone = normalizeRuPhone(phone)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uncertain, setUncertain] = useState(false)
  const [mayHaveSms, setMayHaveSms] = useState(false)
  const [retryUntil, setRetryUntil] = useState(0)
  const [wait, setWait] = useState(0)
  const activeRequest = useRef<AbortController | null>(null)
  const stepFocus = useRef<HTMLElement | null>(null)
  const focusField = useCallback((element: HTMLElement | null) => { stepFocus.current = element }, [])
  const enabled = availability.data?.enabled === true

  useEffect(() => () => activeRequest.current?.abort(), [])
  useEffect(() => { if (enabled) stepFocus.current?.focus() }, [enabled, step])
  useEffect(() => {
    if (!retryUntil) return
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((retryUntil - Date.now()) / 1000))
      setWait(remaining)
      if (!remaining) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [retryUntil])

  function setRetry(seconds: number) {
    setWait(seconds)
    setRetryUntil(Date.now() + seconds * 1000)
  }

  const restart = useCallback(() => {
    activeRequest.current?.abort()
    activeRequest.current = null
    clearRecoveryLink()
    setBusy(false)
    setLink(undefined)
    setEmail('')
    setKey('')
    setPhone('')
    setCode('')
    setError(null)
    setUncertain(false)
    setMayHaveSms(false)
    setWait(0)
    setRetryUntil(0)
    setStep('email')
  }, [])

  useEffect(() => {
    const changed = onSessionChanged(restart)
    const expired = onSessionExpired(restart)
    return () => { changed(); expired() }
  }, [restart])

  function changeSms() {
    setError(null)
    setUncertain(false)
    setCode('')
    setKey('')
    setMayHaveSms(true)
    setStep('factors')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (activeRequest.current || (step === 'factors' && wait > 0)) return
    if (step !== 'email' && (!link || !targetPhone)) return
    const controller = new AbortController()
    activeRequest.current = controller
    const options = { auth: false, signal: controller.signal }
    setBusy(true)
    setError(null)
    setUncertain(false)
    setMayHaveSms(false)
    try {
      if (step === 'email') {
        await api.post('/auth/recovery/request', { email: email.trim() }, options)
        if (!controller.signal.aborted) {
          setEmail('')
          setStep('requested')
        }
      } else if (link) {
        const factors = { emailProof: link.emailProof, recoveryKey: key.trim(), phone: targetPhone }
        if (step === 'factors') {
          const result = await api.post(url('/auth/recovery/{attemptId}/send-sms', { attemptId: link.attemptId }), factors, options)
          if (!controller.signal.aborted) {
            setRetry(result.resendAfter)
            setCode('')
            setStep('sms')
          }
        } else if (step === 'sms') {
          await api.post(url('/auth/recovery/{attemptId}/verify-sms', { attemptId: link.attemptId }), { ...factors, code }, options)
          if (!controller.signal.aborted) {
            clearRecoveryLink()
            setLink(undefined)
            setKey('')
            setPhone('')
            setCode('')
            setStep('complete')
          }
        }
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(recoveryError(failure))
        if (failure instanceof ApiError) {
          if (failure.retryAfter && step === 'factors') setRetry(failure.retryAfter)
          const deliveryUnknown = failure.kind !== 'http' || failure.status >= 500
          if (step === 'sms' && deliveryUnknown) setUncertain(true)
          if (step === 'factors' && (deliveryUnknown || failure.status === 429)) setMayHaveSms(true)
        }
      }
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <main className="mx-auto w-full max-w-md pb-[max(2.5rem,env(safe-area-inset-bottom,0px))]">
      <TopBar title={t('Восстановление доступа')} />
      <section className="mx-5 mt-4 rounded-3xl card p-5">
        {availability.loading && <p role="status">{t('Загружаем…')}</p>}
        {availability.error && (
          <div role="alert">
            <p>{recoveryError(availability.failure)}</p>
            <button type="button" className={linkClass} onClick={availability.reload}>{t('Повторить')}</button>
          </div>
        )}
        {availability.data?.enabled === false && <p role="status">{t('Резервное восстановление пока недоступно')}</p>}
        {availability.data?.enabled && (
          <>
            {step === 'requested' ? (
              <div role="status">
                <p ref={focusField} tabIndex={-1}>{t('Если резервная почта привязана, мы отправим на неё ссылку. Откройте письмо, чтобы продолжить.')}</p>
                <button type="button" className={linkClass} onClick={restart}>{t('Указать другую почту')}</button>
              </div>
            ) : step === 'complete' ? (
              <div role="status">
                <h2 ref={focusField} tabIndex={-1} className="text-xl font-semibold">{t('Номер изменён')}</h2>
                <p className="mt-2">{t('Войдите на новый номер обычным способом. Если код только что отправлялся, подождите до минуты.')}</p>
              </div>
            ) : (
              <form onSubmit={submit}>
                {step === 'email' && (
                  <>
                    {link === null && <p className="mb-4" role="alert">{t('Ссылка восстановления неверна. Запросите новое письмо.')}</p>}
                    <label className="block text-sm font-medium">
                      {t('Резервная почта')}
                      <input ref={focusField} className={inputClass} type="email" autoComplete="email" required maxLength={254} value={email}
                        onChange={event => setEmail(event.target.value)} disabled={busy} />
                    </label>
                    <button type="submit" className={primaryClass} disabled={busy}>{t('Запросить письмо')}</button>
                  </>
                )}
                {step === 'factors' && (
                  <>
                    <p id="recovery-saved-key-help" className="mb-3 text-sm">{t('Введите код, который вы сохранили при настройке резервной почты.')}</p>
                    <label className="block text-sm font-medium">
                      {t('Сохранённый код восстановления')}
                      <input ref={focusField} aria-describedby="recovery-saved-key-help" className={inputClass} type="password" autoComplete="off" spellCheck={false} required value={key}
                        onChange={event => setKey(event.target.value)} disabled={busy} />
                    </label>
                    <label className="mt-4 block text-sm font-medium">
                      {t('Новый номер телефона')}
                      <input className={inputClass} type="tel" autoComplete="tel" required maxLength={32} placeholder="+7 900 123-45-67" value={phone}
                        onChange={event => setPhone(event.target.value)} disabled={busy} />
                    </label>
                    <button type="submit" className={primaryClass} disabled={busy || wait > 0 || !targetPhone || key.trim().length !== 43}>
                      {wait > 0 ? `${t('Получить SMS')} · ${wait} ${t('сек.')}` : t('Получить SMS')}
                    </button>
                    {mayHaveSms && (
                      <button type="button" className={linkClass}
                        disabled={busy || !targetPhone || key.trim().length !== 43} onClick={() => {
                          setError(null)
                          setCode('')
                          setStep('sms')
                        }}>{t('Уже получили код?')}</button>
                    )}
                  </>
                )}
                {step === 'sms' && (
                  <>
                    <p id="recovery-sms-help" className="mb-4 text-sm" role="status">
                      {t('Введите код из SMS для номера …{last}').replace('{last}', phone.replace(/[^0-9]/g, '').slice(-4))}
                    </p>
                    <label className="block text-sm font-medium">
                      {t('Код из SMS')}
                      <input ref={focusField} aria-describedby="recovery-sms-help" className={inputClass} type="text" inputMode="numeric" autoComplete="one-time-code"
                        required maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/[^0-9]/g, ''))}
                        disabled={busy} />
                    </label>
                    <button type="submit" className={primaryClass} disabled={busy || code.length !== 6}>{t('Подтвердить смену номера')}</button>
                    <button type="button" className={linkClass} disabled={busy} onClick={changeSms}>
                      {t('Изменить номер или повторить SMS')}
                    </button>
                  </>
                )}
                {busy && <p className="mt-4" role="status">{t('Секунду…')}</p>}
                {error && <p className="mt-4 text-[var(--rose-ink)]" role="alert">{error}</p>}
                {uncertain && <p className="mt-2">{t('Если номер уже изменился, вы сможете войти на него обычным способом.')}</p>}
                {(step === 'factors' || step === 'sms') && (
                  <button type="button" className={linkClass} disabled={busy} onClick={restart}>{t('Запросить новую ссылку')}</button>
                )}
              </form>
            )}
          </>
        )}
        {(!busy || step !== 'sms') && (
          <Link to="/auth" state={{ recoveryLogin: true }} className={linkClass}>{t('Войти по SMS')}</Link>
        )}
      </section>
    </main>
  )
}
