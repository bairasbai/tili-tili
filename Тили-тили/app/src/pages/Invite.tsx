import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { MapPin, Heart, Check, CalendarPlus, UtensilsCrossed, Bus, Hotel, Clock3, Armchair, Phone, MessageCircle, Gift, Camera } from 'lucide-react'
import { inviteActionStyle, inviteOpeningBackground, inviteOpeningButtonStyle, inviteThemes } from '@/lib/inviteThemes'
import { InvitationBlocks } from '@/components/InvitationBlocks'
import { InvitationAudio, InvitationCountdown, InvitationMonogram } from '@/components/InvitationAtmosphere'
import { useApi, explainError, type AsyncData } from '@/lib/api/useApi'
import { ApiError, newIdempotencyKey } from '@/lib/api/client'
import type { components } from '@/lib/api/schema'
import type { GuestInvitedEvent } from '@/lib/api/weddingEvents'
import {
  bookHotelRoom, getGuestDay, getGuestEventDaySnapshot, getGuestHotels, getGuestMenu, getGuestShuttle, getRsvp, guestToken,
  joinShuttle, saveGuestToken, sendFamilyRsvp, sendRsvp, voteMenu, type FamilyRsvpMember, type RsvpPrivateNotes,
} from '@/lib/api/guest'
import { getGuestEventRsvp, requestGuestEventChange, saveGuestEventAnswers, type EventRsvpPerson, type EventRsvpRequest, type GuestRsvpEvent } from '@/lib/api/eventRsvp'
import { GuestBanquetMenu } from '@/components/GuestBanquetMenu'
import { dressPalettes } from '@/lib/dressPalettes'
import { ArrivalDetails } from '@/components/ArrivalDetails'
import { GuestTelegram } from '@/components/GuestTelegram'
import { ShuttleRequestSummary } from '@/components/ShuttleRequests'
import { giveUpShuttleSeat, requestShuttleChange } from '@/lib/api/shuttleChanges'
import { formatTime, formatWeddingDate, shortWeddingDate, todayIn, zoneLabel } from '@/lib/weddingDate'
import { lodgingSourceLabel } from '@/lib/lodging'
import { fmt } from '@/lib/money'
import { cn, goBack, plural } from '@/lib/utils'
import { getI18nLang, t } from '@/lib/i18n'
import { useLiveAccess, useProgramOnline } from '@/lib/offlineProgramHooks'
import { escapeContentText, foldContentLine } from '@/lib/contentLine'
import { clearGuestDayRefusal, clearGuestEventRefusal, guestDayGeneration, guestDayIsCurrent, guestDayRefusal, guestDayRevision, forgetGuestMainCopy, guestEventIsCurrent, guestEventReadTicket, guestEventRefusal, guestEventScopeRevision, recallGuestDay, recallGuestEvent, selectGuestEvent, subscribeGuestDayChanges, type GuestDayCopy, type GuestEventSelector } from '@/lib/guestDayOffline'

/*
 * Гостевое приглашение.
 *
 * Гость не входит в приложение: его опознаёт персональный токен, полученный по
 * одноразовой ссылке (см. `pages/InviteRedeem.tsx`). Всё на этой странице
 * приходит с сервера по этому токену — имя гостя, свадьба, текст приглашения,
 * его собственный ответ.
 *
 * Раньше страница была витриной: «Дорогая Марина Ивановна», «Алина и Тимур»,
 * «14 июня 2027 · Уфа», программа дня из мока и ответ, который сохранялся в
 * `tt_guest_rsvp` на телефоне гостя — то есть никуда. Пара его не видела.
 *
 * Программа дня появилась с фичей 009 и только с кануна: раздел «День
 * свадьбы» (`GuestDay`) берёт из `GET /join/{t}/day` блоки, которые пара
 * пометила «для гостей», стол, автобус, координатора и окно чата дня. До
 * кануна её нет — до этого гостю нужно приглашение, а не тайминг. Дресс-код
 * вернулся: пара хранила его в localStorage своего браузера, гость видел
 * палитру по умолчанию и принимал её за выбор пары — теперь палитра приходит
 * со свадьбы.
 */

function escapeCalendarText(value: string) {
  // eslint-disable-next-line no-control-regex -- RFC 5545 TEXT permits tabs and escaped line breaks.
  return escapeContentText(value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' '))
}

/** Скачивание .ics: событие календаря у гостя. */
function downloadICS(uid: string, title: string, date: string, location: string) {
  const day = date.replace(/-/g, '')
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TiliTili//RU', 'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d{3}/g, '').slice(0, 15)}Z`,
    // RFC 5545 § 3.6.1. Дата без DTEND или DURATION задаёт событие на весь день.
    `DTSTART;VALUE=DATE:${day}`,
    foldContentLine(`SUMMARY:${escapeCalendarText(title)}`),
    foldContentLine(`LOCATION:${escapeCalendarText(location)}`),
    'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n')
  const a = document.createElement('a')
  const href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }))
  a.href = href
  a.download = 'svadba.ics'
  a.hidden = true
  document.body.appendChild(a)
  try {
    a.click()
  } finally {
    a.remove()
    // Safari may start reading the calendar file after the click handler ends.
    window.setTimeout(() => URL.revokeObjectURL(href), 1000)
  }
}

/*
 * Погасла ли ссылка — решает код ответа, а не факт ошибки.
 *
 * `useApi` отдаёт ошибку словами и стирает её причину, а здесь причина
 * решает судьбу токена: 401/410 — пара перевыпустила приглашение, и токен
 * мёртв; сеть, таймаут и 5xx — сервер, а не ссылка. До ревью D3-01 экран на
 * любую ошибку писал «Ссылка больше не действует» и предлагал «Понятно»,
 * которое стирало единственный ключ гостя к RSVP, подаркам и автобусу —
 * из-за мобильной сети, отвалившейся на пятнадцать секунд. Восстановить его
 * можно только новой ссылкой от пары, а перевыпуск снимает резерв подарка.
 */
const LINK_DEAD_STATUSES: ReadonlyArray<number> = [401, 410]

/** Ответ вместе с тем, на какой запрос он пришёл: ответ другого запроса на экран не попадает. */
type RsvpResult = { token: string; generation: number; tick: number; page: RsvpPage | null; error: unknown; checkedAt: number }

function useRsvpPage(token: string | null, online: boolean, generation: number) {
  const [result, setResult] = useState<RsvpResult | null>(null)
  const [tick, setTick] = useState(0)
  const readSequence = useRef(0)
  const adoptedRead = useRef<{ token: string; generation: number; tick: number } | null>(null)
  const requestRead = useCallback(() => {
    const next = ++readSequence.current
    setTick(next)
    return next
  }, [])
  const refusal = guestDayRefusal(token)
  /* Запрос меняется с токеном и с каждым перечитыванием: пока ответа на этот
     запрос нет — ждём. Состояние выводится, а не выставляется в эффекте — так
     нет лишнего рендера и ответ устаревшего запроса отбрасывается. */

  useEffect(() => {
    if (!token || !online || refusal) return
    const adopted = adoptedRead.current
    if (adopted?.token === token && adopted.generation === generation && adopted.tick === tick) return
    let alive = true
    getRsvp(token)
      .then(response => {
        if (!alive) return
        const page = (response ?? null) as RsvpPage | null
        if (page && !canReadMainProgramme(page) && readSequence.current === tick && guestDayIsCurrent(token, generation)) {
          forgetGuestMainCopy()
        }
        setResult({ token, generation, tick, page, error: null, checkedAt: Date.now() })
      })
      /* При отказе страницы нет: рядом с ошибкой она утверждала бы, что актуальна. */
      .catch((e: unknown) => { if (alive) setResult({ token, generation, tick, page: null, error: e, checkedAt: Date.now() }) })
    return () => { alive = false }
  }, [token, tick, online, generation, refusal])

  const reload = useCallback(() => {
    if (token) clearGuestDayRefusal(token)
    return requestRead()
  }, [token, requestRead])
  const current = result?.token === token && result.generation === generation && result.tick === tick ? result : null
  /*
   * Перечитывание того же токена держит прежнюю страницу до ответа, как
   * `useApi` на `reload()` (ревью RF-06). После «Приду» страница становилась
   * `null`, родитель рисовал «Открываем приглашение…» на весь экран, и
   * `InviteView` размонтировался: пропадали набранные поля, блоки меню и
   * автобуса уходили за данными заново, страница схлопывалась к началу, а
   * гость искал свой ответ внизу. Стирается страница только при смене токена
   * и при отказе.
   */
  const previous = current === null && result?.token === token && result.generation === generation && result.error === null ? result.page : null
  const page = refusal ? null : current ? current.page : previous
  const error: unknown = refusal ?? current?.error ?? null
  const linkDead = error instanceof ApiError && LINK_DEAD_STATUSES.includes(error.status)
  useEffect(() => {
    window.addEventListener('offline', requestRead)
    return () => window.removeEventListener('offline', requestRead)
  }, [requestRead])
  useEffect(() => {
    if (!token || !online || refusal || linkDead || !current) return
    const refresh = () => {
      if (document.visibilityState === 'visible') requestRead()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [token, online, refusal, linkDead, current, requestRead])
  // A reconciliation GET is itself the next read. Publish it through the same
  // sequence so dependent views refresh, without immediately fetching it again.
  const getSaveGeneration = () => token && current?.page && navigator.onLine && readSequence.current === tick
    && guestDayIsCurrent(token, generation) && !guestDayRefusal(token) ? generation : null
  const adoptRsvpRead = (fresh: RsvpPage, expectedGeneration: number) => {
    if (!token || getSaveGeneration() !== expectedGeneration) return null
    const next = ++readSequence.current
    adoptedRead.current = { token, generation, tick: next }
    if (!canReadMainProgramme(fresh)) forgetGuestMainCopy()
    setResult({ token, generation, tick: next, page: fresh, error: null, checkedAt: Date.now() })
    setTick(next)
    return next
  }
  return {
    page,
    /* Первая загрузка: показывать нечего и ответа ещё нет. */
    loading: online && !!token && !refusal && current === null && page === null,
    /* Перечитывание за спиной у показанной страницы: кнопки ответа ждут его. */
    refreshing: !!token && current === null && page !== null,
    // Событие фокуса может начать перечитывание до обновления props кнопки.
    getSaveGeneration,
    adoptRsvpRead,
    readTick: result?.tick ?? 0,
    checkedAt: result?.token === token && result.generation === generation ? result.checkedAt : null,
    error, linkDead, reload,
  }
}

export default function Invite() {
  const [params] = useSearchParams()
  const nav = useNavigate()
  const eventId = params.get('eventId'), guestId = params.get('guestId')
  const selected = params.has('eventId') || params.has('guestId')
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
  if (!selected) return <MainInvite />
  if (!eventId || !guestId || !uuid.test(eventId) || !uuid.test(guestId)
    || params.getAll('eventId').length !== 1 || params.getAll('guestId').length !== 1) return (
    <main className="min-h-dvh px-6 py-10 max-w-lg mx-auto">
      <p role="alert">{t('Мероприятие и приглашённый не выбраны корректно.')}</p>
      <button type="button" onClick={() => nav('/invite')} className="press mt-5 px-5 min-h-[44px] rounded-full card-s">{t('К приглашению')}</button>
    </main>
  )
  const selector = { eventId: eventId.toLowerCase(), guestId: guestId.toLowerCase() }
  return <GuestEventProgramme key={JSON.stringify(selector)} selector={selector} />
}

function MainInvite() {
  const nav = useNavigate()
  const revision = useSyncExternalStore(subscribeGuestDayChanges, guestDayRevision)
  const generation = guestDayGeneration()
  const token = guestToken()
  const online = useProgramOnline()
  const q = useRsvpPage(token, online, generation)
  const page = q.page
  const [mountedAt] = useState(() => Date.now())
  const now = q.checkedAt ?? mountedAt
  const date = page?.wedding?.date
  const programmeAllowed = !page || canReadMainProgramme(page)
  // Окно основного дня открывается с кануна в поясе свадьбы.
  const dayEnabled = !!page && programmeAllowed && !guestDayRefusal(token) && !!date
    && todayIn(page.wedding?.tz ?? EARLIEST_TZ, now) >= eveOf(date)
  const saved = useApi(async () => token ? { token, generation, copy: await recallGuestDay(token, generation) } : null, [token, generation, revision])
  const copy = saved.data?.token === token && saved.data.generation === generation ? saved.data.copy : null
  const rsvpTick = q.refreshing ? null : q.readTick
  const read = useApi(async () => token && online && dayEnabled && rsvpTick !== null
    ? { token, generation, rsvpTick, day: await getGuestDay(token) } : null,
  [token, online, dayEnabled, generation, rsvpTick])
  const day: AsyncData<Awaited<ReturnType<typeof getGuestDay>>> = {
    ...read,
    data: dayEnabled && !read.refreshing && read.data?.token === token && read.data.generation === generation
      && read.data.rsvpTick === rsvpTick ? read.data.day : null,
    loading: dayEnabled && (rsvpTick === null || read.refreshing || read.loading),
  }

  // Keep the RSVP form mounted during a warm refresh. A cold page or reconnect
  // still shows only the saved programme until both live reads succeed.
  const [liveGeneration, setLiveGeneration] = useState<number | null>(null)
  const dayFailed = !!day.error || day.forbidden
  const liveInvitation = !!page && !q.refreshing && (!dayEnabled || !!day.data)
  const checkedGeneration = !online || !page || dayFailed ? null : liveInvitation ? generation : liveGeneration
  if (checkedGeneration !== liveGeneration) setLiveGeneration(checkedGeneration)

  const [opened, setOpened] = useState(false)
  const [familyDraft, setFamilyDraft] = useState<{
    token: string; generation: number; draft: FamilyDraft
  } | null>(null)
  const getFamilyDraft = (current: typeof familyDraft) =>
    current && current.token === token && current.generation === generation ? current.draft : EMPTY_FAMILY_DRAFT
  const updateFamilyDraft = (update: (draft: FamilyDraft) => FamilyDraft) => {
    if (!token || !guestDayIsCurrent(token, generation) || guestDayRefusal(token)) return
    setFamilyDraft(current => ({ token, generation, draft: update(getFamilyDraft(current)) }))
  }
  const [scrollY, setScrollY] = useState(0)
  const [progress, setProgress] = useState(0)
  const root = useRef<HTMLDivElement>(null)

  /* параллакс + прогресс */
  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY
      setScrollY(y)
      const h = document.documentElement.scrollHeight - innerHeight
      setProgress(h > 0 ? Math.min(1, y / h) : 0)
    }
    onScroll()
    addEventListener('scroll', onScroll, { passive: true })
    return () => removeEventListener('scroll', onScroll)
  }, [])

  /* scroll-reveal */
  useEffect(() => {
    if (!opened || !root.current || typeof IntersectionObserver !== 'function') return
    const els = root.current.querySelectorAll('.rv')
    const io = new IntersectionObserver(es => es.forEach(e => e.isIntersecting && e.target.classList.add('rv-in')), { threshold: 0 })
    els.forEach(el => io.observe(el))
    return () => io.disconnect()
  }, [opened, page, day.data])

  if (!token) return (
    <main className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      <h1 className="font-serif-d text-[26px]">{t('Нужна ссылка из приглашения')}</h1>
      <p className="max-w-sm text-sm text-[var(--ink2)] mt-3 leading-relaxed">
        {t('Эта страница открывается по личной ссылке, которую присылает пара: по ней приложение узнаёт, кто вы.')}
      </p>
      <button type="button" onClick={() => goBack(n => nav(n), (to, options) => nav(to, options), '/')}
        className="press min-h-11 mt-6 px-7 rounded-full card-s text-sm font-semibold">{t('Назад')}</button>
    </main>
  )

  // A copy bypasses only the unavailable RSVP screen. It grants no RSVP/chat access.
  const keepOpen = opened && checkedGeneration === generation && !dayFailed
  if (copy && !q.linkDead && programmeAllowed && (!online || !page || (dayEnabled && !day.data && !keepOpen))) {
    return <GuestDayOfflineView copy={copy} />
  }
  // Before MAIN day, keep an already-mounted event form's existing offline guard and draft.
  // A cold page still has no RSVP/event data to restore.
  if (!online && (!page || dayEnabled)) return <main className="min-h-dvh flex items-center justify-center px-8 text-center">
    <p role="status" className="text-[13px] text-[var(--soft)]">{t('Нет связи. Сохранённой программы на этом устройстве нет.')}</p>
  </main>

  if (!page) return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      {q.loading && <p role="status" className="text-[13px] text-[var(--soft)]">{t('Открываем приглашение…')}</p>}
      {/*
        * Недействительный токен (401/410) — это не поломка, а замена ссылки:
        * пара перевыпустила приглашение, и прежнее погасло. Голое «Ссылка
        * недействительна» оставляло гостя в тупике, поэтому объясняем, что
        * делать, и стираем мёртвый токен — иначе он мешает открыть новую
        * ссылку с этого же устройства.
        */}
      {q.linkDead && (
        <>
          <p role="alert" className="font-serif-d text-[20px]">{t('Ссылка больше не действует')}</p>
          <p className="text-[12.5px] text-[var(--soft)] mt-3 leading-relaxed">
            {t('Похоже, пара выслала новое приглашение — прежняя ссылка после этого гаснет. Попросите у неё свежую.')}
          </p>
          <button onClick={() => { saveGuestToken(null); nav('/', { replace: true }) }} className="press mt-5 px-5 h-[42px] rounded-full card-s text-[12.5px] font-semibold">{t('Понятно')}</button>
        </>
      )}
      {/*
        * Всё остальное — сеть, таймаут, 5xx, неожиданный отказ — не про
        * ссылку: токен остаётся на месте, а гость пробует ещё раз. Стирать
        * его здесь значило бы отнимать у гостя доступ за чужую поломку.
        */}
      {!q.loading && q.error !== null && !q.linkDead && (
        <>
          <p role="alert" className="font-serif-d text-[20px]">{explainError(q.error)}</p>
          <p className="text-[12.5px] text-[var(--soft)] mt-3 leading-relaxed">
            {t('Ссылка сохранена на этом устройстве — попробуйте ещё раз чуть позже.')}
          </p>
          <button onClick={q.reload} className="press mt-5 px-5 h-[42px] rounded-full card-s text-[12.5px] font-semibold">{t('Повторить')}</button>
        </>
      )}
    </div>
  )

  return <InviteView key={`${token}:${generation}`} page={page} token={token} day={day} now={now} opened={opened} setOpened={setOpened} scrollY={scrollY} progress={progress}
    rootRef={root} onAnswered={q.reload} readTick={q.readTick} getSaveGeneration={q.getSaveGeneration}
    familyDraft={getFamilyDraft(familyDraft)}
    updateFamilyDraft={updateFamilyDraft} adoptRsvpRead={q.adoptRsvpRead}
    online={online} refreshing={q.refreshing} programmeAllowed={programmeAllowed} dayEnabled={dayEnabled} showThanks={online && !q.refreshing && q.error === null} />
}

