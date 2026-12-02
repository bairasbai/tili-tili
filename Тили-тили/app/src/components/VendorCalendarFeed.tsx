import { useEffect, useRef, useState } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { explainError, useApi } from '@/lib/api/useApi'
import { calendarFeedUrl, getCalendarFeedStatus, issueCalendarFeed, revokeCalendarFeed } from '@/lib/api/vendor'
import { t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

const button = 'press min-h-10 rounded-lg bg-[var(--bg)] px-3 py-2 text-xs font-semibold disabled:opacity-50'

function hasSecureFeedUrl() {
  try {
    const { protocol, hostname, username, password } = calendarFeedUrl('preview')
    return !username && !password && (
      protocol === 'https:' || (protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname))
    )
  } catch {
    return false
  }
}

export function VendorCalendarFeed({ disabled }: { disabled: boolean }) {
  const scope = useLegacySessionKey('vendor-calendar-feed')
  return <CalendarFeedPanel key={scope} scope={scope} disabled={disabled} />
}

function CalendarFeedPanel({ scope, disabled }: { scope: string; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="mt-4" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-xs font-semibold">{t('Подписка на занятость')}</summary>
      {open && <CalendarFeedControls scope={scope} disabled={disabled} />}
    </details>
  )
}

function CalendarFeedControls({ scope, disabled }: { scope: string; disabled: boolean }) {
  const capture = useLegacyActionScope(scope)
  const status = useApi(() => getCalendarFeedStatus(capture()), [capture])
  const { reload } = status
  const [issued, setIssued] = useState<{ href: string; revision: string } | null>(null)
  const [pending, setPending] = useState(false)
  const [confirmation, setConfirmation] = useState<'rotate' | 'revoke' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copyState, setCopyState] = useState<'ok' | 'failed' | null>(null)
  const inFlight = useRef(false)
  const current = ready(status) && !status.refreshing ? status.data : null
  const link = current?.enabled && issued && issued.revision === current.revision ? issued.href : null
  const secure = hasSecureFeedUrl()
  const blocked = disabled || pending || !current

  useEffect(() => {
    function onFocus() {
      setConfirmation(null)
      setCopyState(null)
      reload()
    }
    function onVisible() { if (document.visibilityState === 'visible') onFocus() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [reload])

  async function change(kind: 'issue' | 'revoke') {
    if (blocked || !current || inFlight.current || !navigator.onLine || (kind === 'issue' && !secure)) return
    if (kind === 'revoke' && !current.revision) return
    const action = capture()
    if (!action.isCurrent()) return
    inFlight.current = true
    setPending(true)
    setError(null)
    setIssued(null)
    setCopyState(null)
    setConfirmation(null)
    try {
      if (kind === 'revoke' && current.revision) {
        await revokeCalendarFeed(current.revision, action)
      } else {
        const result = await issueCalendarFeed(current.revision, action)
        if (action.isCurrent()) setIssued({ href: calendarFeedUrl(result.token).href, revision: result.revision })
      }
    } catch (e) {
      if (action.isCurrent()) setError(explainError(e))
    } finally {
      inFlight.current = false
      if (action.isCurrent()) {
        reload()
        setPending(false)
      }
    }
  }

  async function copy() {
    if (!link || blocked || !navigator.onLine) return
    const action = capture()
    if (!action.isCurrent()) return
    try {
      await navigator.clipboard.writeText(link)
      if (action.isCurrent()) setCopyState('ok')
    } catch {
      if (action.isCurrent()) setCopyState('failed')
    }
  }

  return (
    <div className="mt-2 space-y-2 text-xs">
      <p>{t('Добавьте ссылку в календарь по URL. Она показывает занятые даты и часы на 12 месяцев без названий и контактов. Любой, у кого есть ссылка, увидит занятость.')}</p>
      <AsyncState q={status} forbiddenText={status.forbiddenText} />
      {status.refreshing && <p role="status">{t('Проверяем состояние подписки…')}</p>}
      {current && <p>{t(current.enabled ? 'Подписка активна' : 'Подписка отключена')}</p>}
      {!secure && <p>{t('Для выдачи ссылки нужен защищённый адрес календаря.')}</p>}
      {current && !confirmation && <div className="flex flex-wrap gap-2">
        {current.enabled ? <>
          <button type="button" className={button} disabled={blocked || !secure} onClick={() => setConfirmation('rotate')}>{t('Заменить ссылку')}</button>
          <button type="button" className={button} disabled={blocked} onClick={() => setConfirmation('revoke')}>{t('Отключить подписку')}</button>
        </> : <button type="button" className={button} disabled={blocked || !secure} onClick={() => void change('issue')}>{t('Создать ссылку')}</button>}
      </div>}
      {current?.enabled && confirmation && <div className="space-y-2">
        <p>{t(confirmation === 'rotate' ? 'После замены старая ссылка перестанет работать.' : 'Календари по этой ссылке больше не смогут обновлять занятость.')}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={blocked || (confirmation === 'rotate' && !secure)}
            onClick={() => void change(confirmation === 'rotate' ? 'issue' : 'revoke')}>
            {t(confirmation === 'rotate' ? 'Подтвердить замену' : 'Подтвердить отключение')}
          </button>
          <button type="button" className={button} onClick={() => setConfirmation(null)}>{t('Отмена')}</button>
        </div>
      </div>}
      {link && <>
        <label className="block">
          {t('Ссылка подписки')}
          <input className="mt-1 block w-full rounded-lg bg-[var(--bg)] p-2" readOnly autoComplete="off" spellCheck={false} value={link} />
        </label>
        <p>{t('Скопируйте ссылку сейчас. Чтобы получить её позже, потребуется заменить ссылку.')}</p>
        <button type="button" className={button} disabled={blocked} onClick={() => void copy()}>{t('Копировать ссылку')}</button>
        {copyState && <p role="status">{t(copyState === 'ok' ? 'Ссылка скопирована' : 'Скопируйте ссылку из поля вручную.')}</p>}
      </>}
      {pending && <p role="status">{t('Обновляем подписку…')}</p>}
      {error && <p role="alert" className="text-[var(--rose-ink)]">{error}</p>}
    </div>
  )
}
