import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import { AsyncState, ready } from '@/components/AsyncState'
import { ApiError } from '@/lib/api/client'
import {
  deleteLodgingPlacement, deleteLodgingRoom, getLodging, putLodgingPlacement, putLodgingRoom,
  type LodgingPlacementWrite, type LodgingRoomWrite, type LodgingSource,
} from '@/lib/api/lodging'
import { explainError, useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { lodgingSourceLabel } from '@/lib/lodging'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope, useLegacySessionKey, type LegacyAction } from '@/lib/useLegacyActionScope'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'

const input = 'block w-full min-h-10 mt-1 rounded-xl bg-[var(--bg)] px-3 text-[13px]'
const label = 'block text-[12px] font-medium'
const action = 'press px-3 min-h-9 rounded-full bg-[var(--bg)] text-[12px] font-semibold disabled:opacity-50'

type Editor =
  | { kind: 'room'; id: string; draft: LodgingRoomWrite }
  | { kind: 'placement'; id: string; draft: LodgingPlacementWrite }

type LodgingPanelProps = { weddingId: string; hotelIds: string; onRoomsChanged: () => void }
type Plan = Awaited<ReturnType<typeof getLodging>>

function isAccessDenial(cause: unknown) {
  return cause instanceof ApiError && [401, 403, 404].includes(cause.status)
}

function isCurrentDraft(editor: Editor, plan: Plan) {
  if (editor.kind === 'room') {
    const version = plan.rooms.find(room => room.id === editor.id)?.version ?? 0
    return version === editor.draft.version && plan.hotels.some(hotel => hotel.id === editor.draft.hotelId)
  }
  const version = plan.placements.find(placement => placement.id === editor.id)?.version ?? 0
  return version === editor.draft.version && plan.rooms.some(room => room.id === editor.draft.roomId)
}

export function LodgingPanel(props: LodgingPanelProps) {
  const scope = useLegacySessionKey(props.weddingId)
  return <ScopedLodgingPanel key={scope} scope={scope} {...props} />
}

