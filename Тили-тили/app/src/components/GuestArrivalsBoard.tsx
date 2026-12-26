import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError } from '@/lib/api/client'
import { addGuestArrival, deleteGuestArrival, guestArrivals, type GuestArrivalInput } from '@/lib/api/guestArrivals'
import { explainError, useApi } from '@/lib/api/useApi'
import { getI18nLang, t } from '@/lib/i18n'
import { legacyCommandAttempt, uncertainLegacyCommand, type LegacyCommandAttempt } from '@/lib/legacyCommandAttempt'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { parseOrderLocal } from '@/lib/orderTime'
import { programTime } from '@/lib/timelineClock'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { zoneLabel } from '@/lib/weddingDate'

const emptyDraft = { partyId: '', time: '', transport: '', greeter: '', offset: '' }
const MAX_RETRY_AGE = 23 * 60 * 60 * 1000

function timeWithOffset(instant: string, zone: string | null) {
  const local = programTime(instant, zone, getI18nLang())
  if (!local || !zone) return instant
  const offset = new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeZoneName: 'shortOffset' })
    .formatToParts(new Date(instant)).find(part => part.type === 'timeZoneName')?.value
  return offset ? `${local} · ${offset.replace(/^GMT/, 'UTC')}` : local
}

export function GuestArrivalsBoard({ weddingId, active }: { weddingId: string; active: boolean }) {
  const session = useLegacySessionKey(weddingId)
  return <ArrivalsReader key={session} weddingId={weddingId} active={active} />
}

