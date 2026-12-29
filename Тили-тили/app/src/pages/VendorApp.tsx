import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Bell, Check, ChevronRight, MessageCircle, CalendarDays, Plus, Star } from 'lucide-react'
import { Tile, TopBar } from '@/components/chrome'
import { catIcon } from '@/lib/icons'
import { AsyncState, CabinetDenied, num, ready } from '@/components/AsyncState'
import { CityPicker } from '@/components/CityPicker'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { VendorUpdatesCard, type VendorUpdateAcknowledgment } from '@/components/VendorUpdatesCard'
import { VendorResources } from '@/components/VendorResources'
import { VendorCalendarFeed } from '@/components/VendorCalendarFeed'
import { VendorProfileShare } from '@/components/VendorProfileShare'
import { VendorQuickStartCard } from '@/components/VendorQuickStartCard'
import { VendorVerificationApplicant } from '@/components/VendorVerificationApplicant'
import { PortfolioPhotos } from '@/components/PortfolioPhotos'
import { VendorVideoEditor } from '@/components/VendorVideoEditor'
import { ApiError, beginLocalSessionAction, onSessionChanged } from '@/lib/api/client'
import { explainError, useApi } from '@/lib/api/useApi'
import { ARTIST_CATEGORY_ID, artistGenreLabel, artistGenres, type ArtistGenre } from '@/lib/artistProfile'
import { VenueHallEditor } from '@/components/VenueHallPlans'
import {
  ackVendorUpdate,
  addVendorExternalCalendar,
  confirmVendorFreeDates,
  downloadVendorCalendar,
  getVendorCalendar,
  getVendorExternalCalendar,
  getVendorLeads,
  getVendorProfile,
  getVendorReviews,
  getVerificationStatus,
  importVendorCalendar,
  publishVendorProfile,
  getVendorDeals,
  removeVendorExternalCalendar,
  saveVendorProfile,
  setVendorBusy,
  type VendorDraft,
  type VendorDraftPackage,
} from '@/lib/api/vendor'
import { getCategories } from '@/lib/api/catalog'
import { getChats } from '@/lib/api/chats'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { useVendorReturn } from './useVendorReturn'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'
import { cn, currentMonth, plural } from '@/lib/utils'
import { getI18nLang, t } from '@/lib/i18n'
import { fmt, parsePaymentRubles, parseWholeRubles, rub } from '@/lib/money'
import { formatVendorComparisonRate, vendorRateUnits, type VendorComparisonRate } from '@/lib/vendorComparisonRate'
import { formatWeddingDate, monthGrid, monthTitle } from '@/lib/weddingDate'

/*
 * Кабинет подрядчика: дашборд.
 *
 * Экран был витриной целиком: «Елена Смирнова · анкета заполнена на 90%»,
 * семь заявок, двенадцать просмотров в день, рейтинг 4.9 с распределением
 * звёзд, три выдуманных обновления от пар и календарь июня из тридцати клеток
 * в `tt_vendor_busy`. Ни одна цифра не относилась к тому, кто смотрел.
 *
 * Теперь всё приходит с сервера, а чего сервер не считает — того на экране
 * нет. Заполненность и состояние публикации приходят из профиля подрядчика.
 */
export function VendorDashboard() {
  const scope = useLegacySessionKey('vendor-dashboard')
  return <VendorDashboardContent key={scope} />
}

function VendorDashboardContent() {
  const nav = useNavigate()
  const [month, setMonth] = useState(currentMonth)

  const profile = useApi(() => getVendorProfile().catch(noProfile), [])
  const leads = useApi(() => getVendorLeads(), [])
  const reloadProfile = profile.reload, reloadLeads = leads.reload
  const recheck = useCallback(() => { reloadProfile(); reloadLeads() }, [reloadProfile, reloadLeads])
  const online = useLiveAccess(recheck, true)
  const reviews = useApi(() => getVendorReviews(), [])
  const calendar = useApi(async () => online ? {
    month, days: await getVendorCalendar(month), checkedAt: new Date().toISOString(),
  } : null, [month, online])
  /* Переписка с парами (фича 007) — из общего `GET /chats`: сервер отдаёт
     подрядчику его чаты сам. Число непрочитанных — только с ответом. */
  const chats = useApi(() => getChats(), [])

  const p = profile.data
  const leadList = leads.data ?? []
  const reviewList = reviews.data ?? []
  const calendarSnapshot = online && calendar.data?.month === month ? calendar.data : null
  const unread = (chats.data ?? []).reduce((sum, c) => sum + (c.unread ?? 0), 0)

  /* Оценка — серверная, та же, что в каталоге: взвешенная, с затуханием и
     с порогом в три отзыва (`rating: null` до него). Своё среднее по видимым
     отзывам давало «5» от одного гостевого отзыва, пока каталог показывал
     «Новый на платформе» — три разных ответа на один вопрос (ревью D5-17,
     ERR-0012). Null — прочерк, а не ноль (R-178). */
  const rating = p?.rating ?? null
  const newLeads = leadList.filter(l => l.status === 'new').length
  const leadsCurrent = online && ready(profile) && !profile.refreshing && !!p && ready(leads) && !leads.refreshing
  const { region: incomingRegion, row: incomingRow, open: openIncoming } = useVendorReturn('leads', leadsCurrent)
  const firstNew = leadsCurrent && p?.published === true && p.blocked === false
    ? leadList.find(l => l.status === 'new' && l.id) : undefined
  const updateInFlight = useRef(false)
  const [updateAck, setUpdateAck] = useState<VendorUpdateAcknowledgment>({
    pendingId: null, revision: 0, error: null,
  })

  async function acknowledgeUpdate(id: string) {
    if (updateInFlight.current) return
    updateInFlight.current = true
    setUpdateAck(current => ({ ...current, pendingId: id, error: null }))
    let error: string | null = null
    try {
      await ackVendorUpdate(id)
    } catch (failure) {
      error = explainError(failure)
    } finally {
      updateInFlight.current = false
      setUpdateAck(current => ({ pendingId: null, revision: current.revision + 1, error }))
    }
  }

  /* Пока анкета не пришла, кабинет не рисуем: иначе на секунду показываются
     нули и «анкета не опубликована» — то есть неправда о чужом состоянии. */
  if (!ready(profile)) return (
    <div className="pb-28">
      <TopBar title={t('Кабинет подрядчика')} />
      <AsyncState q={profile} forbiddenText={profile.forbiddenText} />
    </div>
  )
  if (!p) return profile.refreshing || !online
    ? <p role="status" className="px-5 py-6 text-sm">{t(online ? 'Проверяем статус анкеты…' : 'Нет связи с сервером')}</p>
    : <VendorNoProfile />

  const leadRow = (l: typeof leadList[number]) => (
    <button type="button" key={l.id} ref={button => incomingRow(l.id, button)} disabled={!leadsCurrent || !l.id}
      onClick={() => openIncoming(l.id, `/vendor-app/leads/${l.id}`)}
      className="press w-full card-s p-4 flex flex-wrap items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">
      <span className="flex-1 basis-36 min-w-0 [overflow-wrap:anywhere]">
        <b className="block text-base">{l.coupleName}</b>
        <span className="block text-sm text-[var(--soft)]">{[l.weddingDate ? formatWeddingDate(l.weddingDate) : t('дата не назначена'), l.city].filter(Boolean).join(' · ')}</span>
      </span>
      {l === firstNew
        ? <span className="rounded-[8px] bg-[var(--primary-action)] px-4 py-3 text-sm font-semibold text-[var(--primary-action-ink)]"><span className="sr-only">{t('Новая')} ·</span>{' '}{t('Ответить')}</span>
        : <span className={cn('text-xs font-semibold px-2.5 py-1.5 rounded-[8px]', LEAD_TILE[l.status ?? ''])}>{t(LEAD_LABEL[l.status ?? ''] ?? '')}</span>}
    </button>
  )

  return (
    <div className="pb-28">
      <TopBar title={p?.name ?? t('Кабинет подрядчика')} sub={p?.city ?? ''} right={
        <div className="flex flex-wrap gap-2">
          <button type="button" ref={button => incomingRow('inbox', button)} onClick={() => openIncoming('inbox', '/vendor-app/notifications')}
            className="press inline-flex min-h-11 items-center gap-2 rounded-[8px] bg-[var(--card)] px-3 text-sm font-semibold">
            <Bell aria-hidden="true" size={17} />{t('Уведомления')}
          </button>
          <button type="button" onClick={() => nav('/vendor-app/profile')} className="press min-h-11 px-4 rounded-[8px] bg-[var(--card)] text-sm font-semibold">{t('Анкета')}</button>
        </div>
      } />
      <div className="px-5 mt-2">
        {firstNew && <div className="mb-4">
          <h2 className="font-serif-d mb-2 text-xl">{t('Новая заявка')}</h2>
          {leadRow(firstNew)}
        </div>}
        <VendorQuickStartCard profile={p} online={online} refreshing={profile.refreshing} />

        {p.id && <VendorProfileShare vendorId={p.id} published={p.published === true} blocked={p.blocked === true} online={online} />}

        {/* Плитки — по своим запросам: анкета пришла, а заявки или календарь
            могли и не прийти. «0 новых заявок» при их отказе — не факт. */}
        <div className="grid grid-cols-3 gap-2.5 mt-3.5 stagger">
          {([
            [num(leads, newLeads), t('новых заявок'), MessageCircle, 'bg-[var(--rose-soft)]'],
            [rating === null ? '—' : String(rating), t('оценка в каталоге'), Star, 'bg-[var(--honey)]'],
            [calendarSnapshot ? String(calendarSnapshot.days.filter(d => d.status === 'busy' || d.status === 'hold').length) : '—', t('занятых дней'), CalendarDays, 'bg-[var(--sage-soft)]'],
          ] as const).map(([v, l, Icon, tile]) => (
            <div key={l} className="card-s p-3.5 text-center fade-up">
              <div className={cn('w-9 h-9 rounded-[12px] mx-auto flex items-center justify-center', tile)}><Icon size={16} className="text-[var(--ink2)]" /></div>
              <b className="text-[19px] block mt-2 tabular">{v}</b>
              <span className="text-[9px] text-[var(--soft)]">{l}</span>
            </div>
          ))}
        </div>

        <button type="button" onClick={() => nav('/vendor-app/offer-requests')} className="press w-full card p-4 mt-3.5 flex items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]">
          <Tile icon="✉️" tile="bg-[var(--blue)]" size={42} />
          <div className="flex-1 min-w-0 break-words [overflow-wrap:anywhere]">
            <b className="text-[13px]">{t('Запросы предложений')}</b>
            <p className="text-xs text-[var(--soft)]">{t('условия пары, ваше предложение или отказ')}</p>
          </div>
          <ChevronRight aria-hidden="true" size={16} className="text-[var(--soft)] shrink-0" />
        </button>

        <button onClick={() => nav('/vendor-app/programs')} className="press w-full card p-4 mt-3.5 flex items-center gap-3 text-left">
          <span aria-hidden="true" className="w-[42px] h-[42px] shrink-0 rounded-xl bg-[var(--sage-soft)] flex items-center justify-center">
            <CalendarDays size={20} className="text-[var(--ink2)]" />
          </span>
          <b className="text-[13px] min-w-0 flex-1 break-words">{t('Программы свадеб')}</b>
          <ChevronRight aria-hidden="true" size={16} className="text-[var(--soft)] shrink-0" />
        </button>

        <VendorUpdatesCard ack={updateAck} onAcknowledge={acknowledgeUpdate} />

        {/* Чаты с парами (фича 007): переписка по заявкам и общие чаты
            забронированных свадеб. Строка состояния — только по ответу
            `GET /chats`: «новых сообщений нет» рядом с лежащим сервером
            подрядчик читает как «никто не написал» (R-178). «Повторить» —
            отдельной кнопкой: вложить её в тап по карточке нельзя. */}
        <div className="card p-4 mt-3.5">
          <button onClick={() => nav('/vendor-app/chats')} className="press w-full flex items-center gap-3 text-left">
            <Tile icon="💬" tile="bg-[var(--peach)]" size={42} />
            <div className="flex-1 min-w-0">
              <b className="text-[13px]">{t('Чаты с парами')}</b>
              <p className="text-xs text-[var(--soft)] break-words [overflow-wrap:anywhere]">
                {chats.loading ? t('Загружаем…')
                  : chats.error ? <span role="alert" className="text-[var(--rose-ink)]">{chats.error}</span>
                  : chats.forbidden ? t('Чаты закрыты для вашей роли')
                  : unread > 0 ? `${unread} ${plural(unread, t('непрочитанное'), t('непрочитанных'), t('непрочитанных'))}`
                  : t('новых сообщений нет')}
              </p>
            </div>
            <ChevronRight size={16} className="text-[var(--soft)]" />
          </button>
          {chats.error && (
            <button type="button" onClick={chats.reload} className="press mt-2 min-h-11 min-w-11 px-2 text-xs font-bold text-[var(--rose-deep)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]">{t('Повторить')}</button>
          )}
        </div>

        <button onClick={() => nav('/vendor-app/reviews')} className="press w-full card p-4 mt-3.5 flex flex-wrap items-center gap-4 text-left">
          <div className="text-center min-w-0 max-w-full">
            <b className="font-serif-d text-[30px] tabular">{rating ?? '—'}</b>
            <p aria-hidden="true" className="text-xs text-[var(--honey-deep)] [overflow-wrap:anywhere]">{rating ? '★'.repeat(Math.round(rating)) : ''}</p>
          </div>
          <div className="min-w-0 flex-[1_1_8rem] break-words [overflow-wrap:anywhere]">
            <b className="text-[13px]">{t('Отзывы')}</b>
            <p className="text-xs text-[var(--soft)]">
              {/* «пока ни одного» — утверждение об отзывах, и без списка его
                  нет: при отказе сервера оно стояло у подрядчика с сотней. */}
              {!ready(reviews)
                ? (reviews.loading ? t('Загружаем…') : t('Отзывы не загрузились'))
                : reviewList.length
                  ? `${reviewList.length} ${plural(reviewList.length, t('отзыв'), t('отзыва'), t('отзывов'))} · ${t('без ответа')} ${reviewList.filter(r => !r.reply).length}`
                  : t('пока ни одного')}
              {/* Отзывы есть, а оценки нет — это порог сервера, и сказать
                  об этом надо здесь же, а не оставлять прочерк без слов. */}
              {ready(reviews) && reviewList.length > 0 && rating === null ? ` · ${t('оценка в каталоге появится с третьего отзыва')}` : ''}
            </p>
          </div>
          <ChevronRight aria-hidden="true" size={16} className="text-[var(--soft)] shrink-0" />
        </button>

        <button type="button" onClick={() => nav('/vendor-app/analytics')} className="press w-full card-s p-4 mt-2.5 flex items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]">
          <Tile icon="📈" tile="bg-[var(--sage-soft)]" size={42} />
          <div className="flex-1 min-w-0 break-words [overflow-wrap:anywhere]">
            <b className="text-[13px]">{t('Аналитика анкеты')}</b>
            <p className="text-xs text-[var(--soft)]">{t('просмотры, заявки, сделки и доход')}</p>
          </div>
          <ChevronRight aria-hidden="true" size={16} className="text-[var(--soft)] shrink-0" />
        </button>

        {/* Настройки кабинета (фича 007) — те же, что у пары, без блоков
            свадьбы. Строка дублирует вкладку навигации нарочно: путь к выходу
            и сессиям должен читаться и с самого дашборда. */}
        <button type="button" onClick={() => nav('/vendor-app/settings')} className="press w-full card-s p-4 mt-2.5 flex items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]">
          <Tile icon="⚙️" tile="bg-[var(--lav)]" size={42} />
          <div className="flex-1 min-w-0 break-words [overflow-wrap:anywhere]">
            <b className="text-[13px]">{t('Настройки')}</b>
            <p className="text-xs text-[var(--soft)]">{t('тема, язык, push, сессии, выход')}</p>
          </div>
          <ChevronRight aria-hidden="true" size={16} className="text-[var(--soft)] shrink-0" />
        </button>

        <VendorCalendar month={month} online={online} calendar={calendar} canConfirm={p.bookingMode !== 'resources'} changeMonth={step => setMonth(value => shiftMonth(value, step))} />

        {p.id && <div className="mt-3.5 min-w-0">
          <Link to="/vendor-app/staff" className="press card mb-3 flex items-center justify-between gap-3 p-4 text-sm font-semibold">
            {t('Команда подрядчика')}
            <ChevronRight size={16} />
          </Link>
          <VendorResources vendorId={p.id} />
        </div>}

        <div ref={incomingRegion} tabIndex={-1} className="flex flex-wrap justify-between items-baseline px-1 mt-6 mb-2">
          <h2 className="font-serif-d text-[19px]">{t('Входящие заявки')}</h2>
          <button type="button" ref={button => incomingRow('orders', button)} onClick={() => openIncoming('orders', '/vendor-app/deals')} className="press min-h-11 text-sm font-semibold text-[var(--sage-deep)]">{t('Сделки →')}</button>
        </div>
        <AsyncState q={leads} forbiddenText={leads.forbiddenText} />
        {!leadList.length && leadsCurrent && (
          <p className="text-[12px] text-[var(--soft)] py-3">{t('Заявок пока нет. Они приходят из каталога, когда пара пишет или бронирует.')}</p>
        )}
        <div className="space-y-2.5 stagger">
          {leadList.filter(l => l !== firstNew).map(leadRow)}
        </div>
      </div>
    </div>
  )
}

