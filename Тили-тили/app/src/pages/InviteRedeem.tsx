import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { UNSAFE_NavigationContext, useLocation, useNavigate, useParams, type Location } from 'react-router'
import { guestToken, redeemInvite, saveGuestToken } from '@/lib/api/guest'
import { explainError } from '@/lib/api/useApi'
import { ApiError } from '@/lib/api/client'
import { t } from '@/lib/i18n'

/* Короткая именная ссылка открывает приглашение после успешного обмена кода. */
export default function InviteRedeem() {
  const { code } = useParams()
  const [attempt, setAttempt] = useState(0)
  return <InviteExchange key={JSON.stringify([code, attempt])} code={code} retry={() => setAttempt(value => value + 1)} />
}

type InviteOutcome = { token: string } | { error: unknown }

function InviteExchange({ code, retry }: { code?: string; retry: () => void }) {
  const nav = useNavigate()
  const location = useLocation()
  const { basename, navigator } = useContext(UNSAFE_NavigationContext)
  const history = navigator as typeof navigator & { readonly location?: Location }
  const [err, setErr] = useState<string | null>(null)
  const [linkDead, setLinkDead] = useState(false)
  const started = useRef<ReturnType<typeof redeemInvite> | null>(null)

  useLayoutEffect(() => {
    if (!code) return
    const shareCode = code
    let current = true
    const base = basename.replace(/\/$/, '').toLowerCase()
    const isCurrent = () => {
      const live = history.location
      return current && live?.key === location.key
        && live.pathname.slice(0, base.length).toLowerCase() === base
        && live.pathname.slice(base.length) === location.pathname
        && live.search === location.search && live.hash === location.hash
    }
    let subscribed = false
    let outcome: InviteOutcome | undefined
    const receive = (result: InviteOutcome) => {
      if (!current) return
      outcome = result
      syncExchange()
    }
    function syncExchange() {
      if (!isCurrent()) return
      if (!subscribed) {
        subscribed = true
        // StrictMode подписывается на тот же запрос.
        const pending = started.current ??= redeemInvite(shareCode)
        void pending.then(token => receive({ token }), error => receive({ error }))
        return
      }
      if (!outcome) return
      const result = outcome
      outcome = undefined
      if ('error' in result) {
        const { error } = result
        if (error instanceof ApiError && error.status === 410) setLinkDead(true)
        else setErr(explainError(error))
        return
      }
      saveGuestToken(result.token)
      if (guestToken() !== result.token) {
        setErr(t('Сервер недоступен. Попробуйте позже'))
        return
      }
      nav('/invite', { replace: true })
    }
    syncExchange()
    // Suspense может оставить экран смонтированным между «Назад» и «Вперёд».
    window.addEventListener('popstate', syncExchange)
    return () => {
      current = false
      window.removeEventListener('popstate', syncExchange)
    }
  }, [basename, code, history, location, nav])
  const hasSavedInvite = linkDead && !!guestToken()

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      {!err && !linkDead && <p role="status" className="text-[13px] text-[var(--soft)]">{t('Открываем приглашение…')}</p>}
      {linkDead && (
        <>
          <p role="alert" className="font-serif-d text-[22px]">{t('Ссылка больше не действует')}</p>
          <p className="text-[12.5px] text-[var(--soft)] mt-3 leading-relaxed">
            {t('Попросите пару прислать новую ссылку.')}
          </p>
          {hasSavedInvite && (
            <>
              <p className="text-[12.5px] text-[var(--soft)] mt-3 leading-relaxed">
                {t('На этом устройстве уже открыто приглашение — возможно, ваше, по прежней ссылке.')}
              </p>
              <button onClick={() => nav('/invite', { replace: true })} className="press mt-4 px-5 h-[42px] rounded-full card-s text-[12.5px] font-semibold">{t('Открыть его')}</button>
            </>
          )}
        </>
      )}
      {err && (
        <>
          <p role="alert" className="text-[13px] text-[var(--rose-ink)] leading-relaxed">{err}</p>
          <button onClick={retry} className="press mt-4 px-5 h-[42px] rounded-full card-s text-[12.5px] font-semibold">{t('Повторить')}</button>
        </>
      )}
    </div>
  )
}
