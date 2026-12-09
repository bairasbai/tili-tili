import { useRef, useState } from 'react'
import { ApiError } from '@/lib/api/client'
import { explainError } from '@/lib/api/useApi'
import { getVendorProfile } from '@/lib/api/vendor'
import { appRoot, key, t } from '@/lib/i18n'
import { loadQrPngRenderer } from '@/lib/qrPng'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { copyText } from '@/lib/utils'

const replyTemplates = [
  [key('Уточнить дату и формат'), key('Здравствуйте! Подскажите дату, город и формат свадьбы. Я проверю доступность и предложу подходящие варианты.')],
  [key('Согласовать детали'), key('Спасибо за детали! Можем уточнить программу и пожелания, чтобы я подготовил(а) предложение.')],
  [key('Уточнить решение'), key('Здравствуйте! Остались ли вопросы по моему предложению? Буду рад(а) обсудить детали и показать примеры работ.')],
] as const

type Props = { vendorId: string; published: boolean; blocked: boolean; online: boolean }
const buttonClass = 'press card-s min-h-11 px-3 py-2 text-sm font-semibold aria-disabled:opacity-50'

export function VendorProfileShare(props: Props) {
  const scope = useLegacySessionKey(JSON.stringify([props.vendorId, props.published, props.blocked, props.online]))
  return <ShareTools key={scope} scope={scope} {...props} />
}

function ShareTools({ scope, vendorId, published, blocked, online }: Props & { scope: string }) {
  const capture = useLegacyActionScope(scope)
  const running = useRef(false)
  const summary = useRef<HTMLElement>(null)
  const sharing = useRef<HTMLDivElement>(null)
  const urlField = useRef<HTMLInputElement>(null)
  const qrButton = useRef<HTMLButtonElement>(null)
  const downloadButton = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState(false)
  const [verified, setVerified] = useState(false)
  const [picture, setPicture] = useState<string | null>(null)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const profileUrl = new URL(appRoot() + 'vendor/' + encodeURIComponent(vendorId), window.location.origin).href
  const canShare = online && published && !blocked && !refused

  function refuseSharing() {
    if (sharing.current?.contains(document.activeElement)) summary.current?.focus()
    setRefused(true)
  }

  function clearVerification() {
    const focused = document.activeElement
    if (focused === urlField.current || focused === downloadButton.current) qrButton.current?.focus()
    setVerified(false)
    setPicture(null)
  }

  async function publicAction(kind: 'copy' | 'qr' | 'download' | 'refresh') {
    if (running.current || (kind === 'refresh' ? !online || !refused : !canShare)) return
    const action = capture()
    running.current = true
    setBusy(true)
    setMessage(null)
    try {
      const renderQr = kind === 'qr' ? await loadQrPngRenderer() : null
      const fresh = await getVendorProfile({ assertCurrent: action.assertCurrent })
      action.assertCurrent()
      if (!summary.current?.closest('details')?.open) return
      if (!navigator.onLine) {
        clearVerification()
        setMessage({ text: t('Нет связи с сервером'), error: true })
        return
      }
      if (fresh?.id !== vendorId || fresh.published !== true || fresh.blocked === true) {
        refuseSharing()
        clearVerification()
        setMessage({ text: t('Анкета подрядчика недоступна'), error: true })
        return
      }
      if (kind === 'refresh') {
        summary.current?.focus()
        setRefused(false)
      } else if (kind === 'copy') {
        setVerified(true)
        const written = await copyText(profileUrl).catch(() => false)
        if (action.isCurrent()) setMessage(copyResult(written))
      } else if (renderQr) {
        setPicture(renderQr(profileUrl))
        setVerified(true)
      }
      else if (picture) {
        const link = document.createElement('a')
        link.href = picture
        link.download = 'tili-vendor-profile-qr.png'
        link.hidden = true
        document.body.appendChild(link)
        try { link.click() } finally { link.remove() }
      }
    } catch (error) {
      if (action.isCurrent()) {
        if (error instanceof ApiError && [401, 403, 404, 410].includes(error.status)) refuseSharing()
        clearVerification()
        setMessage({ text: explainError(error), error: true })
      }
    } finally {
      if (action.isCurrent()) { running.current = false; setBusy(false) }
    }
  }

  async function copyReply(text: string) {
    const action = capture()
    if (!action.isCurrent()) return
    const written = await copyText(t(text)).catch(() => false)
    if (action.isCurrent()) setMessage(copyResult(written))
  }

  return <details className="card mt-3.5 p-4" onToggle={event => {
    if (!event.currentTarget.open) { setPicture(null); setVerified(false); setMessage(null) }
  }}>
    <summary ref={summary} className="cursor-pointer min-h-11 pt-2 text-sm font-semibold">{t('Ссылка на анкету и ответы парам')}</summary>
    {canShare && <div ref={sharing} className="mt-2 space-y-3">
      {verified && <label className="block text-sm">{t('Ссылка на опубликованную анкету')}
        <input ref={urlField} type="url" readOnly value={profileUrl} onFocus={event => event.currentTarget.select()}
          className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3" />
      </label>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={buttonClass} aria-disabled={busy} onClick={() => void publicAction('copy')}>{t('Скопировать ссылку')}</button>
        <button ref={qrButton} type="button" className={buttonClass} aria-disabled={busy} onClick={() => {
          if (running.current) return
          if (picture) setPicture(null)
          else void publicAction('qr')
        }}>{picture ? t('Скрыть QR') : t('Показать QR')}</button>
      </div>
      {picture && <>
        <img src={picture} width={240} height={240} alt={t('QR опубликованной анкеты')}
          className="max-w-full rounded-lg [image-rendering:pixelated]" />
        <button ref={downloadButton} type="button" className={buttonClass} aria-disabled={busy}
          onClick={() => void publicAction('download')}>{t('Скачать QR в PNG')}</button>
      </>}
    </div>}
    {refused && online && <button type="button" className={buttonClass} aria-disabled={busy}
      onClick={() => void publicAction('refresh')}>{t('Обновить статус анкеты')}</button>}
    {!published && !blocked && <p className="mt-2 text-sm text-[var(--soft)]">{t('Ссылка и QR появятся после публикации анкеты.')}</p>}
    <div className="mt-4 grid gap-2">
      <h2 className="text-sm font-semibold">{t('Шаблоны ответа паре')}</h2>
      {replyTemplates.map(([label, text]) => <div key={label} className="rounded-lg bg-[var(--bg)] p-3 text-sm">
        <p className="font-semibold">{t(label)}</p>
        <p className="my-2">{t(text)}</p>
        <button type="button" className={buttonClass} onClick={() => void copyReply(text)}
          aria-label={`${t('Скопировать ответ')} · ${t(label)}`}>{t('Скопировать ответ')}</button>
      </div>)}
    </div>
    {busy && <p role="status" className="mt-3 text-sm">{t('Проверяем публикацию анкеты…')}</p>}
    {message && <p role={message.error ? 'alert' : 'status'} className="mt-3 text-sm">{message.text}</p>}
  </details>
}

function copyResult(written: boolean) {
  return { text: written ? t('Скопировано') : t('Копирование недоступно. Выделите текст и скопируйте вручную.'), error: !written }
}