/** Подписи и цвета состояний заявки — те же слова, что у сервера. */
const LEAD_LABEL: Record<string, string> = {
  new: 'Новая',
  replied: 'Отвечено',
  hold: 'Держим дату',
  declined: 'Отклонена',
  won: 'Сделка',
}

const LEAD_TILE: Record<string, string> = {
  new: 'grad text-[var(--on-grad)]',
  replied: 'bg-[var(--blue)] text-[var(--blue-ink)]',
  hold: 'bg-[var(--honey)] text-[var(--honey-ink)]',
  declined: 'bg-[var(--track)] text-[var(--track-ink)]',
  won: 'bg-[var(--sage-soft)] text-[var(--sage-ink)]',
}

type VendorCalendarSnapshot = { month: string; days: Awaited<ReturnType<typeof getVendorCalendar>>; checkedAt: string }
const calendarFocus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose)]'

function VendorCalendar({ month, online, calendar, canConfirm, changeMonth }: {
  month: string
  online: boolean
  calendar: ReturnType<typeof useApi<VendorCalendarSnapshot | null>>
  canConfirm: boolean
  changeMonth: (step: number) => void
}) {
  const [writeError, setWriteError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmationDate, setConfirmationDate] = useState('')
  const [externalOpen, setExternalOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const exportPending = useRef(false)
  const writePending = useRef(false)
  const { reload } = calendar
  useEffect(() => {
    if (!online) return
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [online, reload])

  const snapshot = calendar.data?.month === month ? calendar.data : null
  useEffect(() => {
    if (!online || !snapshot) return
    const nextExpiry = Math.min(...snapshot.days.flatMap(day => day.status === 'free' && day.markedAt
      ? [Date.parse(day.markedAt) + 24 * 60 * 60_000] : []))
    if (!Number.isFinite(nextExpiry)) return
    const timeout = window.setTimeout(reload, Math.max(1_000, nextExpiry - Date.now()))
    return () => window.clearTimeout(timeout)
  }, [online, reload, snapshot])

  const { blanks, days } = monthGrid(month)
  const updating = saving || calendar.refreshing
  const byDate = new Map(snapshot?.days.map(day => [day.date, day]))
  const monthDates = Array.from({ length: days }, (_, k) => `${month}-${String(k + 1).padStart(2, '0')}`)
  const confirmableDates = monthDates.filter(date => !byDate.has(date) || byDate.get(date)?.status === 'free')
  const dateToConfirm = confirmableDates.includes(confirmationDate) ? confirmationDate : ''
  const goToMonth = (step: number) => {
    setWriteError(null)
    setConfirmationDate('')
    changeMonth(step)
  }
  const write = async (action: () => Promise<unknown>) => {
    if (writePending.current || !navigator.onLine || !online || calendar.refreshing || !snapshot) return
    writePending.current = true
    setSaving(true)
    setWriteError(null)
    try {
      await action()
      setConfirmationDate('')
    } catch (error) {
      setWriteError(error instanceof ApiError && error.fields.calendar
        ? t('Не удалось прочитать файл календаря ICS')
        : explainError(error))
    } finally {
      reload()
      writePending.current = false
      setSaving(false)
    }
  }

  const download = async () => {
    if (exportPending.current || !navigator.onLine || !online || calendar.refreshing || !snapshot) return
    exportPending.current = true
    setExporting(true)
    setWriteError(null)
    const session = beginLocalSessionAction()
    try {
      const file = await downloadVendorCalendar(month, { assertCurrent: session.assertCurrent })
      session.assertCurrent()
      const objectUrl = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = objectUrl
      link.download = `availability-${month}.ics`
      document.body.appendChild(link)
      try { link.click() } finally {
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000)
      }
    } catch (error) { setWriteError(explainError(error)) }
    finally { session.close(); exportPending.current = false; setExporting(false) }
  }

  return (
    <section aria-label={t('Календарь занятости')} className="card p-4 mt-3.5">
      <div className="flex justify-between items-center gap-2 mb-2.5">
        <button onClick={() => goToMonth(-1)} disabled={saving} className={cn('press h-11 w-11 shrink-0 rounded-full bg-[var(--bg)] text-[12px]', calendarFocus)} aria-label={t('Прошлый месяц')}>‹</button>
        <b role="status" className="min-w-0 flex-1 break-words text-center text-[13px]">{monthTitle(month)}</b>
        <button onClick={() => goToMonth(1)} disabled={saving} className={cn('press h-11 w-11 shrink-0 rounded-full bg-[var(--bg)] text-[12px]', calendarFocus)} aria-label={t('Следующий месяц')}>›</button>
      </div>
      {!online ? <p role="status" className="text-xs text-[var(--soft)]">{t('Календарь недоступен без сети')}</p>
        : !ready(calendar) ? <AsyncState q={calendar} />
        : <>
          {calendar.refreshing && <p role="status" className="text-xs text-[var(--soft)]">{t('Обновляем…')}</p>}
          {snapshot && <>
            <div className="grid grid-cols-7 gap-1 text-center text-[9px] text-[var(--soft)] font-semibold mb-1">
              {[t('Пн'), t('Вт'), t('Ср'), t('Чт'), t('Пт'), t('Сб'), t('Вс')].map(d => <span key={d}>{d}</span>)}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {Array.from({ length: blanks }, (_, k) => <span key={k} />)}
              {monthDates.map((date, k) => {
                const day = byDate.get(date)
                const hold = day?.status === 'hold'
                const busy = day?.status === 'busy'
                const free = !calendar.refreshing && day?.status === 'free'
                const manual = busy && day.source === 'manual'
                const locked = hold || (busy && !manual)
                const editable = canConfirm && !locked
                const status = hold ? t('Предварительная бронь') : manual ? t('Занято вручную')
                  : day?.source === 'ics' ? t('Занято по ICS') : day?.source === 'external' ? t('Занято внешним заказом')
                  : day?.source === 'resource' ? t('Есть бронь ресурсов (UTC)')
                  : busy ? t('Занято сделкой') : free ? t('Свободно по отметке') : t('Доступность неизвестна')
                const action = !editable ? null : manual ? t('Снять отметку занятости') : t('Отметить занятость')
                const label = [formatWeddingDate(date), status, action].filter(Boolean).join(' · ')
                const mark = (busy || free) && day?.markedAt ? `${t('Отметка от')} ${formatCalendarTime(day.markedAt)}` : null
                return (
                  <button key={date} type="button" aria-label={label} title={mark ? `${label} · ${mark}` : label}
                    disabled={!editable} aria-disabled={editable && updating ? true : undefined}
                    onClick={() => { if (!updating) void write(() => setVendorBusy([date], manual ? 'free' : 'busy')) }}
                    className={cn('press aspect-square rounded-lg flex items-center justify-center text-[10px] disabled:opacity-100 aria-disabled:cursor-wait', calendarFocus,
                      hold ? 'bg-[var(--honey)] text-[var(--honey-ink)] font-bold' : busy ? 'grad text-[var(--on-grad)] font-bold' : free ? 'bg-[var(--sage-soft)] text-[var(--sage-ink)] font-bold' : 'bg-[var(--bg)] text-[var(--ink2)]',
                      locked && 'ring-2 ring-[var(--ink)]/15')}>
                    {k + 1}
                  </button>
                )
              })}
            </div>
            <ul className="mt-2.5 flex flex-wrap gap-1.5 text-[10px]">
              <li className="rounded px-1.5 py-0.5 bg-[var(--bg)] text-[var(--ink2)]">{t('Доступность неизвестна')}</li>
              {canConfirm && <li className="rounded px-1.5 py-0.5 bg-[var(--sage-soft)] text-[var(--sage-ink)]">{t('Свободно по отметке')}</li>}
              <li className="rounded px-1.5 py-0.5 bg-[var(--honey)] text-[var(--honey-ink)] ring-1 ring-[var(--ink)]/15">{t('Предварительная бронь')}</li>
              <li className="rounded px-1.5 py-0.5 grad text-[var(--on-grad)]">{t('Занято вручную')}</li>
              <li className="rounded px-1.5 py-0.5 grad text-[var(--on-grad)] ring-1 ring-[var(--ink)]/15">{t('Занято сделкой')}</li>
              {snapshot.days.some(day => day.source === 'ics' || day.source === 'external') &&
                <li className="rounded px-1.5 py-0.5 grad text-[var(--on-grad)] ring-1 ring-[var(--ink)]/15">{t('Внешняя занятость')}</li>}
              {snapshot.days.some(day => day.source === 'resource') &&
                <li className="rounded px-1.5 py-0.5 grad text-[var(--on-grad)] ring-1 ring-[var(--ink)]/15">{t('Есть бронь ресурсов (UTC)')}</li>}
            </ul>
            {canConfirm && <p className="text-[10px] text-[var(--soft2)] mt-2">{t('Нажмите на дату, чтобы поставить или снять ручную отметку занятости.')}</p>}
            <p className="text-[10px] text-[var(--soft2)] mt-2">{t('Календарь проверен')} <time dateTime={snapshot.checkedAt}>{formatCalendarTime(snapshot.checkedAt)}</time></p>
            <button type="button" className="press rounded-lg mt-2 px-3 py-2 bg-[var(--bg)] text-xs font-semibold disabled:opacity-50"
              disabled={exporting || saving || calendar.refreshing} onClick={() => void download()}>{t('Скачать занятость в ICS')}</button>
            <VendorCalendarFeed disabled={saving || calendar.refreshing} />
            {canConfirm && confirmableDates.length > 0 && <form className="mt-3" onSubmit={e => {
              e.preventDefault()
              if (dateToConfirm) void write(() => confirmVendorFreeDates([dateToConfirm]))
            }}>
              <label className="block text-xs font-semibold">
                {t('Свободная дата')}
                <select className="block w-full rounded-lg bg-[var(--bg)] p-2 mt-1" value={dateToConfirm}
                  disabled={saving || calendar.refreshing} onChange={e => setConfirmationDate(e.target.value)}>
                  <option value="">{t('Выберите дату')}</option>
                  {confirmableDates.map(date => <option key={date} value={date}>{formatWeddingDate(date)}</option>)}
                </select>
              </label>
              <button type="submit" className="press rounded-lg mt-2 px-3 py-2 bg-[var(--sage-soft)] text-[var(--sage-ink)] text-xs font-semibold disabled:opacity-50"
                disabled={!dateToConfirm || saving || calendar.refreshing}>{t('Подтвердить на 24 часа')}</button>
            </form>}
            <details className="mt-4" onToggle={event => setExternalOpen(event.currentTarget.open)}>
              <summary className={cn('cursor-pointer text-xs font-semibold', calendarFocus)}>{t('Внешняя занятость')}</summary>
              {externalOpen && <VendorExternalCalendar disabled={saving || calendar.refreshing} write={write} />}
            </details>
          </>}
        </>}
      {writeError && <p role="alert" className="text-[11px] text-[var(--rose-ink)] mt-2">{writeError}</p>}
    </section>
  )
}

function VendorExternalCalendar({ disabled, write }: {
  disabled: boolean
  write: (action: () => Promise<unknown>) => Promise<void>
}) {
  const [zone, setZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
  const [file, setFile] = useState<File | null>(null)
  const [fileInputVersion, setFileInputVersion] = useState(0)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [remove, setRemove] = useState<{ start: string; end: string } | null>(null)
  const [imported, setImported] = useState<number | null>(null)
  const externalRegion = useRef<HTMLDivElement>(null)
  const orders = useApi(getVendorExternalCalendar, [])
  const { reload } = orders
  useEffect(() => {
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])
  const waiting = disabled || orders.refreshing
  const periods = ready(orders) && !orders.refreshing ? orders.data : null
  const inputClass = cn('block w-full min-w-0 rounded-lg bg-[var(--bg)] p-2 mt-1', calendarFocus)
  const buttonClass = cn('press rounded-lg px-3 py-2 bg-[var(--sage-soft)] text-[var(--sage-ink)] text-xs font-semibold disabled:opacity-50 aria-disabled:opacity-50', calendarFocus)
  const zoneValue = zone.trim()

  if (!ready(orders)) return <AsyncState q={orders} forbiddenText={orders.forbiddenText} />

  return (
    <div ref={externalRegion} role="region" aria-label={t('Внешняя занятость')} tabIndex={-1} className={cn('mt-2 space-y-3 text-xs', calendarFocus)}>
      {orders.refreshing && <p role="status">{t('Проверяем доступ…')}</p>}
      <label className="block">{t('Часовой пояс внешнего календаря')}
        <input className={inputClass} value={zone} onChange={e => setZone(e.target.value)} maxLength={100} disabled={waiting} />
      </label>
      <form className="space-y-2" onSubmit={e => {
        e.preventDefault()
        if (waiting || !file || !zoneValue) return
        setImported(null)
        void write(async () => {
          if (file.size > 256 * 1024) throw new Error(t('Файл календаря больше 256 КБ'))
          const session = beginLocalSessionAction()
          try {
            const calendar = await file.text()
            session.assertCurrent()
            const result = await importVendorCalendar(calendar, zoneValue, { assertCurrent: session.assertCurrent })
            session.assertCurrent()
            setImported(result.count)
            setFile(null)
            setFileInputVersion(version => version + 1)
          } finally { session.close() }
        })
      }}>
        <label className="block">{t('Файл календаря ICS')}
          <input key={fileInputVersion} type="file" accept=".ics,text/calendar" className={inputClass} disabled={waiting}
            onChange={e => { setFile(e.target.files?.[0] ?? null); setImported(null) }} />
        </label>
        <p className="text-[var(--soft)]">{t('Импорт заменит занятость из предыдущего файла. Поддерживаются отдельные события целых дней и события с часовым поясом.')}</p>
        <button className={buttonClass} type="submit" aria-disabled={waiting || !file || !zoneValue}>{t('Импортировать ICS')}</button>
        <p role="status" className={cn('empty:sr-only', orders.refreshing && 'sr-only')}>
          {imported !== null ? `${t('Интервалов в импорте')} ${imported}` : null}
        </p>
      </form>
      <form className="space-y-2" onSubmit={e => {
        e.preventDefault()
        if (waiting || !start || end <= start || !zoneValue) return
        void write(async () => {
          await addVendorExternalCalendar([{ start, end }], zoneValue)
          setStart('')
          setEnd('')
          orders.reload()
        })
      }}>
        <div className="grid grid-cols-2 gap-2">
          <label className="min-w-0">{t('Начало внешнего заказа')}
            <input type="date" className={inputClass} value={start} onChange={e => setStart(e.target.value)} disabled={waiting} />
          </label>
          <label className="min-w-0">{t('Первый день после заказа')}
            <input type="date" className={inputClass} value={end} onChange={e => setEnd(e.target.value)} disabled={waiting} />
          </label>
        </div>
        <button className={buttonClass} type="submit" aria-disabled={waiting || !start || end <= start || !zoneValue}>{t('Добавить внешний заказ')}</button>
      </form>
      {periods?.length ? (
        <ul className="space-y-2">
          {periods.map(period => {
            const confirming = remove?.start === period.start && remove?.end === period.end
            const label = `${formatWeddingDate(period.start)} → ${formatWeddingDate(period.end)}`
            return <li key={period.start + period.end} className="flex flex-wrap items-center justify-between gap-2">
              <span>{label}</span>
              <button type="button" className={buttonClass} aria-disabled={waiting} aria-label={`${t(confirming ? 'Подтвердить удаление интервала' : 'Убрать внешний заказ')} · ${label}`}
                onClick={event => {
                  if (waiting) return
                  if (!confirming) { setRemove(period); return }
                  const trigger = event.currentTarget
                  void write(async () => {
                    await removeVendorExternalCalendar(period.start, period.end)
                    if (document.activeElement === trigger) externalRegion.current?.focus()
                    setRemove(null)
                    orders.reload()
                  })
                }}>{t(confirming ? 'Подтвердить удаление интервала' : 'Убрать внешний заказ')}</button>
            </li>
          })}
        </ul>
      ) : null}
    </div>
  )
}

function formatCalendarTime(iso: string): string {
  return new Intl.DateTimeFormat(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso))
}

/** `2027-06` ± месяц. Без библиотеки: нужен один сдвиг, а не арифметика дат. */
function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

/**
 * Анкеты ещё нет.
 *
 * 404 на своей анкете — не ошибка, а состояние: подрядчик только зашёл.
 * Показывать ему пустой кабинет с нулями значит делать вид, что анкета есть.
 */
function VendorNoProfile() {
  const nav = useNavigate()
  return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      <p className="font-serif-d text-[22px]">{t('Анкеты ещё нет')}</p>
      <p className="text-[12.5px] text-[var(--soft)] mt-3 leading-relaxed">
        {t('Заполните её — категория, город, пакеты и цены. После публикации вы появитесь в каталоге и в фильтре «свободен на дату».')}
      </p>
      <button type="button" onClick={() => nav('/vendor-app/profile')} className="press w-full min-h-[52px] rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] font-semibold text-base mt-6">{t('Заполнить анкету')}</button>
    </div>
  )
}

