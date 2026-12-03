import { useCallback, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { AsyncState, ready } from '@/components/AsyncState'
import { api, url } from '@/lib/api/client'
import { explainError, useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { parseVendorVideo, writableVendorVideoAddress } from '@/lib/vendorVideo'

const button = 'min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold aria-disabled:opacity-50 disabled:opacity-50'
const field = 'mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 text-sm'
type Props = { profileId: string; confirmed: boolean; published: boolean; blocked: boolean }

export function VendorVideoEditor(props: Props) {
  const scope = useLegacySessionKey(props.profileId)
  return <OwnerVideoList {...props} key={scope} scope={scope} />
}

function OwnerVideoList({ scope, confirmed, published, blocked }: Props & { scope: string }) {
  const capture = useLegacyActionScope(scope)
  const q = useApi(() => api.get('/vendor/profile/videos', capture()), [capture])
  const { reload } = q
  const heading = useRef<HTMLHeadingElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const previous = useRef<HTMLElement | null>(null)
  const refresh = useCallback(() => {
    const focused = document.activeElement
    if (focused instanceof HTMLElement && (form.current?.contains(focused) || list.current?.contains(focused))) {
      previous.current = focused
      heading.current?.focus()
    }
    reload()
  }, [reload])
  const online = useLiveAccess(refresh)
  const [address, setAddress] = useState('')
  const [duration, setDuration] = useState('')
  const [busy, setBusy] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const formId = useId()
  const active = online && ready(q) && !q.refreshing && Array.isArray(q.data)
  const canAdd = confirmed && !blocked
  const canonical = writableVendorVideoAddress(address)
  const seconds = /^\d{1,3}$/.test(duration.trim()) ? Number(duration) : 0
  const durationValid = seconds >= 1 && seconds <= 180
  const addressError = submitted && !canonical
  const durationError = submitted && !durationValid

  useLayoutEffect(() => {
    if (!active || !previous.current) return
    if (document.activeElement === heading.current && previous.current.isConnected) previous.current.focus()
    previous.current = null
  }, [active])

  async function add(event: FormEvent) {
    event.preventDefault()
    if (!active || !canAdd || busy || !navigator.onLine) return
    const action = capture()
    if (!action.isCurrent()) return
    setSubmitted(true); setFailure(null)
    if (!canonical || !durationValid) return
    setBusy(true)
    try {
      await api.post('/vendor/profile/videos', { url: canonical, durationS: seconds }, action)
      if (action.isCurrent()) { setAddress(''); setDuration(''); setSubmitted(false); refresh() }
    } catch (reason) { if (action.isCurrent()) setFailure(explainError(reason)) }
    finally { if (action.isCurrent()) setBusy(false) }
  }

  async function remove(videoId: string) {
    if (!active || busy || !navigator.onLine) return
    const action = capture()
    if (!action.isCurrent()) return
    setBusy(true); setFailure(null)
    try {
      await api.delete(url('/vendor/profile/videos/{videoId}', { videoId }), action)
      if (action.isCurrent()) refresh()
    } catch (reason) {
      if (action.isCurrent()) { setFailure(explainError(reason)); refresh() }
    } finally { if (action.isCurrent()) setBusy(false) }
  }

  return <section className="card p-4 space-y-3" aria-labelledby={`${formId}-heading`}>
    <h2 id={`${formId}-heading`} ref={heading} tabIndex={-1} className="text-sm font-semibold">{t('Видео в анкете')}</h2>
    {online ? <AsyncState q={q} forbiddenText={q.forbiddenText} /> : <p role="status" className="text-xs">{t('Нет связи с сервером')}</p>}
    {q.refreshing && online && <p role="status" className="text-xs">{t('Обновляем видео…')}</p>}
    {failure && <p role="alert" className="text-xs text-[var(--rose-ink)]">{failure}</p>}
    {busy && <p role="status" className="text-xs">{t('Сохраняем изменения в видео…')}</p>}
    {active && published && <p className="text-xs text-[var(--soft)]">{t('Изменения сразу появятся в опубликованной анкете.')}</p>}
    {active && blocked && <p className="text-xs">{t('Добавление видео недоступно, пока анкета заблокирована.')}</p>}
    {active && !blocked && !confirmed && <p className="text-xs">{t('Сначала подтвердите права на портфолио.')}</p>}
    {canAdd && <form ref={form} hidden={!active} inert={!active} className="space-y-2" onSubmit={add} noValidate>
      <label className="block text-xs">{t('Ссылка на видео')}
        <input className={field} type="url" maxLength={500} value={address} aria-invalid={addressError}
          aria-describedby={addressError ? `${formId}-url` : undefined} onChange={e => setAddress(e.target.value)} />
      </label>
      {addressError && <p id={`${formId}-url`} className="text-xs text-[var(--rose-ink)]">{t('Вставьте ссылку YouTube, RUTUBE, VK Видео или Kinescope без ключа доступа.')}</p>}
      <label className="block text-xs">{t('Длительность видео в секундах')}
        <input className={field} inputMode="numeric" maxLength={3} value={duration} aria-invalid={durationError}
          aria-describedby={durationError ? `${formId}-duration` : undefined} onChange={e => setDuration(e.target.value)} />
      </label>
      {durationError && <p id={`${formId}-duration`} className="text-xs text-[var(--rose-ink)]">{t('Введите целое число от 1 до 180.')}</p>}
      <button type="submit" className={button} aria-disabled={busy}>{t('Добавить видео')}</button>
    </form>}
    {active && q.data?.length ? <ul ref={list} className="space-y-2">
      {q.data.map((video, index) => <li key={video.id} className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg)] p-2 text-xs">
        <span>{t('Видео')} {index + 1} · {t(parseVendorVideo(video.url)?.provider ?? 'Сохранённая ссылка')} · {video.durationS} {t('сек.')}</span>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <button type="button" className={button} aria-label={`${t('Удалить видео')} ${index + 1}`} aria-disabled={busy}
              onClick={event => { if (busy) event.preventDefault() }}>{t('Удалить')}</button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogTitle>{t('Удалить видео из анкеты?')}</AlertDialogTitle>
            <AlertDialogDescription>{t('Ссылка исчезнет из портфолио анкеты.')}</AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('Отмена')}</AlertDialogCancel>
              <AlertDialogAction disabled={busy} onClick={() => void remove(video.id)}>{t('Удалить видео')}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </li>)}
    </ul> : null}
  </section>
}
