import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { explainError } from '@/lib/api/useApi'
import { confirmLiveGuestInvite } from '@/lib/guestInviteLink'
import { t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { copyText } from '@/lib/utils'

type Props = { weddingId: string; guestId: string; issuedUrl: string; guestName?: string; onRefresh?: () => void }
const actionClass = 'press min-h-10 rounded-lg bg-[var(--bg)] px-3 text-[12px] font-semibold disabled:opacity-50'

const messengers = [
  { label: 'Открыть в WhatsApp', url: (invite: string) => `https://wa.me/?text=${encodeURIComponent(invite)}` },
  { label: 'Открыть в Telegram', url: (invite: string) => `https://t.me/share/url?url=${encodeURIComponent(invite)}` },
]

export function GuestInviteShare(props: Props) {
  const scope = useLegacySessionKey(JSON.stringify([props.weddingId, props.guestId]))
  return <InviteShareActions key={JSON.stringify([scope, props.issuedUrl])} scope={scope} {...props} />
}

function InviteShareActions({ weddingId, guestId, issuedUrl, guestName, onRefresh, scope }: Props & { scope: string }) {
  const capture = useLegacyActionScope(scope, weddingId)
  const active = useRef<{ popup: Window | null } | null>(null)
  const [working, setWorking] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useLayoutEffect(() => () => {
    const attempt = active.current
    active.current = null
    attempt?.popup?.close()
  }, [])
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])

  async function share(messenger?: typeof messengers[number]) {
    if (active.current) return
    const session = capture()
    if (!session.isCurrent()) return
    setFailure(null)
    setCopied(false)
    // Open the empty tab within the gesture. It receives the link only after revalidation.
    const popup = messenger ? window.open('about:blank', '_blank') : null
    if (messenger && !popup) {
      setFailure(t('Не удалось открыть вкладку. Разрешите всплывающие окна и повторите.'))
      return
    }
    if (popup) popup.opener = null
    const attempt = { popup }
    active.current = attempt
    setWorking(true)
    const isCurrent = () => active.current === attempt && !popup?.closed && session.isCurrent()
    const assertCurrent = () => {
      if (!isCurrent()) throw new Error('Invitation share cancelled')
    }
    let navigated = false
    try {
      const invite = await confirmLiveGuestInvite(
        { weddingId, guestId, issuedUrl }, assertCurrent, 'Поделиться именной ссылкой может только пара.',
      )
      assertCurrent()
      if (messenger && popup) {
        popup.location.replace(messenger.url(invite))
        navigated = true
      } else {
        const okay = await copyText(invite, isCurrent)
        assertCurrent()
        if (okay) setCopied(true)
        else setFailure(t('Не удалось скопировать именную ссылку.'))
      }
    } catch (error) {
      if (isCurrent()) setFailure(explainError(error))
    } finally {
      if (active.current === attempt) {
        active.current = null
        if (!navigated) popup?.close()
        setWorking(false)
      }
    }
  }

  function cancel() {
    const attempt = active.current
    active.current = null
    attempt?.popup?.close()
    setWorking(false)
  }

  return (
    <div className="flex max-w-full flex-wrap items-center gap-1.5">
      <button type="button" className={`${actionClass} flex items-center gap-1.5`} disabled={working}
        onClick={() => void share()}>
        {copied ? <Check size={12} className="text-[var(--sage-deep)]" /> : <Copy size={12} />}
        {t(copied ? 'Скопировано' : 'Копировать')}
      </button>
      {messengers.map(messenger => (
        <button key={messenger.label} type="button" className={actionClass} disabled={working}
          aria-label={guestName ? `${t(messenger.label)}: ${guestName}` : undefined}
          onClick={() => void share(messenger)}>{t(messenger.label)}</button>
      ))}
      {working && <>
        <span role="status" className="text-[11px] text-[var(--soft)]">{t('Проверяем именную ссылку…')}</span>
        <button type="button" className={actionClass} onClick={cancel}>{t('Отмена')}</button>
      </>}
      {failure && <p role="alert" className="text-[11px] text-[var(--rose-ink)]">{failure}</p>}
      {failure && onRefresh && <button type="button" className={actionClass}
        onClick={() => { setFailure(null); onRefresh() }}>{t('Обновить список гостей')}</button>}
    </div>
  )
}
