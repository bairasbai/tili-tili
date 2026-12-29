import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { ApiError } from '@/lib/api/client'
import { explainError, useApi } from '@/lib/api/useApi'
import { getWeddingMicrosite, publishWeddingMicrosite, revokeWeddingMicrosite, type WeddingMicrositeWrite } from '@/lib/api/weddingMicrosite'
import { t } from '@/lib/i18n'
import { useProgramOnline } from '@/lib/offlineProgramHooks'
import { loadQrPngRenderer } from '@/lib/qrPng'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { copyText } from '@/lib/utils'

type SiteSnapshot = Awaited<ReturnType<typeof getWeddingMicrosite>>
type Fields = Omit<WeddingMicrositeWrite, 'confirmPublic'>
type Command = 'publish' | 'revoke' | 'copy' | 'qr' | 'download'

const fieldClass = 'mt-1 w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm'
const actionClass = 'press card-s min-h-11 rounded-lg px-3 py-2 text-sm font-semibold aria-disabled:opacity-50 disabled:opacity-50'

export function WeddingMicrositeSettings({ weddingId }: { weddingId: string }) {
  const scope = useLegacySessionKey(JSON.stringify(['microsite', weddingId]))
  return <MicrositeDisclosure key={scope} weddingId={weddingId} scope={scope} />
}

function MicrositeDisclosure({ weddingId, scope }: { weddingId: string; scope: string }) {
  const [open, setOpen] = useState(false)
  const summary = useRef<HTMLElement>(null)
  return <details className="card mx-5 mt-4 p-4" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary ref={summary} className="min-h-11 cursor-pointer pt-2 text-sm font-semibold">{t('Сайт свадьбы')}</summary>
    {open && <MicrositeReader weddingId={weddingId} scope={scope} focusSummary={() => summary.current?.focus()} />}
  </details>
}

function MicrositeReader({ weddingId, scope, focusSummary }: { weddingId: string; scope: string; focusSummary: () => void }) {
  const capture = useLegacyActionScope(scope, weddingId)
  const q = useApi(() => getWeddingMicrosite(weddingId, capture().assertCurrent), [weddingId, capture])
  const { reload } = q
  const online = useProgramOnline(reload)
  const snapshot = ready(q) && !q.refreshing ? q.data : null
  return <>
    {!online && <p role="status" className="text-sm">{t('Нет связи с сервером')}</p>}
    <AsyncState q={q} />
    {q.refreshing && <p role="status" className="text-sm">{t('Загружаем публикацию…')}</p>}
    {online && snapshot?.data && <MicrositeEditor key={snapshot.data.revision} scope={scope}
      weddingId={weddingId} snapshot={snapshot} refresh={() => { focusSummary(); reload() }} />}
  </>
}

