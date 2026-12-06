import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { guestToken, redeemInvite } from '@/lib/api/guest'
import { explainError } from '@/lib/api/useApi'
import { ApiError } from '@/lib/api/client'
import { t } from '@/lib/i18n'

/*
 * Обмен ссылки-приглашения на токен гостя.
 *
 * Пара присылает одноразовый код. Браузер гостя меняет его на персональный
 * токен, код в этот момент гаснет — ссылка, попавшая в общий чат, не пустит
 * второго. Токен дальше живёт в хранилище этого браузера: аккаунта у гостя
 * нет, и другого способа опознать его не существует.
 *
 * Экран промежуточный: он ничего не спрашивает, только меняет код и уводит на
 * приглашение. Отдельный он потому, что обмен нужно сделать ровно один раз —
 * внутри страницы приглашения он повторялся бы на каждой перерисовке.
 */
export default function InviteRedeem() {
  const { code } = useParams()
  const [attempt, setAttempt] = useState(0)
  return <Exchange key={JSON.stringify([code, attempt])} code={code} retry={() => setAttempt(value => value + 1)} />
}

function Exchange({ code, retry }: { code?: string; retry: () => void }) {
  const nav = useNavigate()
  const [err, setErr] = useState<string | null>(null)
  const [used, setUsed] = useState(false)
  const started = useRef<ReturnType<typeof redeemInvite> | null>(null)

  useEffect(() => {
    if (!code) return
    let active = true
    // Keep the single-use exchange alive across Strict Mode's effect replay.
    // The API saves a successful token; only the current screen may navigate.
    const pending = started.current ??= redeemInvite(code)
    void pending.then(() => {
      if (active) nav('/invite', { replace: true })
    }).catch((e: unknown) => {
      if (!active) return
      if (e instanceof ApiError && e.status === 410) setUsed(true)
      else setErr(explainError(e))
    })
    return () => { active = false }
  }, [code, nav])
  const hasOther = used && !!guestToken()

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      {!err && !used && <p className="text-[13px] text-[var(--soft)]">{t('Открываем приглашение…')}</p>}
      {used && (
        <>
          <p className="font-serif-d text-[22px]">{t('Ссылка уже использована')}</p>
          <p className="text-[12.5px] text-[var(--soft)] mt-3 leading-relaxed">
            {t('Каждая ссылка открывается один раз — так приглашение не уходит дальше по чатам. Попросите пару выслать новую.')}
          </p>
          {hasOther && (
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
