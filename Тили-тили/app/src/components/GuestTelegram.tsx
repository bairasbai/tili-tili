import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { ApiError } from '@/lib/api/client'
import { confirmGuestTelegram, disconnectGuestTelegram, issueGuestTelegram,
  readGuestTelegram, telegramStartUrl, type GuestTelegramLink } from '@/lib/api/guestTelegram'
import { explainError, useApi } from '@/lib/api/useApi'
import { guestDayGeneration, guestDayIsCurrent, subscribeGuestDayChanges } from '@/lib/guestDayOffline'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'

const action = 'press inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--line)] px-3 py-2 text-sm font-semibold disabled:opacity-50'
const denied = (error: unknown) => error instanceof ApiError && [401, 403, 404, 410].includes(error.status)

export function GuestTelegram({ token, blocked }: { token: string; blocked: boolean }) {
  const generation = useSyncExternalStore(subscribeGuestDayChanges, guestDayGeneration, guestDayGeneration)
  const curtain = useRef(0)
  const [link, setLink] = useState<GuestTelegramLink | null>(null)
  const [code, setCode] = useState('')
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pending = useRef(false)
  useLayoutEffect(() => () => { curtain.current++ }, [blocked, token, generation])

  const scope = useCallback(() => {
    const revision = curtain.current
    const isCurrent = () => !blocked && navigator.onLine && curtain.current === revision && guestDayIsCurrent(token, generation)
    return { isCurrent, assertCurrent: () => { if (!isCurrent()) throw new Error('Telegram invitation changed') } }
  }, [blocked, token, generation])
  const q = useApi(() => blocked ? Promise.resolve(null) : readGuestTelegram(token, scope().assertCurrent), [blocked, token, scope])
  const online = useLiveAccess(q.reload)
  const state = ready(q) && !q.refreshing && !blocked && online ? q.data : null
  const pendingUntil = state?.pendingUntil
  const { reload } = q

  useEffect(() => {
    if (!pendingUntil) return
    const expiry = Date.parse(pendingUntil)
    if (!Number.isFinite(expiry)) return
    const delay = Math.min(60_000, Math.max(0, expiry - Date.now()) + 100)
    const timer = window.setTimeout(reload, delay)
    return () => window.clearTimeout(timer)
  }, [pendingUntil, reload])

  function reset() {
    setConsent(false)
    setCode('')
    setLink(null)
  }

  async function run(doWork: (assertCurrent: () => void) => Promise<GuestTelegramLink | void>) {
    if (!state || busy || pending.current) return
    const current = scope()
    if (!current.isCurrent()) return
    pending.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await doWork(current.assertCurrent)
      if (!current.isCurrent()) return
      reset()
      if (result) setLink(result)
      q.reload()
    } catch (reason) {
      if (!current.isCurrent()) return
      setError(explainError(reason))
      if (denied(reason)) {
        reset()
        q.reload()
      } else if (reason instanceof ApiError && reason.code === 'telegram_confirmation_invalid') {
        setCode('')
        q.reload()
      }
    } finally {
      pending.current = false
      setBusy(false)
      if (!current.isCurrent()) q.reload()
    }
  }

  if (!state && (blocked || !online || q.loading || !q.failure)) return null
  if (!state) return <div className="mx-6 mt-6"><AsyncState q={q} forbiddenText={q.forbiddenText} /></div>
  if (!state.available && !state.connected) return null
  const startUrl = link && link.expiresAt === pendingUntil ? telegramStartUrl(link.url) : null
  return (
    <section className="mx-6 mt-6 card-s p-4 space-y-3 relative z-10" aria-label={t('Уведомления в Telegram')}>
      <h2 className="font-semibold">{t('Уведомления в Telegram')}</h2>
      {error && <p role="alert" className="text-sm">{error}</p>}
      {state.connected ? <>
        <p role="status" className="text-sm">{t('Telegram подключён к этому приглашению')}</p>
        <button className={action} type="button" disabled={busy} onClick={() => void run(check => disconnectGuestTelegram(token, check))}>
          {t('Отключить Telegram')}
        </button>
      </> : <>
        {!pendingUntil && <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={consent} disabled={busy} onChange={event => setConsent(event.target.checked)} />
          {t('Согласен получать изменения по этому приглашению в Telegram. Сервис сохранит идентификатор чата для доставки.')}
        </label>}
        {startUrl && <p><a className={action} href={startUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{t('Открыть бота Telegram')}</a></p>}
        {pendingUntil && <form className="space-y-2" onSubmit={event => {
          event.preventDefault()
          if (state.canConfirm && /^[0-9]{6}$/.test(code)) void run(check => confirmGuestTelegram(token, code, check))
        }}>
          <p className="text-sm">{t('В личном чате бота нажмите «Запустить». Полученный шестизначный код введите здесь.')}</p>
          {state.canConfirm ? <>
            <label className="block text-sm">{t('Код из Telegram')}
              <input className="block w-full rounded-lg border border-[var(--line)] p-2" inputMode="numeric"
                autoComplete="off" maxLength={6} value={code} disabled={busy} onChange={event => setCode(event.target.value)} />
            </label>
            <button className={action} type="submit" disabled={busy || !/^[0-9]{6}$/.test(code)}>{t('Подключить уведомления')}</button>
          </> : <button className={action} type="button" disabled={busy} onClick={q.reload}>{t('Проверить код в Telegram')}</button>}
        </form>}
        <button className={action} type="button" disabled={busy || (!pendingUntil && !consent)}
          onClick={() => void run(check => issueGuestTelegram(token, check))}>
          {t(pendingUntil ? 'Создать новую ссылку бота' : 'Получить ссылку бота')}
        </button>
        {pendingUntil && <button className={action} type="button" disabled={busy}
          onClick={() => void run(check => disconnectGuestTelegram(token, check))}>{t('Отменить подключение')}</button>}
      </>}
    </section>
  )
}
