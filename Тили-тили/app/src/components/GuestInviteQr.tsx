import { useRef, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { ApiError } from '@/lib/api/client'
import { getGuests } from '@/lib/api/weddingData'
import { listMyWeddings } from '@/lib/api/wedding'
import { explainError } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { loadQrPngRenderer } from '@/lib/qrPng'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

type Props = {
  weddingId: string; guestId: string; issuedUrl: string; guestName?: string
  onAccessCheckFailed?: (reason: string) => void
}

const actionClass = 'press min-h-10 rounded-lg bg-[var(--bg)] px-3 text-[12px] font-semibold disabled:opacity-50'

export function GuestInviteQr(props: Props) {
  const scope = useLegacySessionKey(JSON.stringify([props.weddingId, props.guestId]))
  return <InviteQrDialog key={JSON.stringify([scope, props.issuedUrl])} scope={scope} {...props} />
}

function InviteQrDialog({ weddingId, guestId, issuedUrl, guestName, onAccessCheckFailed, scope }: Props & { scope: string }) {
  const capture = useLegacyActionScope(scope)
  const [open, setOpen] = useState(false)
  const [picture, setPicture] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const epoch = useRef(0)
  const downloading = useRef(false)

  function begin() {
    const session = capture()
    const current = epoch.current
    const isCurrent = () => session.isCurrent() && current === epoch.current
    return {
      isCurrent,
      assertCurrent: () => {
        if (!isCurrent()) throw new Error('Invitation QR action expired')
      },
    }
  }

  async function confirmUrl(action: ReturnType<typeof begin>) {
    const { assertCurrent } = action
    try {
      const role = (await listMyWeddings({ assertCurrent })).find(entry => entry.id === weddingId)?.role
      if (role !== 'couple') throw new ApiError('http', 403, 'forbidden', t('QR именного приглашения доступен паре.'))
      const guest = (await getGuests(weddingId, { assertCurrent })).find(entry => entry.id === guestId)
      if (guest?.inviteUrl !== issuedUrl) throw new ApiError('http', 409, 'invite_link_changed', t('Именная ссылка изменилась.'))
      const url = new URL(guest.inviteUrl)
      if (url.protocol !== 'https:' || (url.origin !== window.location.origin && url.origin !== 'https://tili-tili.ru') ||
        url.username || url.password || url.search || url.hash ||
        !/^\/i\/[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(url.pathname)) {
        throw new ApiError('http', 409, 'invite_link_invalid', t('Не удалось проверить именную ссылку.'))
      }
      return url.href
    } catch (error) {
      if (action.isCurrent()) onAccessCheckFailed?.(explainError(error))
      throw error
    }
  }

  function showFailure(error: unknown) {
    setPicture(null)
    setFailure(explainError(error))
  }

  async function checkAndRender() {
    const action = begin()
    setFailure(null)
    setWorking(true)
    try {
      const renderQr = await loadQrPngRenderer()
      action.assertCurrent()
      const url = await confirmUrl(action)
      if (action.isCurrent()) setPicture(renderQr(url))
    } catch (e) {
      if (action.isCurrent()) showFailure(e)
    } finally {
      if (action.isCurrent()) setWorking(false)
    }
  }

  function changeOpen(next: boolean) {
    epoch.current++
    downloading.current = false
    setOpen(next)
    setPicture(null)
    setFailure(null)
    setWorking(false)
    if (next) void checkAndRender()
  }

  async function download() {
    if (!picture || downloading.current) return
    const action = begin()
    downloading.current = true
    setWorking(true)
    try {
      await confirmUrl(action)
      action.assertCurrent()
      const link = document.createElement('a')
      link.href = picture
      link.download = 'tili-invitation-qr.png'
      link.hidden = true
      document.body.appendChild(link)
      try { link.click() } finally { link.remove() }
    } catch (e) {
      if (action.isCurrent()) showFailure(e)
    } finally {
      if (action.isCurrent()) {
        downloading.current = false
        setWorking(false)
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild><button type="button" className={actionClass}
        aria-label={guestName ? `${t('Показать QR')}: ${guestName}` : undefined}>{t('Показать QR')}</button></DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>{t('QR именного приглашения')}</DialogTitle>
        <DialogDescription>{t('Передайте QR только этому гостю. Он открывает его одноразовую ссылку.')}</DialogDescription>
        {working && <p role="status">{t('Проверяем именную ссылку…')}</p>}
        {failure && <p role="alert" className="text-[var(--rose-ink)]">{failure}</p>}
        {failure && <button type="button" className={actionClass}
          onClick={() => void checkAndRender()}>{t('Повторить')}</button>}
        {picture && <>
          <img src={picture} width={320} height={320} alt={t('QR именного приглашения')}
            className="mx-auto max-w-full rounded-lg [image-rendering:pixelated]" />
          <button type="button" disabled={working} onClick={() => void download()} className={actionClass}>{t('Скачать QR в PNG')}</button>
        </>}
      </DialogContent>
    </Dialog>
  )
}
