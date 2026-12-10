import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { guestToken, redeemInvite } from '@/lib/api/guest'
import { explainError } from '@/lib/api/useApi'
import { ApiError } from '@/lib/api/client'
import { t } from '@/lib/i18n'

/* Короткая именная ссылка открывает приглашение после успешного обмена кода. */
export default function InviteRedeem() {
  const { code } = useParams()
  const nav = useNavigate()
  const [err, setErr] = useState<string | null>(null)
  const [linkDead, setLinkDead] = useState(false)

  // Ref защищает обмен от повторного запуска эффекта в StrictMode.
  const started = useRef(false)

  useEffect(() => {
    if (!code || started.current) return
    started.current = true
    void redeemInvite(code)
      .then(() => nav('/invite', { replace: true }))
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 410) { setLinkDead(true); return }
        // Сохранённый токен может принадлежать приглашению на другую свадьбу.
        setErr(explainError(e))
      })
  }, [code, nav])
  const hasSavedInvite = linkDead && !!guestToken()

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      {!err && !linkDead && <p className="text-[13px] text-[var(--soft)]">{t('Открываем приглашение…')}</p>}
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
          <button onClick={() => nav(0)} className="press mt-4 px-5 h-[42px] rounded-full card-s text-[12.5px] font-semibold">{t('Повторить')}</button>
        </>
      )}
    </div>
  )
}