function ScopedLodgingPanel({ weddingId, hotelIds, onRoomsChanged, scope }: LodgingPanelProps & { scope: string }) {
  const capture = useLegacyActionScope(scope, weddingId)
  const q = useApi(async () => navigator.onLine ? getLodging(weddingId, capture()) : null, [weddingId, hotelIds, capture])
  const { reload } = q
  const heading = useRef<HTMLHeadingElement>(null)
  const section = useRef<HTMLElement>(null)
  const accessPending = useRef(true)
  const inHistory = useRef(false)
  const inFlight = useRef(false)
  const [suspended, setSuspended] = useState(() => document.visibilityState === 'hidden')
  const [editor, setEditor] = useState<Editor | null>(null)
  const [editorTrigger, setEditorTrigger] = useState<string | null>(null)
  const [editorRevision, setEditorRevision] = useState(0)
  const { triggerRef, fieldRef } = useInlineFormFocus<HTMLInputElement | HTMLSelectElement>(editor !== null, editorRevision)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [writing, setWriting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const invalidate = useCallback(() => {
    accessPending.current = true
    if (section.current?.contains(document.activeElement)) heading.current?.focus({ preventScroll: true })
  }, [])
  const recheck = useCallback(() => {
    if (!navigator.onLine || inHistory.current || document.visibilityState === 'hidden') return
    invalidate()
    setConfirm(null)
    reload()
    setSuspended(false)
  }, [invalidate, reload])
  const online = useLiveAccess(recheck, true)
  const data = online && !suspended && ready(q) && !q.refreshing ? q.data : null
  const staleDraft = Boolean(editor && data && !isCurrentDraft(editor, data))
  const busy = writing || !data

  useLayoutEffect(() => { accessPending.current = !data }, [data])
  useEffect(() => {
    const suspend = () => {
      invalidate()
      // Hide personal data before this document can be frozen in browser history.
      flushSync(() => { setSuspended(true); setConfirm(null) })
    }
    const visibility = () => { if (document.visibilityState === 'hidden') suspend() }
    const hide = () => { inHistory.current = true; suspend() }
    const show = (event: PageTransitionEvent) => {
      if (!event.persisted || !inHistory.current) return
      inHistory.current = false
      recheck()
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('offline', suspend)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('offline', suspend)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
    }
  }, [invalidate, recheck])

  if (isAccessDenial(q.failure) && (editor || confirm || error)) {
    setEditor(null)
    setConfirm(null)
    setError(null)
  }

  const cannotAct = () => busy || inFlight.current || accessPending.current || !navigator.onLine

  const start = (next: Editor, trigger: string) => {
    if (cannotAct()) return
    setError(null)
    setConfirm(null)
    setEditorTrigger(trigger)
    setEditorRevision(revision => revision + 1)
    setEditor(next)
  }

  const write = async (perform: (owner: LegacyAction) => Promise<unknown>, roomChanged: boolean) => {
    if (cannotAct()) return
    const owner = capture()
    if (!owner.isCurrent()) return
    inFlight.current = true
    setWriting(true)
    setError(null)
    try {
      await perform(owner)
      if (!owner.isCurrent()) return
      setEditor(null)
      setConfirm(null)
      recheck()
      if (roomChanged) onRoomsChanged()
    } catch (cause) {
      if (!owner.isCurrent()) return
      setError(explainError(cause))
      if (isAccessDenial(cause) || (cause instanceof ApiError && (cause.code === 'lodging_stale' || cause.isDown))) {
        // The same statuses can reject a particular write while the plan remains readable.
        recheck()
      }
    } finally {
      inFlight.current = false
      if (owner.isCurrent()) setWriting(false)
    }
  }

  const room = editor?.kind === 'room' ? editor : null
  const placement = editor?.kind === 'placement' ? editor : null
  const updateRoom = (fields: Partial<LodgingRoomWrite>) => {
    if (room) setEditor({ ...room, draft: { ...room.draft, ...fields } })
  }
  const updatePlacement = (fields: Partial<LodgingPlacementWrite>) => {
    if (placement) setEditor({ ...placement, draft: { ...placement.draft, ...fields } })
  }
  const save = (event: FormEvent) => {
    event.preventDefault()
    if (staleDraft) return
    if (room) void write(owner => putLodgingRoom(weddingId, room.id, room.draft, owner), true)
    if (placement) void write(owner => putLodgingPlacement(weddingId, placement.id, placement.draft, owner), false)
  }
  const requestDelete = (id: string, perform: (owner: LegacyAction) => Promise<unknown>, roomChanged: boolean) => {
    if (cannotAct()) return
    if (confirm === id) void write(perform, roomChanged)
    else setConfirm(id)
  }

  return (
    <section ref={section} className="card p-4 space-y-4" aria-label={t('План размещения')}>
      <h2 ref={heading} tabIndex={-1} className="sr-only">{t('План размещения')}</h2>
      {!online ? <p role="status" className="text-[12px]">{t('Нет связи с сервером')}</p>
        : (suspended || q.refreshing) ? <p role="status" className="text-[12px]">{t('Проверяем доступ…')}</p>
          : <AsyncState q={q} forbiddenText={q.forbiddenText} />}
      {data && <>
      <p className="text-[11px] text-[var(--soft)]">{t('План размещения не подтверждает оплату гостиницы.')}</p>
      {!data.hotels.length && <p className="text-[12px]">{t('Сначала добавьте отельный блок.')}</p>}
      {error && <div className="space-y-1">
        <p role="alert" className="text-[12px] text-[var(--rose-deep)]">{error}</p>
        <button className={action} disabled={busy} onClick={() => { setError(null); recheck() }}>
          {t('Обновить план размещения')}
        </button>
      </div>}
      {editor && <form className="space-y-3 border border-[var(--line)] rounded-xl p-3" onSubmit={save}>
        {staleDraft && <p role="alert" className="text-[12px]">{t('План размещения изменился. Откройте запись заново.')}</p>}
        <fieldset className="space-y-3 min-w-0" disabled={busy || staleDraft}>
          <legend className="text-[13px] font-semibold">{room ? t('Номер в отеле') : t('Размещение гостя')}</legend>
          {room && <>
            <label className={label}>{t('Номер или название комнаты')}
              <input ref={fieldRef} required maxLength={120} className={input} value={room.draft.label} onChange={e => updateRoom({ label: e.target.value })} />
            </label>
            <label className={label}>{t('Вместимость номера')}
              <input required type="number" min={1} max={500} className={input} value={room.draft.capacity || ''}
                onChange={e => updateRoom({ capacity: e.target.valueAsNumber })} />
            </label>
            {room.draft.version === 0 && <label className={label}>{t('Семейная заявка')}
              <select aria-label={t('Семейная заявка')} className={input} value={room.draft.legacyPartyId ?? ''}
                onChange={e => updateRoom({ legacyPartyId: e.target.value || undefined })}>
                <option value="">{t('Без семейной заявки')}</option>
                {data.requests.filter(request => request.hotelId === room.draft.hotelId).map(request =>
                  <option key={request.partyId} value={request.partyId}>{request.label}</option>)}
              </select>
            </label>}
          </>}
          {placement && <>
            <label className={label}>{t('Номер в отеле')}
              <select ref={fieldRef} aria-label={t('Номер в отеле')} className={input} value={placement.draft.roomId} onChange={e => updatePlacement({ roomId: e.target.value })}>
                {data.rooms.map(r => <option key={r.id} value={r.id}>{data.hotels.find(h => h.id === r.hotelId)?.name} · {r.label}</option>)}
              </select>
            </label>
            <label className={label}>{t('Гость')}
              <select required aria-label={t('Гость')} className={input} value={placement.draft.guestId} onChange={e => updatePlacement({ guestId: e.target.value })}>
                <option value="">{t('Выберите гостя')}</option>
                {data.guests.map(g => <option key={g.id} value={g.id}>{g.label}</option>)}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className={label}>{t('Дата заезда')}
                <input required type="date" className={input} value={placement.draft.checkIn}
                  onChange={e => updatePlacement({ checkIn: e.target.value })} />
              </label>
              <label className={label}>{t('Дата выезда')}
                <input required type="date" className={input} value={placement.draft.checkOut}
                  onChange={e => updatePlacement({ checkOut: e.target.value })} />
              </label>
            </div>
            <label className={label}>{t('Ответственный')}
              <select aria-label={t('Ответственный')} className={input} value={placement.draft.responsibleId ?? ''}
                onChange={e => updatePlacement({ responsibleId: e.target.value || null })}>
                <option value="">{t('Без ответственного')}</option>
                {data.team.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </label>
            <label className={label}>{t('Источник подтверждения')}
              <select aria-label={t('Источник подтверждения')} className={input} value={placement.draft.source} onChange={e => updatePlacement({ source: e.target.value as LodgingSource })}>
                {(['organizer', 'guest', 'hotel'] as const).map(source => <option key={source} value={source}>{lodgingSourceLabel(source)}</option>)}
              </select>
            </label>
          </>}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy || staleDraft} className={action}>{room ? t('Сохранить номер') : t('Сохранить размещение')}</button>
          <button type="button" disabled={busy} className={action} onClick={() => { setEditor(null); setError(null) }}>{t('Отмена')}</button>
        </div>
      </form>}
      {data.hotels.map(h => (
        <div key={h.id} className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold">{h.name} <span className="font-normal text-[var(--soft)]">· {h.used}/{h.rooms} {t('номеров')}</span></h3>
            <button ref={editorTrigger === `add-room:${h.id}` ? triggerRef : undefined} className={action} disabled={busy} onClick={() => start({
              kind: 'room', id: crypto.randomUUID(), draft: { hotelId: h.id, label: '', capacity: 1, version: 0 },
            }, `add-room:${h.id}`)}>{t('Добавить номер')}</button>
          </div>
          {data.requests.some(request => request.hotelId === h.id) && <section className="space-y-1">
            <h4 className="text-[12px] font-semibold">{t('Семейные заявки без номера')}</h4>
            <ul className="pl-4 text-[12px] list-disc">
              {data.requests.filter(request => request.hotelId === h.id).map(request =>
                <li key={request.partyId} className="break-words">{request.label}</li>)}
            </ul>
          </section>}
          {data.rooms.filter(r => r.hotelId === h.id).map(r => (
            <article key={r.id} className="rounded-xl border border-[var(--line)] px-3 py-2 space-y-2">
              <h4 className="text-[13px] font-semibold break-words">{r.label} <span className="font-normal text-[var(--soft)]">· {t('Вместимость')} {r.capacity}</span></h4>
              {r.legacyPartyId && <p className="text-[12px]">{t('Семейная заявка привязана к номеру')}</p>}
              <div className="flex flex-wrap gap-2">
                <button ref={editorTrigger === `add-placement:${r.id}` ? triggerRef : undefined} className={action} disabled={busy || !data.guests.length} onClick={() => start({
                  kind: 'placement', id: crypto.randomUUID(), draft: { version: 0, roomId: r.id, guestId: '', checkIn: '',
                    checkOut: '', responsibleId: null, source: 'organizer' },
                }, `add-placement:${r.id}`)}>{t('Разместить гостя')}</button>
                <button ref={editorTrigger === `edit-room:${r.id}` ? triggerRef : undefined} className={action} disabled={busy} onClick={() => start({
                  kind: 'room', id: r.id, draft: { hotelId: r.hotelId, label: r.label, capacity: r.capacity, version: r.version },
                }, `edit-room:${r.id}`)}>{t('Изменить номер')}</button>
                <button className={action} disabled={busy} onClick={() =>
                  requestDelete(r.id, owner => deleteLodgingRoom(weddingId, r.id, r.version, owner), true)}>
                  {confirm === r.id ? t('Подтвердить удаление') : t('Удалить номер')}
                </button>
              </div>
              <section aria-label={t('Размещение гостей')} className="space-y-2 border-t border-[var(--line)] pt-2">
                <h5 className="text-[12px] font-semibold">{t('Размещение гостей')}</h5>
                {!data.placements.some(p => p.roomId === r.id) && <p className="text-[11px] text-[var(--soft)]">{t('В номере пока никто не размещён')}</p>}
                {data.placements.filter(p => p.roomId === r.id).map(p => (
                  <div key={p.id} className="space-y-1">
                    <p className="text-[12px] font-semibold">{p.guestName} · {p.checkIn} — {p.checkOut}</p>
                    <p className="text-[11px] text-[var(--soft)]">
                      {lodgingSourceLabel(p.source)}{p.responsibleId && ` · ${data.team.find(m => m.id === p.responsibleId)?.label ?? ''}`}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button ref={editorTrigger === `edit-placement:${p.id}` ? triggerRef : undefined} className={action} disabled={busy} onClick={() => start({ kind: 'placement', id: p.id, draft: {
                        version: p.version, roomId: p.roomId, guestId: p.guestId, checkIn: p.checkIn, checkOut: p.checkOut,
                        responsibleId: p.responsibleId, source: p.source,
                      } }, `edit-placement:${p.id}`)}>{t('Изменить размещение')}</button>
                      <button className={action} disabled={busy} onClick={() =>
                        requestDelete(p.id, owner => deleteLodgingPlacement(weddingId, p.id, p.version, owner), false)}>
                        {confirm === p.id ? t('Подтвердить удаление') : t('Убрать размещение')}
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            </article>
          ))}
        </div>
      ))}
      </>}
    </section>
  )
}