/** 404 на своей анкете — «её ещё нет», а не поломка. Остальные ошибки летят дальше. */
const noProfile = (e: unknown) => {
  if (e instanceof ApiError && e.status === 404) return null
  throw e
}

/** Пакет черновика: `key` — только для экрана (строка списка, перенос id из ответа), на сервер не уходит. */
type DraftPackage = VendorDraftPackage & { key: string }
type WizardDraft = Omit<VendorDraft, 'packages'> & { packages: DraftPackage[] }
type ArtistDraftChanges = Pick<VendorDraft, 'artistGenre' | 'artistSetDuration' | 'artistRider'>
type ProfileSave = {
  form: WizardDraft
  draft: WizardDraft
  artistChanges: ArtistDraftChanges
  priceText: string | null
  confirmRights: boolean
  expectedRevision: string | null
}

/* Ключ нового пакета — счётчиком и только из обработчика (чистота рендера, инвариант 4). */
let draftSeq = 0
const newDraftKey = () => `new-${++draftSeq}`

/** «Что входит» — по пункту в строке, пустые строки не пункты. Пределы — как у сервера (`routes/vendor.ts`). */
const parseIncludes = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean)
const INCLUDES_MAX = 40
const INCLUDE_MAX_LEN = 200

/** Цена пакета в поле формы — как её вводят: целые рубли; копейки (пакет заведён вне мастера) — как есть. */
const priceText = (price: number | null) =>
  price === null ? '' : price % 100 === 0 ? String(price / 100) : (price / 100).toFixed(2).replace('.', ',')