/** A selected event has its own read-only programme and never inherits the MAIN page's access gates. */
function GuestEventProgramme({ selector }: { selector: GuestEventSelector }) {
  const nav = useNavigate()
  const revision = useSyncExternalStore(subscribeGuestDayChanges, guestDayRevision)
  const token = guestToken()
  const latestRead = useRef(0)
  const [readTick, setReadTick] = useState(0)
  const recheck = useCallback(() => {
    if (navigator.onLine) setReadTick(++latestRead.current)
  }, [])
  const online = useLiveAccess(recheck)
  const { eventId, guestId } = selector
  const scopeRevision = guestEventScopeRevision(token, selector)
  const ticket = useMemo(() => scopeRevision && token ? guestEventReadTicket(token, { eventId, guestId }) : null,
    [token, eventId, guestId, scopeRevision])
  useLayoutEffect(() => {
    selectGuestEvent({ eventId, guestId })
    return () => selectGuestEvent(null)
  }, [eventId, guestId])
  const refusal = token ? guestDayRefusal(token) ?? guestEventRefusal(token, selector) : null
  const validTicket = ticket && ticket.token === token && ticket.selector.eventId === eventId
    && ticket.selector.guestId === guestId && guestEventIsCurrent(ticket) ? ticket : null
  const saved = useApi(async () => ticket && guestEventIsCurrent(ticket)
    ? { ticket, copy: await recallGuestEvent(ticket) } : null, [ticket, revision])
  const read = useApi(async () => token && online && ticket && guestEventIsCurrent(ticket) && !refusal
    ? { ticket, readTick, snapshot: await getGuestEventDaySnapshot(token, ticket.selector, ticket,
      () => navigator.onLine && readTick === latestRead.current) } : null,
  [ticket, token, online, refusal, readTick])
  const copy = validTicket && saved.data?.ticket === validTicket ? saved.data.copy : null
  const live = validTicket && read.data?.ticket === validTicket && read.data.readTick === readTick && online && !read.refreshing && !read.loading
    && !read.error && !read.forbidden && !refusal ? read.data.snapshot.data : null
  const programme = live ?? (!refusal ? copy : null)
  const retry = () => {
    if (!token) return
    clearGuestDayRefusal(token)
    clearGuestEventRefusal(token, selector)
    recheck()
  }
  return (
    <main className="min-h-dvh px-6 py-10 max-w-lg mx-auto">
      <button type="button" onClick={() => nav('/invite')} className="press px-4 min-h-[44px] rounded-full card-s text-[12px]">{t('К приглашению')}</button>
      <h1 className="font-serif-d text-[24px] mt-5">{t('Программа мероприятия')}</h1>
      {!token ? <p className="mt-4">{t('Нужна ссылка из приглашения')}</p> : refusal ? (
        <div className="mt-4">
          <p role="alert">{LINK_DEAD_STATUSES.includes(refusal.status) ? t('Ссылка больше не действует') : explainError(refusal)}</p>
          {online && <button type="button" onClick={retry} className="press mt-4 px-5 min-h-[44px] rounded-full card-s">{t('Повторить')}</button>}
        </div>
      ) : programme ? <>
        {!live && <div role="status" className="card-s rounded-[20px] p-4 mt-4 text-[12px] leading-relaxed">
          <p className="font-semibold">{t('Офлайн-копия')}</p>
          <p className="mt-1">{t('Актуальность и доступ не проверены.')}</p>
          <p className="mt-2">{t('Время снимка на сервере')}: <span className="break-all">{programme.capturedAt}</span></p>
          <p>{t('Версия программы')}: <span className="break-all">{programme.sourceVersion}</span></p>
          <p className="mt-2">{t('Только сохранённая программа мероприятия. Ответы и чат доступны после проверки связи и доступа.')}</p>
        </div>}
        <p className="text-[12px] mt-4">{programme.date ? formatWeddingDate(programme.date) : t('Дата не задана')}</p>
        <p className="text-[12px] mt-1 break-words">{programme.tz ? zoneLabel(programme.tz, programme.date) : t('Часовой пояс не задан')}</p>
        {live && <dl className="card-s mt-3 px-4 py-3">
          <dt className="text-xs text-[var(--soft)]">{t('Место мероприятия')}</dt>
          <dd className="mt-1 text-sm font-semibold [overflow-wrap:anywhere]">{live.venue?.trim() || t('Место пока не указано')}</dd>
        </dl>}
        <ArrivalDetails arrival={live?.arrival} needsReview={live?.arrivalNeedsReview} />
        <h2 className="text-[13px] font-semibold mt-6">{t('Программа')}</h2>
        {programme.timeline.length ? <ul className="mt-3 space-y-3">
          {programme.timeline.map(block => <li key={block.id} className="flex gap-3 text-[13px]">
            <b className="tabular shrink-0 max-w-[45%] break-words">{block.startsAt ? programme.tz ? formatTime(block.startsAt, programme.tz) : block.startsAt : '—'}</b>
            <div className="min-w-0 break-words [overflow-wrap:anywhere]">
              <span>{block.name}</span>
              {block.location?.trim() && block.location.trim() !== live?.venue?.trim() && <dl className="mt-1 text-xs text-[var(--soft)]">
                <dt>{t('Место блока')}</dt><dd>{block.location}</dd>
              </dl>}
            </div>
          </li>)}
        </ul> : <p className="text-[12px] text-[var(--soft)] mt-3">{t('Программу для гостей пара ещё не открыла')}</p>}
        {online && !live && (read.error || read.forbidden) && <div className="mt-4">
          <p role="alert">{read.forbiddenText ?? read.error}</p>
          <button type="button" onClick={retry} className="press mt-3 px-5 min-h-[44px] rounded-full card-s">{t('Повторить')}</button>
        </div>}
      </> : <div className="mt-4">
        <p role={read.error || read.forbidden ? 'alert' : 'status'}>{!online ? t('Нет связи. Сохранённой программы на этом устройстве нет.')
          : read.forbiddenText ?? read.error ?? (validTicket ? t('Загружаем…') : t('Программа мероприятия ожидает проверки доступа.'))}</p>
        {online && !read.loading && <button type="button" onClick={retry} className="press mt-4 px-5 min-h-[44px] rounded-full card-s">{t('Повторить')}</button>}
      </div>}
    </main>
  )
}

/* Ограничения по еде — те же значения, что в контракте (`Guest.diet`).
   Ключ словаря — русская подпись (R-07). */
const DIETS: [string | null, string][] = [
  [null, 'Без ограничений'], ['vegetarian', 'Вегетарианское'], ['vegan', 'Веганское'], ['halal', 'Халяль'],
  ['kosher', 'Кошер'], ['gluten_free', 'Без глютена'], ['other', 'Другое'],
]

interface RsvpMemberView extends RsvpPrivateNotes {
  guestId: string
  name: string
  status: 'yes' | 'no' | 'pending'
  diet?: string | null
  transfer?: 'need' | 'own' | null
  isPlaceholder?: boolean
}

type FamilyDraft = {
  edits: Record<string, Omit<FamilyRsvpMember, 'guestId'>>
  attempt: { updates: FamilyRsvpMember[]; sending: boolean } | null
}
const EMPTY_FAMILY_DRAFT: FamilyDraft = { edits: {}, attempt: null }

interface RsvpPage extends RsvpPrivateNotes {
  hasLodging?: boolean
  telegramGuestNotices?: boolean
  calendarUid?: string
  partyId?: string
  guestName?: string
  status?: string
  /* Свой ответ целиком (контракт v0.25): без него после «приду» гость не
     видел, что выбрал, и менял ответ вслепую. */
  plusOne?: boolean
  diet?: string | null
  transfer?: string | null
  members?: RsvpMemberView[]
  events?: GuestInvitedEvent[]
  thanks?: { id: string; text: string; sentAt: string }[]
  wedding?: {
    title?: string
    date?: string | null
    city?: { name?: string }
    inviteText?: string
    invitationDesign?: import('@/lib/invitationDesign').InvitationDesign | null
    inviteThemeId?: number
    venue?: string | null
    dressCode?: string | null
    dressNote?: string | null
    /* Пояс свадьбы из `/rsvp`. В старом ответе поле может отсутствовать. */
    tz?: string
  }
}

/** С кануна программа доступна и ожидающим ответа. У всей семьи она скрыта, только если все отказались. */
function canReadMainProgramme(page: RsvpPage): boolean {
  const members = page.members
  return members?.length ? members.some(member => member.status !== 'no') : page.status !== 'no'
}

function updatedGuestNotes(draft: RsvpPrivateNotes, saved: RsvpPrivateNotes) {
  const dietNote = draft.dietNote?.trim() || null
  const childNeeds = draft.childNeeds?.trim() || null
  const accessibilityNeeds = draft.accessibilityNeeds?.trim() || null
  return {
    ...(draft.dietNote !== undefined && dietNote !== (saved.dietNote ?? null) ? { dietNote } : {}),
    ...(draft.childNeeds !== undefined && childNeeds !== (saved.childNeeds ?? null) ? { childNeeds } : {}),
    ...(draft.accessibilityNeeds !== undefined && accessibilityNeeds !== (saved.accessibilityNeeds ?? null) ? { accessibilityNeeds } : {}),
  }
}

