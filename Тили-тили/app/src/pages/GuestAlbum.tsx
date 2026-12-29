import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { Link, useLocation } from 'react-router'
import { AlbumPhotoImage } from '@/components/AlbumPhotoImage'
import { AsyncState, ready } from '@/components/AsyncState'
import { getGuestAlbum, getGuestAlbumImage, uploadGuestAlbumPhoto } from '@/lib/api/album'
import { ApiError, newIdempotencyKey } from '@/lib/api/client'
import { guestToken } from '@/lib/api/guest'
import type { MediaProgress } from '@/lib/api/media'
import { explainError, useApi } from '@/lib/api/useApi'
import { guestDayGeneration, guestDayIsCurrent, subscribeGuestDayChanges } from '@/lib/guestDayOffline'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'

function isAlbumAccessDenied(error: unknown) {
  return error instanceof ApiError && [401, 403, 404, 410].includes(error.status)
}

function AlbumInvitationHelp({ scanned }: { scanned: boolean }) {
  return <div role="status" className="card p-4 space-y-2 text-sm">
    <p className="font-semibold">{t('Нужно личное приглашение')}</p>
    <p>{t('Откройте в этом браузере ссылку, которую прислала пара.')}</p>
    <p>{t(scanned
      ? 'В приглашении нажмите «Фотоальбом гостей» или отсканируйте QR ещё раз.'
      : 'В приглашении нажмите «Фотоальбом гостей».')}</p>
  </div>
}

export default function GuestAlbum() {
  const generation = useSyncExternalStore(subscribeGuestDayChanges, guestDayGeneration)
  const { hash } = useLocation()
  const card = hash.startsWith('#album=') ? hash.slice(7) : undefined
  const validCard = card === undefined || /^[A-Za-z0-9_-]{43}$/.test(card)
  const token = guestToken()
  return <main className="px-4 sm:px-5 pt-6 pb-16 space-y-4">
    <h1 className="font-serif-d text-[26px] leading-tight">{t('Фотоальбом гостей')}</h1>
    {!validCard ? <p role="status" className="card p-4 text-sm">
      {t('QR не удалось прочитать. Попросите пару показать карточку ещё раз.')}
    </p> : token
      ? <GuestAlbumContent key={JSON.stringify([generation, card])} token={token} generation={generation} card={card} />
      : <AlbumInvitationHelp scanned={card !== undefined} />}
  </main>
}