/*
 * Мастер анкеты.
 *
 * Прежний мастер ничего не сохранял: имя, опыт и рассказ о себе стояли в
 * разметке константами («Елена Смирнова», «5 лет · 120+ свадеб»), категория
 * выбиралась из шести эмодзи, пакеты жили в состоянии экрана, календарь — в
 * `tt_vendor_busy`, а «Опубликовать» переключал локальный флаг. Подрядчик
 * заполнял анкету, видел «Опубликовано» и не попадал никуда.
 *
 * Теперь каждый шаг — это поля настоящей анкеты, а «Опубликовать» уходит в
 * `POST /vendor/profile/publish` и ставит анкету в каталог.
 */
export function VendorProfileWizard() {
  const scope = useLegacySessionKey('vendor-profile-wizard')
  return <ScopedVendorProfileWizard key={scope} />
}

function ScopedVendorProfileWizard() {
  const origin = useRef<ReturnType<typeof beginLocalSessionAction> | null>(null)
  const pendingSave = useRef<ProfileSave | null>(null)
  const [sessionChanged, setSessionChanged] = useState(false)
  const [rightsConfirmed, setRightsConfirmed] = useState(false)
  const assertCurrent = () => {
    if (!origin.current) throw new Error('Inactive profile')
    origin.current.assertCurrent()
  }
  useEffect(() => {
    const gate = beginLocalSessionAction(); origin.current = gate
    const stop = onSessionChanged(() => { setSessionChanged(true); setRightsConfirmed(false) })
    return () => { gate.close(); origin.current = null; stop() }
  }, [])
  const nav = useNavigate()
  const [step, setStep] = useState(0)
  const stepHeader = useRef<HTMLDivElement>(null)
  const previousStep = useRef(step)
  useLayoutEffect(() => {
    if (step === previousStep.current) return
    previousStep.current = step
    stepHeader.current?.focus({ preventScroll: true })
    stepHeader.current?.scrollIntoView?.({ block: 'start', behavior: 'instant' })
  }, [step])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [needsReload, setNeedsReload] = useState(false)
  const [publishedNow, setPublishedNow] = useState(false)

  const profile = useApi(() => getVendorProfile().catch(noProfile), [])
  const [loadedProfile, setLoadedProfile] = useState<typeof profile.data | undefined>(undefined)
  const cats = useApi(() => getCategories(), [])

  /* Поля заполняются ответом сервера один раз — дальше ими владеет форма.
     Без этого каждое перечитывание анкеты затирало бы то, что человек печатает. */
  const [form, setForm] = useState<WizardDraft | null>(null)
  const [artistChanges, setArtistChanges] = useState<ArtistDraftChanges>({})
  /* Сырая строка нужна только после правки поля: иначе `1500,50` сразу
     превращалось в 150050 и уже выглядело валидными рублями. `null` значит,
     что серверное значение не трогали — в том числе цену с копейками. */
  const [priceFromDraft, setPriceFromDraft] = useState<string | null>(null)
  const p = loadedProfile === undefined ? profile.data : loadedProfile
  if (!sessionChanged && form === null && ready(profile)) {
    setForm({
      name: p?.name ?? '',
      categoryId: p?.categoryId ?? '',
      /* Регион приходит отдельным полем: в `city` только название, а
         справочник различает одноимённые города по региону. Без него правка
         анкеты падала с «городом не найден». */
      city: { name: p?.city ?? '', ...(p?.cityRegion ? { region: p.cityRegion } : {}) },
      about: p?.about ?? '',
      phone: p?.phone ?? '',
      priceFrom: p?.priceFrom?.amount,
      artistGenre: p?.artistGenre,
      artistSetDuration: p?.artistSetDuration,
      artistRider: p?.artistRider,
      /* Цена пакета — число, которое назвал подрядчик. Пакет без цены (заведён
         вне мастера) остаётся без цены: `?? 0` делал из него «0 ₽» в каталоге
         при первом же «Далее» (ERR-0281, R-281). `id` и состав — с сервера:
         без них «Далее» заводил пакеты заново и стирал, что в них входит, а
         брони теряли пакет (019, FR-006, ERR-0318). */
      packages: (p?.packages ?? []).map(x => ({
        key: x.id, id: x.id, name: x.name, price: x.price?.amount ?? null,
        includes: x.includes, comparisonRate: x.comparisonRate,
      })),
      /* Права на фото и согласие снятых (152-ФЗ, план бэкенда §7): подтверждение
         одноразовое — уже данное сервер помнит, и галочка не спрашивается заново. */
      mediaRights: !!p?.mediaRights,
    })
  }

  const [cityPick, setCityPick] = useState(false)
  /* Форма пакета: `null` — закрыта, `'new'` — новый пакет, иначе `key` правимого. Правка —
     тот же пакет с тем же id: брони называют его и после правки (019, FR-006). */
  const [pkgForm, setPkgForm] = useState<string | null>(null)
  const [pkgOpener, setPkgOpener] = useState('new')
  const pkgFocus = useInlineFormFocus(pkgForm !== null && step === 2, pkgForm)
  const [pkgName, setPkgName] = useState('')
  const [pkgPrice, setPkgPrice] = useState('')
  const [pkgRateAmount, setPkgRateAmount] = useState('')
  const [pkgRateUnit, setPkgRateUnit] = useState<VendorComparisonRate['unit'] | ''>('')
  const [pkgIncludes, setPkgIncludes] = useState('')

  const steps = [t('Категория'), t('О себе'), t('Услуги и цены'), t('Портфолио'), t('Публикация')]
  const stepTitle = `${t('Шаг ')}${step + 1}${t(' из 5 · ')}${steps[step]}`
  const savedPackages = p?.packages ?? []
  const changedPackages = form?.packages.filter(pkg => {
    const saved = savedPackages.find(item => item.id === pkg.id)
    return !saved || pkg.name !== saved.name || pkg.price !== (saved.price?.amount ?? null) ||
      pkg.comparisonRate?.amount !== saved.comparisonRate?.amount || pkg.comparisonRate?.unit !== saved.comparisonRate?.unit ||
      pkg.includes.length !== saved.includes.length || pkg.includes.some((line, lineIndex) => line !== saved.includes[lineIndex])
  }) ?? []
  const removedPackages = savedPackages.filter(saved => form && !form.packages.some(pkg => pkg.id === saved.id))
  const packagesChanged = changedPackages.length > 0 || removedPackages.length > 0
  const draftChanged = form && (packagesChanged || form.categoryId !== (p?.categoryId ?? '') ||
    form.name.trim() !== (p?.name ?? '') || form.city.name !== (p?.city ?? '') ||
    (form.city.region ?? '') !== (p?.cityRegion ?? '') || (form.about ?? '').trim() !== (p?.about ?? '') ||
    (form.phone ?? '').trim() !== (p?.phone ?? '') || (priceFromDraft !== null && priceFromDraft !== priceText(p?.priceFrom?.amount ?? null)) ||
    Object.values(artistChanges).some(value => value !== undefined))
  const set = (patch: Partial<WizardDraft>) => setForm(f => (f ? { ...f, ...patch } : f))

  /* После заполнения основных полей сохраняем данные при каждом переходе,
     чтобы черновик пережил закрытие вкладки. */
  const saveAnd = (next: () => void | Promise<void>, confirmRights = false) => void (async () => {
    if (!form || sessionChanged || busy || needsReload) return
    try { assertCurrent() } catch { return }
    if (step === 0 && !p) {
      if (!form.categoryId) {
        setErr(t('Выберите категорию'))
        return
      }
      setErr(null)
      setStep(1)
      return
    }
    if (!form.name.trim() || !form.categoryId || !form.city.name) {
      setErr(t('Имя, категория и город обязательны — без них анкету не показать паре'))
      setStep(form.categoryId ? 1 : 0)
      return
    }
    const submittedPriceText = priceFromDraft
    const parsedPrice = submittedPriceText === null || !submittedPriceText.trim()
      ? null
      : parseWholeRubles(submittedPriceText)
    if (submittedPriceText !== null && submittedPriceText.trim() && parsedPrice === null) {
      setErr(t('Введите цену «от» целым числом рублей, например 150 000'))
      setStep(2)
      return
    }
    const submittedForm: WizardDraft = { ...form,
      ...(submittedPriceText === null ? {} : { priceFrom: parsedPrice === null ? undefined : rub(parsedPrice) }),
      ...(confirmRights ? { mediaRights: true } : {}),
    }
    const previous = pendingSave.current
    const submission = previous ?? {
      form, draft: submittedForm, artistChanges, priceText: submittedPriceText,
      confirmRights, expectedRevision: p ? p.profileRevision : null,
    }
    pendingSave.current = submission
    setBusy(true)
    setErr(null)
    try {
      const sent = submission.draft.packages
      const saved = await saveVendorProfile({
        ...submission.draft,
        artistGenre: submission.artistChanges.artistGenre,
        artistSetDuration: submission.artistChanges.artistSetDuration,
        artistRider: submission.artistChanges.artistRider,
      }, { assertCurrent, expectedRevision: submission.expectedRevision })
      assertCurrent()
      pendingSave.current = null
      setLoadedProfile(saved)
      /* id новых пакетов — из ответа, по месту в списке: сервер пишет пакеты в присланном
         порядке и читает ответ в той же транзакции (019, FR-006). Без переноса следующий шаг
         прислал бы пакет снова без id — сервер завёл бы его заново, а только что созданный
         удалил. Перенос — по `key`, а не по месту в черновике: пока шёл запрос, пакет могли
         добавить, убрать или поправить. */
      const got = saved.packages ?? []
      const ids = got.length === sent.length ? new Map(sent.map((pkg, i) => [pkg.key, got[i]!.id])) : null
      setForm(f => f && {
        ...f,
        mediaRights: saved.mediaRights,
        artistGenre: saved.artistGenre,
        artistSetDuration: saved.artistSetDuration,
        artistRider: saved.artistRider,
        /* После правки берём каноническое значение из того же ответа, а не из
           ввода: пустое/нулевое поле сервер хранит как `null`, не как 0 ₽. */
        ...(submission.priceText === null ? {} : { priceFrom: saved.priceFrom?.amount }),
        packages: ids
          ? f.packages.map(pkg => (pkg.id || !ids.has(pkg.key) ? pkg : { ...pkg, id: ids.get(pkg.key) }))
          : f.packages,
      })
      setArtistChanges(current => current === submission.artistChanges ? {} : current)
      if (submission.priceText !== null) {
        setPriceFromDraft(current => current === submission.priceText ? null : current)
      }
      if (previous && (submission.form !== form || submission.artistChanges !== artistChanges ||
        submission.priceText !== submittedPriceText || submission.confirmRights !== confirmRights)) {
        setErr(t('Предыдущее сохранение подтверждено. Нажмите ещё раз, чтобы сохранить новые правки.'))
        return
      }
      assertCurrent(); await next(); assertCurrent()
    } catch (e) {
      try {
        assertCurrent()
        if (pendingSave.current === submission && e instanceof ApiError && e.code === 'vendor_profile_revision_conflict') {
          pendingSave.current = null
          setNeedsReload(true)
        } else {
          // Validation rejected this payload. Let the user send the corrected
          // form even if the response to the original invalid write was lost.
          if (e instanceof ApiError && [400, 401, 403, 404, 422].includes(e.status)) pendingSave.current = null
          setErr(explainError(e))
        }
      } catch { /* previous owner */ }
    } finally {
      try { assertCurrent(); setBusy(false) } catch { /* unmounted/switched */ }
    }
  })()

  /* Сохранение и публикация — одна операция для человека, значит и один
     признак занятости: раньше `saveAnd` снимал его, не дождавшись публикации,
     и второе нажатие уходило на сервер. */
  const publish = () => {
    if (!form?.mediaRights) {
      setErr(t('Подтвердите права на фото и видео — без этого анкету не опубликовать'))
      return
    }
    saveAnd(async () => {
      await publishVendorProfile({ assertCurrent })
      assertCurrent()
      setPublishedNow(true)
    })
  }

  const openPkg = (pkg: DraftPackage | null) => {
    setErr(null)
    setPkgOpener(pkg?.key ?? 'new')
    setPkgForm(pkg ? pkg.key : 'new')
    setPkgName(pkg?.name ?? '')
    setPkgPrice(priceText(pkg?.price ?? null))
    setPkgRateAmount(priceText(pkg?.comparisonRate?.amount ?? null))
    setPkgRateUnit(pkg?.comparisonRate?.unit ?? '')
    setPkgIncludes((pkg?.includes ?? []).join('\n'))
  }
  const closePkg = () => { setPkgForm(null); setPkgName(''); setPkgPrice(''); setPkgIncludes('') }

  const reloadSavedProfile = () => void (async () => {
    if (busy || !needsReload) return
    setBusy(true)
    try {
      assertCurrent()
      const latest = await getVendorProfile({ assertCurrent }).catch(noProfile)
      assertCurrent()
      setLoadedProfile(latest)
      setForm(null)
      setArtistChanges({})
      setPriceFromDraft(null)
      setRightsConfirmed(false)
      closePkg()
      setStep(0)
      setNeedsReload(false)
      setErr(null)
    } catch (e) {
      try { assertCurrent(); setErr(explainError(e)) } catch { /* previous owner */ }
    } finally {
      try { assertCurrent(); setBusy(false) } catch { /* unmounted/switched */ }
    }
  })()

  /* Название и цена — обязательны и словами: «Добавить» с пустой или нулевой
     ценой молчал, и подрядчик не узнавал, что пакет не добавлен (F-RL-8-03,
     R-258 — тот же приём, что число мест в автобусе, `Logistics.tsx:139`).
     Цена — строго целые рубли: вырезание нецифр делало из «1500,50» 150 050 ₽
     (тот же класс, что ревью 018, BF-09). Поле цены при правке не трогали —
     цена прежняя: и «не названа», и копейки пакета, заведённого вне мастера;
     выдумывать или округлять её за подрядчика мастер не заставляет. */
  const savePkg = () => {
    if (!form) return
    const editing = form.packages.find(pkg => pkg.key === pkgForm) ?? null
    const name = pkgName.trim()
    const rubles = parseWholeRubles(pkgPrice)
    /* `undefined` — цены нет и не было: отказ. */
    const price: number | null | undefined =
      editing && pkgPrice === priceText(editing.price) ? editing.price
      : rubles !== null && rubles > 0 ? rub(rubles)
      : undefined
    if (!name || price === undefined) {
      setErr(t('Укажите название и цену пакета — целое число рублей больше нуля'))
      return
    }
    const oldRate = editing?.comparisonRate
    const rateAmount = parsePaymentRubles(pkgRateAmount)
    if (pkgRateUnit && rateAmount === null) {
      setErr(t('Укажите ставку больше нуля'))
      return
    }
    const comparisonRate: VendorComparisonRate | null = pkgRateUnit && rateAmount !== null
      ? { amount: rateAmount, currency: 'RUB', unit: pkgRateUnit } : null
    const rateUpdate = comparisonRate || oldRate ? { comparisonRate } : {}
    const includes = parseIncludes(pkgIncludes)
    if (includes.length > INCLUDES_MAX || includes.some(line => line.length > INCLUDE_MAX_LEN)) {
      setErr(t('В составе пакета — до 40 пунктов, каждый до 200 знаков'))
      return
    }
    setErr(null)
    set({
      packages: editing
        ? form.packages.map(pkg => (pkg.key === editing.key ? { ...pkg, name, price, includes, ...rateUpdate } : pkg))
        : [...form.packages, { key: newDraftKey(), name, price, includes, ...rateUpdate }],
    })
    closePkg()
  }
  const removePkg = (key: string) => {
    if (!form) return
    set({ packages: form.packages.filter(pkg => pkg.key !== key) })
    if (pkgForm === key) closePkg()
  }

  if (sessionChanged) return <p className="p-5">{t('Сессия изменилась — откройте анкету заново')}</p>
  if (publishedNow) return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      <div className="w-20 h-20 rounded-full grad flex items-center justify-center pop"><Check size={34} className="text-white" /></div>
      {/* Публикация и правка — разные события. Опубликованной анкете «Анкета
          опубликована!» сообщает о том, чего не происходило. */}
      <h2 className="font-serif-d text-[26px] mt-6">{p?.blocked || p?.published ? t('Изменения сохранены') : t('Анкета опубликована!')}</h2>
      <p className="text-[12.5px] text-[var(--soft)] mt-2.5 leading-relaxed">
        {p?.blocked
          ? t('Анкета остаётся заблокированной — пары её не увидят, пока модератор не снимет блокировку.')
          : p?.published
          ? t('Пары видят анкету в новом виде — обновлять ничего не нужно.')
          : t('Вы в каталоге и в фильтре «свободен на дату». Заявки придут в кабинет.')}
      </p>
      <button onClick={() => nav('/vendor-app')} className="press w-full h-[52px] rounded-full grad text-[var(--on-grad)] font-semibold text-[13.5px] mt-6" style={{ boxShadow: '0 16px 36px -12px rgba(201,138,138,.65)' }}>{t('В кабинет')}</button>
    </div>
  )

  return (
    /* `pb-28`, как у остальных экранов кабинета: с фичи 007 внизу стоит
       таб-бар кабинета, и при `pb-10` кнопка «Далее» / «Опубликовать» на
       телефоне оказывалась под ним — нажатие перехватывала навигация
       (живая проверка 2026-09-18, 390px). */
    <div className="min-h-dvh flex flex-col pb-28">
      <div ref={stepHeader} role="group" aria-label={stepTitle} tabIndex={-1} className="focus-visible:outline-offset-[-2px]">
        <TopBar back title={t('Моя анкета')} sub={stepTitle} fallback="/vendor-app" />
      </div>
      <AsyncState q={profile} />
      {ready(profile) && <section className="mx-5 mt-3 card-s p-4 text-sm">
        <p className="font-semibold">{t(p?.blocked
          ? 'Анкета заблокирована модератором — в каталоге её нет, публикация закрыта'
          : p?.published ? 'Анкета опубликована — вы в каталоге'
          : p ? 'Анкета не опубликована — пары её не видят' : 'Анкета ещё не сохранена')}</p>
        {form && (draftChanged || p) && <p className="mt-1 text-[var(--soft)]" aria-live="polite">
          {t(draftChanged ? 'Изменения ещё в форме' : 'Сохранено в анкете')}
        </p>}
        {p?.id && <Link to="/vendor-app/verification" className="inline-flex min-h-11 items-center font-semibold text-[var(--rose-ink)] underline">
          {t('Верификация')}
        </Link>}
      </section>}
      {p?.moderationReason && !p.published && !p.blocked && (
        <section className="mx-5 mt-3 card-s p-4 text-sm" aria-label={t('Анкета снята с публикации')}>
          <h2 className="font-semibold">{t('Анкета снята с публикации')}</h2>
          <p className="mt-1 whitespace-pre-wrap break-words">{p.moderationReason}</p>
          <p className="mt-2 text-[var(--soft)]">{t('Внесите исправления и опубликуйте анкету снова. Модератор проверит её повторно.')}</p>
        </section>
      )}
      <div className="px-5 mt-2 flex gap-1.5">
        {steps.map((_, k) => <span key={k} className={cn('flex-1 h-1.5 rounded-full', k <= step ? 'grad' : 'bg-[var(--track)]')} />)}
      </div>
      <div key={step} className="flex-1 px-5 mt-5 fade-up">
        {step === 0 && (
          <>
            {/* Категории — те же 35, что в каталоге и в базе. Шесть эмодзи в
                разметке значили, что подрядчик из седьмой категории не мог
                завести анкету вовсе. */}
            <AsyncState q={cats} />
            {p?.categoryId === ARTIST_CATEGORY_ID && form?.categoryId && form.categoryId !== ARTIST_CATEGORY_ID &&
              (p.artistGenre || p.artistSetDuration || p.artistRider) && (
                <p role="status" className="mb-3 text-xs text-[var(--soft)]">{t('При сохранении другой категории сведения о выступлении будут удалены.')}</p>
            )}
            <div className="grid grid-cols-2 gap-2.5">
              {(cats.data ?? []).map(c => {
                const selected = !!c.id && form?.categoryId === c.id
                const Icon = catIcon(c.id ?? '')
                return (
                  <button key={c.id} type="button" aria-pressed={selected}
                    onClick={event => {
                      set({ categoryId: c.id ?? '' })
                      if (!p && !form?.categoryId) event.currentTarget.scrollIntoView?.({ block: 'nearest', behavior: 'instant' })
                    }}
                    className={cn('press card-s scroll-mb-48 flex items-center gap-2 min-h-14 px-3 py-3 text-[13px] font-semibold text-left', selected && '!border-[var(--rose-deep)] !bg-[var(--rose-soft)]')}>
                    <span aria-hidden="true" className="grid w-5 shrink-0 place-items-center">
                      {selected ? <Check size={18} strokeWidth={3} className="text-[var(--rose-ink)]" /> : <Icon size={18} className="text-[var(--ink2)]" />}
                    </span>
                    <span className="min-w-0 [overflow-wrap:anywhere]">{c.title}</span>
                  </button>
                )
              })}
            </div>
          </>
        )}

        {step === 1 && form && (
          <div className="space-y-3">
            {form.categoryId === ARTIST_CATEGORY_ID && (
              <fieldset className="card p-4 space-y-3">
                <legend className="px-1 text-sm font-semibold">{t('Выступление и технические требования')}</legend>
                <p className="text-xs text-[var(--soft)]">{t('Эти поля видны в опубликованной анкете. Укажите только данные о выступлении и требования к площадке.')}</p>
                <label className="block space-y-1 text-xs font-semibold">
                  <span>{t('Жанр')}</span>
                  <select value={(artistChanges.artistGenre === undefined ? form.artistGenre : artistChanges.artistGenre) ?? ''}
                    onChange={e => setArtistChanges(current => ({ ...current, artistGenre: (e.target.value as ArtistGenre | '') || null }))}
                    className="block w-full min-h-11 rounded-xl bg-[var(--bg)] px-3">
                    <option value="">{t('Не указан')}</option>
                    {artistGenres.map(genre => <option key={genre} value={genre}>{artistGenreLabel(genre)}</option>)}
                  </select>
                </label>
                <label className="block space-y-1 text-xs font-semibold">
                  <span>{t('Длительность сета')}</span>
                  <input value={artistChanges.artistSetDuration ?? form.artistSetDuration ?? ''} maxLength={80}
                    onChange={e => setArtistChanges(current => ({ ...current, artistSetDuration: e.target.value }))}
                    className="block w-full min-h-11 rounded-xl bg-[var(--bg)] px-3" />
                </label>
                <label className="block space-y-1 text-xs font-semibold">
                  <span>{t('Технические требования к площадке')}</span>
                  <textarea value={artistChanges.artistRider ?? form.artistRider ?? ''} maxLength={1200} rows={3}
                    onChange={e => setArtistChanges(current => ({ ...current, artistRider: e.target.value }))}
                    className="block w-full rounded-xl bg-[var(--bg)] px-3 py-2" />
                </label>
              </fieldset>
            )}
            <label className="card p-4 block">
              <span className="text-xs tracking-[.14em] uppercase text-[var(--soft)] font-semibold">{t('Имя / бренд')}</span>
              <input value={form.name} onChange={e => set({ name: e.target.value })} placeholder={t('Как вас искать парам')}
                className="w-full mt-1.5 h-11 px-4 rounded-full bg-[var(--bg)] text-[14px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]" />
            </label>
            <label className="card p-4 block">
              <span className="text-xs tracking-[.14em] uppercase text-[var(--soft)] font-semibold">{t('О себе')}</span>
              <textarea value={form.about ?? ''} onChange={e => set({ about: e.target.value })} rows={4} placeholder={t('Стиль, опыт, чем вы отличаетесь')}
                className="w-full mt-1.5 px-4 py-3 rounded-[18px] bg-[var(--bg)] text-[12.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)] resize-none" />
            </label>
            <div className="card p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-xs tracking-[.14em] uppercase text-[var(--soft)] font-semibold">{t('Рабочий телефон')}</span>
                <span className="text-xs text-[var(--soft2)]">{t('Виден парам после брони')}</span>
              </div>
              {/* Телефон — поле анкеты, а не номер входа: заполняя его,
                  подрядчик соглашается показать номер забронировавшей паре. */}
              <input value={form.phone ?? ''} onChange={e => set({ phone: e.target.value })} type="tel" inputMode="tel" aria-label={t('Рабочий телефон')}
                className="w-full mt-1.5 h-11 px-4 rounded-full bg-[var(--bg)] text-[14px] font-medium tabular focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]" />
            </div>
            <button onClick={() => setCityPick(true)} className="press w-full card p-4 flex items-center gap-3 text-left">
              <span className="text-[18px]">📍</span>
              <div className="flex-1">
                <span className="text-xs tracking-[.14em] uppercase text-[var(--soft)] font-semibold block">{t('Город работы')}</span>
                <p className="text-[13.5px] font-medium mt-0.5">{form.city.name || t('не выбран')}</p>
              </div>
              <span className="text-[10.5px] font-bold text-[var(--rose-deep)]">{t('Изменить')}</span>
            </button>
            {cityPick && <CityPicker onClose={() => setCityPick(false)} onPick={c => { set({ city: { name: c.n, region: c.r } }); setCityPick(false) }} />}
          </div>
        )}

        {step === 2 && form && (
          <div className="space-y-3">
            {packagesChanged && <div role="status" className="card-s space-y-1 p-3 text-sm">
              <p>{t('Изменения пакетов пока в форме. Нажмите «Далее», чтобы сохранить их в анкете.')}</p>
              {err && <p className="break-words">{[...changedPackages, ...removedPackages].map(pkg => pkg.name).join(' · ')}</p>}
            </div>}
            <label className="card p-4 block">
              <span className="text-xs tracking-[.14em] uppercase text-[var(--soft)] font-semibold">{t('Цена «от», ₽')}</span>
              <input value={priceFromDraft ?? priceText(form.priceFrom ?? null)} onChange={e => setPriceFromDraft(e.target.value)}
                inputMode="numeric" placeholder={t('С какой суммы начинается работа')}
                className="w-full mt-1.5 h-11 px-4 rounded-full bg-[var(--bg)] text-[14px] font-medium tabular focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]" />
            </label>
            {form.packages.map(pkg => (
              <div key={pkg.key} className="card p-4">
                <div className="flex flex-wrap justify-between items-center gap-2">
                  <b className="text-[13px] flex-[1_1_8rem] min-w-0 break-words [overflow-wrap:anywhere]">{pkg.name}</b>
                  <span className="flex flex-wrap items-center justify-end gap-2.5 min-w-0 max-w-full">
                    <span className="font-serif-d text-[15px] text-[var(--rose-deep)] font-semibold tabular min-w-0 break-words [overflow-wrap:anywhere]">{pkg.price === null ? t('цена не названа') : fmt(pkg.price)}</span>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <button type="button" className="press min-w-11 min-h-11 shrink-0 text-[var(--rose-deep)] text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]"
                          aria-label={`${t('Удалить')} · ${pkg.name}`}>×</button>
                      </AlertDialogTrigger>
                      <AlertDialogContent className="bg-[var(--card)] text-[var(--ink)] border-[var(--line)]">
                        <AlertDialogHeader>
                          <AlertDialogTitle>{t('Удалить?')}</AlertDialogTitle>
                          <AlertDialogDescription className="break-words text-[var(--soft)]">{pkg.name}</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel className="min-h-11 bg-[var(--card)] text-[var(--ink)] border-[var(--line)] hover:bg-[var(--bg)] hover:text-[var(--ink)] dark:bg-[var(--card)] dark:border-[var(--line)] dark:hover:bg-[var(--bg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">{t('Отмена')}</AlertDialogCancel>
                          <AlertDialogAction className="min-h-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]" onClick={() => removePkg(pkg.key)}>{t('Удалить')}</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </span>
                </div>
                {/* Состав — то, что пара сравнивает между кандидатами (019, FR-005). */}
                {pkg.includes.length > 0 && <p className="text-[11px] text-[var(--soft)] mt-1.5 leading-relaxed">{pkg.includes.join(' · ')}</p>}
                {pkg.comparisonRate && <p className="text-xs mt-1.5">{formatVendorComparisonRate(pkg.comparisonRate)}</p>}
                <button ref={pkgOpener === pkg.key ? pkgFocus.triggerRef : undefined} type="button" onClick={() => openPkg(pkg)} className="press min-h-11 min-w-11 px-2 text-xs font-bold text-[var(--rose-deep)] mt-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]" aria-label={`${t('Изменить пакет')} ${pkg.name}`}>{t('Изменить')}</button>
              </div>
            ))}
            {pkgForm !== null ? (
              <div className="card-s p-4 space-y-2.5 fade-up">
                {pkgForm !== 'new' && <p className="text-[10px] tracking-[.14em] uppercase text-[var(--soft)] font-semibold">{t('Правка пакета')}</p>}
                <label className="block text-xs font-semibold">
                  {t('Название пакета')}
                  <input ref={pkgFocus.fieldRef} value={pkgName} onChange={e => setPkgName(e.target.value)} maxLength={120} placeholder={t('Название пакета')} className="mt-1 w-full h-11 px-4 rounded-full bg-[var(--card)] text-[13px] font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]" />
                </label>
                <label className="block text-xs font-semibold">
                  {t('Цена, ₽')}
                  <input value={pkgPrice} onChange={e => setPkgPrice(e.target.value)} inputMode="numeric" placeholder={t('Цена, ₽')} className="mt-1 w-full h-11 px-4 rounded-full bg-[var(--card)] text-[13px] font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]" />
                </label>
                <label className="block text-xs font-semibold">
                  {t('Единица ставки для сравнения')}
                  <select value={pkgRateUnit} onChange={e => setPkgRateUnit(e.target.value as typeof pkgRateUnit)} className="mt-1 w-full min-h-11 px-4 rounded-full bg-[var(--card)] text-sm">
                    <option value="">{t('Без ставки')}</option>
                    <option value="hour">{t(vendorRateUnits.hour)}</option>
                    <option value="shift">{t(vendorRateUnits.shift)}</option>
                  </select>
                </label>
                {pkgRateUnit && <label className="block text-xs font-semibold">
                  {t('Ставка для сравнения, ₽')}
                  <input value={pkgRateAmount} onChange={e => setPkgRateAmount(e.target.value)} inputMode="numeric" className="mt-1 w-full min-h-11 px-4 rounded-full bg-[var(--card)] text-sm" />
                </label>}
                <label className="block text-xs font-semibold">
                  {t('Что входит')}
                  <textarea value={pkgIncludes} onChange={e => setPkgIncludes(e.target.value)} rows={4} placeholder={t('Что входит — по пункту в строке')} aria-label={t('Что входит')}
                    className="mt-1 w-full px-4 py-3 rounded-[18px] bg-[var(--card)] text-[12.5px] font-normal resize-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]" />
                </label>
                <div className="flex gap-2">
                  <button onClick={closePkg} className="press flex-1 h-11 rounded-full bg-[var(--card)] text-[12px] font-semibold text-[var(--soft)]">{t('Отмена')}</button>
                  <button onClick={savePkg} className="press flex-1 h-11 rounded-full bg-[var(--primary-action)] text-[var(--primary-action-ink)] text-[12px] font-bold">{pkgForm === 'new' ? t('Добавить') : t('Сохранить')}</button>
                </div>
              </div>
            ) : (
              <button ref={pkgOpener === 'new' ? pkgFocus.triggerRef : undefined} onClick={() => openPkg(null)} className="press w-full card-s py-4 text-[13px] font-semibold flex items-center justify-center gap-2"><Plus size={15} />{t('Добавить пакет')}</button>
            )}
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3">
            <PortfolioPhotos confirmed={!!p?.mediaRights || rightsConfirmed} confirming={busy}
              onConfirmRights={() => saveAnd(() => setRightsConfirmed(true), true)} legacy={p?.gallery ?? []} />
            {p?.id && <VendorVideoEditor profileId={p.id} confirmed={!!p.mediaRights || rightsConfirmed}
              published={!!p.published} blocked={!!p.blocked} />}
            {p?.id && p.categoryId === 'venue' && form?.categoryId === 'venue' && !p.blocked &&
              <VenueHallEditor profileId={p.id} published={!!p.published} />}
          </div>
        )}

        {step === 4 && form && (
          <div className="space-y-3">
            <div className="card p-4">
              <b className="text-[14px]">{form.name || t('Без имени')}</b>
              <p className="text-[11.5px] text-[var(--soft)] mt-1">
                {(cats.data ?? []).find(c => c.id === form.categoryId)?.title ?? t('категория не выбрана')} · {form.city.name || t('город не выбран')}
              </p>
              {form.priceFrom ? <p className="text-[12px] mt-1.5">{t('от')} <b className="tabular">{fmt(form.priceFrom)}</b></p> : null}
              <p className="text-[11.5px] text-[var(--ink2)] mt-2 leading-relaxed">{form.about || t('Рассказа о себе пока нет')}</p>
            </div>
            {/* Права на публикуемое (152-ФЗ, план бэкенда §7): подтверждение
                уходит в анкету моментом и не спрашивается второй раз. Без него
                публикация закрыта — модерация чужих фото начинается здесь. */}
            {!p?.mediaRights && !rightsConfirmed && (
              <button
                onClick={() => set({ mediaRights: !form.mediaRights })}
                className="press w-full card p-4 flex items-start gap-3 text-left"
                role="checkbox"
                aria-checked={!!form.mediaRights}
                aria-label={t('Подтверждаю права на фото и видео и согласие снятых людей на публикацию')}
              >
                <span className={cn('w-[22px] h-[22px] rounded-[7px] shrink-0 flex items-center justify-center mt-0.5 border-[1.5px]', form.mediaRights ? 'grad border-transparent' : 'border-[var(--line)] bg-[var(--bg)]')}>
                  {form.mediaRights && <Check size={13} className="text-[var(--on-grad)]" />}
                </span>
                <span className="text-[11.5px] text-[var(--ink2)] leading-relaxed">{t('Подтверждаю права на фото и видео и согласие снятых людей на публикацию')}</span>
              </button>
            )}
            {/* Заблокированной анкете публикация закрыта (409): кнопка ниже только
                сохраняет, а причина названа здесь, а не отказом после нажатия. */}
            <p className="text-[11px] text-[var(--soft)] leading-relaxed px-1">
              {p?.blocked ? null : p?.published
                ? t('Анкета уже опубликована. Изменения видны парам сразу после сохранения.')
                : t('После публикации анкета появляется в каталоге сразу, модерация проверит её в течение суток.')}
            </p>
          </div>
        )}
      </div>

      {err && <p role="alert" className="px-5 text-[12px] text-[var(--rose-ink)]">{err}</p>}
      {needsReload && <p role="alert" className="px-5 text-[12px] text-[var(--rose-ink)]">{t('Анкета изменилась. При загрузке сохранённой версии несохранённые правки будут сброшены.')}</p>}
      <div className={cn('px-5 pt-5 space-y-2', step === 0 && !p && form?.categoryId && !needsReload && 'sticky action-bar glass-tab z-20')}>
        <button disabled={busy || !form} onClick={() => needsReload ? reloadSavedProfile() : step === 4 ? (p?.blocked ? saveAnd(() => setPublishedNow(true)) : publish()) : saveAnd(() => setStep(Math.min(4, step + 1)))}
          className="press w-full h-[52px] rounded-full bg-[var(--primary-action)] text-[var(--primary-action-ink)] font-semibold text-[13.5px] flex items-center justify-center gap-2 disabled:opacity-50"
          style={{ boxShadow: '0 16px 36px -12px rgba(201,138,138,.65)' }}>
          {needsReload ? (busy ? t('Загружаем…') : t('Загрузить сохранённую анкету')) : busy ? t('Сохраняем…') : step === 4 ? (p?.blocked || p?.published ? t('Сохранить изменения') : t('Опубликовать анкету ✨')) : t('Далее')} <ChevronRight size={16} />
        </button>
        {step > 0 && <button onClick={() => setStep(step - 1)} className="press w-full h-11 rounded-full bg-[var(--bg)] text-[12.5px] font-semibold text-[var(--soft)]">{t('Назад')}</button>}
      </div>
    </div>
  )
}