function RsvpNotesFields({ notes, change, disabled, T }: {
  notes: RsvpPrivateNotes
  change: (notes: RsvpPrivateNotes) => void
  disabled: boolean
  T: Theme
}) {
  const fields = [
    { key: 'dietNote', label: 'Ограничения по еде', placeholder: 'Например: аллергия на орехи' },
    { key: 'childNeeds', label: 'Потребности ребёнка', placeholder: 'Например: детский стульчик' },
    { key: 'accessibilityNeeds', label: 'Условия доступности', placeholder: 'Например: вход без ступеней' },
  ] as const
  return (
    <div className="mt-3 space-y-2">
      <p className="text-[10.5px]" style={{ color: T.softInk }}>
        {t('Эти заметки видят пара и участники вашего приглашения.')}
      </p>
      {fields.map(({ key, label, placeholder }) => (
        <label key={key} className="block">
          <span className="text-[10.5px] font-semibold">{t(label)}</span>
          <input
            value={notes[key] ?? ''}
            onChange={(event) => change({ [key]: event.target.value })}
            disabled={disabled}
            maxLength={300}
            placeholder={t(placeholder)}
            className={`block w-full mt-1 min-h-11 px-4 rounded-full text-[11px] ${guestChoiceFocus}`}
            style={{ background: T.card, color: T.ink }}
          />
        </label>
      ))}
    </div>
  )
}

/* Тело вынесено отдельно: данные нужны до первого хука блоков гостя, а хуки
   нельзя объявлять после условного возврата. */