function ArrivalsReader({ weddingId, active }: { weddingId: string; active: boolean }) {
  const capture = useLegacyActionScope('dayx-guest-arrivals', weddingId)
  const q = useApi(() => active && navigator.onLine ? guestArrivals(weddingId, capture().assertCurrent) : Promise.resolve(null),
    [weddingId, capture, active])
  const online = useLiveAccess(q.reload)
  const data = active && online && ready(q) && !q.refreshing ? q.data : null
  const [draft, setDraft] = useState(emptyDraft)
  const [attempt, setAttempt] = useState<{ command: LegacyCommandAttempt<GuestArrivalInput>; startedAt: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const writing = useRef(false)
  const time = draft.time ? parseOrderLocal(draft.time, data?.timeZone ?? null) : null
  const chosen = time?.status === 'valid' ? time.candidate
    : time?.status === 'ambiguous' ? time.candidates.find(c => String(c.offsetMinutes) === draft.offset) : undefined
  const selectedParty = data?.parties.some(party => party.id === draft.partyId)
  const labels = new Map(data?.parties.map(party => [party.id, party.label]))
  const arrivalTimeLabel = t('Дата и время встречи')

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!data || writing.current) return
    const now = Date.now()
    if (attempt && now - attempt.startedAt >= MAX_RETRY_AGE) {
      setAttempt(null)
      setDraft(emptyDraft)
      setError(t('Срок повтора истёк. Проверьте табло перед новой записью.'))
      q.reload()
      return
    }
    const origin = capture()
    const command = attempt?.command ?? (data.timeZone && selectedParty && chosen ? legacyCommandAttempt(weddingId, {
      partyId: draft.partyId, arrivesAt: chosen.instant, timeZone: data.timeZone,
      transport: draft.transport.trim(), greeter: draft.greeter.trim(),
    }, undefined, origin) : null)
    if (!command) return
    writing.current = true
    setBusy(true)
    setError(null)
    try {
      await addGuestArrival(weddingId, command.body, command.key, origin.assertCurrent)
      origin.assertCurrent()
      setAttempt(null)
      setDraft(emptyDraft)
      q.reload()
    } catch (failure) {
      if (!origin.isCurrent()) return
      setAttempt(uncertainLegacyCommand(failure) ? { command, startedAt: attempt?.startedAt ?? now } : null)
      setError(explainError(failure))
      if (failure instanceof ApiError && [401, 403, 404, 409].includes(failure.status)) q.reload()
    } finally {
      writing.current = false
      if (origin.isCurrent()) setBusy(false)
    }
  }

  async function remove(arrivalId: string) {
    if (!data || writing.current || attempt) return
    const origin = capture()
    writing.current = true
    setBusy(true)
    setError(null)
    try {
      await deleteGuestArrival(weddingId, arrivalId, origin.assertCurrent)
      origin.assertCurrent()
      q.reload()
    } catch (failure) {
      if (!origin.isCurrent()) return
      setError(explainError(failure))
      if (failure instanceof ApiError && [401, 403, 404].includes(failure.status)) q.reload()
    } finally {
      writing.current = false
      if (origin.isCurrent()) setBusy(false)
    }
  }

  if (!active) return null
  return <section aria-label={t('Табло встреч гостей')} className="mt-4 space-y-3 rounded-[26px] bg-[var(--card)] p-4">
    <h2 className="text-sm font-semibold">{t('Табло встреч гостей')}</h2>
    {!online ? <p role="status">{t('Нет связи с сервером')}</p>
      : q.refreshing ? <p role="status">{t('Проверяем доступ…')}</p> : <AsyncState q={q} />}
    {data && <>
      {error && <p role="alert" className="text-sm text-[var(--rose-ink)]">{error}</p>}
      {!data.timeZone && <p className="text-sm">{t('Укажите часовой пояс свадьбы перед добавлением встречи.')}</p>}
      {!data.parties.length && <p className="text-sm">{t('Сначала добавьте гостей в список свадьбы.')}</p>}
      {(attempt || (!!data.timeZone && data.parties.length > 0)) && <form className="space-y-3" onSubmit={save}>
        <fieldset disabled={busy || !!attempt} className="grid gap-3 text-xs min-[380px]:grid-cols-2">
          <label className="space-y-1">{t('Гость или семья')}
            <select required value={draft.partyId} onChange={event => setDraft({ ...draft, partyId: event.target.value })}
              className="block min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3">
              <option value="">{t('Выберите гостя или семью')}</option>
              {data.parties.map(party => <option key={party.id} value={party.id}>{party.label}</option>)}
            </select>
          </label>
          <label className="min-w-0 space-y-1">{data.timeZone ? `${arrivalTimeLabel} · ${zoneLabel(data.timeZone)}` : arrivalTimeLabel}
            <Input required type="datetime-local" value={draft.time} onChange={event => setDraft({ ...draft, time: event.target.value, offset: '' })} />
          </label>
          <label className="space-y-1">{t('Рейс или поезд')}
            <Input maxLength={80} value={draft.transport} onChange={event => setDraft({ ...draft, transport: event.target.value })} />
          </label>
          <label className="space-y-1">{t('Кто встречает')}
            <Input maxLength={120} value={draft.greeter} onChange={event => setDraft({ ...draft, greeter: event.target.value })} />
          </label>
          {time?.status === 'ambiguous' && <label className="min-w-0 space-y-1">{t('Уточните смещение времени')}
            <select required value={draft.offset} onChange={event => setDraft({ ...draft, offset: event.target.value })} className="block min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] text-[var(--ink)] px-3">
              <option value="">{t('Выбрать')}</option>
              {time.candidates.map((candidate, index) => <option key={candidate.instant} value={candidate.offsetMinutes}>
                {t(index === 0 ? 'Первое наступление' : 'Второе наступление')} · {timeWithOffset(candidate.instant, data.timeZone)}
              </option>)}
            </select>
          </label>}
          {(time?.status === 'gap' || time?.status === 'invalid') && <p role="status">{t('Укажите существующее время в часовом поясе свадьбы.')}</p>}
        </fieldset>
        <Button type="submit" disabled={busy || (!attempt && (!selectedParty || !chosen))}>{t(attempt ? 'Повторить сохранение встречи' : 'Добавить встречу')}</Button>
      </form>}
      {data.items.length ? <ul className="space-y-2">
        {data.items.map(item => {
          const label = labels.get(item.partyId) ?? t('Гость или семья')
          const when = timeWithOffset(item.arrivesAt, data.timeZone)
          return <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] p-3 text-xs">
            <div className="min-w-0 break-words">
              <p className="font-semibold">{label}</p>
              <time dateTime={item.arrivesAt}>{when}</time>
              {item.transport && <p>{item.transport}</p>}
              {item.greeter && <p>{t('Встречает')} · {item.greeter}</p>}
            </div>
            <ArrivalRemoveControl disabled={busy || !!attempt} label={label} when={when}
              onConfirm={() => void remove(item.id)} />
          </li>
        })}
      </ul> : <p className="text-sm text-[var(--soft)]">{t('Встреч пока нет')}</p>}
    </>}
  </section>
}

function ArrivalRemoveControl({ disabled, label, when, onConfirm }: {
  disabled: boolean; label: string; when: string; onConfirm: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  useEffect(() => {
    if (disabled && confirming) { setConfirming(false); return }
    if (confirming) cancel.current?.focus()
    else if (restoreFocus.current) {
      restoreFocus.current = false
      opener.current?.focus()
    }
  }, [confirming, disabled])

  const context = `${label} · ${when}`
  if (confirming && !disabled) return <div role="group" aria-label={`${t('Удалить?')} · ${context}`} className="flex flex-wrap items-center gap-2">
    <span>{t('Удалить?')}</span>
    <Button ref={cancel} type="button" variant="outline" className="min-h-11" onClick={() => {
      restoreFocus.current = true
      setConfirming(false)
    }}>{t('Отмена')}</Button>
    <Button type="button" variant="destructive" className="min-h-11"
      aria-label={`${t('Удалить')} · ${context}`} onClick={() => {
        setConfirming(false)
        onConfirm()
      }}>{t('Удалить')}</Button>
  </div>
  return <Button ref={opener} type="button" variant="outline" className="min-h-11" disabled={disabled}
    aria-label={`${t('Удалить встречу')} · ${context}`} onClick={() => setConfirming(true)}>{t('Удалить встречу')}</Button>
}