/*
 * Сделки подрядчика.
 *
 * Экран показывал три выдуманные пары, «215 000 ₽ ожидается» константой и
 * кнопку «Запросить отзыв у пары», которая только переключала флаг в браузере.
 * Ни одна строка не относилась к тому, кто смотрел.
 *
 * Заявка и сделка — разные вещи: у заявки нет ни суммы, ни мягкой брони.
 * Поэтому здесь только сделки, а заявки живут в кабинете отдельным списком.
 */
export function VendorDeals() {
  const scope = useLegacySessionKey('vendor-deals')
  return <VendorDealsList key={scope} />
}

function VendorDealsList() {
  const capture = useLegacyActionScope('vendor-deals')
  const q = useApi(() => getVendorDeals(capture()), [capture])
  const { region: orderRegion, row: orderRow, open: openOrder } = useVendorReturn('deals', ready(q) && !q.refreshing)
  const items = q.data?.items ?? []
  const expected = q.data?.expected?.amount ?? 0
  const active = items.filter(d => d.state !== 'cancelled' && d.state !== 'done').length

  return (
    <div className="pb-28">
      <TopBar back fallback="/vendor-app" title={t('Сделки')} sub={t('Активные и архив')} />
      {ready(q) && <Link to="/vendor-app/archived-contracts" className="press mx-5 mt-3 flex min-h-11 items-center justify-between card-s px-4 text-[13px] font-semibold">
        {t('Архив договоров')}<ChevronRight size={16} aria-hidden="true" />
      </Link>}
      <AsyncState q={q} denied={<CabinetDenied />} />
      {/* Плитки — только по ответу сервера. «0 ₽ ожидается по сделкам» рядом
          с «Сервер недоступен» подрядчик читает как «денег не будет». */}
      {ready(q) && (
        <div className="px-5 mt-3 grid grid-cols-2 gap-2.5">
          <div className="card-s p-4">
            <b className="font-serif-d text-[20px] tabular block">{fmt(expected)}</b>
            <span className="text-[9.5px] text-[var(--soft)]">{t('ожидается по сделкам')}</span>
            {/* Что это за число: сервер считает остаток — цена минус то, что
                уже пришло платежами, по открытым броням (`booked`,
                `paid_deposit`). Раньше складывалась цена целиком, и сделка с
                внесённым авансом «ожидала» всю сумму (ревью D5-08). */}
            <span className="text-[9.5px] text-[var(--soft2)] block mt-0.5">{t('остаток к оплате по открытым броням')}</span>
          </div>
          <div className="card-s p-4">
            <b className="font-serif-d text-[20px] tabular block">{active}</b>
            <span className="text-[9.5px] text-[var(--soft)]">{t('активных сделок')}</span>
          </div>
          {/* Недоплата по завершённым (`shortfall`, контракт v0.29.0): работа сдана,
              а цена не закрыта платежами. В «ожидается» не входит — это предмет
              спора, а не ожидания (решение владельца, В7). Только с ответом
              сервера: без поля строки нет, а не «0 ₽» (R-178). */}
          {q.data?.shortfall && (
            <div className="card-s p-4 col-span-2">
              <b className="font-serif-d text-[20px] tabular block text-[var(--rose-deep)]">{fmt(q.data.shortfall.amount ?? 0)}</b>
              <span className="text-[9.5px] text-[var(--soft)]">{t('недоплата по завершённым')}</span>
              <span className="text-[9.5px] text-[var(--soft2)] block mt-0.5">{t('работа сдана, а цена не закрыта платежами — в «ожидается» не входит')}</span>
            </div>
          )}
          <p className="col-span-2 text-[10.5px] text-[var(--soft)]">{t('Показаны только платежи, которыми пара поделилась с вами.')}</p>
          {q.data?.amountIncomplete && <p role="status" className="col-span-2 text-[11px] text-[var(--honey-deep)]">{t('Есть оплаты с неизвестной суммой. Итоги рассчитаны только по известным суммам.')}</p>}
        </div>
      )}
      {!items.length && ready(q) && (
        <p className="px-5 mt-4 text-[12px] text-[var(--soft)]">{t('Сделок пока нет. Они появляются, когда пара бронирует вас из каталога.')}</p>
      )}
      <div ref={orderRegion} role="region" aria-label={t('Сделки')} tabIndex={-1} className="px-5 mt-3 space-y-2.5 stagger">
        {items.map(d => (
          /* Строка открывает карточку сделки (План §8.2): журнал, оплаты, договор, чат. */
          <button type="button" key={d.id} ref={button => orderRow(d.id, button)} disabled={!d.id} onClick={() => openOrder(d.id, `/vendor-app/deals/${d.id}`)}
            className="press w-full card-s p-4 flex flex-wrap items-center gap-3 fade-up text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">
            <Tile icon={DEAL_ICON[d.state ?? ''] ?? '💬'} tile="bg-[var(--rose-soft)]" size={44} />
            <div className="flex-1 basis-36 min-w-0 [overflow-wrap:anywhere]">
              <b className="text-base">{d.coupleName}</b>
              <p className="text-sm text-[var(--soft)]">
                {(d.programEvent !== undefined ? d.programEvent?.date : d.weddingDate)
                  ? formatWeddingDate((d.programEvent !== undefined ? d.programEvent?.date : d.weddingDate)!) : t('дата не назначена')}
                {d.price ? <> · <b className="text-[var(--rose-deep)]">{fmt(d.price.amount ?? 0)}</b></> : null}
              </p>
              {d.programEvent && <p className="text-sm text-[var(--ink2)]">{[d.programEvent.name, d.programEvent.timeZone, d.programEvent.location].filter(Boolean).join(' · ')}</p>}
              {/* Что именно продано — пакет с витрины; без пакета строки нет. */}
              {d.packageName && <p className="text-[10.5px] text-[var(--soft)]">{t('Пакет:')} {d.packageName}</p>}
              {!!d.unknownAmountPayments && <p className="text-[10.5px] text-[var(--honey-deep)]">{t('Есть оплаты с неизвестной суммой')}</p>}
              {/* Маршруты для гостей у транспортной сделки (контракт v0.30.0,
                  фича 006): сколько машин и мест готовить. Только счётчики —
                  имён и телефонов гостей перевозчику не отдают (152-ФЗ). Строка
                  есть лишь при непустом `busRoutes`: пустой список и отсутствие
                  поля — не «0 маршрутов» (R-178). */}
              {d.busRoutes && d.busRoutes.length > 0 && (
                <p className="text-[10.5px] text-[var(--soft)] tabular">
                  {t('Маршрутов:')} {d.busRoutes.length} · {t('записалось')} {d.busRoutes.reduce((a, b) => a + (b.taken ?? 0), 0)} {t('из')} {d.busRoutes.reduce((a, b) => a + (b.seats ?? 0), 0)}
                </p>
              )}
              {/* Мягкая бронь — срок, а не подпись: до него пара может
                  подтвердить сделку, после он сгорает сам. */}
              {d.holdUntil && <p className="text-[10px] text-[var(--honey-deep)] mt-0.5">{t('держим до')} {new Date(d.holdUntil).toLocaleString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</p>}
            </div>
            <span className={cn('text-xs font-semibold px-2.5 py-1.5 rounded-[8px] [overflow-wrap:anywhere]', DEAL_TILE[d.state ?? ''] ?? 'bg-[var(--track)] text-[var(--track-ink)]')}>
              {t(d.state === 'candidate' && d.acceptedOffer ? 'Согласование времени и ресурсов' : DEAL_STATE_LABEL[d.state ?? ''] ?? d.state ?? '')}
            </span>
          </button>
        ))}
      </div>
      {/* Кнопка «Запросить отзыв у пары» убрана: пути для такого запроса нет,
          она лишь переключала флаг в браузере. Отзыв пара оставляет сама после
          завершённой сделки — сервер это и проверяет. */}
    </div>
  )
}

const DEAL_STATE_LABEL: Record<string, string> = {
  candidate: 'Не связывались',
  contacted: 'Написали',
  negotiating: 'Переговоры',
  booked: 'Забронировано',
  paid_deposit: 'Аванс получен',
  done: 'Завершена',
  cancelled: 'Отменена',
}

const DEAL_TILE: Record<string, string> = {
  negotiating: 'bg-[var(--lav)] text-[var(--lav-ink)]',
  booked: 'bg-[var(--blue)] text-[var(--blue-ink)]',
  paid_deposit: 'bg-[var(--honey)] text-[var(--honey-ink)]',
  done: 'bg-[var(--sage-soft)] text-[var(--sage-ink)]',
  cancelled: 'bg-[var(--track)] text-[var(--track-ink)]',
}

const DEAL_ICON: Record<string, string> = {
  negotiating: '⏳',
  booked: '💍',
  paid_deposit: '💰',
  done: '✓',
  cancelled: '×',
}

/**
 * Нет анкеты — нет и заявки.
 *
 * `GET /vendor/verification` отвечает 403 подрядчику без анкеты, как и все
 * пути кабинета. Для экрана это «заявок не подавали», а не поломка: 404 —
 * то же самое. Остальные ошибки летят дальше и показываются как ошибки.
 */
const noRequest = (e: unknown) => {
  if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return null
  throw e
}

/** Дата с сервера словами. Пусто — значит сервер её не прислал, и выдумывать нечего. */
function fmtRequestDate(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).format(d)
}

