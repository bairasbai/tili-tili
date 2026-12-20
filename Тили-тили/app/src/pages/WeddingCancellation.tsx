import { useEffect, useId, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { AsyncState } from '@/components/AsyncState'
import { TopBar } from '@/components/chrome'
import { getMe } from '@/lib/api/auth'
import { ApiError, isAuthorized } from '@/lib/api/client'
import { weddingCancellationNotice } from '@/lib/api/notifications'
import { explainError, useApi } from '@/lib/api/useApi'
import { cancelWedding } from '@/lib/api/wedding'
import { getWedding } from '@/lib/api/weddingData'
import { getI18nLang, t } from '@/lib/i18n'
import { useStore } from '@/lib/store'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { usePrivateRead } from '@/lib/usePrivateRead'

const REQUEST_UNAVAILABLE = 'Запрос об отмене свадьбы недоступен или больше не действует.'
const REQUEST_WINDOW_MS = 72 * 60 * 60 * 1000

type CancellationNotice = NonNullable<ReturnType<typeof weddingCancellationNotice>>

export default function WeddingCancellation() {
  const { pathname, search } = useLocation()
  const path = pathname + search
  const sessionKey = useLegacySessionKey(path)
  const notice = weddingCancellationNotice(path)

  return (
    <div className="pb-28">
      <TopBar back title={t('Запрос об отмене свадьбы')} fallback="/notifications" />
      {!notice ? <p role="status" className="mx-5 mt-4 text-sm">{t(REQUEST_UNAVAILABLE)}</p>
        : !isAuthorized() ? (
          <div className="mx-5 mt-4 space-y-3 text-sm">
            <p>{t('Войдите, чтобы увидеть свою свадьбу')}</p>
            <Link to="/auth" state={{ weddingCancellationPath: path }} className="press inline-flex rounded-full grad px-5 py-2 font-semibold text-[var(--on-grad)]">
              {t('Войти')}
            </Link>
          </div>
        ) : <ActiveCancellation key={sessionKey} {...notice} />}
    </div>
  )
}

function ActiveCancellation({ weddingId, requestedAt }: CancellationNotice) {
  const capture = useLegacyActionScope(weddingId)
  const { setWeddingId } = useStore()
  const archiveNoticeId = useId()
  const expiresAt = Date.parse(requestedAt) + REQUEST_WINDOW_MS
  const busyLock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [expired, setExpired] = useState(() => Date.now() >= expiresAt)
  const [outcome, setOutcome] = useState<'cancelled' | 'unavailable' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const query = useApi(async () => {
    const origin = capture()
    const [wedding, actor] = await Promise.all([getWedding(weddingId, origin), getMe(origin)])
    origin.assertCurrent()
    return { wedding, actorId: actor?.id }
  }, [capture, weddingId])
  const access = usePrivateRead(query)
  const { wedding, actorId } = access.data ?? {}
  const otherPartner = wedding?.cancelRequestedBy
  const canConfirm = !!actorId && !!otherPartner && otherPartner !== actorId
    && wedding?.id === weddingId && wedding?.cancelRequestedAt === requestedAt
    && wedding?.members?.some(member => member.role === 'couple' && member.user?.id === actorId)
    && wedding.members.some(member => member.role === 'couple' && member.user?.id === otherPartner)

  useEffect(() => {
    if (!canConfirm || expired) return
    const timer = window.setTimeout(() => setExpired(true), Math.min(expiresAt - Date.now(), REQUEST_WINDOW_MS))
    return () => window.clearTimeout(timer)
  }, [canConfirm, expired, expiresAt])

  const confirm = async () => {
    const origin = capture()
    if (busyLock.current || outcome || !canConfirm || !navigator.onLine || !origin.isCurrent()) return
    if (Date.now() >= expiresAt) { setExpired(true); return }
    busyLock.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await cancelWedding(weddingId, { requestedAt, assertCurrent: origin.assertCurrent })
      origin.assertCurrent()
      if (result.state === 'cancelled') {
        setWeddingId(null, weddingId)
        setOutcome('cancelled')
      } else {
        setOutcome('unavailable')
      }
    } catch (cause) {
      if (!origin.isCurrent()) return
      if (cause instanceof ApiError && (cause.code === 'cancellation_request_changed' || cause.status === 403 || cause.status === 404)) {
        setOutcome('unavailable')
      } else {
        setError(explainError(cause))
        access.refresh()
      }
    } finally {
      busyLock.current = false
      if (origin.isCurrent()) setBusy(false)
    }
  }

  const archiveRetentionDays = wedding?.archiveRetentionDays
  const unavailable = outcome === 'unavailable' || expired || query.forbidden || query.failure?.status === 404
  return (
    <div ref={access.region} tabIndex={-1} className="card mx-5 mt-4 space-y-3 p-4 text-sm">
      {outcome === 'cancelled' ? <p role="status">{t('Свадьба отменена')}</p>
        : unavailable ? <p role="status">{t(REQUEST_UNAVAILABLE)}</p>
          : !access.online ? <p role="status">{t('Нет сети — новые данные недоступны')}</p>
            : access.checking ? <p role="status">{t('Загружаем…')}</p>
              : !access.data ? <AsyncState q={query} />
                : !canConfirm ? <p role="status">{t(REQUEST_UNAVAILABLE)}</p>
                  : (
                    <>
                      <h2 className="font-semibold">{wedding?.title}</h2>
                      <p>{t('Партнёр запросил отмену свадьбы')}</p>
                      <div id={archiveNoticeId} className="space-y-1 text-[var(--ink2)]">
                        <p>{t('После отмены свадьба исчезнет из активного списка. Сохранённые редакции и PDF будут доступны сторонам в архиве договоров до очистки.')}</p>
                        <p>{archiveRetentionDays == null
                          ? t('Срок хранения архива сейчас недоступен.')
                          : t('Срок хранения архива — {days} дн.').replace('{days}', new Intl.NumberFormat(getI18nLang()).format(archiveRetentionDays))}</p>
                      </div>
                      <button type="button" onClick={() => void confirm()} disabled={busy} aria-describedby={archiveNoticeId}
                        className="press w-full rounded-lg px-3 py-2 font-bold text-[var(--rose-deep)] disabled:opacity-50">
                        {t('Подтвердить отмену — брони снимутся, даты уйдут подрядчикам')}
                      </button>
                      {busy && <p role="status">{t('Загружаем…')}</p>}
                    </>
                  )}
      {error && <p role="alert" className="text-[var(--rose-ink)]">{error}</p>}
    </div>
  )
}
