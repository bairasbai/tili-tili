import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { TopBar } from '@/components/chrome'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { api, ApiError, beginLocalSessionAction, isAuthorized, onSessionChanged, onSessionExpired, url } from '@/lib/api/client'
import { useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { clearRecoveryLink, recoveryLink, type RecoveryLink } from '@/lib/recoveryLink'
import { copyText, goBack } from '@/lib/utils'

const PATH = '/users/me/recovery/setup'
const fieldClass = 'card-s mt-2 w-full rounded-xl px-4 py-3 text-base outline-none focus:ring-2 focus:ring-[var(--rose)]'
const actionClass = 'press mt-5 min-h-11 w-full rounded-[8px] bg-[var(--primary-action)] px-4 py-2 text-sm font-semibold text-[var(--primary-action-ink)] disabled:opacity-40'
const linkClass = 'press mt-2 inline-flex min-h-11 items-center text-left text-sm font-semibold text-[var(--rose-ink)] underline underline-offset-2 disabled:opacity-40'

function setupError(failure: unknown): string {
  if (failure instanceof ApiError) {
    switch (failure.code) {
      case 'not_configured': return t('Настройка резервного доступа пока недоступна')
      case 'unauthorized': return t('Подтверждение недействительно или истекло. Начните настройку заново.')
      case 'recovery_sms_invalid': return t('Код из SMS неверный. Проверьте его и попробуйте ещё раз.')
      case 'recovery_email_in_use': return t('Укажите другой адрес резервной почты')
      case 'too_many_requests': return t('Слишком много попыток. Попробуйте позже.')
      case 'sms_failed': return t('Не удалось отправить SMS. Попробуйте ещё раз.')
    }
    if (failure.isDown) return t('Сервер недоступен. Попробуйте позже')
  }
  return t('Что-то пошло не так')
}

function unsavedKeyWarning(): string {
  return t('Код показывается один раз. Если уйти до сохранения, настройку придётся начать заново.')
}

type Step =
  | { kind: 'address' }
  | { kind: 'phone'; attemptId: string; disable: boolean }
  | { kind: 'email' }
  | { kind: 'confirm'; link: RecoveryLink }
  | { kind: 'save'; attemptId: string; issueId: string; recoveryKey: string }

export default function RecoverySettings() {
  const navigate = useNavigate()
  const protectKey = useRef(false)
  const exitTrigger = useRef<HTMLElement | null>(null)
  const [exit, setExit] = useState<{ label: string; action: () => void } | null>(null)
  const setProtectKey = useCallback((protect: boolean) => { protectKey.current = protect }, [])
  const requestExit = useCallback((label: string, action: () => void) => {
    if (!protectKey.current) { action(); return }
    exitTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setExit({ label, action })
  }, [])
  const origin = useRef<ReturnType<typeof beginLocalSessionAction> | null>(null)
  const [retired, setRetired] = useState(false)
  useLayoutEffect(() => {
    const action = beginLocalSessionAction()
    origin.current = action
    const retire = () => {
      clearRecoveryLink()
      setExit(null)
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
      <TopBar back={() => requestExit(t('Назад'), () => goBack(navigate, navigate, '/settings'))}
        title={t('Резервная почта и восстановление')} wrapTitle />
      <section className="card mx-5 mt-4 rounded-3xl p-5">
        {retired || !isAuthorized() ? (
          <>
            <p role="status">{t('Откройте настройку из исходной сессии аккаунта.')}</p>
            <Link to="/auth" className={linkClass}>{t('Войти')}</Link>
          </>
        ) : <RecoverySettingsEditor assertCurrent={assertCurrent} requestExit={requestExit} setProtectKey={setProtectKey} />}
      </section>
      <AlertDialog open={exit !== null} onOpenChange={open => { if (!open) setExit(null) }}>
        <AlertDialogContent className="bg-[var(--card)] text-[var(--ink)]" onCloseAutoFocus={event => {
          event.preventDefault()
          exitTrigger.current?.focus()
          exitTrigger.current = null
        }}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Код восстановления не сохранён')}</AlertDialogTitle>
            <AlertDialogDescription>{unsavedKeyWarning()}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">{t('Отмена')}</AlertDialogCancel>
            <AlertDialogAction className="min-h-11 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)]"
              onClick={() => { exit?.action(); setExit(null) }}>{exit?.label}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  )
}

function RecoverySettingsEditor({ assertCurrent, requestExit, setProtectKey }: {
  assertCurrent: () => void
  requestExit: (label: string, action: () => void) => void
  setProtectKey: (protect: boolean) => void
}) {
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
  const stepFocus = useRef<HTMLElement | null>(null)
  const keyElement = useRef<HTMLElement | null>(null)
  const focusField = useCallback((element: HTMLElement | null) => { stepFocus.current = element }, [])
  const ready = !binding.loading && !binding.refreshing && !!binding.data
  const showingKey = step.kind === 'save'
  const protectUnsavedKey = showingKey && !saved
  useEffect(() => () => {
    active.current?.abort()
    copyAttempt.current = undefined
  }, [])
  useEffect(() => { if (ready) stepFocus.current?.focus() }, [ready, step.kind])
  useLayoutEffect(() => {
    setProtectKey(protectUnsavedKey)
    if (!protectUnsavedKey) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      setProtectKey(false)
      window.removeEventListener('beforeunload', warn)
    }
  }, [protectUnsavedKey, setProtectKey])
  useLayoutEffect(() => {
    if (!showingKey) return
    const element = keyElement.current
    return () => {
      const selection = window.getSelection()
      if (element && selection?.containsNode(element, true)) selection.removeAllRanges()
    }
  }, [showingKey])

  function selectKey() {
    try { assertCurrent() } catch { return }
    const element = keyElement.current
    const selection = window.getSelection()
    if (!element || !selection) return
    element.focus()
    const range = document.createRange()
    range.selectNodeContents(element)
    selection.removeAllRanges()
    selection.addRange(range)
  }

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
      if (!controller.signal.aborted) setError(setupError(failure))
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
          {!binding.data.email && <p className="text-sm">{t('Резервный доступ ещё не настроен')}</p>}
          {binding.data.email && !binding.data.keyActive && <p className="mt-2 text-sm">{t('Код восстановления использован. Выпустите новый.')}</p>}
          <form className="mt-4" onSubmit={(event) => { event.preventDefault(); if (address.trim()) start(false) }}>
            <label className="block text-sm font-medium">
              {t('Резервная почта')}
              <input ref={focusField} className={fieldClass} type="email" autoComplete="email" required maxLength={254} value={address}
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
          <p id="recovery-current-phone-help" className="mb-4 text-sm" role="status">{t(step.disable
            ? 'Подтвердите отключение кодом из SMS на текущем номере.'
            : 'Введите код из SMS на текущем номере, чтобы отправить письмо.')}</p>
          <label className="block text-sm font-medium">
            {t('Код из SMS')}
            <input ref={focusField} aria-describedby="recovery-current-phone-help" className={fieldClass} type="text" inputMode="numeric" autoComplete="one-time-code" required
              maxLength={6} disabled={busy} value={code} onChange={event => setCode(event.target.value.replace(/[^0-9]/g, ''))} />
          </label>
          <button type="submit" className={actionClass} disabled={busy || code.length !== 6}>
            {t(step.disable ? 'Подтвердить отключение' : 'Отправить письмо')}
          </button>
        </form>
      )}
      {step.kind === 'email' && <div role="status">
        <h2 ref={focusField} tabIndex={-1} className="text-lg font-semibold">{t('Готовим письмо')}</h2>
        <p className="mt-2 text-sm">{t('Мы поставили письмо в очередь. Когда оно придёт, откройте ссылку в этом браузере.')}</p>
      </div>}
      {step.kind === 'confirm' && (
        <button ref={focusField} type="button" className={actionClass} disabled={busy} onClick={() => confirm(step)}>
          {t('Подтвердить почту и получить код')}
        </button>
      )}
      {step.kind === 'save' && (
        <form onSubmit={event => activate(event, step)}>
          <p role="status" className="mb-2 text-sm">{t('Почта подтверждена')}</p>
          <h2 ref={focusField} tabIndex={-1} className="text-lg font-semibold">{t('Ваш код восстановления')}</h2>
          <p className="mt-2 text-sm">{t('Сохраните этот код вне приложения.')}</p>
          <p className="mt-2 text-sm">{unsavedKeyWarning()}</p>
          <code ref={keyElement} tabIndex={-1} className="mt-3 block select-text break-all rounded-xl card-s p-3">{step.recoveryKey}</code>
          <div className="flex flex-wrap gap-x-4">
            <button type="button" className={linkClass} disabled={busy} onClick={() => {
              const attempt = Symbol()
              copyAttempt.current = attempt
              const isCurrent = () => {
                if (copyAttempt.current !== attempt) return false
                try { assertCurrent(); return true } catch { return false }
              }
              void copyText(step.recoveryKey, isCurrent).then(copied => {
                if (!isCurrent()) return
                setNotice(copied ? 'Код скопирован.' : 'Скопируйте код вручную.')
                if (!copied) selectKey()
              })
            }}>{t('Скопировать код')}</button>
            <button type="button" className={linkClass} disabled={busy} onClick={selectKey}>{t('Выделить код')}</button>
          </div>
          <label className="mt-4 flex items-center gap-3 text-sm">
            <input type="checkbox" checked={saved} disabled={busy} onChange={event => setSaved(event.target.checked)} />
            {t('Я сохранил код восстановления')}
          </label>
          <button type="submit" className={actionClass} disabled={!saved || busy}>{t('Включить резервный доступ')}</button>
        </form>
      )}
      {step.kind !== 'address' && <button type="button" className={linkClass} disabled={busy}
        onClick={() => requestExit(t('Начать заново'), restart)}>{t('Начать заново')}</button>}
      {busy && <p className="mt-4" role="status">{t('Секунду…')}</p>}
      {notice && <p className="mt-4" role="status">{t(notice)}</p>}
      {error && <p className="mt-4 text-[var(--rose-ink)]" role="alert">{error}</p>}
    </>
  )
}
