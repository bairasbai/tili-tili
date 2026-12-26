import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { Bus, Hotel, Plus, Send, Copy, Check, Trash2, MapPin, Clock3 } from 'lucide-react'
import { Bar, SectionHead, TopBar } from '@/components/chrome'
import { AsyncState, ready } from '@/components/AsyncState'
import { ShuttleRequestList } from '@/components/ShuttleRequests'
import { LodgingPanel } from '@/components/LodgingPanel'
import { t } from '@/lib/i18n'
import { copyText, pct, plural } from '@/lib/utils'
import { fmt } from '@/lib/money'
import { rub } from '@/lib/money'
import { useStore } from '@/lib/store'
import type { Slot } from '@/lib/types'
import type { components } from '@/lib/api/schema'
import { useApi, explainError, noWedding } from '@/lib/api/useApi'
import { getBuses, getHotels, getWeddingEvents } from '@/lib/api/weddingData'
import { addBus, addHotel, deleteBus, deleteHotel, notifyPickup, patchBus, type ShuttleTripFields } from '@/lib/api/weddingWrite'
import { broadcastSummary } from '@/lib/broadcastSummary'
import { shortWeddingDate } from '@/lib/weddingDate'
import { parseWholeRubles } from '@/lib/paymentAmount'
import { parseBusSeats } from '@/lib/busSeats'
import { type ApiError } from '@/lib/api/client'
import { useLegacyActionScope, useLegacySessionKey, type LegacyAction } from '@/lib/useLegacyActionScope'
import { usePrivateRead } from '@/lib/usePrivateRead'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'

type BusRoute = components['schemas']['BusRoute']

/*
 * Перевозчик маршрута — сделка из слота «Транспорт» (контракт v0.30.0,
 * фича 006). Предлагаются только живые брони — как сделки для договора в
 * мастере: у кандидата перевозчик ещё не утверждён, и подпись «Автобус №1 ·
 * Такси «Ветер»» у гостей была бы обещанием. Сделку другой категории сервер
 * не привяжет (422 `not_transport`), отменённую — тоже (409 `deal_cancelled`).
 */
const LIVE_DEAL: ReadonlySet<string> = new Set(['booked', 'paid_deposit', 'done'])
const carriers = (slots: Slot[]): Slot[] =>
  slots.filter(s => s.categoryId === 'transport' && !!s.dealId && LIVE_DEAL.has(s.dealState ?? ''))

/* Черновик маршрута — строки полей как они набраны; `dealId` пустой — без перевозчика. */
interface BusDraft {
  name: string; from: string; time: string; seats: string; dealId: string; eventId: string
  direction: NonNullable<ShuttleTripFields['direction']>; departureDate: string; destination: string; stops: string; publicContact: string
  deadlineOn: string; replacementContact: string; replacementInstructions: string
}
const EMPTY_BUS: BusDraft = { name: '', from: '', time: '', seats: '', dealId: '', eventId: '',
  direction: 'outbound', departureDate: '', destination: '', stops: '', publicContact: '', deadlineOn: '', replacementContact: '', replacementInstructions: '' }
const draftOf = (b: BusRoute): BusDraft => ({
  name: b.name ?? '', from: b.from ?? '', time: b.time ?? '', seats: b.seats != null ? String(b.seats) : '', dealId: b.dealId ?? '',
  eventId: b.eventId ?? '', direction: b.direction ?? 'outbound', departureDate: b.departureDate ?? '',
  destination: b.destination ?? '', stops: b.stops?.join('\n') ?? '', publicContact: b.publicContact ?? '',
  deadlineOn: b.deadlineOn ?? '', replacementContact: b.replacement?.contact ?? '', replacementInstructions: b.replacement?.instructions ?? '',
})
const routeChanged = (before: BusDraft, fresh: BusDraft) =>
  (Object.keys(before) as (keyof BusDraft)[]).some(field => before[field] !== fresh[field])

const tripChanges = (draft: BusDraft, before = EMPTY_BUS): ShuttleTripFields => ({
  ...(draft.eventId !== before.eventId ? { eventId: draft.eventId || null } : {}),
  ...(draft.direction !== before.direction ? { direction: draft.direction } : {}),
  ...(draft.departureDate !== before.departureDate ? { departureDate: draft.departureDate || null } : {}),
  ...(draft.destination !== before.destination ? { destination: draft.destination.trim() || null } : {}),
  ...(draft.stops !== before.stops ? { stops: draft.stops.split('\n').map(stop => stop.trim()).filter(Boolean) } : {}),
  ...(draft.publicContact !== before.publicContact ? { publicContact: draft.publicContact.trim() || null } : {}),
  ...(draft.deadlineOn !== before.deadlineOn ? { deadlineOn: draft.deadlineOn || null } : {}),
  ...(draft.replacementContact !== before.replacementContact || draft.replacementInstructions !== before.replacementInstructions
    ? { replacement: draft.replacementContact.trim() || draft.replacementInstructions.trim()
      ? { contact: draft.replacementContact.trim(), instructions: draft.replacementInstructions.trim() } : null } : {}),
})
type EventsQuery = ReturnType<typeof useApi<Awaited<ReturnType<typeof getWeddingEvents>>>>

/*
 * Поля маршрута — одни на «Добавить автобус» и на «Изменить». Перевозчик —
 * выбор из транспортных сделок мозаики; подсказка «сделок нет» — только по
 * её ответу: без него «нет» было бы утверждением о том, чего не видели.
 */