function InviteView({
  page, token, day, now, opened, setOpened, scrollY, progress, rootRef, onAnswered, readTick, getSaveGeneration,
  familyDraft, updateFamilyDraft, adoptRsvpRead, online, refreshing, programmeAllowed, dayEnabled, showThanks,
}: {
  page: RsvpPage
  token: string
  day: AsyncData<Awaited<ReturnType<typeof getGuestDay>>>
  now: number
  opened: boolean
  setOpened: (v: boolean) => void
  scrollY: number
  progress: number
  rootRef: React.RefObject<HTMLDivElement | null>
  onAnswered: () => number
  readTick: number
  getSaveGeneration: () => number | null
  familyDraft: FamilyDraft
  updateFamilyDraft: (update: (draft: FamilyDraft) => FamilyDraft) => void
  adoptRsvpRead: (fresh: RsvpPage, generation: number) => number | null
  online: boolean
  /** Ответ ушёл, страница перечитывается: до свежей кнопки ответа заняты. */
  refreshing: boolean
  programmeAllowed: boolean
  dayEnabled: boolean
  showThanks: boolean
}) {
  const nav = useNavigate()
  const familyMembers = page.members ?? []
  const familyMode = familyMembers.length > 1
  const familyAttending = familyMembers.length
    ? familyMembers.some((member) => member.status === 'yes')
    : page.status === 'yes'
  const [shuttleRevision, setShuttleRevision] = useState(0)
  const invitationHeading = useRef<HTMLHeadingElement>(null)
  const focusAfterOpening = useRef(false)
  useLayoutEffect(() => {
    if (!opened || !focusAfterOpening.current) return
    focusAfterOpening.current = false
    invitationHeading.current?.focus()
  }, [opened])
  const w = page.wedding ?? {}
  const { calendarUid } = page
  const calendarDate = day.data?.date ?? w.date
  const calendarHintId = useId()
  const T = inviteThemes[w.inviteThemeId ?? 0] ?? inviteThemes[0]!
  const disp = T.serif ? 'font-serif-d' : ''
  const motion = Math.min(24, Math.max(0, scrollY) * 0.055)
  const shadow = '0 18px 44px -18px rgba(46,42,38,.22)'

  /* Форма начинается с того, что гость уже ответил: правка — поверх своего
     ответа, а не с чистого листа. */
  const [plus, setPlus] = useState<boolean | null>(page.plusOne ?? null)
  const [diet, setDiet] = useState<string | null>(page.diet ?? null)
  const [editedNotes, setEditedNotes] = useState<RsvpPrivateNotes>({})
  const notes = { dietNote: page.dietNote, childNeeds: page.childNeeds, accessibilityNeeds: page.accessibilityNeeds, ...editedNotes }
  const [transfer, setTransfer] = useState<'need' | 'own' | null>(page.transfer === 'need' || page.transfer === 'own' ? page.transfer : null)
  const [editing, setEditing] = useState(false)
  const [sending, setSending] = useState(false)
  const actionsBlocked = !online || refreshing
  const busy = sending || actionsBlocked
  const [err, setErr] = useState<string | null>(null)
  /* Ответ уже есть на сервере: `pending` значит «ещё не отвечал». Локальной
     копии нет намеренно — гость мог ответить с другого устройства. */
  const answered = (page.status === 'yes' || page.status === 'no') && !editing

  /* Еда и трансфер уходят вместе с «приду»: раньше контракт их принимал, а
     форма не спрашивала — пара видела пустые поля у каждого гостя, а
     кейтеринг не узнавал об аллергиях никогда. */
  const answer = (status: 'yes' | 'no') => void (async () => {
    if (sending || actionsBlocked) return
    setSending(true)
    setErr(null)
    try {
      await sendRsvp(token, status, status === 'yes' ? (plus ?? false) : undefined, undefined,
        status === 'yes'
          ? { diet, ...updatedGuestNotes(notes, page), ...(transfer ? { transfer } : {}) }
          : {})
      setEditing(false)
      setEditedNotes({})
      onAnswered()
    } catch (e) { setErr(explainError(e)) } finally { setSending(false) }
  })()

  const dietLabel = (id: string | null | undefined) =>
    t(DIETS.find(d => d[0] === (id ?? null))?.[1] ?? 'Без ограничений')

  const checkingPlace = !online || refreshing || (dayEnabled && !day.data)
  const showMainProgramme = programmeAllowed && day.data?.date !== null
  const showMainPlace = showMainProgramme && !checkingPlace
  const planB = day.data?.planB
  const venue = day.data ? day.data.venue : w.venue
  const place = !showMainPlace ? '' : planB ? planB.reserveAddress?.trim() ?? '' : [venue, w.city?.name].filter(Boolean).join(', ')

  return (
    <div ref={rootRef} className="min-h-dvh relative overflow-x-hidden" style={{ background: T.bg, color: T.ink }}>
      {opened && (
        <div className="fixed top-0 left-0 right-0 h-[3px] z-40" style={{ background: 'rgba(0,0,0,.06)' }}>
          <div className="h-full transition-[width] duration-150" style={{ width: `${progress * 100}%`, background: T.accentGrad }} />
        </div>
      )}

      {/* ── Стартовая сцена ── */}
      <div className={cn('invite-opening fixed inset-0 z-50 transition-opacity duration-700', opened && 'opacity-0 pointer-events-none')}>
        {(T.opening === 'curtains' || T.opening === 'doors') && (
          <>
            {/* Длительность — стилем, а не классом с миллисекундами в скобках:
                Tailwind такой класс считал неоднозначным, не собирал и
                предупреждал на каждой сборке — даже встретив его в комментарии. */}
            <div className={cn('absolute inset-y-0 left-0 w-1/2 transition-transform', opened && '-translate-x-full')}
              style={{ background: inviteOpeningBackground(T), transitionDuration: '1500ms', transitionTimingFunction: 'cubic-bezier(.22,1,.36,1)', boxShadow: 'inset -40px 0 80px -40px rgba(0,0,0,.55)' }} />
            <div className={cn('absolute inset-y-0 right-0 w-1/2 transition-transform', opened && 'translate-x-full')}
              style={{ background: inviteOpeningBackground(T), transitionDuration: '1500ms', transitionTimingFunction: 'cubic-bezier(.22,1,.36,1)', boxShadow: 'inset 40px 0 80px -40px rgba(0,0,0,.55)' }} />
          </>
        )}
        {T.opening === 'lift' && (
          <div className={cn('absolute inset-0 transition-transform', opened && '-translate-y-full')}
            style={{ background: inviteOpeningBackground(T), transitionDuration: '1300ms', transitionTimingFunction: 'cubic-bezier(.22,1,.36,1)' }} />
        )}
        {T.opening === 'fade' && (
          <div className={cn('absolute inset-0 transition-opacity duration-1000', opened && 'opacity-0')} style={{ background: inviteOpeningBackground(T) }} />
        )}
        {!opened && (
          <div className="absolute inset-0 overflow-y-auto px-5 py-4 text-center" style={{ color: T.overlayInk }}>
            <div className="invite-arch relative mx-auto flex min-h-full max-w-md flex-col items-center justify-center gap-5 px-4 py-9">
              <span className="text-[11px] font-semibold uppercase tracking-[.18em]">{t('Приглашение на свадьбу')}</span>
              <InvitationMonogram title={w.title} />
              <h1 className={cn('break-words text-[clamp(2rem,8vw,2.75rem)] font-normal leading-tight [overflow-wrap:anywhere]', disp)}>{w.title}</h1>
              {w.date && <p className="text-[13px]">{formatWeddingDate(w.date)}</p>}
              <button type="button" onClick={() => {
                focusAfterOpening.current = true
                setOpened(true)
              }} className="press min-h-[52px] rounded-full px-7 text-[13px] font-semibold"
                style={inviteOpeningButtonStyle(T)}>
                {t('Открыть приглашение')}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ── История ── */}
      <div id="invite-story" inert={!opened} className={cn('invite-story max-w-[430px] mx-auto transition-opacity duration-700 pb-20 relative', opened ? 'opacity-100' : 'opacity-0')}>
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 mx-auto max-w-[430px] overflow-hidden">
          <span className="invite-depth absolute inset-y-0 left-4 w-px opacity-10" style={{ background: T.accent, transform: `translateY(${motion}px)` }} />
          <span className="invite-depth absolute inset-y-0 right-4 w-px opacity-10" style={{ background: T.accent, transform: `translateY(${-motion}px)` }} />
        </div>

        {/* Hero */}
        <div className="pt-24 pb-14 px-8 text-center relative z-10">
          <div className="rv rv-scale">
            {page.guestName && <p className="italic text-[15px] font-serif-d" style={{ color: T.softInk }}>{page.guestName}!</p>}
            <p className="text-[10px] tracking-[.3em] uppercase font-semibold mt-9" style={{ color: T.accentInk }}>{t('Мы женимся')}</p>
            <h1 ref={invitationHeading} tabIndex={-1} className={cn('mt-4 break-words text-[clamp(2rem,9vw,3rem)] font-normal leading-[1.1] [overflow-wrap:anywhere]', disp)}>{w.title}</h1>
            {(w.date || place) && (
              <div className="flex items-center justify-center gap-3 mt-6">
                <span className="w-10 h-[1px]" style={{ background: T.soft }} />
                <p className="text-[11px] tracking-[.26em] uppercase font-semibold" style={{ color: T.softInk }}>
                  {[w.date ? formatWeddingDate(w.date) : '', place].filter(Boolean).join(' · ')}
                </p>
                <span className="w-10 h-[1px]" style={{ background: T.soft }} />
              </div>
            )}
            {opened && <InvitationCountdown key={w.date} date={w.date} timeZone={w.tz} headingRef={invitationHeading} />}
            {opened && <div className="mt-4"><InvitationAudio /></div>}
          </div>
        </div>

        {/* Обращение пары */}
        {w.invitationDesign && <div className="px-6 relative z-10"><InvitationBlocks design={w.invitationDesign} hideProgrammeAndPlace={!showMainPlace || !!day.data} /></div>}
        {!w.invitationDesign && w.inviteText && (
          <div className="px-8 rv relative z-10">
            <p className="text-[17px] leading-relaxed text-center font-serif-d" style={{ color: T.ink }}>«{w.inviteText}»</p>
          </div>
        )}
        {showThanks && !!page.thanks?.length && <section className="mx-6 mt-8 card-s p-4 relative z-10">
          <h2 className="font-semibold">{t('Благодарность от пары')}</h2>
          {page.thanks.map(message => <p key={message.id} className="mt-2 break-words whitespace-pre-wrap text-sm">{message.text}</p>)}
        </section>}

        {/* Место */}
        {!w.invitationDesign && !day.data && place && (
          <div className="px-6 mt-12 relative z-10">
            <a href={`https://yandex.ru/maps/?text=${encodeURIComponent(place)}`} target="_blank" rel="noopener noreferrer" className="rv press rounded-[24px] p-5 flex items-center gap-4" style={{ background: T.card, boxShadow: shadow }}>
              <MapPin size={20} style={{ color: T.accent }} />
              <div className="flex-1 text-left">
                <b className="text-[13px]">{venue ?? w.city?.name}</b>
                <p className="text-[10.5px]" style={{ color: T.softInk }}>{t('Открыть на карте')}</p>
              </div>
              <span style={{ color: T.accent }}>→</span>
            </a>
          </div>
        )}

        {/* День свадьбы — с кануна, всем, кроме «не приду» (фичи 009/014). Выше
            RSVP нарочно: в этот день гость открывает ссылку за программой и
            столом, а не за формой ответа. */}
        {dayEnabled && <GuestDay q={day} address={place} now={now} T={T} shadow={shadow} />}
        {page.telegramGuestNotices && <GuestTelegram key={token} token={token} blocked={actionsBlocked} />}

        {/* Ваши мероприятия: основное — информационная карточка с указателем на
            форму ответа ниже; дополнительные — рабочие карточки со сроком и
            личным RSVP (T012, свой запрос `GET /rsvp/{guestToken}/events`). Один
            блок, один список — пара не видит их раздельно, и гость тоже не должен. */}
        {page.events && <section aria-label={t('Ваши мероприятия')} className="px-6 mt-12 relative z-10">
          <h2 className={cn('text-[20px] font-semibold', disp)}>{t('Ваши мероприятия')}</h2>
          <div className="mt-3 space-y-4">
            {page.events.filter(event => event.isMain).map(event => (
              <div key={event.id} className="rounded-[24px] p-5 space-y-2 text-[13px] break-words [overflow-wrap:anywhere]" style={{ background: T.card, boxShadow: shadow }}>
                <h3 className="text-[16px] font-semibold">{event.name}</h3>
                <p style={{ color: T.softInk }}>{event.date ? formatWeddingDate(event.date) : t('Дата не задана')}</p>
                {showMainPlace && (!planB || place) && <p style={{ color: T.softInk }}>{planB ? place : event.location ?? t('Место не задано')}</p>}
                {showMainPlace && !planB && <ArrivalDetails arrival={event.arrival} />}
                <p style={{ color: T.softInk }}>{event.timeZone ? zoneLabel(event.timeZone, event.date) : t('Часовой пояс не задан')}</p>
                <p style={{ color: T.softInk }}>{familyMembers.filter(person => event.guestIds.includes(person.guestId)).map(person => person.name).join(', ')}</p>
                <a href="#main-rsvp" className="inline-block font-semibold underline" style={{ color: T.accentInk }}>{t('Ответ на основную программу')} ↓</a>
              </div>
            ))}
            <AdditionalEventsList token={token} onAnswersSaved={() => setShuttleRevision(value => value + 1)} T={T} shadow={shadow} />
          </div>
        </section>}

        {/* RSVP */}
        <div id="main-rsvp" className="px-6 mt-12 relative z-10 rv rv-scale">
          <div className="rounded-[28px] p-6 relative overflow-hidden" style={{ background: T.card, boxShadow: shadow }}>
            <div className="absolute inset-x-0 top-0 h-1.5" style={{ background: T.accentGrad }} />
            <h2 className={cn('text-[24px] text-center', disp)}>{t('Вы придёте?')}</h2>
            {page.events && <p className="text-[12px] text-center mt-2">{t('Ответ на основную программу')}</p>}
            {actionsBlocked && <p role="status" className="mt-2 text-center text-[12px]">
              {t(online ? 'Обновляем приглашение…' : 'Нет связи с сервером')}
            </p>}

            {familyMode ? (
              <FamilyRsvpForm
                token={token}
                members={familyMembers}
                busy={busy}
                T={T}
                readTick={readTick}
                getSaveGeneration={getSaveGeneration}
                onSaved={onAnswered}
                familyDraft={familyDraft}
                updateFamilyDraft={updateFamilyDraft}
                adoptRsvpRead={adoptRsvpRead}
              />
            ) : !answered ? (
              <>
                <div className="mt-5">
                  <p className="text-[11px] font-semibold flex items-center gap-1.5"><Heart size={12} style={{ color: T.accent }} />{t('Придёте с парой?')}</p>
                  <div className="flex gap-2 mt-2">
                    {[t('Один/одна'), t('С +1')].map((o, k) => (
                      <button key={o} aria-pressed={plus === (k === 1)} onClick={() => setPlus(k === 1)} className="press flex-1 h-[42px] rounded-full text-[12px] font-medium"
                        style={plus === (k === 1) ? inviteActionStyle(T) : { background: T.bg, color: T.ink }}>{o}</button>
                    ))}
                  </div>
                </div>
                {/* Еда и трансфер — то, что просит кейтеринг и логистика; поля
                    контракта v0.24, до сих пор без формы. */}
                <div className="mt-4">
                  <p className="text-[11px] font-semibold flex items-center gap-1.5"><UtensilsCrossed size={12} style={{ color: T.accent }} />{t('Ограничения по еде')}</p>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {DIETS.map(([id, label]) => (
                      <button key={id ?? 'none'} aria-pressed={diet === id} onClick={() => setDiet(id)} className="press px-3.5 h-[36px] rounded-full text-[11.5px] font-medium"
                        style={diet === id ? inviteActionStyle(T) : { background: T.bg, color: T.ink }}>{t(label)}</button>
                    ))}
                  </div>
                  <RsvpNotesFields notes={notes} change={(change) => setEditedNotes((current) => ({ ...current, ...change }))} disabled={busy} T={T} />
                </div>
                <div className="mt-4">
                  <p className="text-[11px] font-semibold flex items-center gap-1.5"><Bus size={12} style={{ color: T.accent }} />{t('Как доберётесь?')}</p>
                  <div className="flex gap-2 mt-2">
                    {([['need', t('Нужен трансфер')], ['own', t('Доберусь сам(а)')]] as const).map(([id, label]) => (
                      <button key={id} aria-pressed={transfer === id} onClick={() => setTransfer(id)} className="press flex-1 h-[42px] rounded-full text-[12px] font-medium"
                        style={transfer === id ? inviteActionStyle(T) : { background: T.bg, color: T.ink }}>{label}</button>
                    ))}
                  </div>
                </div>
                <div className="flex gap-2.5 mt-5">
                  <button disabled={busy} onClick={() => answer('yes')} className="press flex-1 h-[50px] rounded-full text-[13px] font-semibold transition-all disabled:opacity-50"
                    style={inviteActionStyle(T)}>{sending ? t('Отправляем…') : t('Приду с радостью')}</button>
                  <button disabled={busy} onClick={() => answer('no')} className="press flex-1 h-[50px] rounded-full text-[13px] font-semibold transition-all disabled:opacity-50"
                    style={{ background: T.bg, color: T.softInk }}>{t('Не смогу')}</button>
                </div>
                {err && <p role="alert" className="text-[12px] mt-3 text-center" style={{ color: T.accentInk }}>{err}</p>}
              </>
            ) : (
              <div className="text-center py-6 pop">
                <div className="w-[72px] h-[72px] rounded-full mx-auto flex items-center justify-center text-[26px]" style={inviteActionStyle(T)}>✓</div>
                <b className={cn('text-[20px] block mt-4', disp)}>{page.status === 'yes' ? t('Ждём вас!') : t('Спасибо за честный ответ')}</b>
                <p className="text-[11.5px] mt-2" style={{ color: T.softInk }}>
                  {page.status === 'yes' ? t('Ваш ответ уже виден паре в списке гостей.') : t('Пара получила ваш ответ. ♥')}
                </p>
                {/* Что именно сказал гость — с сервера, а не из памяти вкладки:
                    ответ с другого устройства здесь тот же. */}
                {page.status === 'yes' && (
                  <div className="text-[11.5px] mt-2 font-medium break-words">
                    <p>{[page.plusOne ? t('С +1') : t('Один/одна'), page.diet || !page.dietNote ? dietLabel(page.diet) : null, page.transfer === 'need' ? t('Нужен трансфер') : page.transfer === 'own' ? t('Доберусь сам(а)') : null].filter(Boolean).join(' · ')}</p>
                    {page.dietNote && <p>{t('Ограничения по еде')} · {page.dietNote}</p>}
                    {page.childNeeds && <p>{t('Потребности ребёнка')} · {page.childNeeds}</p>}
                    {page.accessibilityNeeds && <p>{t('Условия доступности')} · {page.accessibilityNeeds}</p>}
                  </div>
                )}
                {page.status === 'yes' && (
                  <button disabled={busy} onClick={() => setEditing(true)} className="press mt-3 text-[11.5px] font-semibold underline disabled:opacity-50" style={{ color: T.softInk }}>{t('Изменить ответ')}</button>
                )}
                {/* Планы меняются, и сервер принимает новый ответ поверх
                    старого. Экран, который этого не позволял, заставлял бы
                    гостя звонить паре, чтобы его переписали руками. */}
                <button disabled={busy} onClick={() => answer(page.status === 'yes' ? 'no' : 'yes')} className="press mt-4 text-[11.5px] font-semibold underline disabled:opacity-50" style={{ color: T.softInk }}>
                  {sending ? t('Отправляем…') : page.status === 'yes' ? t('Не смогу прийти') : t('Всё-таки приду')}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Дресс-код. Блок вернулся: палитру и пожелание теперь хранит свадьба,
            а не браузер пары — раньше гость видел палитру по умолчанию и
            принимал её за выбор пары. */}
        {w.dressCode && (() => {
          const palette = dressPalettes.find(x => x.id === w.dressCode)
          if (!palette) return null
          return (
            <div className="px-6 mt-12 text-center relative z-10 rv">
              <h2 className={cn('text-[24px]', disp)}>{t('Дресс-код')}</h2>
              <p className="text-[11px] mt-1.5" style={{ color: T.softInk }}>{t(palette.name)}</p>
              <div className="flex justify-center gap-3 mt-4">
                {palette.colors.map((c, k) => (
                  <span key={c} className={cn('w-10 h-10 rounded-full border-[3px]', k % 2 ? 'floaty' : 'floaty-slow')} style={{ background: c, borderColor: T.card, boxShadow: '0 8px 20px -8px rgba(0,0,0,.3)' }} />
                ))}
              </div>
              {w.dressNote && <p className="text-[11.5px] mt-4 font-light leading-relaxed" style={{ color: T.softInk }}>{w.dressNote}</p>}
            </div>
          )
        })()}

        {familyAttending && (
          <GuestMenu
            token={token}
            actionsBlocked={actionsBlocked}
            memberIds={familyMode ? familyMembers.filter((m) => m.status === 'yes').map((m) => m.guestId) : undefined}
            T={T}
            shadow={shadow}
          />
        )}
        {(familyAttending || page.hasLodging) && (
          <GuestHotels key={token} token={token} actionsBlocked={actionsBlocked} canRequest={familyAttending} T={T} shadow={shadow} />
        )}

        {(familyAttending || page.events?.some(event => !event.isMain)) && (
          <GuestShuttle
            token={token}
            actionsBlocked={actionsBlocked}
            revision={shuttleRevision}
            mainAttending={familyAttending}
            memberIds={familyMode ? familyMembers.filter((member) => member.status === 'yes').map((member) => member.guestId) : undefined}
            T={T}
            shadow={shadow}
          />
        )}

        {/* Подарки — с приглашения, а не по адресу, который гость должен
            угадать: экран `/gifts` (резерв, складчина, «не дарить») жил без
            единой ссылки на него (ревью 015, FB5). Виден и не ответившему:
            выбрать подарок можно до «приду». */}
        <div className="px-6 mt-6 relative z-10 rv">
          <button onClick={() => nav('/gifts')} className="press w-full rounded-[24px] py-4 text-[13px] font-semibold flex items-center justify-center gap-2" style={{ background: T.card, boxShadow: shadow }}>
            <Gift size={16} style={{ color: T.accent }} /> {t('Подарки и складчина')}
          </button>
          <Link to="/invite/album" className="press w-full rounded-[24px] py-4 mt-3 text-[13px] font-semibold flex items-center justify-center gap-2" style={{ background: T.card, boxShadow: shadow }}>
            <Camera size={16} style={{ color: T.accent }} /> {t('Фотоальбом гостей')}
          </Link>
        </div>

        {/* Календарь */}
        {showMainProgramme && calendarDate && (
          <div className="px-6 mt-6 relative z-10 rv">
            <button
              disabled={checkingPlace || !calendarUid}
              aria-describedby={calendarHintId}
              onClick={() => {
                if (calendarUid && getSaveGeneration() !== null) {
                  downloadICS(calendarUid, w.title ?? t('Свадьба'), calendarDate, place)
                }
              }}
              className="press w-full rounded-[24px] py-4 text-[13px] font-semibold flex items-center justify-center gap-2"
              style={{ background: T.card, boxShadow: shadow }}
            >
              <CalendarPlus size={16} style={{ color: T.accent }} /> {t('Добавить в календарь (.ics)')}
            </button>
            <p id={calendarHintId} className="mt-2 text-xs" style={{ color: T.ink }}>
              {calendarUid
                ? t('После переноса скачайте и откройте свежий файл. Проверьте дату в календаре. Если он предлагает добавить новую запись, удалите старую перед добавлением.')
                : t('Файл календаря временно недоступен. Откройте приглашение позже.')}
            </p>
          </div>
        )}

        <p className="text-center text-[10px] mt-12 tracking-[.2em] uppercase relative z-10" style={{ color: T.softInk }}>{t('Сделано в Тили-тили 💍')}</p>
      </div>
    </div>
  )
}

const guestChoiceFocus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current'

function FamilyRsvpForm({
  token, members, busy, T, readTick, getSaveGeneration, onSaved, familyDraft, updateFamilyDraft, adoptRsvpRead,
}: {
  token: string
  members: RsvpMemberView[]
  busy: boolean
  T: Theme
  readTick: number
  getSaveGeneration: () => number | null
  onSaved: () => number
  familyDraft: FamilyDraft
  updateFamilyDraft: (update: (draft: FamilyDraft) => FamilyDraft) => void
  adoptRsvpRead: (fresh: RsvpPage, generation: number) => number | null
}) {
  const { edits, attempt } = familyDraft
  const sending = attempt?.sending === true
  const [checking, setChecking] = useState(false)
  const working = useRef(false)
  const [saved, setSaved] = useState<{ refreshTick: number; submitted: RsvpMemberView[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const groupId = useId()
  // Keep the accepted answers visible until a read started after the write has completed.
  const current = saved && readTick < saved.refreshTick ? saved.submitted : members
  const draft = current.map((member) => ({ ...member, ...edits[member.guestId] }))
  const needsInitialAnswers = current.every(member => member.status === 'pending') && draft.some(member => member.status === 'pending')
  const updates = current.flatMap((member): FamilyRsvpMember[] => {
    const edit = edits[member.guestId]
    if (!edit || (!edit.status && member.status !== 'yes')) return []
    const { status, diet, transfer, ...notes } = edit
    const fields = status === 'no' ? {} : {
      ...(diet !== undefined ? { diet } : {}),
      ...(transfer !== undefined ? { transfer } : {}),
      ...updatedGuestNotes(notes, member),
    }
    if (!status && !Object.keys(fields).length) return []
    return [{ guestId: member.guestId, ...(status ? { status } : {}), ...fields }]
  })
  const awaitingCheck = attempt !== null && !sending
  const fieldsDisabled = busy || attempt !== null
  const unavailable = busy || sending || checking || (!awaitingCheck && !updates.length)
  const initialAnswersRequired = !awaitingCheck && needsInitialAnswers
  const availableSaveGeneration = () => unavailable || initialAnswersRequired || working.current ? null : getSaveGeneration()

  const patch = (guestId: string, change: Omit<FamilyRsvpMember, 'guestId'>) => {
    if (fieldsDisabled || working.current) return
    setSaved(null)
    setUnconfirmed(false)
    updateFamilyDraft(current => ({ ...current, edits: { ...current.edits, [guestId]: { ...current.edits[guestId], ...change } } }))
  }

  const save = async (generation: number) => {
    setSaved(null)
    setUnconfirmed(false)
    updateFamilyDraft(current => ({ ...current, attempt: { updates, sending: true } }))
    try {
      const receipt = await sendFamilyRsvp(token, updates, generation)
      if (!guestDayIsCurrent(token, generation) || guestDayRefusal(token)) return
      if (!Array.isArray(receipt?.members)) throw new Error('Missing family RSVP receipt')
      const refreshTick = onSaved()
      updateFamilyDraft(() => EMPTY_FAMILY_DRAFT)
      setSaved({ refreshTick, submitted: receipt.members })
    } catch (e) {
      if (!guestDayIsCurrent(token, generation) || guestDayRefusal(token)) return
      if (!(e instanceof ApiError) || e.isDown || e.status === 408) {
        updateFamilyDraft(current => ({ ...current, attempt: { updates, sending: false } }))
        return
      }
      updateFamilyDraft(current => ({ ...current, attempt: null }))
      setError(explainError(e))
      if (e.code === 'family_rsvp_status_changed') onSaved()
    }
  }

  const check = async (generation: number, submitted: FamilyRsvpMember[]) => {
    setChecking(true)
    try {
      const fresh = await getRsvp(token)
      if (!guestDayIsCurrent(token, generation) || guestDayRefusal(token)) return
      if (!Array.isArray(fresh?.members) || !fresh.members.length) throw new Error('Missing family RSVP status')
      const refreshTick = adoptRsvpRead(fresh, generation)
      if (refreshTick === null) return
      const applied = submitted.every(({ guestId, ...fields }) => {
        const member = fresh.members.find(person => person.guestId === guestId)
        return member?.status === (fields.status ?? 'yes')
          && Object.entries(fields).every(([field, value]) => member[field as keyof typeof fields] === value)
      })
      if (applied) {
        updateFamilyDraft(() => EMPTY_FAMILY_DRAFT)
        setSaved({ refreshTick, submitted: fresh.members })
      } else {
        updateFamilyDraft(current => ({ ...current, attempt: null }))
        setUnconfirmed(true)
      }
    } catch {
      if (guestDayIsCurrent(token, generation) && !guestDayRefusal(token)) {
        setError(t('Не удалось проверить сохранённые ответы. Попробуйте проверить ещё раз.'))
      }
    } finally {
      setChecking(false)
    }
  }

  const submit = () => void (async () => {
    const generation = availableSaveGeneration()
    if (generation === null) return
    working.current = true
    setError(null)
    try {
      if (attempt) await check(generation, attempt.updates)
      else await save(generation)
    } finally { working.current = false }
  })()

  return (
    <div className="mt-5 space-y-4">
      <p className="text-[11.5px] text-center" style={{ color: T.softInk }}>
        {t('Ответьте за каждого человека в приглашении отдельно')}
      </p>
      {draft.map((member) => (
        <div key={member.guestId} role="group" aria-labelledby={`${groupId}-${member.guestId}`} className="rounded-[18px] p-4" style={{ background: T.bg }}>
          <div className="flex items-center justify-between gap-3">
            <b id={`${groupId}-${member.guestId}`} className="text-[13px] break-words min-w-0">{member.name}</b>
            {member.isPlaceholder && <span className="text-[9px]" style={{ color: T.softInk }}>{t('имя можно уточнить у пары')}</span>}
          </div>
          <div className="grid grid-cols-2 gap-2 mt-3">
            <button
              disabled={fieldsDisabled}
              aria-pressed={member.status === 'yes'}
              onClick={() => patch(member.guestId, { status: 'yes' })}
              className={`press min-h-11 rounded-full text-[11.5px] font-semibold disabled:opacity-50 ${guestChoiceFocus}`}
              style={member.status === 'yes' ? inviteActionStyle(T) : { background: T.card, color: T.ink }}
            >{t('Приду')}</button>
            <button
              disabled={fieldsDisabled}
              aria-pressed={member.status === 'no'}
              onClick={() => patch(member.guestId, { status: 'no' })}
              className={`press min-h-11 rounded-full text-[11.5px] font-semibold disabled:opacity-50 ${guestChoiceFocus}`}
              style={member.status === 'no' ? inviteActionStyle(T) : { background: T.card, color: T.ink }}
            >{t('Не смогу')}</button>
          </div>
          {member.status === 'yes' && (
            <>
              <p className="text-[10.5px] font-semibold mt-4">{t('Ограничения по еде')}</p>
              <div className="flex flex-wrap gap-1.5 mt-2">
                {DIETS.map(([id, label]) => (
                  <button
                    key={id ?? 'none'}
                    disabled={fieldsDisabled}
                    aria-pressed={(member.diet ?? null) === id}
                    onClick={() => patch(member.guestId, { diet: id })}
                    className={`press px-3 min-h-9 rounded-full text-[10.5px] disabled:opacity-50 ${guestChoiceFocus}`}
                    style={(member.diet ?? null) === id ? inviteActionStyle(T) : { background: T.card, color: T.ink }}
                  >{t(label)}</button>
                ))}
              </div>
              <RsvpNotesFields notes={member} change={(change) => patch(member.guestId, change)} disabled={fieldsDisabled} T={T} />
              <p className="text-[10.5px] font-semibold mt-4">{t('Как доберётесь?')}</p>
              <div className="grid grid-cols-2 gap-2 mt-2">
                {([['need', t('Нужен трансфер')], ['own', t('Доберусь сам(а)')]] as const).map(([id, label]) => (
                  <button
                    key={id}
                    disabled={fieldsDisabled}
                    aria-pressed={member.transfer === id}
                    onClick={() => patch(member.guestId, { transfer: id })}
                    className={`press min-h-11 rounded-full text-[10.5px] disabled:opacity-50 ${guestChoiceFocus}`}
                    style={member.transfer === id ? inviteActionStyle(T) : { background: T.card, color: T.ink }}
                  >{label}</button>
                ))}
              </div>
            </>
          )}
        </div>
      ))}
      <section aria-labelledby={`${groupId}-summary`} className="rounded-[18px] p-4 text-[12px]" style={{ background: T.bg }}>
        <h3 id={`${groupId}-summary`} className="font-semibold">{t('Кто придёт')}</h3>
        <ul className="mt-2 space-y-1">
          {draft.map(member => <li key={member.guestId} className="break-words">
            {member.name} · {t(member.status === 'yes' ? 'Приду' : member.status === 'no' ? 'Не смогу' : 'Нет ответа')}
          </li>)}
        </ul>
      </section>
      <button
        type="button"
        disabled={initialAnswersRequired}
        aria-disabled={unavailable || undefined}
        onKeyDown={(event) => {
          if ((event.key === 'Enter' || event.key === ' ') && (event.repeat || availableSaveGeneration() === null)) {
            event.preventDefault()
          }
        }}
        onClick={submit}
        className={`press w-full min-h-12 rounded-full text-[12.5px] font-semibold disabled:opacity-50 aria-disabled:opacity-50 ${guestChoiceFocus}`}
        style={inviteActionStyle(T)}
      >
        {sending ? t('Отправляем…') : checking ? t('Проверяем результат…') : awaitingCheck ? t('Проверить результат') : t('Сохранить ответы семьи')}
      </button>
      <p role="status" className={saved || unconfirmed ? 'text-[11.5px] text-center' : 'sr-only'} style={{ color: T.ink }}>
        {sending ? t('Отправляем…') : checking ? t('Проверяем результат…') : saved ? t('Ответы семьи сохранены')
          : unconfirmed ? t('Ответ пока не подтверждён. Проверьте выбор перед повторной отправкой.') : ''}
      </p>
      {initialAnswersRequired && (
        <p className="text-[10.5px] text-center" style={{ color: T.softInk }}>{t('Выберите ответ для каждого человека')}</p>
      )}
      {error && <p role="alert" className="text-[11.5px] text-center" style={{ color: T.accentInk }}>{error}</p>}
    </div>
  )
}

type Theme = (typeof inviteThemes)[number]

/*
 * Блок гостя не дошёл с сервера.
 *
 * Раньше меню, трансфер и отель при отказе просто исчезали: гость не узнавал,
 * что автобус вообще был, и ехал сам. Пустой блок и блок с ошибкой — разные
 * вещи, и второй должен быть виден.
 */
function GuestBlockError({ title, error, onRetry, T, shadow, headingRef }: { title: string; error: string; onRetry: () => void; T: Theme; shadow: string; headingRef?: React.Ref<HTMLHeadingElement> }) {
  return (
    <div className="px-6 mt-6 relative z-10 rv">
      <div className="rounded-[24px] p-5" style={{ background: T.card, boxShadow: shadow }}>
        {headingRef ? <h2 ref={headingRef} tabIndex={-1} className={`text-[11px] font-semibold ${guestChoiceFocus}`}>{title}</h2>
          : <p className="text-[11px] font-semibold">{title}</p>}
        <p role="alert" className="text-[11.5px] mt-2" style={{ color: T.accentInk }}>{error}</p>
        <button onClick={onRetry} className="press mt-3 px-4 h-[36px] rounded-full text-[11.5px] font-semibold" style={{ background: T.bg, color: T.ink }}>{t('Повторить')}</button>
      </div>
    </div>
  )
}

/*
 * Дополнительные мероприятия — срок ответа и персональный RSVP (T012).
 *
 * Свой запрос (`GET /rsvp/{guestToken}/events`), отдельный от `page.events`:
 * тот список знает только имя/дату/приглашённых, этот несёт срок, ответы и
 * просьбы. Рендерится БЕЗ своего заголовка — вызывающий «Ваши мероприятия»
 * уже дал общий (решение драйвера: один блок на гостевой странице, не два).
 * Молчит (null), если у семьи нет дополнительных мероприятий — тот же приём,
 * что у `GuestMenu`/`GuestShuttle` ниже.
 */
function AdditionalEventsList({ token, onAnswersSaved, T, shadow }: {
  token: string; onAnswersSaved: () => void; T: Theme; shadow: string
}) {
  const q = useApi(() => getGuestEventRsvp(token), [token])
  const online = useLiveAccess(q.reload, true)
  if (q.loading) return <p role="status" className="text-[11.5px] text-center" style={{ color: T.softInk }}>{t('Загружаем…')}</p>
  /* Не `GuestBlockError` целиком: та несёт собственный `px-6` для места
     верхнего уровня, а здесь карточка уже стоит внутри таких же отступов
     общего блока «Ваши мероприятия» — двойной отступ съедал бы половину
     ширины на 320px. */
  if (q.error) return (
    <div className="rounded-[24px] p-5" style={{ background: T.card, boxShadow: shadow }}>
      <p className="text-[11px] font-semibold">{t('Дополнительные мероприятия')}</p>
      <p role="alert" className="text-[11.5px] mt-2" style={{ color: T.accentInk }}>{q.error}</p>
      <button onClick={q.reload} className="press mt-3 px-4 h-[36px] rounded-full text-[11.5px] font-semibold" style={{ background: T.bg, color: T.ink }}>{t('Повторить')}</button>
    </div>
  )
  const events = q.data ?? []
  if (!events.length) return null
  return <>
    {events.map(ev => (
      <GuestEventRsvpCard key={ev.event.id} token={token} ev={ev} online={online} refreshing={q.refreshing}
        onChanged={q.reload} onAnswersSaved={onAnswersSaved} T={T} shadow={shadow} />
    ))}
  </>
}

/**
 * `key={serial}` пересоздаёт черновик снизу только по явному «Открыть свежую
 * версию» — тот же приём, что `opened.serial` у `RosterForm`/`EventDialog`:
 * фоновое перечитывание списка не подменяет открытый черновик тихо.
 */
function GuestEventRsvpCard(props: {
  token: string; ev: GuestRsvpEvent; online: boolean; refreshing: boolean; onChanged: () => void; onAnswersSaved: () => void; T: Theme; shadow: string
}) {
  const [serial, setSerial] = useState(0)
  return <GuestEventRsvpCardInner key={serial} {...props} onReopen={() => setSerial(s => s + 1)} />
}

type GuestDraftStatus = 'unknown' | 'attending' | 'declined'

function GuestEventRsvpCardInner({ token, ev, online, refreshing, onChanged, onAnswersSaved, onReopen, T, shadow }: {
  token: string; ev: GuestRsvpEvent; online: boolean; refreshing: boolean
  onChanged: () => void; onAnswersSaved: () => void; onReopen: () => void; T: Theme; shadow: string
}) {
  const titleId = useId()
  const nav = useNavigate()
  /* `people` — захваченный при монтировании снимок (имя/статус/версия каждого
     приглашённого); живой `ev.people` после этого его не подменяет — только
     успешное сохранение или пересоздание по `onReopen`. */
  const [people, setPeople] = useState(ev.people)
  const [draft, setDraft] = useState<Record<string, GuestDraftStatus>>(() => Object.fromEntries(people.map(p => [p.guestId, p.status])))
  const [sending, setSending] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [forceClosed, setForceClosed] = useState(false)
  const submitting = useRef(false)
  const alive = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const closed = forceClosed || ev.deadline.state === 'closed'
  const answers: { guestId: string; status: 'attending' | 'declined'; expectedVersion: string }[] = []
  for (const p of people) {
    const chosen = draft[p.guestId]
    if ((chosen === 'attending' || chosen === 'declined') && chosen !== p.status) answers.push({ guestId: p.guestId, status: chosen, expectedVersion: p.version })
  }
  const changed = answers.length > 0

  const save = () => void (async () => {
    if (!online || refreshing || blocked || closed || submitting.current || !changed) return
    submitting.current = true; setSending(true); setSaved(false); setError(null)
    try {
      const fresh = await saveGuestEventAnswers(token, ev.event.id, answers)
      if (!alive.current) return
      setPeople(fresh)
      setDraft(Object.fromEntries(fresh.map(p => [p.guestId, p.status])))
      setSaved(true)
      onAnswersSaved()
    } catch (e) {
      if (!alive.current) return
      const code = e instanceof ApiError ? e.code : undefined
      /* Срок истёк между открытием карточки и «Сохранить» — это не гонка
         версий, а честная смена состояния: карточка переходит в «закрыто»
         сама, без требования явно «обновить» (в отличие от конфликта версий
         ниже, где черновик сохраняется до явного действия). */
      if (code === 'rsvp_deadline_passed') { setForceClosed(true); setError(null); onChanged(); return }
      setError(code === 'version_conflict' ? t('Ответ уже изменили — обновите') : explainError(e))
      if (!(e instanceof ApiError && e.status === 422)) { setBlocked(true); onChanged() }
    } finally { if (alive.current) { submitting.current = false; setSending(false) } }
  })()

  const deadlineLine = closed ? t('Срок ответа прошёл')
    : ev.deadline.state === 'none' ? t('Срок ответа не задан')
    : `${t('Ответить до')} ${ev.deadline.date ? formatWeddingDate(ev.deadline.date) : ''} ${t('включительно')}${ev.deadline.timeZone ? ` (${zoneLabel(ev.deadline.timeZone, ev.deadline.date)})` : ''}`

  return (
    <section aria-labelledby={titleId} className="rounded-[24px] p-5 space-y-3 text-[13px]" style={{ background: T.card, boxShadow: shadow }}>
      <div>
        <h3 id={titleId} className="text-[15px] font-semibold break-words [overflow-wrap:anywhere]">{ev.event.name}</h3>
        <p style={{ color: T.softInk }}>{ev.event.date ? formatWeddingDate(ev.event.date) : t('Дата не задана')}</p>
        <p style={{ color: T.softInk }}>{ev.event.location ?? t('Место не задано')}</p>
        <ArrivalDetails arrival={ev.event.arrival} needsReview={ev.event.arrivalNeedsReview} />
        <p style={{ color: T.softInk }}>{ev.event.timeZone ? zoneLabel(ev.event.timeZone, ev.event.date) : t('Часовой пояс не задан')}</p>
        <p className="font-medium mt-1" style={{ color: closed ? T.accentInk : T.ink }}>{deadlineLine}</p>
      </div>
      <div className="space-y-2">
        {ev.people.map(person => <button key={person.guestId} type="button"
          onClick={() => nav('/invite?' + new URLSearchParams({ eventId: ev.event.id, guestId: person.guestId }).toString())}
          aria-label={`${t('Открыть программу')} — ${person.name}`}
          className={`press min-h-11 w-full px-4 py-2 rounded-full text-[11.5px] font-semibold break-words [overflow-wrap:anywhere] ${guestChoiceFocus}`}
          style={{ background: T.bg, color: T.ink }}>
          {t('Открыть программу')} · {person.name}
        </button>)}
      </div>
      {!closed ? (
        <>
          <fieldset disabled={sending || blocked} className="space-y-2 min-w-0">
            {people.map(person => (
              <div key={person.guestId} role="group" aria-label={person.name} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">{person.name}</span>
                <div className="flex gap-1.5 shrink-0">
                  <button type="button" aria-label={`${person.name} — ${t('Приду')}`} aria-pressed={draft[person.guestId] === 'attending'}
                    onClick={() => { setSaved(false); setDraft(d => ({ ...d, [person.guestId]: 'attending' })) }}
                    className={`press min-h-11 px-3 rounded-full text-[11.5px] font-semibold disabled:opacity-50 ${guestChoiceFocus}`}
                    style={draft[person.guestId] === 'attending' ? inviteActionStyle(T) : { background: T.bg, color: T.ink }}>
                    {t('Приду')}
                  </button>
                  <button type="button" aria-label={`${person.name} — ${t('Не приду')}`} aria-pressed={draft[person.guestId] === 'declined'}
                    onClick={() => { setSaved(false); setDraft(d => ({ ...d, [person.guestId]: 'declined' })) }}
                    className={`press min-h-11 px-3 rounded-full text-[11.5px] font-semibold disabled:opacity-50 ${guestChoiceFocus}`}
                    style={draft[person.guestId] === 'declined' ? inviteActionStyle(T) : { background: T.bg, color: T.ink }}>
                    {t('Не приду')}
                  </button>
                </div>
              </div>
            ))}
          </fieldset>
          <button type="button" aria-disabled={!online || !changed || sending || blocked || refreshing} onClick={save}
            className={`press w-full min-h-11 rounded-full text-[12.5px] font-semibold aria-disabled:opacity-50 ${guestChoiceFocus}`} style={inviteActionStyle(T)}>
            {t('Сохранить')}
          </button>
          <p role="status" className="text-[11.5px]" style={{ color: T.ink }}>{sending ? t('Отправляем…') : saved ? t('Ответ на мероприятие сохранён') : ''}</p>
          {error && <p role="alert" className="text-[11.5px]" style={{ color: T.accentInk }}>{error}</p>}
          {blocked && (
            <button type="button" disabled={refreshing} onClick={onReopen} className="press text-[11.5px] font-semibold underline disabled:opacity-50" style={{ color: T.softInk }}>
              {t('Открыть свежую версию')}
            </button>
          )}
        </>
      ) : (
        <div className="space-y-3">
          {people.map(person => (
            <GuestEventClosedPerson key={person.guestId} token={token} eventId={ev.event.id} person={person} online={online} T={T} />
          ))}
        </div>
      )}
      {ev.hasBanquetMenu && <GuestBanquetMenu key={token + '/' + ev.event.id} token={token} eventId={ev.event.id}
        participation={JSON.stringify(people.map(person => [person.guestId, person.version]))} checking={!online || refreshing || sending} />}
    </section>
  )
}

/** Человек после срока: статус + источник, статус его просьбы и форма новой. */
function GuestEventClosedPerson({ token, eventId, person, online, T }: {
  token: string; eventId: string; person: EventRsvpPerson; online: boolean; T: Theme
}) {
  const [request, setRequest] = useState(person.request)
  const [justSent, setJustSent] = useState(false)
  const [open, setOpen] = useState(false)
  const statusLabel = person.status === 'attending' ? t('Придёт') : person.status === 'declined' ? t('Не придёт') : t('Ждём')
  const sourceLabel = person.source === 'guest_response' ? t('Ответил гость')
    : person.source === 'organizer_correction' ? t('Внесено организатором')
    : person.source === 'legacy_main_rsvp' ? t('По основному ответу')
    : person.source === 'team_observation' ? t('Наблюдение команды')
    : t('Нет ответа')
  const canAsk = !request || request.state !== 'pending'
  return (
    <div className="pt-3 border-t" style={{ borderColor: T.soft }}>
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 break-words [overflow-wrap:anywhere] font-medium">{person.name}</span>
        <span className="text-[11px] shrink-0" style={{ color: T.softInk }}>{statusLabel}</span>
      </div>
      <p className="text-[10.5px]" style={{ color: T.softInk }}>{sourceLabel}</p>
      {request && (
        <p role="status" className="text-[11px] mt-1">
          {(justSent ? t('Просьба отправлена организатору')
            : request.state === 'pending' ? t('Просьба ждёт решения')
              : request.state === 'accepted' ? t('Просьба принята') : t('Просьба отклонена'))
            + (!justSent && request.decisionNote ? ` — ${request.decisionNote}` : '')}
        </p>
      )}
      {canAsk && !open && (
        <button type="button" disabled={!online} onClick={() => setOpen(true)}
          className="press mt-2 text-[11.5px] font-semibold underline disabled:opacity-50" style={{ color: T.accentInk }}>
          {t('Попросить организатора изменить ответ')}
        </button>
      )}
      {canAsk && open && (
        <GuestEventRequestForm token={token} eventId={eventId} guestId={person.guestId} online={online} T={T}
          onDone={req => { setRequest(req); setJustSent(true); setOpen(false) }} onCancel={() => setOpen(false)} />
      )}
    </div>
  )
}

/**
 * Форма просьбы после срока (K-Q9): приду/не приду + комментарий ≤500.
 *
 * Idempotency-Key создаётся здесь, в обработчике отправки, а не при рендере
 * (R-04): один ключ на черновик — повтор того же status+comment уходит с тем
 * же ключом, изменённый черновик получает новый.
 */
function GuestEventRequestForm({ token, eventId, guestId, online, T, onDone, onCancel }: {
  token: string; eventId: string; guestId: string; online: boolean; T: Theme
  onDone: (req: EventRsvpRequest) => void; onCancel: () => void
}) {
  const [status, setStatus] = useState<'attending' | 'declined' | null>(null)
  const [comment, setComment] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const keyRef = useRef<string | null>(null)
  const lastRef = useRef<string | null>(null)
  const submitting = useRef(false)
  const alive = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const submit = () => void (async () => {
    if (!online || submitting.current || !status) return
    submitting.current = true
    const snapshot = JSON.stringify([status, comment])
    if (keyRef.current === null || lastRef.current !== snapshot) keyRef.current = newIdempotencyKey()
    lastRef.current = snapshot
    setSending(true); setError(null)
    try {
      const req = await requestGuestEventChange(token, eventId, { guestId, requestedStatus: status, ...(comment.trim() ? { comment: comment.trim() } : {}) }, keyRef.current)
      if (alive.current) onDone(req)
    } catch (e) {
      if (alive.current) setError(explainError(e))
    } finally {
      submitting.current = false
      if (alive.current) setSending(false)
    }
  })()

  return (
    <div className="mt-2 space-y-2">
      <fieldset disabled={sending} className="grid grid-cols-2 gap-2 min-w-0">
        <button type="button" aria-pressed={status === 'attending'} onClick={() => setStatus('attending')}
          className="press min-h-11 rounded-full px-2 py-2 text-xs font-semibold disabled:opacity-50"
          style={status === 'attending' ? inviteActionStyle(T) : { background: T.bg, color: T.ink }}>{t('Приду')}</button>
        <button type="button" aria-pressed={status === 'declined'} onClick={() => setStatus('declined')}
          className="press min-h-11 rounded-full px-2 py-2 text-xs font-semibold disabled:opacity-50"
          style={status === 'declined' ? inviteActionStyle(T) : { background: T.bg, color: T.ink }}>{t('Не приду')}</button>
      </fieldset>
      <textarea value={comment} disabled={sending} maxLength={500} rows={2} onChange={e => setComment(e.target.value)}
        placeholder={t('Комментарий (необязательно)')} aria-label={t('Комментарий (необязательно)')}
        className="w-full rounded-xl p-2 text-[11.5px] outline-none" style={{ background: T.bg, color: T.ink }} />
      {error && <p role="alert" className="text-[11px]" style={{ color: T.accentInk }}>{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={sending} onClick={onCancel} className="press min-h-11 px-3 py-2 rounded-full text-xs disabled:opacity-50" style={{ background: T.bg, color: T.ink }}>
          {t('Отмена')}
        </button>
        <button type="button" disabled={!online || sending || !status} onClick={submit}
          className="press min-h-11 px-3 py-2 rounded-full text-xs font-semibold disabled:opacity-50" style={inviteActionStyle(T)}>
          {sending ? t('Отправляем…') : t('Отправить просьбу')}
        </button>
      </div>
    </div>
  )
}

/** Опрос по горячему. Варианты задаёт пара — гость их видит, а не угадывает. */
function GuestMenu({
  token, actionsBlocked, memberIds, T, shadow,
}: {
  token: string
  actionsBlocked: boolean
  memberIds?: string[]
  T: Theme
  shadow: string
}) {
  const q = useApi(() => getGuestMenu(token), [token])
  useProgramOnline(q.reload)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const options = q.data?.options ?? []
  const allMembers = q.data?.members ?? []
  const members = memberIds ? allMembers.filter((member) => memberIds.includes(member.guestId ?? '')) : allMembers
  const unavailable = actionsBlocked || busy || q.refreshing
  if (q.error) return <GuestBlockError title={t('Что на горячее?')} error={q.error} onRetry={q.reload} T={T} shadow={shadow} />
  if (!options.length || (memberIds && allMembers.length > 0 && members.length === 0)) return null
  const question = q.data?.question || t('Что на горячее?')

  const pick = (optionId: string, guestId?: string) => void (async () => {
    if (unavailable) return
    setBusy(true)
    setErr(null)
    try {
      await voteMenu(token, optionId, guestId)
      q.reload()
    } catch (e) {
      setErr(explainError(e))
    } finally {
      setBusy(false)
    }
  })()

  return (
    <div className="px-6 mt-6 relative z-10 rv">
      <div className="rounded-[24px] p-5" style={{ background: T.card, boxShadow: shadow }}>
        <p className="text-[11px] font-semibold flex items-center gap-1.5">
          <UtensilsCrossed size={12} style={{ color: T.accent }} />
          {question}
        </p>
        <div className="space-y-4 mt-3">
          {(members.length ? members : [null]).map(member => {
            const name = allMembers.length > 1 ? member?.name : null
            const chosen = member ? member.chosenOptionId : q.data?.chosenOptionId
            return (
              <div key={member?.guestId ?? 'guest'} role="group" aria-label={name ? question + ' · ' + name : question}>
                {name && <b className="block mb-2 text-sm [overflow-wrap:anywhere]">{name}</b>}
                <div className="flex flex-wrap gap-2">
                  {options.map(option => {
                    const selected = !!option.id && chosen === option.id
                    return (
                      <button key={option.id} type="button" aria-pressed={selected}
                        disabled={unavailable || !option.id} onClick={() => pick(option.id ?? '', member?.guestId ?? undefined)}
                        className={cn('press min-h-11 max-w-full inline-flex items-center gap-2 px-4 py-2 rounded-full text-sm font-medium disabled:opacity-50', guestChoiceFocus)}
                        style={{ ...(selected ? inviteActionStyle(T) : { background: T.bg, color: T.ink }), outlineColor: T.ink }}>
                        {selected && <Check size={16} className="shrink-0" aria-hidden="true" />}
                        <span className="min-w-0 [overflow-wrap:anywhere]">{option.name}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
        {err && <p role="alert" className="text-[11.5px] mt-2" style={{ color: T.accentInk }}>{err}</p>}
      </div>
    </div>
  )
}

/**
 * Трансфер. Место занимается атомарно: при переполнении сервер отвечает отказом.
 *
 * Имя перевозчика — из `BusRoute.carrier` (контракт v0.30.0, фича 006): гость
 * узнаёт автобус на точке сбора. Только имя — ни телефона, ни цены сервер
 * гостю не отдаёт; без перевозчика маршрут подписан как раньше, без приписок.
 */
function PickupNotices({ notices, current = false, background }: {
  notices: NonNullable<NonNullable<Awaited<ReturnType<typeof getGuestShuttle>>>['pickupNotices']>
  current?: boolean
  background: string
}) {
  return <ul className="mt-3 space-y-2 text-[11px]" aria-label={t(current ? 'Изменения посадки' : 'История изменений посадки')}>
    {notices.map(notice => <li key={notice.changeId + '/' + notice.guestId}
      className="rounded-xl px-3 py-2 break-words" style={{ background }}>
      <p className="font-semibold">{t(current ? 'Точка посадки изменилась' : 'Прошлое изменение посадки')}</p>
      <p>{[notice.passengerName, notice.routeLabel, notice.eventLabel].filter(Boolean).join(' · ')}</p>
      {notice.previousPickup && <p>{t('Прежняя точка посадки')} · {notice.previousPickup}</p>}
      <p>{notice.pickup ? `${t(current ? 'Новая точка посадки' : 'Точка после изменения')} · ${notice.pickup}`
        : t(current ? 'Новая точка посадки пока не назначена' : 'Точка после изменения не была назначена')}</p>
    </li>)}
  </ul>
}

function GuestShuttle({
  token, actionsBlocked, revision, mainAttending, memberIds, T, shadow,
}: {
  token: string
  actionsBlocked: boolean
  revision: number
  mainAttending: boolean
  memberIds?: string[]
  T: Theme
  shadow: string
}) {
  const q = useApi(() => getGuestShuttle(token), [token, revision])
  useLiveAccess(q.reload)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [confirmSeat, setConfirmSeat] = useState<string | null>(null)
  const changing = useRef(false)
  const headingId = useId()
  const requestIds = useRef(new Map<string, string>())
  const requests = q.data?.requests ?? []
  const pickupNotices = q.data?.pickupNotices ?? []
  const currentPickupNotices = pickupNotices.filter(notice => notice.current !== false)
  const pastPickupNotices = pickupNotices.filter(notice => notice.current === false)
  const routes = q.data?.routes ?? []
  const allMembers = q.data?.members ?? []
  type Member = typeof allMembers[number]
  const routesFor = (member?: Member) => routes.filter(route => {
    if (!route.id || (member?.eligibleBusIds && !member.eligibleBusIds.includes(route.id) && !member.busIds?.includes(route.id))) return false
    return route.eventId
      ? !!member?.eligibleBusIds
      : mainAttending && (!memberIds || !member || memberIds.includes(member.guestId ?? ''))
  })
  const members = allMembers.filter(member => routesFor(member).length > 0)
  const legacyRoutes = allMembers.length ? [] : routesFor()
  const unavailable = actionsBlocked || busy || q.refreshing
  if (q.error) return <GuestBlockError title={t('Трансфер')} error={q.error} onRetry={q.reload} T={T} shadow={shadow} />
  if (!members.length && !legacyRoutes.length && !requests.length && !pickupNotices.length) return null

  const change = async (action: () => Promise<unknown>) => {
    if (unavailable || changing.current || !navigator.onLine) return
    changing.current = true
    setBusy(true)
    setErr(null)
    try {
      await action()
      setConfirmSeat(null)
    } catch (cause) {
      setErr(explainError(cause))
    } finally {
      q.reload()
      changing.current = false
      setBusy(false)
    }
  }

  const askChange = async (guestId: string, fromBusId: string, toBusId: string) => {
    const slot = [guestId, fromBusId, toBusId].join('/')
    const requestId = requestIds.current.get(slot) ?? crypto.randomUUID()
    requestIds.current.set(slot, requestId)
    await requestShuttleChange(token, requestId, { guestId, fromBusId, toBusId })
    requestIds.current.delete(slot)
  }

  const routeButtons = (member?: Member) => (member ? routesFor(member) : legacyRoutes).map(route => {
    const mine = member?.busIds
      ? member.busIds.includes(route.id!)
      : (member ? member.myBusId : q.data?.myBusId) === route.id
    const full = (route.taken ?? 0) >= (route.seats ?? 0)
    const source = member?.guestId ? routes.find(candidate => candidate.id && member.busIds?.includes(candidate.id)
      && candidate.eventId === route.eventId && candidate.direction === route.direction) : undefined
    const closed = route.deadline?.state === 'closed' || source?.deadline?.state === 'closed'
    const canRequest = !!(closed && source?.id && member?.guestId && !mine)
    const pending = canRequest && requests.some(request =>
      request.status === 'pending' && request.guestId === member?.guestId && request.fromBusId === source?.id)
    const seatKey = member?.guestId + '/' + route.id
    const cannotSelect = unavailable || mine || pending || (closed ? !canRequest : full)
    const detailText = cn('block text-[10.5px]', !mine && 'opacity-80')
    return <div key={route.id} className="space-y-1">
      <button
        disabled={actionsBlocked}
        aria-disabled={cannotSelect || undefined}
        aria-pressed={mine}
        onClick={() => {
          if (!cannotSelect) void change(() => canRequest
            ? askChange(member!.guestId!, source!.id!, route.id!)
            : joinShuttle(token, route.id!, member?.guestId))
        }}
        className={cn('press w-full rounded-[16px] px-4 py-3 flex items-center gap-3 text-left', guestChoiceFocus, !mine && 'aria-disabled:opacity-50')}
        style={mine ? inviteActionStyle(T) : { background: T.bg, color: T.ink }}
      >
        <div className="flex-1 min-w-0">
          <b className="text-[12.5px] block truncate">{route.carrier ? `${route.name} · ${route.carrier}` : route.name}</b>
          {route.direction && <span className={detailText}>
            {route.eventName ?? t('Основное мероприятие')} · {route.direction === 'return' ? t('Обратно') : t('Туда')}
          </span>}
          <span className={detailText}>
            {[[route.from, route.destination].filter(Boolean).join(' → '), route.departureDate ? shortWeddingDate(route.departureDate) : '', route.time].filter(Boolean).join(' · ')}
          </span>
          {!!route.stops?.length && <span className={cn(detailText, 'break-words')}>{route.stops.join(' → ')}</span>}
          {route.publicContact && <span className={cn(detailText, 'break-words')}>{t('Контакт для пассажиров')} · {route.publicContact}</span>}
        </div>
        <span className="text-[10px] font-bold shrink-0">
          {mine
            ? t('вы записаны')
            : pending ? t('Ожидает решения')
              : canRequest ? t('Запросить перенос')
                : closed ? t('Запись закрыта')
                  : full ? t('мест нет')
                    : `${(route.seats ?? 0) - (route.taken ?? 0)} ${plural((route.seats ?? 0) - (route.taken ?? 0), t('место'), t('места'), t('мест'))}`}
        </span>
      </button>
      {mine && route.replacement && <div className="px-2 py-1 text-[11px] break-words">
        <b>{t('Замена рейса')} · {route.replacement.contact}</b>
        <p className="whitespace-pre-line">{route.replacement.instructions}</p>
      </div>}
      {mine && member?.guestId && (confirmSeat === seatKey ? <div className="flex gap-2 px-2 py-1 text-[11px]">
        <button disabled={unavailable} onClick={() => void change(() => giveUpShuttleSeat(token, route.id!, member.guestId))}
          className="press card-s rounded-xl px-3 py-2">{t('Подтвердить отказ от места')}</button>
        <button disabled={busy} onClick={() => setConfirmSeat(null)} className="press rounded-xl px-3 py-2">{t('Отмена')}</button>
      </div> : <button disabled={unavailable} onClick={() => setConfirmSeat(seatKey)}
        aria-label={`${t('Отказаться от места')} · ${route.name}`}
        className="press rounded-xl px-2 py-2 text-[11px] underline">{t('Отказаться от места')}</button>)}
    </div>
  })

  return (
    <div id="transfer" className="px-6 mt-6 relative z-10 rv">
      <section aria-labelledby={headingId} className="rounded-[24px] p-5" style={{ background: T.card, boxShadow: shadow }}>
        <h2 id={headingId} className="text-[11px] font-semibold flex items-center gap-1.5">
          <Bus size={12} style={{ color: T.accent }} />{t('Трансфер')}
        </h2>
        {!!currentPickupNotices.length && <div aria-live="polite">
          <PickupNotices notices={currentPickupNotices} current background={T.bg} />
        </div>}
        {!!pastPickupNotices.length && <details className="mt-3 text-[11px]">
          <summary className="cursor-pointer font-semibold">{t('История изменений посадки')}</summary>
          <PickupNotices notices={pastPickupNotices} background={T.bg} />
        </details>}
        {members.length > 1 ? (
          <div className="space-y-4 mt-3">
            {members.map((member) => (
              <div key={member.guestId}>
                <b className="text-[11.5px]">{member.name}</b>
                <div className="space-y-2 mt-2">{routeButtons(member)}</div>
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-2 mt-3">
            {routeButtons(members[0])}
          </div>
        )}
        {!!requests.length && <ul className="mt-3 space-y-1 text-[11px]" aria-label={t('Запросы на перенос рейса')}>
          {requests.map(request => <li key={request.id} className="rounded-lg px-2 py-1" style={{ background: T.bg }}>
            {request.passengerName} · <ShuttleRequestSummary request={request} />
          </li>)}
        </ul>}
        {err && <p role="alert" className="text-[11.5px] mt-2" style={{ color: T.accentInk }}>{err}</p>}
      </section>
    </div>
  )
}

/**
 * Отельные блоки: номер занимается так же атомарно, как место в автобусе.
 *
 * Свою бронь гость видит по `HotelBlock.mine` (контракт v0.29.0): без
 * признака он не знал, где записан, а тап по другому блоку переносил бронь
 * молча — сервер по POST освобождает прежний номер сам (D3-15, фича 005).
 * Теперь перенос идёт через подтверждение: первый тап показывает
 * «Перенести бронь?», второй — отправляет. Без своей брони тап занимает
 * номер сразу, как раньше.
 */
function GuestLodgingStay({ stay }: { stay: components['schemas']['GuestLodgingPlacement'] }) {
  return <div className="text-[11.5px]">
    <p className="font-semibold">{stay.guestName} · {t('Номер в отеле')} {stay.roomLabel}</p>
    <p>{stay.checkIn} — {stay.checkOut}</p>
    <p>{t('Источник подтверждения')} · {lodgingSourceLabel(stay.source)}</p>
    {stay.responsibleName && <p>{t('Ответственный')} · {stay.responsibleName}</p>}
  </div>
}

function GuestHotels({ token, actionsBlocked, canRequest, T, shadow }: {
  token: string; actionsBlocked: boolean; canRequest: boolean; T: Theme; shadow: string
}) {
  const q = useApi(() => getGuestHotels(token), [token])
  useLiveAccess(q.reload)
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<{ hotelId: string; error: string | null } | null>(null)
  const booking = useRef(false)
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const bookingButton = useRef<HTMLButtonElement | null>(null)
  const [move, setMove] = useState<{ from: string; to: string } | null>(null)
  const blocks = (q.data ?? []).filter(h => canRequest || h.placements?.length)
  const currentHotelId = blocks.find(h => h.mine)?.id ?? null
  const moveTo = move && move.from === currentHotelId ? move.to : null
  const saved = receipt !== null && !q.refreshing && receipt.hotelId === currentHotelId
  const checking = receipt !== null && q.refreshing
  const failure = receipt && !checking && !saved
    ? receipt.error ?? t('Бронь номера изменилась. Проверьте её и повторите.')
    : null
  const readError = q.error ?? (q.forbidden ? q.forbiddenText ?? t('Что-то пошло не так') : null)
  useLayoutEffect(() => {
    if ((!saved && !readError) || q.refreshing || !bookingButton.current) return
    const button = bookingButton.current
    bookingButton.current = null
    if (!button.isConnected && document.activeElement === document.body) heading.current?.focus()
  }, [saved, readError, q.refreshing])
  if (readError) return <GuestBlockError title={t('Где остановиться')}
    error={readError} onRetry={q.reload} T={T} shadow={shadow} headingRef={heading} />
  if (!blocks.length && !receipt) return null

  const managed = blocks.some(h => h.placements?.some(p => p.current))
  const requestPending = actionsBlocked || busy || q.refreshing
  const book = (hotelId: string, button: HTMLButtonElement) => void (async () => {
    booking.current = true
    bookingButton.current = document.activeElement === button ? button : null
    setBusy(true)
    setReceipt(null)
    setMove(null)
    try {
      await bookHotelRoom(token, hotelId, currentHotelId)
      setReceipt({ hotelId, error: null })
    } catch (e) {
      setReceipt({ hotelId, error: explainError(e) })
    } finally {
      // Даже если ответ пропал, сервер мог сохранить заявку. Перед следующим
      // действием читаем фактическую бронь и ждём свежего списка.
      q.reload()
      booking.current = false
      setBusy(false)
    }
  })()
  const tap = (hotelId: string, button: HTMLButtonElement) => {
    if (requestPending || booking.current || !navigator.onLine || guestToken() !== token) return
    if (currentHotelId && moveTo !== hotelId) {
      setMove({ from: currentHotelId, to: hotelId })
      return
    }
    book(hotelId, button)
  }

  return (
    <div className="px-6 mt-6 relative z-10 rv">
      <section aria-labelledby={headingId} className="rounded-[24px] p-5" style={{ background: T.card, boxShadow: shadow }}>
        <h2 ref={heading} id={headingId} tabIndex={-1} className={`text-[11px] font-semibold flex items-center gap-1.5 ${guestChoiceFocus}`}><Hotel size={12} style={{ color: T.accent }} />{t('Где остановиться')}</h2>
        <div className="space-y-2 mt-3">
          {blocks.map(h => {
            const full = (h.booked ?? 0) >= (h.rooms ?? 0)
            const left = (h.rooms ?? 0) - (h.booked ?? 0)
            const inner = (
              <>
                <div className="flex-1 min-w-0">
                  <b className="text-[12.5px] block truncate">{h.name}</b>
                  <span className={cn('text-[10.5px]', !h.mine && moveTo !== h.id && 'opacity-80')}>
                    {[h.price?.amount != null ? fmt(h.price.amount, getI18nLang()) : '', h.promo].filter(Boolean).join(' · ')}
                  </span>
                </div>
                <span className="text-[10px] font-bold shrink-0">
                  {h.mine ? (managed ? t('Семейная заявка') : t('Вы здесь')) : moveTo === h.id ? t('Перенести бронь?') : full ? t('номеров нет') : `${left} ${plural(left, t('номер'), t('номера'), t('номеров'))}`}
                </span>
              </>
            )
            const current = h.placements?.filter(p => p.current) ?? []
            const past = h.placements?.filter(p => !p.current) ?? []
            if (current.length || past.length) return (
              <div key={h.id} className="rounded-[16px] p-3 space-y-2" style={{ background: T.bg, color: T.ink }}>
                <b className="text-[12.5px]">{h.name}</b>
                {current.map(p => <GuestLodgingStay key={p.id} stay={p} />)}
                {h.mine && <p className="text-[10.5px] font-semibold">{managed ? t('Семейная заявка') : t('Вы здесь')}</p>}
                {past.length > 0 && <details className="text-[11px]">
                  <summary className="cursor-pointer font-semibold">{t('Завершённые заезды')}</summary>
                  <div className="mt-2 space-y-2">
                    {past.map(p => <GuestLodgingStay key={p.id} stay={p} />)}
                  </div>
                </details>}
                {canRequest && !managed && !h.mine && !full && (
                  <button disabled={actionsBlocked} aria-disabled={requestPending || undefined} onClick={e => tap(h.id ?? '', e.currentTarget)}
                    className={`press min-h-11 rounded-full px-3 text-[11px] font-semibold ${guestChoiceFocus}`}
                    style={inviteActionStyle(T)}>
                    {moveTo === h.id ? t('Перенести бронь?') : t('Подать заявку на номер')}
                  </button>
                )}
              </div>
            )
            /* Свой блок — состояние, а не кнопка: занимать его заново нечем. */
            if (h.mine) return (
              <div key={h.id} className="w-full rounded-[16px] px-4 py-3 flex items-center gap-3 text-left" style={inviteActionStyle(T)}>
                {inner}
              </div>
            )
            return (
              <button key={h.id} disabled={actionsBlocked} aria-disabled={requestPending || full || managed || undefined}
                onClick={e => { if (!full && !managed) tap(h.id ?? '', e.currentTarget) }}
                className={`press w-full rounded-[16px] px-4 py-3 flex items-center gap-3 text-left aria-disabled:opacity-50 ${guestChoiceFocus}`}
                style={moveTo === h.id ? inviteActionStyle(T) : { background: T.bg, color: T.ink }}>
                {inner}
              </button>
            )
          })}
        </div>
        {blocks.some(h => h.placements?.length) && <p className="text-[10.5px] mt-2">{t('План размещения не подтверждает оплату гостиницы.')}</p>}
        {managed && <p className="text-[10.5px] mt-1">{t('Для переноса размещения свяжитесь с организатором.')}</p>}
        <p role="status" className={saved || checking ? 'text-[11.5px] mt-2' : 'sr-only'}>
          {busy ? t('Сохраняем…') : checking ? t('Проверяем бронь…') : saved ? t('Бронь номера сохранена') : ''}
        </p>
        {failure && <p role="alert" className="text-[11.5px] mt-2" style={{ color: T.accentInk }}>{failure}</p>}
      </section>
    </div>
  )
}

/* ── День свадьбы (фича 009) ─────────────────────────────────────────── */

/** Канун: дата свадьбы минус день, `YYYY-MM-DD`. Календарная арифметика в UTC — пояс тут не участвует. */
function eveOf(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d! - 1)).toISOString().slice(0, 10)
}

/*
 * Самый ранний пояс Земли, UTC+14. Раздел дня решается по поясу места, а
 * `GET /rsvp/{t}` его пока не отдаёт — точный пояс приходит только с ответом
 * `GET /join/{t}/day`. Пока его нет, «канун мог наступить» считается по этому
 * поясу: запрос уходит не раньше чем за сутки с небольшим до кануна, а не
 * месяцами, и без выдумывания пояса за сервер.
 */
const EARLIEST_TZ = 'Etc/GMT-14'

/** «13 июня, 09:00» в поясе места — срок открытия чата дня. */
function formatWhen(iso: string, tz: string): string {
  const locale = getI18nLang() === 'en' ? 'en-GB' : 'ru-RU'
  const opts = { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' } as const
  try {
    return new Intl.DateTimeFormat(locale, { ...opts, timeZone: tz }).format(new Date(iso))
  } catch {
    return new Intl.DateTimeFormat(locale, opts).format(new Date(iso))
  }
}

/*
 * Раздел «День свадьбы» (План §8.8, экран 59; фича 009).
 *
 * Всё — из одного ответа `GET /join/{t}/day`: программа (только блоки «для
 * гостей», время в поясе места), свой стол, свой автобус с перевозчиком,
 * координатор с кнопкой «Позвонить» («не жениху»), дресс-код, адрес с маршрутом
 * и вход в чат дня. Раздел виден с кануна по поясу места: сравниваем
 * календарную дату «сегодня там» с датой свадьбы минус день. До ответа сервера
 * ничего не утверждаем — «стол пока не назначен» появляется только вместе с
 * `table: null` (инвариант 13), а отказ показан словами с «Повторить», как у
 * соседних блоков.
 */
function GuestDayOfflineView({ copy }: { copy: GuestDayCopy }) {
  return (
    <main className="min-h-dvh px-6 py-10 max-w-lg mx-auto">
      <h1 className="font-serif-d text-[24px]">{t('День свадьбы')}</h1>
      <div role="status" className="card-s rounded-[20px] p-4 mt-4 text-[12px] leading-relaxed">
        <p className="font-semibold">{t('Офлайн-копия')}</p>
        <p className="mt-1">{t('Актуальность и доступ не проверены.')}</p>
        <p className="mt-2">{t('Время снимка на сервере')}: <span className="break-all">{copy.capturedAt}</span></p>
        <p>{t('Версия программы')}: <span className="break-all">{copy.sourceVersion}</span></p>
        <p className="mt-2">{t('Только сохранённая основная программа. Ответы и чат доступны после проверки связи и доступа.')}</p>
      </div>
      <h2 className="text-[13px] font-semibold mt-6">{t('Программа')}</h2>
      {copy.timeline.length ? <ul className="mt-3 space-y-3">
        {copy.timeline.map(block => <li key={block.id} className="flex gap-3 text-[13px]">
          <b className="tabular shrink-0">{block.startsAt ? formatTime(block.startsAt, copy.tz) : '—'}</b>
          <span className="min-w-0"><span>{block.name}</span>{block.location && <span className="block text-[12px] text-[var(--soft)]">{block.location}</span>}</span>
        </li>)}
      </ul> : <p className="text-[12px] text-[var(--soft)] mt-3">{t('Программу для гостей пара ещё не открыла')}</p>}
    </main>
  )
}

function GuestDay({ q, address, now, T, shadow }: { q: AsyncData<Awaited<ReturnType<typeof getGuestDay>>>; address: string; now: number; T: Theme; shadow: string }) {
  const nav = useNavigate()
  const disp = T.serif ? 'font-serif-d' : ''
  if (q.error) return <GuestBlockError title={t('День свадьбы')} error={q.error} onRetry={q.reload} T={T} shadow={shadow} />
  const day = q.data
  if (!day) {
    if (!q.loading) return null
    return (
      <div className="px-6 mt-12 relative z-10">
        <div className="rounded-[24px] p-5" style={{ background: T.card, boxShadow: shadow }}>
          <p className="text-[11px] font-semibold">{t('День свадьбы')}</p>
          <p role="status" className="text-[11.5px] mt-2" style={{ color: T.softInk }}>{t('Загружаем…')}</p>
        </div>
      </div>
    )
  }
  /* Без даты кануна не бывает; до кануна по поясу места раздела нет — как раньше. */
  const tz = day.tz
  if (!day.date || !tz || todayIn(tz, now) < eveOf(day.date)) return null

  const palette = day.dressCode ? dressPalettes.find(x => x.id === day.dressCode) : undefined
  const closesAt = day.chat.closesAt ? Date.parse(day.chat.closesAt) : NaN
  const coordinatorPhone = day.coordinator?.phone?.replace(/[^+\d]/g, '')
  return (
    <div className="px-6 mt-12 relative z-10 rv rv-scale">
      <div className="rounded-[28px] p-6 relative overflow-hidden" style={{ background: T.card, boxShadow: shadow }}>
        <div className="absolute inset-x-0 top-0 h-1.5" style={{ background: T.accentGrad }} />
        <h2 className={cn('text-[24px] text-center', disp)}>{t('День свадьбы')}</h2>

        {!day.planB && <ArrivalDetails arrival={day.arrival} />}

        {day.planB && (
          <div className="mt-4 space-y-1 rounded-xl border border-current p-3 text-[12.5px]" style={{ color: T.softInk, borderColor: T.soft }}>
            <p className="font-semibold" style={{ color: T.accentInk }}>{t('План Б включён')}</p>
            {address ? <p className="break-words">{t('Новая точка сбора')} · {address}</p>
              : <p>{t('Уточните детали у организаторов.')}</p>}
          </div>
        )}

        <p className="text-[11px] font-semibold flex items-center gap-1.5 mt-5"><Clock3 size={12} style={{ color: T.accent }} />{t('Программа')}</p>
        {day.timeline.length ? (
          <ul className="mt-2 space-y-2">
            {day.timeline.map(e => (
              <li key={e.id} className="flex gap-3 text-[12.5px]">
                <b className="tabular shrink-0 w-[46px]" style={{ color: T.accentInk }}>{e.startsAt ? formatTime(e.startsAt, tz) : '—'}</b>
                <span className="min-w-0">
                  <span className="font-medium">{e.name}</span>
                  {e.location && <span className="block text-[10.5px]" style={{ color: T.softInk }}>{e.location}</span>}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          /* Пустой список — ответ сервера, а не его отсутствие: пара ещё не
             открыла гостям ни одного блока. */
          <p className="text-[11.5px] mt-2" style={{ color: T.softInk }}>{t('Программу для гостей пара ещё не открыла')}</p>
        )}

        <p className="text-[12.5px] mt-5 flex items-center gap-1.5">
          <Armchair size={12} style={{ color: T.accent }} />
          {day.table ? <span>{t('Ваш стол:')} <b>{day.table.name}</b></span> : <span style={{ color: T.softInk }}>{t('стол пока не назначен')}</span>}
        </p>
        <p className="text-[12.5px] mt-2 flex items-center gap-1.5">
          <Bus size={12} style={{ color: T.accent }} />
          {day.bus
            ? <span>{t('Ваш автобус:')} <b>{[day.bus.name, day.bus.time, day.bus.carrier].filter(Boolean).join(' · ')}</b></span>
            /* Записаться можно ниже, в блоке трансфера — туда и ведёт ссылка. */
            : <span style={{ color: T.softInk }}>{t('автобус не выбран')} · <a href="#transfer" className="underline" style={{ color: T.accentInk }}>{t('к трансферу')}</a></span>}
        </p>

        {/* Координатор — тот, кому звонить в день X (План §8.8): телефон приходит
            с кануна, кнопка — прямой `tel:`. Нет координатора — нет блока. */}
        {day.coordinator && (
          <div className="mt-4 flex items-center gap-3">
            <p className="text-[12.5px] flex-1 min-w-0">{t('Координатор:')} <b>{day.coordinator.name}</b></p>
            {coordinatorPhone && /^\+?\d+$/.test(coordinatorPhone) && (
              <a href={`tel:${coordinatorPhone}`} className="press shrink-0 px-4 h-[36px] rounded-full text-[11.5px] font-semibold flex items-center gap-1.5" style={inviteActionStyle(T)}>
                <Phone size={12} />{t('Позвонить')}
              </a>
            )}
          </div>
        )}

        {palette && (
          <p className="text-[12.5px] mt-4">
            {t('Дресс-код:')} <b>{t(palette.name)}</b>
            {day.dressNote && <span className="block text-[10.5px]" style={{ color: T.softInk }}>{day.dressNote}</span>}
          </p>
        )}

        {address && (
          <div className="mt-4 flex items-center gap-3">
            <p className="text-[12.5px] flex-1 min-w-0 flex items-center gap-1.5"><MapPin size={12} style={{ color: T.accent }} />{address}</p>
            <a href={`https://yandex.ru/maps/?text=${encodeURIComponent(address)}`} target="_blank" rel="noopener noreferrer" className="press shrink-0 text-[11.5px] font-semibold underline" style={{ color: T.accentInk }}>{t('Построить маршрут')}</a>
          </div>
        )}

        {/* Окно чата называет сервер (`chat.open`, `opensAt`, `closesAt`): срок —
            его слова в поясе места, а не выдуманные 09:00 на экране. */}
        {day.chat.open ? (
          <button onClick={() => nav('/invite/day-chat')} className="press w-full h-[46px] rounded-full mt-5 text-[13px] font-semibold flex items-center justify-center gap-2" style={inviteActionStyle(T)}>
            <MessageCircle size={15} />{t('Открыть чат дня')}
          </button>
        ) : (
          <p className="text-[11.5px] mt-5 text-center" style={{ color: T.softInk }}>
            {Number.isFinite(closesAt) && now > closesAt
              ? t('Чат дня закрыт — свадьба прошла')
              : day.chat.opensAt ? `${t('Чат дня откроется')} ${formatWhen(day.chat.opensAt, tz)}` : t('Чат дня откроется накануне свадьбы')}
          </p>
        )}
      </div>
    </div>
  )
}
