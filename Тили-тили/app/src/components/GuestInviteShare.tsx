import { useRef, useState } from 'react'
import { explainError } from '@/lib/api/useApi'
import { confirmGuestInviteAccess } from '@/lib/guestInviteAccess'
import { buildGuestInviteShareUrls } from '@/lib/guestInviteUrl'
import { t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

const actionClass = 'press min-h-11 min-w-11 rounded-full bg-[var(--bg)] px-3 text-[11px] font-bold disabled:opacity-50'

type Props = {
  weddingId: string
  guestId: string
  issuedUrl: string
  onAccessCheckFailed: (reason: string) => void
}

export function GuestInviteShare(props: Props) {
  const scope = useLegacySessionKey(JSON.stringify([props.weddingId, props.guestId, props.issuedUrl]))
  return <ShareButtons key={scope} scope={scope} {...props} />
}

function ShareButtons({ weddingId, guestId, issuedUrl, onAccessCheckFailed, scope }: Props & { scope: string }) {
  const capture = useLegacyActionScope(scope, weddingId)
  const pending = useRef(false)
  const [working, setWorking] = useState(false)

  async function share(channel: 'whatsapp' | 'telegram') {
    if (pending.current || !navigator.onLine) return
    const action = capture()
    const assertCurrent = () => {
      action.assertCurrent()
      if (!navigator.onLine) throw new Error('Invitation share went offline')
    }

    pending.current = true
    setWorking(true)
    try {
      const url = await confirmGuestInviteAccess({
        weddingId, guestId, issuedUrl, assertCurrent,
        forbiddenMessage: t('Отправка именного приглашения доступна паре.'),
      })
      const links = buildGuestInviteShareUrls(url, window.location.origin)
      assertCurrent()
      if (links) window.location.assign(links[channel])
    } catch (error) {
      if (action.isCurrent() && navigator.onLine) onAccessCheckFailed(explainError(error))
    } finally {
      if (action.isCurrent()) {
        pending.current = false
        setWorking(false)
      }
    }
  }

  return <>
    <button type="button" className={actionClass} disabled={working} onClick={() => void share('whatsapp')}>{t('Открыть WhatsApp')}</button>
    <button type="button" className={actionClass} disabled={working} onClick={() => void share('telegram')}>{t('Открыть Telegram')}</button>
    {working && <span role="status">{t('Проверяем именную ссылку…')}</span>}
  </>
}