function BusFields({ draft, onChange, slots, slotsState, events, scopeLocked, nameRef }: {
  draft: BusDraft
  onChange: (d: BusDraft) => void
  slots: Slot[]
  slotsState: 'idle' | 'loading' | 'ready' | 'error'
  events: EventsQuery
  scopeLocked?: boolean
  nameRef: (node: HTMLInputElement | null) => void
}) {
  const set = (patch: Partial<BusDraft>) => onChange({ ...draft, ...patch })
  const deals = carriers(slots)
  return (
    <>
      <label className="block min-w-0 space-y-1">
        <span className="block text-[11px] text-[var(--soft)] font-medium">{t('Название маршрута')}</span>
        <input ref={nameRef} value={draft.name} onChange={e => set({ name: e.target.value })} placeholder={t('Название (Автобус №3)')} aria-label={t('Название маршрута')} className="block w-full min-w-0 h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]" />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <select value={draft.eventId} disabled={scopeLocked} onChange={e => set({ eventId: e.target.value })}
          aria-label={t('Мероприятие')} className="min-w-0 h-11 px-3 rounded-xl bg-[var(--bg)] text-[13px]">
          <option value="">{t('Основное мероприятие')}</option>
          {draft.eventId && !events.data?.some(event => event.id === draft.eventId) &&
            <option value={draft.eventId}>{t('Мероприятие рейса')}</option>}
          {events.data?.filter(event => !event.isMain).map(event => <option key={event.id} value={event.id}>{event.name}</option>)}
        </select>
        <select value={draft.direction} disabled={scopeLocked}
          onChange={e => set({ direction: e.target.value === 'return' ? 'return' : 'outbound' })}
          aria-label={t('Направление рейса')} className="min-w-0 h-11 px-3 rounded-xl bg-[var(--bg)] text-[13px]">
          <option value="outbound">{t('Туда')}</option><option value="return">{t('Обратно')}</option>
        </select>
      </div>
      <AsyncState q={events} />
      <label className="block text-[11px] text-[var(--soft)]">
        {t('Дата отправления')}<input value={draft.departureDate} onChange={e => set({ departureDate: e.target.value })}
          type="date" className="block w-full h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px] text-[var(--ink)]" />
      </label>
      <label className="block min-w-0 space-y-1">
        <span className="block text-[11px] text-[var(--soft)] font-medium">{t('Точка сбора')}</span>
        <input value={draft.from} onChange={e => set({ from: e.target.value })} placeholder={t('Точка сбора')} aria-label={t('Точка сбора')} className="block w-full min-w-0 h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]" />
      </label>
      <div className="grid grid-cols-1 min-[375px]:grid-cols-2 gap-2">
        {/* Время — полем времени, а не строкой: сервер принимает ЧЧ:ММ. */}
        <label className="block min-w-0 space-y-1">
          <span className="block text-[11px] text-[var(--soft)] font-medium">{t('Время отправления')}</span>
          <input value={draft.time} onChange={e => set({ time: e.target.value })} type="time" aria-label={t('Время отправления')} className="block w-full min-w-0 h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px] tabular" />
        </label>
        <label className="block min-w-0 space-y-1">
          <span className="block text-[11px] text-[var(--soft)] font-medium">{t('Мест')}</span>
          <input value={draft.seats} onChange={e => set({ seats: e.target.value })} placeholder={t('Мест')} aria-label={t('Мест')} inputMode="numeric" className="block w-full min-w-0 h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]" />
        </label>
      </div>
      <input value={draft.destination} onChange={e => set({ destination: e.target.value })} maxLength={300}
        placeholder={t('Куда едет рейс')} aria-label={t('Куда едет рейс')} className="w-full h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]" />
      <textarea value={draft.stops} onChange={e => set({ stops: e.target.value })} maxLength={2412} rows={2}
        placeholder={t('Остановки, по одной на строку')} aria-label={t('Остановки, по одной на строку')}
        className="w-full px-4 py-2 rounded-xl bg-[var(--bg)] text-[13px]" />
      <input value={draft.publicContact} onChange={e => set({ publicContact: e.target.value })} maxLength={160}
        placeholder={t('Контакт для пассажиров')} aria-label={t('Контакт для пассажиров')}
        className="w-full h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]" />
      <label className="block text-[11px] text-[var(--soft)]">
        {t('Запись до конца дня')}<input value={draft.deadlineOn} onChange={e => set({ deadlineOn: e.target.value })}
          type="date" className="block w-full h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px] text-[var(--ink)]" />
      </label>
      <input value={draft.replacementContact} onChange={e => set({ replacementContact: e.target.value })} maxLength={160}
        placeholder={t('Контакт при замене рейса')} aria-label={t('Контакт при замене рейса')}
        className="w-full h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]" />
      <textarea value={draft.replacementInstructions} onChange={e => set({ replacementInstructions: e.target.value })} maxLength={1000}
        placeholder={t('Инструкция при замене рейса')} aria-label={t('Инструкция при замене рейса')}
        className="w-full px-4 py-2 rounded-xl bg-[var(--bg)] text-[13px]" />
      <label className="block min-w-0 space-y-1">
        <span className="block text-[11px] text-[var(--soft)] font-medium">{t('Перевозчик')}</span>
        <select value={draft.dealId} onChange={e => set({ dealId: e.target.value })} aria-label={t('Перевозчик')} className="block w-full min-w-0 h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]">
          <option value="">{t('Без перевозчика')}</option>
          {deals.map(d => <option key={d.dealId} value={d.dealId}>{d.vendor ?? t(d.label)}</option>)}
        </select>
      </label>
      {!deals.length && slotsState === 'ready' && (
        <p className="text-[10.5px] text-[var(--soft2)] px-1 leading-relaxed">{t('Перевозчик заводится в слоте «Транспорт» — маршрут можно завести и без него')}</p>
      )}
      {!deals.length && slotsState === 'loading' && <p className="text-[10.5px] text-[var(--soft2)] px-1">{t('Загружаем…')}</p>}
      {slotsState === 'error' && <p role="alert" className="text-[10.5px] text-[var(--rose-ink)] px-1 leading-relaxed">{t('Сервер недоступен. Попробуйте позже')}</p>}
    </>
  )
}