function GuestAlbumContent({ token, generation, card }: { token: string; generation: number; card?: string }) {
  const assertCurrent = useCallback(() => {
    if (!guestDayIsCurrent(token, generation) || guestToken() !== token) throw new DOMException('Invitation changed', 'AbortError')
  }, [token, generation])
  const load = useCallback((photoId: string, signal: AbortSignal) =>
    getGuestAlbumImage(token, photoId, { assertCurrent, signal }), [token, assertCurrent])
  const [file, setFile] = useState<{ value: File; key: string } | null>(null)
  const [consent, setConsent] = useState(false)
  const [progress, setProgress] = useState<MediaProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const formatHint = useId()
  const operation = useRef<AbortController | null>(null)
  const sentUpload = useRef<string | null>(null)
  const readSequence = useRef(0)
  const latestAllowedRead = useRef(0)
  const accessPending = useRef(true)
  const revokedInvitation = useRef(false)
  const [revokedMessage, setRevokedMessage] = useState<string | null>(null)
  const revokeUpload = useCallback(() => {
    operation.current?.abort()
    operation.current = null
    sentUpload.current = null
    setProgress(null)
    setFile(null)
    setConsent(false)
    setError(null)
    setDone(false)
    if (input.current) input.current.value = ''
  }, [])
  const album = useApi(async () => {
    const read = ++readSequence.current
    try {
      const result = await getGuestAlbum(token, { assertCurrent }, card)
      if (result.uploadEnabled) latestAllowedRead.current = Math.max(latestAllowedRead.current, read)
      else if (read >= latestAllowedRead.current) revokeUpload()
      return result
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        revokedInvitation.current = true
        accessPending.current = true
        revokeUpload()
        setRevokedMessage(explainError(cause))
      } else if (isAlbumAccessDenied(cause) && read >= latestAllowedRead.current) {
        revokeUpload()
      }
      throw cause
    }
  }, [token, assertCurrent, card, revokeUpload])
  const { reload } = album
  const [suspended, setSuspended] = useState(() => document.visibilityState === 'hidden')
  const pageInHistory = useRef(false)
  const recheck = useCallback(() => {
    if (revokedInvitation.current || pageInHistory.current || document.visibilityState === 'hidden') return
    accessPending.current = true
    reload()
    setSuspended(false)
  }, [reload])
  const online = useLiveAccess(recheck, true)
  const checking = suspended || album.refreshing
  const fresh = online && !revokedMessage && !checking && ready(album) && album.data !== null
  useLayoutEffect(() => { accessPending.current = !fresh }, [fresh])
  useEffect(() => {
    const suspend = () => {
      accessPending.current = true
      // Remove private photos before the browser saves this page in its history.
      flushSync(() => setSuspended(true))
    }
    const hidePage = () => {
      pageInHistory.current = true
      suspend()
    }
    const showPage = (event: PageTransitionEvent) => {
      if (!event.persisted || !pageInHistory.current) return
      pageInHistory.current = false
      if (navigator.onLine) recheck()
    }
    const visibility = () => { if (document.visibilityState === 'hidden') suspend() }
    window.addEventListener('pagehide', hidePage)
    window.addEventListener('pageshow', showPage)
    window.addEventListener('offline', suspend)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('pagehide', hidePage)
      window.removeEventListener('pageshow', showPage)
      window.removeEventListener('offline', suspend)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [recheck])
  const canUpload = fresh && album.data?.uploadEnabled === true
  useEffect(() => () => operation.current?.abort(), [])

  async function submit() {
    if (!file || !consent || operation.current || !canUpload || accessPending.current) return
    const controller = new AbortController()
    operation.current = controller
    setError(null)
    setDone(false)
    try {
      const result = await uploadGuestAlbumPhoto(token, file.value, file.key, sentUpload.current, {
        assertCurrent, signal: controller.signal, onProgress: setProgress, onSent: id => { sentUpload.current = id },
      })
      if (controller.signal.aborted) return
      if (result.state !== 'ready') throw new ApiError('http', 409, result.errorCode ?? 'media_processing_expired', t('Проверка не завершена'))
      setDone(true)
      setConsent(false)
      setFile(null)
      sentUpload.current = null
      if (input.current) input.current.value = ''
      album.reload()
    } catch (cause) {
      if (!controller.signal.aborted) {
        try { assertCurrent(); setError(explainError(cause)) } catch { /* invitation changed */ }
      }
    } finally {
      if (operation.current === controller) {
        operation.current = null
        setProgress(null)
      }
    }
  }

  const photos = fresh ? album.data?.photos ?? [] : []
  const unreviewedCount = fresh ? album.data?.unreviewedOwnPhotoCount ?? 0 : 0
  const deniedCard = card !== undefined && (revokedMessage !== null || isAlbumAccessDenied(album.failure))
  return <>
    {!online ? <p role="status" className="text-[13px]">{t('Фото доступны при подключении к интернету')}</p>
      : deniedCard ? <AlbumInvitationHelp scanned />
        : revokedMessage ? <p role="alert" className="text-[13px]">{revokedMessage}</p>
          : checking ? <p role="status" className="text-[13px]">{t('Проверяем доступ…')}</p>
            : <AsyncState q={album} />}
    {fresh && <Link to="/invite" className="press inline-flex min-h-11 items-center text-[var(--rose-ink)] underline">
      {t('К приглашению')}
    </Link>}
    {(file || canUpload) && (
      <form hidden={!canUpload} className="card p-4 space-y-3" onSubmit={event => { event.preventDefault(); void submit() }}>
        <label className="block text-[13px] font-semibold">
          {t('Выбрать фото для альбома')}
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" aria-describedby={formatHint}
            disabled={!canUpload || !!progress}
            className="mt-2 block w-full text-[13px] text-[var(--ink)] outline-offset-2 focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)] file:mr-2 file:min-h-11 file:rounded-[6px] file:border file:border-[var(--soft)] file:bg-[var(--track)] file:px-2 file:font-semibold file:text-[var(--ink)]"
            onChange={event => {
            const selected = event.currentTarget.files?.[0]
            setFile(selected ? { value: selected, key: newIdempotencyKey() } : null)
            sentUpload.current = null
            setConsent(false)
            setError(null)
            setDone(false)
          }} />
        </label>
        <p id={formatHint} className="text-[13px]">{t('JPEG, PNG или WebP до 10 МиБ')}</p>
        <label className="flex min-h-11 items-start gap-2 text-[13px]">
          <input type="checkbox" checked={consent} disabled={!canUpload || !!progress}
            className="mt-0.5 size-4 shrink-0 accent-[#7B2031]" onChange={event => setConsent(event.target.checked)} />
          {t('Согласен на публикацию этой фотографии в альбоме свадьбы')}
        </label>
        <button type="submit" disabled={!canUpload || !file || !consent || !!progress} className="press min-h-[52px] w-full rounded-[6px] border border-[#AD656E] bg-[var(--burgundy-action)] px-4 text-sm font-semibold text-[var(--burgundy-action-paper-ink)] enabled:hover:bg-[var(--burgundy-action-hover)] disabled:border-[var(--line)] disabled:bg-[var(--track)] disabled:text-[var(--track-ink)] sm:w-auto">
          {progress === 'uploading' ? t('Загружаем фотографию…') : progress === 'scanning' ? t('Проверяем фотографию…') : t('Отправить фото')}
        </button>
        {error && <p role="alert" className="text-[13px] text-[var(--rose-ink)]">{error}</p>}
        {done && unreviewedCount === 0 && <p role="status" className="text-[13px]">{t('Фото отправлено паре на модерацию')}</p>}
      </form>
    )}
    {unreviewedCount > 0 && (
      <div role="status" className="card p-4 text-[13px]">
        <p><span>{t('Ваши фото пока не опубликованы')}</span>{' · '}<strong>{unreviewedCount}</strong></p>
        <p className="mt-1">{t('Пара проверяет фото перед публикацией.')}</p>
      </div>
    )}
    {fresh && !canUpload && <p className="text-[13px]">{t('Загрузка фото пока не подключена')}</p>}
    {fresh && photos.length === 0 && <p className="text-[13px]">{t(unreviewedCount ? 'Одобренных кадров пока нет' : 'Кадров пока нет')}</p>}
    {photos.length > 0 && <div className="grid grid-cols-3 gap-2.5">
      {photos.map(photo => <div key={photo.id} className="aspect-square overflow-hidden rounded-[16px]">
        <AlbumPhotoImage photo={photo} load={load} alt={t('Фотография из альбома')} />
      </div>)}
    </div>}
  </>
}