/*
 * Верификация.
 *
 * Галочка «Проверен» зависит от сверки документов. Подача доступна, когда
 * сервер подтвердил свою анкету, подходящий статус и приватное хранилище.
 * В остальных случаях экран показывает статус и требования к документам.
 *
 * Подавший документы раньше видел ровно то же, что и не подававший: галочки
 * нет — и гадай, дошло ли. Теперь состояние заявки приходит с сервера и
 * называется словами. Пока ответа нет, никакого статуса на экране не
 * появляется: «заявок нет» без ответа — такая же выдумка, как ноль (R-178).
 */
export function VendorVerification() {
  const key = useLegacySessionKey('vendor-verification')
  return <VendorVerificationView key={key} />
}

function VendorVerificationView() {
  const nav = useNavigate()
  const capture = useLegacyActionScope('vendor-verification')
  const q = useApi(() => getVendorProfile({ assertCurrent: capture().assertCurrent }).catch(noProfile), [capture])
  const st = useApi(() => getVerificationStatus({ assertCurrent: capture().assertCurrent }).catch(noRequest), [capture])
  const { reload: reloadProfile } = q
  const { reload: reloadStatus } = st
  const recheck = useCallback(() => { reloadProfile(); reloadStatus() }, [reloadProfile, reloadStatus])
  const online = useLiveAccess(recheck, true)
  const [receipt, setReceipt] = useState<{ previous: typeof st.data } | null>(null)
  const receiptStatus = useRef<HTMLParagraphElement>(null)
  const focusReceipt = useRef(false)
  const [kind, setKind] = useState<'passport' | 'ip' | 'company'>('passport')
  // POST confirms pending but does not identify the new request. An older rejection can
  // still arrive after its receipt. A rejection must refer to a later submission.
  const previousSubmission = receipt?.previous?.submittedAt ?? receipt?.previous?.checkedAt
  const rejectedAfterReceipt = st.data?.status === 'rejected' && !!st.data.submittedAt && (
    receipt?.previous?.status === 'none' || (previousSubmission && Date.parse(st.data.submittedAt) > Date.parse(previousSubmission))
  )
  const awaitingReceipt = receipt && st.data?.status !== 'approved' && st.data?.status !== 'pending' && !rejectedAfterReceipt
  const status = awaitingReceipt ? 'pending' : st.data?.status
  const applicantId = (status === 'none' || status === 'rejected') && st.data?.managedUploadEnabled === true
    ? q.data?.id : undefined
  const canSubmit = online && ready(q) && ready(st) && !q.refreshing && !st.refreshing
  /* Галочка и одобренная заявка — одно и то же состояние с двух сторон:
     галочку могли поставить и решением по анкете, без заявки. */
  const proven = q.data?.verified === true || status === 'approved'
  const showVerification = !proven && !st.forbidden && (ready(st) || !!awaitingReceipt)
  const pending = showVerification && status === 'pending'
  const rejected = showVerification && status === 'rejected'
  let resultText = ''
  if (proven) resultText = t('Вы проверены')
  else if (rejected) resultText = [t('Документы не подтверждены'), fmtRequestDate(st.data?.checkedAt)].filter(Boolean).join(' ')
  else if (pending) resultText = st.data?.status === 'pending' && st.data.submittedAt
    ? [t('Заявка на проверке с'), fmtRequestDate(st.data.submittedAt)].join(' ') : t('Заявка на проверке')

  useEffect(() => {
    if (!receipt || !resultText || !focusReceipt.current) return
    focusReceipt.current = false
    if (document.activeElement === document.body && document.hasFocus()) receiptStatus.current?.focus()
  }, [receipt, resultText])

  const aboutVerification = (
    <div className="card p-4">
      <p className="text-[12px] text-[var(--soft)] leading-relaxed">
        {t('Документы уходят только модератору и не публикуются никогда.')}
      </p>
    </div>
  )

  return (
    <div className="pb-28">
      <TopBar back title={t('Верификация')} fallback="/vendor-app" />
      {/* Без `denied`: анкету этот экран читает через `catch(noProfile)` и 404
          ловит сам, до `AsyncState` — отказа по правам здесь не бывает (FL-17). */}
      <AsyncState q={q} />
      {/* Пока анкета не пришла, «пройти верификацию» не предлагаем: без ответа
          «не проверен» — догадка. */}
      {ready(q) && <div className="px-5 mt-3 space-y-3">
        {/* Форма и сведения о заявке появляются после чтения статуса. */}
        {!proven && <AsyncState q={st} />}
        {/* Один элемент результата сохраняет фокус при решении модератора. */}
        <div className={proven ? 'card p-5 text-center' : resultText ? 'card p-4' : 'sr-only'}>
          {proven && <span className="text-[28px]">✓</span>}
          <p ref={receiptStatus} role="status" tabIndex={resultText ? -1 : undefined}
            className={cn(proven ? 'text-[13.5px] font-semibold mt-2' : 'text-[13px] font-semibold',
              rejected && 'text-[var(--rose-ink)]')}>{resultText}</p>
          {proven && status === 'approved' && st.data?.checkedAt && <p className="mt-1 text-sm">{fmtRequestDate(st.data.checkedAt)}</p>}
          {proven && <p className="text-[11.5px] text-[var(--soft)] mt-1.5 leading-relaxed">{t(q.data?.published && !q.data.blocked
            ? 'Галочка видна парам в каталоге. Документы не публикуются никогда.'
            : 'Верификация пройдена. Галочка появится, когда анкета будет видна в каталоге.')}</p>}
          {pending && <p className="text-[11.5px] text-[var(--soft)] leading-relaxed mt-1.5">{t('Решение придёт уведомлением. Документы уходят только модератору и не публикуются никогда.')}</p>}
          {rejected && (
            <>
              <p className="text-[11.5px] text-[var(--soft)] leading-relaxed mt-1.5">{t('Причина — в уведомлениях.')}</p>
              <button onClick={() => nav('/vendor-app/notifications')} className="press w-full h-[44px] rounded-full card-s text-[12.5px] font-semibold mt-3">{t('Открыть уведомления')}</button>
            </>
          )}
        </div>
        {showVerification && !pending && aboutVerification}
        {showVerification && !pending && (applicantId ? (
          <>
            {!canSubmit && <p role="status">{t(online ? 'Проверяем доступ…' : 'Нет связи с сервером')}</p>}
            <VendorVerificationApplicant key={applicantId} vendorId={applicantId} enabled={canSubmit}
              onSubmitted={ownsFocus => {
                focusReceipt.current = ownsFocus
                setReceipt({ previous: st.data })
                reloadStatus()
              }} recheck={recheck} />
          </>
        ) : !q.data?.id ? (
          <div className="card space-y-2 p-4">
            <p className="text-sm">{t('Для проверки документов сначала сохраните анкету.')}</p>
            <Link to="/vendor-app/profile" className="inline-flex min-h-11 items-center font-semibold text-[var(--rose-ink)] underline">
              {t('Заполнить анкету')}
            </Link>
          </div>
        ) : (
          <>
            <div className="card p-4">
              <span className="text-[10px] tracking-[.14em] uppercase text-[var(--soft)] font-semibold">{t('Кто вы')}</span>
              <div className="flex gap-2 mt-2">
                {([['passport', t('Физлицо')], ['ip', t('ИП')], ['company', t('Компания')]] as const).map(([id, label]) => (
                  <button key={id} onClick={() => setKind(id)} className={cn('press flex-1 h-10 rounded-full text-[12px] font-semibold', kind === id ? 'grad text-[var(--on-grad)]' : 'bg-[var(--bg)] text-[var(--soft)]')}>{label}</button>
                ))}
              </div>

            </div>
            <div className="card p-4">
              <p className="text-[13px] font-semibold">{t('Загрузка документов пока не подключена')}</p>
              <p className="text-[11px] text-[var(--soft)] leading-relaxed mt-1">
                {kind === 'passport'
                  ? t('Понадобится разворот паспорта. Файл уйдёт в защищённое хранилище, как только оно будет подключено.')
                  : t('Понадобится выписка из ЕГРЮЛ или ЕГРИП. Файл уйдёт в защищённое хранилище, как только оно будет подключено.')}
              </p>
              {/* Кнопки отправки здесь нет намеренно. Без файла запрос отвечает
                  «не прошёл проверку» — это правда про формат, но ложь про
                  причину: документ отправить некуда, пока нет хранилища.
                  Кнопка, у которой один исход — ошибка, хуже её отсутствия. */}
              <p className="text-[11px] text-[var(--soft2)] mt-3">{t('Отправка появится вместе с хранилищем — тогда же, когда заработает загрузка портфолио.')}</p>
            </div>
          </>
        ))}
      </div>}
    </div>
  )
}