/* ---------- ЛОГИСТИКА: автобусы + отельный блок ---------- */

/*
 * Маршруты и отельные блоки живут на сервере.
 *
 * Раньше они лежали в `tt_buses` и `tt_hotels` на телефоне того, кто их завёл:
 * второй из пары видел два выдуманных автобуса из мока, а гость — вообще
 * ничего, потому что его браузер этих ключей не знает. Занятые места (`taken`,
 * `booked`) считает сервер атомарно при записи гостя — на клиенте их взять
 * неоткуда и вычислять нельзя: двое жмут «записаться» одновременно.
 *
 * Промокод и срок брони вводит пара — их даёт отель. Прежний экран
 * генерировал код формулой `TILI${1000 + номер * 7}` и подписывал «бронь до
 * 20 мая»: по такому коду в отеле не знают ничего.
 */
export function Logistics() {
  const { weddingId } = useStore()
  const scope = useLegacySessionKey(weddingId ?? '')
  return <ScopedLogistics key={scope} scope={scope} />
}

function ScopedLogistics({ scope }: { scope: string }) {
  const { weddingId, slots, slotsState } = useStore()
  const capture = useLegacyActionScope(scope, weddingId)
  /*
   * `?deal=` — из карточки транспортной сделки («Добавить маршрут для гостей»,
   * фича 006): форма раскрыта сразу, перевозчик предвыбран. Тот же приём, что
   * `?deal=` у мастера договора. Сервер сам проверит, что сделка транспортная
   * и живая, — экран передаёт выбор как есть.
   */
  const [params] = useSearchParams()
  const preDeal = params.get('deal')
  const [busForm, setBusForm] = useState(() => preDeal !== null)
  const [showShuttleRequests, setShowShuttleRequests] = useState(false)
  const [editId, setEditId] = useState<string | null>(null)
  const [editTriggerId, setEditTriggerId] = useState<string | null>(null)
  const [hotelForm, setHotelForm] = useState(false)
  const createBusFocus = useInlineFormFocus(busForm)
  const editBusFocus = useInlineFormFocus(editId !== null, editId)
  const hotelFocus = useInlineFormFocus(hotelForm)
  const createBusEditor = useRef<HTMLDivElement>(null)
  const editBusEditor = useRef<HTMLDivElement>(null)
  const [lodgingOpen, setLodgingOpen] = useState(false)
  const [draft, setDraft] = useState<BusDraft>(() => ({ ...EMPTY_BUS, dealId: preDeal ?? '' }))
  const [hn, setHn] = useState(''); const [hr, setHr] = useState(''); const [hp, setHp] = useState('')
  const [hd, setHd] = useState(''); const [hc, setHc] = useState('')
  /* Итог рассылки — словами из ответа сервера, а не галочкой. */
  const [notified, setNotified] = useState<string | null>(null)
  const [pickupNotified, setPickupNotified] = useState<number | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copyAttempt = useRef(0)
  useEffect(() => () => {
    copyAttempt.current += 1
    if (copyTimer.current !== null) clearTimeout(copyTimer.current)
    copyTimer.current = null
  }, [])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  /* Удаление маршрута или блока с бронями гостей — необратимое: каскад уносит
     их записи, а сообщить им нечем. Первое нажатие только предупреждает
     (ревью D3-22); пустая строка удаляется сразу. */
  const [confirmDel, setConfirmDel] = useState<string | null>(null)
  const [deleteTrigger, setDeleteTrigger] = useState<{ kind: 'bus' | 'hotel'; id: string } | null>(null)
  const deleteFocus = useInlineFormFocus<HTMLButtonElement>(
    confirmDel !== null && deleteTrigger !== null,
    confirmDel !== null && deleteTrigger ? `${deleteTrigger.kind}:${deleteTrigger.id}` : null,
  )

  const showTripForm = busForm || editId !== null
  const eventsQ = useApi(() => weddingId && showTripForm ? getWeddingEvents(weddingId) : Promise.resolve([]), [weddingId, showTripForm])
  const busesQ = useApi(async () => {
    if (!weddingId) return noWedding()
    return navigator.onLine ? getBuses(weddingId, capture()) : null
  }, [weddingId, capture])
  const hotelsQ = useApi(() => weddingId ? getHotels(weddingId) : noWedding(), [weddingId])
  const trips = usePrivateRead(busesQ)
  const canManageTrips = trips.data !== null
  const buses = trips.data ?? []
  const hotels = hotelsQ.data ?? []

  const write = async (fn: () => Promise<HTMLElement | null | void>, action?: LegacyAction) => {
    if (!weddingId) { setErr(t('Сначала создайте свадьбу — логистика живёт в ней')); return }
    if (busy) return // второй запрос, пока идёт первый (Enter, двойной тап) — ревью 015
    setBusy(true)
    setErr(null)
    try {
      const closedEditor = await fn()
      if (action && !action.isCurrent()) return
      // The focus hook restores the opener after the private list is available again.
      if (closedEditor?.contains(document.activeElement)) busesQ.reload()
      else trips.refresh()
      hotelsQ.reload()
    } catch (cause) {
      if (action && !action.isCurrent()) return
      setErr(explainError(cause))
      if (action) trips.refresh()
    } finally {
      setBusy(false)
    }
  }

  const writeTrip = (fn: (action: LegacyAction) => Promise<HTMLElement | null | void>) => {
    if (!canManageTrips || !navigator.onLine || document.visibilityState === 'hidden') return
    const action = capture()
    if (action.isCurrent()) void write(() => fn(action), action)
  }

  /* Число мест — обязательно и словами: пустое поле молча становилось «20»,
     и гости записывались в автобус, которого таких размеров нет (ревью 015). */
  const addBusRoute = () => {
    if (!draft.name.trim()) return
    const seats = parseBusSeats(draft.seats)
    if (seats === null) { setErr(t('Укажите число мест в автобусе')); return }
    writeTrip(async action => {
      await addBus(weddingId!, draft.name.trim(), draft.from.trim(), draft.time.trim(), seats, draft.dealId || null, tripChanges(draft), action)
      action.assertCurrent()
      setDraft({ ...EMPTY_BUS, dealId: preDeal ?? '' }); setBusForm(false)
      return createBusEditor.current
    })
  }
  const removeBus = (busId: string) => writeTrip(async action => {
    await deleteBus(weddingId!, busId, action)
    action.assertCurrent()
    setConfirmDel(null)
  })

  /*
   * Правка маршрута («Изменить», контракт v0.30.0, фича 006). До этого маршрут
   * можно было только завести и удалить — опечатка во времени стоила записей
   * гостей. Отказ сервера — под «Сохранить» в карточке, а не в общей строке
   * экрана: мест меньше занятых персон — 409 `bus_full`, сделка не из слота
   * «Транспорт» — 422 `not_transport`, отменённая — 409 `deal_cancelled`;
   * форма при этом остаётся с введённым. Снятый перевозчик уходит `null`.
   */
  const [editDraft, setEditDraft] = useState<BusDraft>(EMPTY_BUS)
  const [editBase, setEditBase] = useState<BusDraft | null>(null)
  const [editErr, setEditErr] = useState<string | null>(null)
  if (trips.checking && confirmDel && busesQ.data?.some(bus => bus.id === confirmDel)) setConfirmDel(null)
  const [clearedAt, setClearedAt] = useState<ApiError | null>(null)
  if (busesQ.failure && [401, 403, 404].includes(busesQ.failure.status) && busesQ.failure !== clearedAt) {
    setClearedAt(busesQ.failure)
    setBusForm(false)
    setDraft({ ...EMPTY_BUS, dealId: preDeal ?? '' })
    setEditId(null)
    setEditDraft(EMPTY_BUS)
    setEditBase(null)
    setEditErr(null)
    setConfirmDel(null)
    setNotified(null)
    setPickupNotified(null)
  }

  const editConflict = (route: BusRoute) => editBase !== null && routeChanged(editBase, draftOf(route))
  const openEdit = (route: BusRoute) => {
    const current = draftOf(route)
    setPickupNotified(null)
    setEditId(route.id ?? null)
    setEditTriggerId(route.id ?? null)
    setEditDraft(current)
    setEditBase(current)
    setEditErr(null)
    setConfirmDel(null)
  }
  const closeEdit = () => {
    setEditId(null)
    setEditDraft(EMPTY_BUS)
    setEditBase(null)
    setEditErr(null)
  }
  const saveBus = (b: BusRoute) => {
    const name = editDraft.name.trim()
    if (!name || !b.id || !editBase || editConflict(b)) return
    const from = editDraft.from.trim()
    const time = editDraft.time
    const seats = editDraft.seats === editBase.seats ? undefined : parseBusSeats(editDraft.seats)
    if (seats === null) { setEditErr(t('Укажите число мест в автобусе')); return }
    setEditErr(null)
    writeTrip(async action => {
      try {
        /* Очищенное поле уходит null. Неизменённое поле не входит в PATCH,
           чтобы сохранить правки другого участника. */
        const updated = await patchBus(weddingId!, b.id!, {
          ...(name !== editBase.name.trim() ? { name } : {}),
          ...(from !== editBase.from.trim() ? { from: from || null } : {}),
          ...(time !== editBase.time ? { time: time || null } : {}),
          ...(seats !== undefined && seats !== b.seats ? { seats } : {}),
          ...(editDraft.dealId !== editBase.dealId ? { dealId: editDraft.dealId || null } : {}),
          ...tripChanges(editDraft, editBase),
        }, action)
        action.assertCurrent()
        setPickupNotified(updated?.pickupNotified ?? null)
      } catch (cause) { if (action.isCurrent()) setEditErr(explainError(cause)); return }
      closeEdit()
      return editBusEditor.current
    })
  }

  const addHotelBlock = () => {
    if (!hn.trim()) return
    // Число номеров — обязательно, а не «10» по умолчанию (ревью 015).
    const rooms = parseInt(hr, 10)
    if (!(rooms >= 1)) { setErr(t('Укажите число номеров в блоке')); return }
    const price = hp.trim() ? parseWholeRubles(hp) : undefined
    if (price === null) { setErr(t('Введите цену целым числом рублей, например 10 000')); return }
    void write(async () => {
    // поле «₽/ночь» — рубли, на сервер уходят копейки
    await addHotel(
      weddingId!,
      hn.trim(),
      rooms,
      price !== undefined ? rub(price) : undefined,
      hd || undefined,
      hc.trim() || undefined,
    )
    setHn(''); setHr(''); setHp(''); setHd(''); setHc(''); setHotelForm(false)
    })
  }
  const removeHotel = (hotelId: string) => void write(async () => { await deleteHotel(weddingId!, hotelId); setConfirmDel(null) })

  /*
   * Точки сбора: сервер уведомляет команду в приложении и записывает факт
   * рассылки. Гостям не уходит ничего — SMS и почта не подключены, очереди
   * доставки нет. До ревью D3-06 кнопка обещала «Точки сбора поставлены в
   * очередь ✓», и пара считала, что гости всё получили. Говорим то, что
   * сервер сделал: по `notified` и `recipients` из его ответа (`BroadcastResult`,
   * контракт v0.29.0) — скольким из команды ушло и скольких гостей касается.
   */
  const notify = () => writeTrip(async action => {
    setNotified(null)
    const res = await notifyPickup(weddingId!, action)
    action.assertCurrent()
    setNotified(res?.debounced
      ? t('Команде уже сообщали меньше минуты назад — повторно не пишем.')
      : `${broadcastSummary(res)} · ${t('гостям пока не доставляется — отправьте точки сбора сами')}`)
  })

  const copy = async (code: string) => {
    const attempt = ++copyAttempt.current
    if (copyTimer.current !== null) clearTimeout(copyTimer.current)
    copyTimer.current = null
    setCopied(null)
    const isCurrent = () => copyAttempt.current === attempt
    const copiedOk = await copyText(code, isCurrent).catch(() => false)
    if (!copiedOk || !isCurrent()) return
    setCopied(code)
    copyTimer.current = setTimeout(() => {
      copyTimer.current = null
      setCopied(null)
    }, 1600)
  }

  const totalSeats = buses.reduce((a, b) => a + (b.seats ?? 0), 0)
  const totalTaken = buses.reduce((a, b) => a + (b.taken ?? 0), 0)

  return (
    <div className="pb-28">
      <TopBar back title={t('Логистика гостей')} sub={t('Как все доберутся и где переночуют')} />
      {err && <p role="alert" className="px-5 mt-3 text-[12px] text-[var(--rose-ink)]">{err}</p>}

      {/* АВТОБУСЫ */}
      {/* «0/0 мест занято» без ответа сервера — не «пусто», а «неизвестно». */}
      <SectionHead title={t('Трансфер для гостей')} sub={canManageTrips ? `${totalTaken}/${totalSeats} ${t('мест занято')}` : undefined} />
      <div ref={trips.region} role="region" aria-label={t('Трансфер для гостей')} tabIndex={-1} className="px-5 mt-2 space-y-2.5 stagger">
        {!trips.online ? <p role="status" className="text-[12px] text-[var(--soft)]">{t('Нет связи с сервером')}</p>
          : trips.checking ? <p role="status" className="text-[12px] text-[var(--soft)]">{t('Проверяем доступ…')}</p>
            : <AsyncState q={busesQ} forbiddenText={busesQ.forbiddenText} />}
        <div className="card-s px-4 py-3 text-[11px] text-[var(--soft)] leading-relaxed">
          {t('Гость выбирает автобус в своём приглашении — места считаются сами, обзванивать никого не нужно.')}
        </div>
        {!buses.length && canManageTrips && (
          <div className="card p-6 text-center fade-up">
            <span className="w-12 h-12 rounded-2xl bg-[var(--blue)] mx-auto flex items-center justify-center"><Bus size={20} className="text-[var(--ink2)]" /></span>
            <b className="text-[13.5px] block mt-3">{t('Маршрутов пока нет')}</b>
            <p className="text-[11.5px] text-[var(--soft)] mt-1.5 leading-relaxed">{t('Добавьте точку сбора и время — гости запишутся сами прямо в приглашении.')}</p>
          </div>
        )}
        {buses.map(b => (
          <div key={b.id} className="card p-4 fade-up">
            <div className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-2xl bg-[var(--blue)] flex items-center justify-center shrink-0"><Bus size={18} className="text-[var(--ink2)]" /></span>
              <div className="min-w-0 flex-1">
                <b className="text-[13.5px]">{b.name}</b>
                <p className="text-[11px] text-[var(--soft)] flex items-center gap-1 mt-0.5">
                  {b.from && <><MapPin size={10} /> {b.from}</>}
                  {b.destination && <span>→ {b.destination}</span>}
                  {b.departureDate && <span>{shortWeddingDate(b.departureDate)}</span>}
                  {b.time && <><Clock3 size={10} /> {b.time}</>}
                </p>
                {b.direction && <p className="text-[11px] text-[var(--soft)]">{b.eventName ?? t('Основное мероприятие')} · {b.direction === 'return' ? t('Обратно') : t('Туда')}</p>}
                {b.deadlineOn && <p className="text-[11px] text-[var(--soft)]">{t('Запись до конца дня')} · {shortWeddingDate(b.deadlineOn)}</p>}
                {b.replacement && <p className="text-[11px] text-[var(--soft)] break-words">
                  {t('Замена рейса')} · {b.replacement.contact} · {b.replacement.instructions}
                </p>}
                {!!b.stops?.length && <p className="text-[11px] text-[var(--soft)] break-words">{b.stops.join(' → ')}</p>}
                {b.publicContact && <p className="text-[11px] text-[var(--soft)] break-words">{t('Контакт для пассажиров')} · {b.publicContact}</p>}
                {/* Кто везёт — по `carrier` из ответа (фича 006). «Без перевозчика»
                    только при `dealId: null`: без поля сервер о перевозчике не
                    говорил ничего, и утверждать «без» нельзя. Отменённая сделка
                    обнуляет поле — маршрут остаётся, подпись честно пропадает. */}
                {b.carrier ? (
                  <p className="text-[10.5px] text-[var(--ink2)] mt-0.5 truncate">{t('Перевозчик:')} {b.carrier}</p>
                ) : b.dealId === null ? (
                  <p className="text-[11px] text-[var(--soft2)] mt-0.5">{t('без перевозчика')}</p>
                ) : null}
              </div>
              <span className="text-[11px] font-bold text-[var(--ink2)]">{b.taken}/{b.seats}</span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {editId !== b.id && (
                <button ref={editTriggerId === b.id ? editBusFocus.triggerRef : undefined} disabled={busy} onClick={() => openEdit(b)} className="press text-[10.5px] font-semibold px-3 min-h-11 rounded-full bg-[var(--bg)] text-[var(--ink2)] disabled:opacity-50">{t('Изменить')}</button>
              )}
              {confirmDel === b.id && deleteTrigger?.kind === 'bus' && deleteTrigger.id === b.id ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2 basis-full">
                  <button ref={deleteTrigger?.kind === 'bus' && deleteTrigger.id === b.id ? deleteFocus.fieldRef : undefined}
                    type="button" disabled={busy} onClick={() => setConfirmDel(null)}
                    className="press min-h-11 text-xs px-3 py-2 rounded-full bg-[var(--bg)] text-[var(--ink)] disabled:opacity-50">{t('Отмена')}</button>
                  <button type="button" disabled={busy} onClick={() => removeBus(b.id ?? '')} className="press min-h-11 min-w-0 break-words text-xs font-bold px-3 py-2 rounded-full bg-[var(--rose-deep)] text-[var(--card)] text-left leading-tight disabled:opacity-50">
                    {`${t('Удалить маршрут?')} ${b.taken ?? 0} ${plural(b.taken ?? 0, t('гость потеряет место'), t('гостя потеряют место'), t('гостей потеряют место'))}`}
                  </button>
                </div>
              ) : (
                <button ref={deleteTrigger?.kind === 'bus' && deleteTrigger.id === b.id ? deleteFocus.triggerRef : undefined}
                  type="button" disabled={busy} onClick={() => {
                    if ((b.taken ?? 0) > 0) {
                      setDeleteTrigger({ kind: 'bus', id: b.id ?? '' })
                      setConfirmDel(b.id ?? '')
                    } else removeBus(b.id ?? '')
                  }} className="press w-11 h-11 shrink-0 rounded-full bg-[var(--bg)] flex items-center justify-center text-[var(--soft)] disabled:opacity-50" aria-label={t('Удалить')}><Trash2 size={13} /></button>
              )}
            </div>
            <div className="mt-3"><Bar pct={pct(b.taken, b.seats)} /></div>
            {b.passengers && <details className="mt-2 text-[11px] text-[var(--soft)]">
              <summary className="cursor-pointer">{t('Пассажиры рейса')}</summary>
              {b.passengers.length > 0 ? <ul className="mt-1 pl-4 list-disc">
                {b.passengers.map(passenger => <li key={passenger.guestId}>{passenger.name}</li>)}
              </ul> : <p>{t('Пассажиров пока нет')}</p>}
            </details>}
            {b.seats != null && b.seats > 0 && b.taken != null && b.taken > 0 && b.seats - b.taken <= 5 && <p className="text-[11px] text-[var(--rose-deep)] font-semibold mt-2">{t('Осталось мало мест — добавьте ещё один автобус')}</p>}
            {editId === b.id && (
              <div ref={editBusEditor} className="mt-3 space-y-2">
                <BusFields nameRef={editBusFocus.fieldRef} draft={editDraft} onChange={setEditDraft} slots={slots} slotsState={slotsState} events={eventsQ} scopeLocked={(b.taken ?? 0) > 0} />
                <div className="flex gap-2 pt-1">
                  <button onClick={closeEdit} className="press flex-1 h-11 rounded-full bg-[var(--bg)] text-[12px] font-semibold">{t('Отмена')}</button>
                  <button disabled={busy || editConflict(b) || !editDraft.name.trim()} onClick={() => saveBus(b)} className="press flex-1 h-11 rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold disabled:opacity-50">{busy ? t('Сохраняем…') : t('Сохранить')}</button>
                </div>
                {editConflict(b) && <div className="space-y-2">
                  <p role="alert" className="text-[11.5px] text-[var(--rose-ink)]">{t('Рейс изменился. Обновите форму, чтобы снова внести правки.')}</p>
                  <button type="button" onClick={() => openEdit(b)} className="press card-s px-3 min-h-9 text-[12px] font-semibold">{t('Обновить форму')}</button>
                </div>}
                {editErr && <p role="alert" className="text-[11.5px] text-[var(--rose-ink)] px-1 leading-relaxed">{editErr}</p>}
              </div>
            )}
          </div>
        ))}
        {busForm && canManageTrips ? (
          <div ref={createBusEditor} className="card p-4 space-y-2 fade-up">
            <BusFields nameRef={createBusFocus.fieldRef} draft={draft} onChange={setDraft} slots={slots} slotsState={slotsState} events={eventsQ} />
            <div className="flex gap-2 pt-1">
              <button onClick={() => setBusForm(false)} className="press flex-1 h-11 rounded-full bg-[var(--bg)] text-[12px] font-semibold">{t('Отмена')}</button>
              <button disabled={busy} onClick={addBusRoute} className="press flex-1 h-11 rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold disabled:opacity-50">{t('Добавить автобус')}</button>
            </div>
          </div>
        ) : (
          <button ref={createBusFocus.triggerRef} disabled={!canManageTrips} onClick={() => setBusForm(true)} className="press w-full card-s py-3.5 text-[12.5px] font-semibold flex items-center justify-center gap-2 disabled:opacity-50"><Plus size={15} />{t('Добавить автобус')}</button>
        )}
      </div>
      <div className="px-5 mt-2 space-y-2.5">
        {weddingId && <button onClick={() => setShowShuttleRequests(value => !value)} aria-expanded={showShuttleRequests}
          className="press w-full card-s py-3 text-[12px] font-semibold">{t('Запросы на перенос рейса')}</button>}
        {weddingId && <ShuttleRequestList weddingId={weddingId} open={showShuttleRequests} onChanged={busesQ.reload} />}
        {/* Кнопка названа по тому, что делает сервер: уведомляет команду.
            Гостям с этого экрана не уходит ничего (см. `notify`). */}
        <button disabled={busy || !buses.length} onClick={notify} className="press w-full h-[46px] rounded-full bg-[var(--ink)] text-[var(--bg)] text-[12.5px] font-semibold flex items-center justify-center gap-2 disabled:opacity-50">
          <Send size={14} />{t('Сообщить команде о точках сбора')}
        </button>
        {canManageTrips && notified && <p className="text-[11px] text-[var(--soft)] px-1 leading-relaxed">{notified}</p>}
        {canManageTrips && pickupNotified !== null && <p role="status" className="text-[11px] text-[var(--soft)] px-1">
          {t('Уведомлений пассажирам')} · {pickupNotified}
        </p>}
        <p className="text-[11px] text-[var(--soft2)] px-1 leading-relaxed">{t('При смене точки посадки пассажиры увидят уведомление в приглашении.')}</p>
      </div>

      {/* ОТЕЛЬНЫЙ БЛОК */}
      <SectionHead title={t('Отельный блок')} sub={t('для иногородних гостей')} />
      <div className="px-5 mt-2 space-y-2.5 stagger">
        {/* Отели — свой запрос: отказ на нём раньше не показывался вовсе. */}
        <AsyncState q={hotelsQ} />
        <div className="card-s px-4 py-3 text-[11px] text-[var(--soft)] leading-relaxed">
          {t('Добавьте отельный блок, чтобы гости могли оставить заявку на номер из приглашения.')}
        </div>
        {!hotels.length && ready(hotelsQ) && (
          <div className="card p-6 text-center fade-up">
            <span className="w-12 h-12 rounded-2xl bg-[var(--lav)] mx-auto flex items-center justify-center"><Hotel size={20} className="text-[var(--ink2)]" /></span>
            <b className="text-[13.5px] block mt-3">{t('Отельных блоков пока нет')}</b>
            <p className="text-[11.5px] text-[var(--soft)] mt-1.5 leading-relaxed">{t('Добавьте отель, когда согласуете с ним условия для гостей.')}</p>
          </div>
        )}
        {hotels.map(h => (
          <div key={h.id} className="card p-4 fade-up">
            <div className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-2xl bg-[var(--lav)] flex items-center justify-center shrink-0"><Hotel size={18} className="text-[var(--ink2)]" /></span>
              <div className="min-w-0 flex-1">
                <b className="text-[13.5px]">{h.name}</b>
                <p className="text-[11px] text-[var(--soft)] mt-0.5">
                  {[h.price?.amount != null ? `${fmt(h.price.amount)}${t('/ночь')}` : '', h.deadline ? `${t('бронь до ')}${shortWeddingDate(h.deadline)}` : ''].filter(Boolean).join(' · ')}
                </p>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {confirmDel === h.id && deleteTrigger?.kind === 'hotel' && deleteTrigger.id === h.id ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2 basis-full">
                  <button ref={deleteTrigger?.kind === 'hotel' && deleteTrigger.id === h.id ? deleteFocus.fieldRef : undefined}
                    type="button" disabled={busy} onClick={() => setConfirmDel(null)}
                    className="press min-h-11 text-xs px-3 py-2 rounded-full bg-[var(--bg)] text-[var(--ink)] disabled:opacity-50">{t('Отмена')}</button>
                  <button type="button" disabled={busy} onClick={() => removeHotel(h.id ?? '')} className="press min-h-11 min-w-0 break-words text-xs font-bold px-3 py-2 rounded-full bg-[var(--rose-deep)] text-[var(--card)] text-left leading-tight disabled:opacity-50">
                    {`${t('Удалить блок?')} ${h.booked ?? 0} ${plural(h.booked ?? 0, t('гость потеряет номер'), t('гостя потеряют номер'), t('гостей потеряют номер'))}`}
                  </button>
                </div>
              ) : (
                <button ref={deleteTrigger?.kind === 'hotel' && deleteTrigger.id === h.id ? deleteFocus.triggerRef : undefined}
                  type="button" disabled={busy} onClick={() => {
                    if ((h.booked ?? 0) > 0) {
                      setDeleteTrigger({ kind: 'hotel', id: h.id ?? '' })
                      setConfirmDel(h.id ?? '')
                    } else removeHotel(h.id ?? '')
                  }} className="press w-11 h-11 shrink-0 rounded-full bg-[var(--bg)] flex items-center justify-center text-[var(--soft)] disabled:opacity-50" aria-label={t('Удалить')}><Trash2 size={13} /></button>
              )}
            </div>
            <div className="mt-3 flex items-center gap-3">
              <div className="flex-1"><Bar pct={pct(h.booked, h.rooms)} /></div>
              <span className="text-[11px] font-bold text-[var(--ink2)]">{h.booked}/{h.rooms} {t('номеров')}</span>
            </div>
            {/* Промокод показываем только когда он есть: генерировать его на
                клиенте бессмысленно — в отеле о таком коде не знают. */}
            {h.promo && (
              <button onClick={() => copy(h.promo!)} className="press mt-3 w-full h-10 rounded-xl bg-[var(--bg)] text-[12px] font-bold tracking-widest flex items-center justify-center gap-2">
                {copied === h.promo ? <><Check size={13} className="text-[var(--sage-deep)]" />{t('Скопировано')}</> : <><Copy size={13} />{t('Промокод: ')}{h.promo}</>}
              </button>
            )}
          </div>
        ))}
        {hotelForm ? (
          <div className="card p-4 space-y-2 fade-up">
            <label className="block min-w-0 space-y-1">
              <span className="block text-[11px] text-[var(--soft)] font-medium">{t('Название отеля')}</span>
              <input ref={hotelFocus.fieldRef} value={hn} onChange={e => setHn(e.target.value)} placeholder={t('Название отеля')} className="block w-full min-w-0 h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]" />
            </label>
            <div className="grid grid-cols-1 min-[375px]:grid-cols-2 gap-2">
              <label className="block min-w-0 space-y-1">
                <span className="block text-[11px] text-[var(--soft)] font-medium">{t('Номеров')}</span>
                <input value={hr} onChange={e => setHr(e.target.value)} placeholder={t('Номеров')} inputMode="numeric" className="block w-full min-w-0 h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]" />
              </label>
              <label className="block min-w-0 space-y-1">
                <span className="block text-[11px] text-[var(--soft)] font-medium">{t('₽/ночь')}</span>
                <input value={hp} onChange={e => setHp(e.target.value)} placeholder={t('₽/ночь')} inputMode="numeric" className="block w-full min-w-0 h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]" />
              </label>
            </div>
            <div className="grid grid-cols-1 min-[375px]:grid-cols-2 gap-2">
              <label className="block min-w-0 space-y-1">
                <span className="block text-[11px] text-[var(--soft)] font-medium">{t('Бронь до')}</span>
                <input value={hd} onChange={e => setHd(e.target.value)} type="date" className="block w-full min-w-0 h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]" />
              </label>
              <label className="block min-w-0 space-y-1">
                <span className="block text-[11px] text-[var(--soft)] font-medium">{t('Промокод отеля')}</span>
                <input value={hc} onChange={e => setHc(e.target.value)} placeholder={t('Промокод отеля')} className="block w-full min-w-0 h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]" />
              </label>
            </div>
            <div className="flex gap-2 pt-1">
              <button onClick={() => setHotelForm(false)} className="press flex-1 h-11 rounded-full bg-[var(--bg)] text-[12px] font-semibold">{t('Отмена')}</button>
              <button disabled={busy} onClick={addHotelBlock} className="press flex-1 h-11 rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold disabled:opacity-50">{t('Добавить отель')}</button>
            </div>
          </div>
        ) : (
          <button ref={hotelFocus.triggerRef} onClick={() => setHotelForm(true)} className="press w-full card-s py-3.5 text-[12.5px] font-semibold flex items-center justify-center gap-2"><Plus size={15} />{t('Добавить отельный блок')}</button>
        )}
        {weddingId && <>
          <button aria-expanded={lodgingOpen} onClick={() => setLodgingOpen(open => !open)}
            className="press w-full card-s py-3.5 text-[12.5px] font-semibold">{t('План размещения')}</button>
          {lodgingOpen && <LodgingPanel key={weddingId} weddingId={weddingId}
            hotelIds={hotels.map(h => h.id).join(',')} onRoomsChanged={hotelsQ.reload} />}
        </>}
        {/* Подсказка про «3 из 6 номеров» убрана: числа в ней стояли
            константами и не сходились ни с одним блоком. */}
      </div>
    </div>
  )
}