function MicrositeEditor({ weddingId, snapshot, scope, refresh }: {
  weddingId: string; snapshot: SiteSnapshot; scope: string; refresh: () => void
}) {
  const capture = useLegacyActionScope(JSON.stringify([scope, snapshot.data?.revision]), weddingId)
  const publication = snapshot.data?.publication
  const [draft, setDraft] = useState<Fields>(() => ({
    title: publication?.title ?? '', date: publication?.date ?? null,
    city: publication?.city ?? null, story: publication?.story ?? null,
  }))
  const [confirmation, setConfirmation] = useState<'publish' | 'revoke' | null>(null)
  const [picture, setPicture] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [needsRefresh, setNeedsRefresh] = useState(false)
  const running = useRef(false)
  const exportEpoch = useRef(0)
  const qrButton = useRef<HTMLButtonElement>(null)
  const downloadButton = useRef<HTMLButtonElement>(null)
  const confirmationHeading = useRef<HTMLHeadingElement>(null)
  const publishButton = useRef<HTMLButtonElement>(null)
  const revokeButton = useRef<HTMLButtonElement>(null)
  const refreshButton = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef<HTMLButtonElement | null>(null)
  const descriptionId = useId()

  const normalized: Fields = {
    title: draft.title.trim(), date: draft.date,
    city: draft.city?.trim() || null, story: draft.story?.replaceAll('\r\n', '\n').trim() || null,
  }
  const validRevision = !!snapshot.etag && snapshot.etag === `"${snapshot.data?.revision}"`
  const controlsLocked = busy || needsRefresh || !validRevision

  useLayoutEffect(() => {
    if (confirmation) confirmationHeading.current?.focus()
    else if (returnFocus.current) { returnFocus.current.focus(); returnFocus.current = null }
  }, [confirmation])

  useLayoutEffect(() => {
    if (needsRefresh) refreshButton.current?.focus()
  }, [needsRefresh])

  useEffect(() => {
    function removeQr() { exportEpoch.current += 1; setPicture(null) }
    function visibility() { if (document.visibilityState !== 'visible') removeQr() }
    window.addEventListener('blur', removeQr)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('blur', removeQr)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])

  async function run(command: Command) {
    if (running.current || needsRefresh || !validRevision || !snapshot.etag || !navigator.onLine) return
    const action = capture()
    const version = exportEpoch.current
    running.current = true
    setBusy(true)
    setMessage(null)
    try {
      if (command === 'publish' || command === 'revoke') {
        if (command === 'publish') await publishWeddingMicrosite(weddingId, { ...normalized, confirmPublic: true }, snapshot.etag, action.assertCurrent)
        else await revokeWeddingMicrosite(weddingId, snapshot.etag, action.assertCurrent)
        if (action.isCurrent()) refresh()
        return
      }
      if (!publication) return
      const exportIsCurrent = () => action.isCurrent() && version === exportEpoch.current
      const assertExport = () => {
        if (!exportIsCurrent()) throw new Error('Microsite export no longer current')
      }
      const renderQr = command === 'qr' ? await loadQrPngRenderer() : null
      const latest = await getWeddingMicrosite(weddingId, assertExport)
      assertExport()
      if (latest.etag !== snapshot.etag || latest.data?.publication?.url !== publication.url) {
        throw new ApiError('http', 409, 'microsite_revision_changed', t('Состояние публикации изменилось. Загрузите текущую версию.'))
      }
      if (command === 'copy') {
        const copied = await copyText(publication.url).catch(() => false)
        if (exportIsCurrent()) setMessage({ text: copied ? t('Скопировано') : t('Не получилось скопировать ссылку'), error: !copied })
      } else if (renderQr) setPicture(renderQr(publication.url))
      else if (picture) {
        const link = document.createElement('a')
        link.href = picture
        link.download = 'tili-wedding-site-qr.png'
        document.body.appendChild(link)
        try { link.click() } finally { link.remove() }
      }
    } catch (error) {
      if (!action.isCurrent()) return
      if (command !== 'publish' && command !== 'revoke' && version !== exportEpoch.current) return
      if (document.activeElement === downloadButton.current) qrButton.current?.focus()
      setPicture(null)
      if (error instanceof ApiError) {
        if ([401, 403, 404, 410].includes(error.status)) { refresh(); return }
        if (error.status === 409) setNeedsRefresh(true)
      }
      setMessage({ text: explainError(error), error: true })
    } finally {
      if (action.isCurrent()) { running.current = false; setBusy(false) }
    }
  }

  return <div className="space-y-4">
    <p id={descriptionId} className="text-sm text-[var(--soft)]">{t('Любой получивший ссылку увидит опубликованные поля. Получатели и сервисы превью могут сохранить страницу после отзыва.')}</p>
    {!needsRefresh && <p role="status" className="text-sm font-semibold">{publication ? t('Сайт опубликован') : t('Сайт не опубликован')}</p>}
    <fieldset disabled={busy || !!confirmation} aria-describedby={descriptionId} className="grid gap-3 sm:grid-cols-2">
      <legend className="sr-only">{t('Поля сайта свадьбы')}</legend>
      <label className="sm:col-span-2 text-sm">{t('Заголовок страницы')}
        <input className={fieldClass} maxLength={100} value={draft.title}
          onChange={event => setDraft({ ...draft, title: event.target.value })} />
      </label>
      <label className="text-sm">{t('Дата свадьбы')}
        <input className={fieldClass} type="date" value={draft.date ?? ''}
          onChange={event => setDraft({ ...draft, date: event.target.value || null })} />
      </label>
      <label className="text-sm">{t('Город')}
        <input className={fieldClass} maxLength={100} value={draft.city ?? ''}
          onChange={event => setDraft({ ...draft, city: event.target.value })} />
      </label>
      <label className="sm:col-span-2 text-sm">{t('Текст страницы')}
        <textarea className={fieldClass} maxLength={1200} value={draft.story ?? ''}
          onChange={event => setDraft({ ...draft, story: event.target.value })} />
      </label>
    </fieldset>
    {normalized.title && <section className="rounded-xl bg-[var(--bg)] p-3 text-sm" aria-label={t('Предпросмотр сайта')}>
      <h2 className="mb-2 font-semibold">{t('Предпросмотр сайта')}</h2>
      <h3 className="font-semibold break-words">{normalized.title}</h3>
      {normalized.date && <p><time dateTime={normalized.date}>{normalized.date.split('-').reverse().join('.')}</time></p>}
      {normalized.city && <p className="break-words">{normalized.city}</p>}
      {normalized.story && <p className="whitespace-pre-wrap break-words">{normalized.story}</p>}
      <p className="mt-3 border-t border-[var(--line)] pt-3 leading-relaxed">
        {t('Если нужно подтвердить участие, откройте личное приглашение от пары.')}<br />
        {t('Если личного приглашения пока нет, попросите пару прислать его вам.')}
      </p>
    </section>}
    <div className="flex flex-wrap gap-2">
      <button ref={publishButton} type="button" className={actionClass} disabled={controlsLocked || !!confirmation || !normalized.title}
        onClick={() => setConfirmation('publish')}>{publication ? t('Обновить публикацию') : t('Опубликовать сайт')}</button>
      {publication && <button ref={revokeButton} type="button" className={actionClass} disabled={controlsLocked || !!confirmation}
        onClick={() => setConfirmation('revoke')}>{t('Отозвать ссылку сайта')}</button>}
    </div>
    {confirmation && <div className="rounded-xl border border-[var(--line)] p-3" role="group" aria-label={t('Подтверждение публикации')}>
      <h3 ref={confirmationHeading} tabIndex={-1} className="text-sm font-semibold">
        {confirmation === 'publish' ? t('Опубликовать показанные поля по ссылке?') : t('Закрыть прежний адрес сайта?')}
      </h3>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={actionClass} aria-disabled={controlsLocked || (confirmation === 'publish' && !normalized.title)}
          onClick={() => { if (confirmation !== 'publish' || normalized.title) void run(confirmation) }}>{t('Подтвердить')}</button>
        <button type="button" className={actionClass} aria-disabled={busy} onClick={() => {
          if (running.current) return
          returnFocus.current = confirmation === 'publish' ? publishButton.current : revokeButton.current
          setConfirmation(null)
        }}>{t('Отмена')}</button>
      </div>
    </div>}
    {publication && !needsRefresh && <div className="flex flex-wrap items-center gap-2">
      <p className="w-full text-sm leading-relaxed">{t('Общий QR-код сайта свадьбы. Для ответа нужно личное приглашение.')}</p>
      <button type="button" className={actionClass} aria-disabled={controlsLocked} onClick={() => void run('copy')}>{t('Скопировать ссылку')}</button>
      <button ref={qrButton} type="button" className={actionClass} aria-disabled={controlsLocked} onClick={() => {
        if (running.current) return
        if (picture) setPicture(null)
        else void run('qr')
      }}>{picture ? t('Скрыть QR') : t('Показать QR')}</button>
      {picture && <div className="w-full space-y-2">
        <img src={picture} alt={t('QR-код сайта свадьбы')} width={240} height={240} className="max-w-full [image-rendering:pixelated]" />
        <button ref={downloadButton} type="button" className={actionClass} aria-disabled={controlsLocked}
          onClick={() => void run('download')}>{t('Скачать QR в PNG')}</button>
      </div>}
    </div>}
    {!validRevision && <p role="alert" className="text-sm">{t('Ревизия публикации недоступна.')}</p>}
    {(needsRefresh || !validRevision) && <button ref={refreshButton} type="button" className={actionClass} onClick={refresh}>{t('Обновить данные сайта')}</button>}
    {busy && <p role="status" className="text-sm">{t('Проверяем состояние публикации…')}</p>}
    {message && <p role={message.error ? 'alert' : 'status'} className="text-sm">{message.text}</p>}
  </div>
}
