import { createElement, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type MouseEvent } from 'react'
import { Link, useLocation, useNavigate, useNavigationType, useParams, useSearchParams } from 'react-router'
import { Clapperboard, Wallet, ListChecks, Clock3, Users, FileText, Plus, Send, Download, Armchair, Heart, NotebookPen, Wine, Gift, Camera, Bus, UtensilsCrossed, ShieldCheck, ListPlus, RefreshCw, Pencil, LockKeyhole } from 'lucide-react'
import { contractTemplates } from '@/lib/contractTemplates'
import { fmt } from '@/lib/money'
import type { Slot } from '@/lib/types'
import { useApi, explainError, noWedding, NO_WEDDING } from '@/lib/api/useApi'
import { formatTime, formatWeddingDate, isoAtWeddingTime, shortWeddingDate } from '@/lib/weddingDate'
import { CHECKLIST_PERIODS, checklistStage, shortPreparationPriorities, taskPeriodLabel } from '@/lib/checklistPlan'
import { AsyncState, num, ready } from '@/components/AsyncState'
import { FamilyContributions } from '@/components/FamilyContributions'
import { BudgetCurrencyEstimate } from '@/components/BudgetCurrencyEstimate'
import { getBudget, getDocuments, getGuests, getMembers, getSlots, getTasks, getTimelineSnapshot, getTips, getWedding, getWeddingEvents, getWeddingEventsSnapshot } from '@/lib/api/weddingData'
import { getAlbum, removeAlbumPhoto, setAlbumApproved, setPhotoApproved } from '@/lib/api/gifts'
import { getTeamAlbumImage } from '@/lib/api/album'
import { AlbumTableCardButton } from '@/components/AlbumTableCardButton'
import { AlbumPhotoImage } from '@/components/AlbumPhotoImage'
import { ContractAttachments } from '@/components/ContractAttachments'
import { VenueCostAudit } from '@/components/VenueCostAudit'
import { addBudgetItem, addGuest, addGuestMember, addTask as addTaskApi, autogenTimeline, deleteBudgetItem, deleteGuest, deleteTask, importGuests, patchGuest, patchTask, putTimeline, remindGuests, renameTask, resetBudgetCategoryLimit, setBudgetCategoryLimit, setBudgetItemDealLink, setBudgetReserve, setTaskApplicability, setTaskDone, toTimelineDraft, type GuestImportRow, type TimelineDraft } from '@/lib/api/weddingWrite'
import { decodeGuestFile, GUEST_FILE_MAX_BYTES, guestNameKey, normalizeRuPhone, parseGuestList, prepareGuestCsv, preparePastedGuestList, type GuestListFormat } from '@/lib/guestsImport'
import { listMyWeddings, setBudgetTotal } from '@/lib/api/wedding'
import { getShortlist, removeShortlistCandidate } from '@/lib/api/shortlist'
import { rub } from '@/lib/money'
import { AiTip, Bar, SectionHead, Tile, TopBar } from '@/components/chrome'
import { PrebookedSlotCard } from '@/components/PrebookedSlot'
import { useSlotsForRole, useStore } from '@/lib/store'
import emptyPlanArt from '@/assets/empty-plan-w02.webp'
import { committedTotal } from '@/lib/budget'
import { useBusy } from '@/lib/useBusy'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'
import { catIcon } from '@/lib/icons'
import { cn, copyText, pct, plural } from '@/lib/utils'
import { chatRouteForVendor } from '@/lib/api/chats'
import { VENDOR_CHAT_RESTRICTED, vendorChatRestricted } from '@/lib/vendorChatAccess'
import { ApiError, isAuthorized, newIdempotencyKey } from '@/lib/api/client'
import type { components } from '@/lib/api/schema'
import { getI18nLang, t, key } from '@/lib/i18n'
import { getMe } from '@/lib/api/auth'
import { parseReservePercent, parseWholeRubles } from '@/lib/paymentAmount'
import { TaskPlanningFields, TaskPlanningEditor, type TaskPlanningValue } from '@/components/TaskPlanning'
import { OfferRequestComposer } from '@/components/OfferRequestComposer'
import { OfferAcceptance } from '@/components/OfferAcceptance'
import { OfferSummary } from '@/components/OfferSummary'
import { TimelinePlanningEditor, type TimelineChoice } from '@/components/TimelinePlanning'
import type { TimelineRepairTarget } from '@/components/WeddingDateChange'
import { TimelineAcknowledgments } from '@/components/TimelineAcknowledgments'
import { MusicBriefCard } from '@/components/MusicBriefCard'
import { AdditionalEventPosition } from '@/components/AdditionalEventPosition'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { rememberWeddingRow, takeWeddingRow } from './weddingRowReturn'
import { slotEventContext, slotEventPrecondition } from '@/lib/slotEventContext'
import { legacyCommandAttempt, uncertainLegacyCommand, type LegacyCommandAttempt } from '@/lib/legacyCommandAttempt'
import { OwnedPdfButton } from '@/components/OwnedPdfButton'
import { WeddingPicker } from '@/components/WeddingPicker'
import { guestListPdfBody, programPdfBody } from '@/lib/documentPdf'
import { programTime, programZone } from '@/lib/timelineClock'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'

/* Навигация раздела «Свадьба» */
function WeddingNav({ canSeeBudget, canDelegate }: { canSeeBudget: boolean; canDelegate: boolean }) {
  const nav = useNavigate()
  const items = [
    { to: '/wedding/budget', icon: canSeeBudget ? Wallet : LockKeyhole, label: t('Бюджет'), tile: canSeeBudget ? 'bg-[var(--rose-soft)]' : 'bg-[var(--track)]' },
    { to: '/wedding/checklist', icon: ListChecks, label: t('Чек-лист'), tile: 'bg-[var(--sage-soft)]' },
    ...(canSeeBudget ? [{ to: '/wedding/decisions', icon: ShieldCheck, label: t('Согласования'), tile: 'bg-[var(--lav)]' }] : []),
    ...(canSeeBudget ? [{ to: '/wedding/pre-party', icon: LockKeyhole, label: t('Личная вечеринка'), tile: 'bg-[var(--peach)]' }] : []),
    ...(canDelegate ? [{ to: '/wedding/task-delegations', icon: ListChecks, label: t('Поручения'), tile: 'bg-[var(--sage-soft)]' }] : []),
    { to: '/wedding/timeline', icon: Clock3, label: t('Тайминг'), tile: 'bg-[var(--honey)]' },
    { to: '/wedding/guests', icon: Users, label: t('Гости'), tile: 'bg-[var(--lav)]' },
    { to: '/wedding/documents', icon: FileText, label: t('Документы'), tile: 'bg-[var(--blue)]' },
    { to: '/favorites', icon: Heart, label: t('Избранное'), tile: 'bg-[var(--rose-soft)]' },
    { to: '/notes', icon: NotebookPen, label: t('Заметки'), tile: 'bg-[var(--peach)]' },
    { to: '/wedding/wishlist', icon: Gift, label: t('Желания'), tile: 'bg-[var(--rose-soft)]' },
    { to: '/wedding/album', icon: Camera, label: t('Альбом'), tile: 'bg-[var(--blue)]' },
    { to: '/wedding/logistics', icon: Bus, label: t('Логистика'), tile: 'bg-[var(--blue)]' },
    { to: '/wedding/catering', icon: UtensilsCrossed, label: t('Меню'), tile: 'bg-[var(--honey)]' },
    { to: '/wedding/seating', icon: Armchair, label: t('Рассадка'), tile: 'bg-[var(--lav)]' },
    { to: '/wedding/planb', icon: ShieldCheck, label: t('План Б'), tile: 'bg-[var(--sage-soft)]' },
    { to: '/tools/alcohol', icon: Wine, label: t('Алко-кальк.'), tile: 'bg-[var(--sage-soft)]' },
  ]
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,96px),1fr))] gap-x-2 gap-y-4 px-4 mt-3">
      {items.map(it => (
        <button key={it.to} disabled={it.to === '/wedding/budget' && !canSeeBudget}
          aria-description={it.to === '/wedding/budget' && !canSeeBudget ? t('Бюджет доступен только паре') : undefined}
          onClick={() => nav(it.to)} className="press flex flex-col items-center gap-1.5">
          <div className={cn('w-[52px] h-[52px] rounded-[18px] flex items-center justify-center', it.tile)} style={{ boxShadow: 'var(--shadow)' }}>
            <it.icon size={20} className="text-[var(--ink2)]" />
          </div>
          <span className="max-w-full text-center text-xs text-[var(--ink2)] font-medium [overflow-wrap:anywhere]">{it.label}</span>
        </button>
      ))}
    </div>
  )
}

/* Команда (мозаика слотов) */
export function WeddingTeam() {
  const nav = useNavigate()
  const { slots: cachedSlots, slotsState, weddingId, setWeddingId } = useStore()
  const membershipScope = useLegacySessionKey(weddingId ?? '')
  const captureMembership = useLegacyActionScope(membershipScope, weddingId)
  const membership = useApi(() => listMyWeddings(captureMembership()), [captureMembership])
  const online = useLiveAccess(membership.reload, true)
  const membershipChecked = online && ready(membership) && !membership.refreshing
  const role = membershipChecked ? membership.data?.find(w => w.id === weddingId)?.role : null
  const isCouple = role == null ? null : role === 'couple'
  const slotsReady = useSlotsForRole(role)
  const slots = slotsReady ? cachedSlots : []
  /* «Уже забронировано вне приложения» (фича 018) считается бронью в счётчиках. */
  const booked = slots.filter(s => s.state === 'booked' || s.state === 'prebooked').length
  const progress = slots.filter(s => s.state !== 'empty').length
  const checkEmptyPlan = isCouple === true && slotsReady && progress === 0
  // Исключённые и завершённые задачи тоже означают, что план уже заполняли.
  const planTasks = useApi(() => weddingId && checkEmptyPlan
    ? getTasks(weddingId, true, captureMembership())
    : Promise.resolve(null), [weddingId, checkEmptyPlan, captureMembership])
  const emptyPlan = checkEmptyPlan && ready(planTasks) && !planTasks.refreshing
    && Array.isArray(planTasks.data) && planTasks.data.length === 0
  /* Общий бюджет — с сервера. Здесь стояло `couple.budgetTotal` из мока:
     полоса «забронировано на сумму» считалась от чужого миллиона двухсот и
     врала у каждой пары, кроме выдуманной. */
  const budget = useApi(() => !weddingId ? noWedding() : isCouple === true ? getBudget(weddingId) : Promise.resolve(null), [weddingId, isCouple])
  /* Дефицит категории и блокирующий слот (§3.14 п. 1–2) — с сервера: подсказка
     о пустом слоте ниже берёт их первыми, общее «подобрать свободных» — когда
     сервер поводов не назвал. */
  /* Отметка «уже забронировано» меняет ответ подсказок (FR-017): снята — перечитать. */
  const prebookedKey = slots.filter(s => s.state === 'prebooked').map(s => s.id).join(',')
  const tipsQ = useApi(() => !weddingId ? noWedding() : isCouple === true ? getTips(weddingId) : Promise.resolve({ items: [] }), [weddingId, isCouple, prebookedKey])
  /* Ноль здесь — «итог не задан», а не сумма: полоса «от нуля» была бы
     процентом от неизвестного (R-178, ревью D2-09). */
  const budgetTotal = budget.data?.total?.amount ?? 0

  return (
    <div className="pb-28">
      {/* Пока мозаика не пришла, подписи нет вовсе: «0 забронировано · 0 в
          работе · 0 пустых» при лежащем сервере читается как факт о своей
          свадьбе. */}
      <TopBar
        title={t('Наш день')}
        sub={slotsReady
          ? `${booked}${t(' забронировано · ')}${progress - booked}${t(' в работе · ')}${slots.length - progress}${t(' пустых')}`
          : slotsState === 'error' ? t('Сервер недоступен — команда не загрузилась') : undefined}
      />
      {membershipChecked && membership.data && <div className="px-5">
        <WeddingPicker weddings={membership.data} weddingId={weddingId} onSelect={setWeddingId} />
      </div>}
      {weddingId && !role && <div className="px-5 mt-3">
        {!online ? <p role="status">{t('Нет связи с сервером')}</p>
          : membershipChecked ? <p role="status">{t('Доступ к этой свадьбе закрыт')}</p>
          : membership.refreshing ? <p role="status">{t('Проверяем доступ…')}</p> : <AsyncState q={membership} />}
      </div>}
      {emptyPlan && <div className="mx-5 mt-3 space-y-3">
        <Link to="/wedding/checklist" className="press inline-flex min-h-11 max-w-full items-center rounded-[8px] bg-[var(--primary-action)] px-4 py-2 text-sm font-semibold text-[var(--primary-action-ink)]">
          {t('Открыть чек-лист')}
        </Link>
        <img src={emptyPlanArt} alt="" loading="lazy" decoding="async"
          className="hidden h-32 w-48 max-w-full rounded-[12px] object-cover [@media(min-height:700px)]:block" />
      </div>}
      <WeddingNav canSeeBudget={isCouple === true} canDelegate={isCouple === true || role === 'coordinator'} />
      <div className="px-5 mt-3.5">
        {/* Контрастная карточка токенами: в тёмной теме «чернила» светлеют,
            а фон темнеет — читается в обеих (R-01). */}
        <button onClick={() => nav('/dayx')} className="press w-full rounded-[22px] p-4 flex items-center gap-3 text-left bg-[var(--ink)] text-[var(--bg)]" style={{ boxShadow: 'var(--shadow)' }}>
          <Clapperboard size={22} aria-hidden="true" className="shrink-0" />
          <span className="flex-1">
            <b className="text-[13px] block">{t('Режим дня X')}</b>
            {/* Ни «демо», ни SOS здесь больше нет: экран дня X работает на
                серверном тайминге, а отдельной кнопки «позвать координатора»
                контракт не знает — вместо неё командный чат (R-163). */}
            <span className="text-xs opacity-90">{t('Тайминг, сдвиг всей программы, план Б и чат команды')}</span>
          </span>
        </button>
      </div>
      <div className="px-5 mt-5">
        <div className="grid grid-cols-3 md:grid-cols-6 gap-2.5 stagger">
          {slots.map(s => {
            /* Отметка из квиза — не плитка, а вопрос к паре с двумя ответами: во всю строку мозаики. */
            if (s.state === 'prebooked') return <PrebookedSlotCard key={s.id} slot={s} canAct={isCouple} className="col-span-3 md:col-span-6" />
            return (
            <button
              key={s.id}
              onClick={() => nav(`/wedding/slot/${s.id}`)}
              className={cn('press rounded-[18px] p-3 flex flex-col items-center justify-center gap-1.5 aspect-[0.85] md:aspect-auto md:py-5 fade-up',
                s.state === 'empty' ? 'border-[1.5px] border-dashed border-[var(--rose)] bg-[var(--rose-soft)]/30' : 'card-s')}
            >
              <span className={cn('w-9 h-9 rounded-[12px] flex items-center justify-center', s.state === 'empty' ? '' : s.tile)}>
                {s.state === 'empty' ? <Plus size={20} className="text-[var(--rose-ink)]" /> : createElement(catIcon(s.categoryId), { size: 18, className: 'text-[var(--ink2)]' })}
              </span>
              <b className="text-[10.5px] text-center leading-tight">{s.label ? t(s.label) : t('Подрядчик')}</b>
              {s.state === 'booked' && <span className="text-[7.5px] font-bold uppercase tracking-wide text-[var(--sage-deep)]">{t('забронирован')}</span>}
              {s.state === 'hold' && <span className="text-[7.5px] font-bold uppercase tracking-wide text-[var(--honey-deep)]">{s.status && t(s.status)}</span>}
              {s.state === 'candidate' && <span className="text-[7.5px] font-bold uppercase tracking-wide text-[var(--rose-deep)]">{t('Не связывались')}</span>}
            </button>
            )
          })}
        </div>
        {/* Подсказка называет настоящие пустые слоты, а не «DJ и Декоратор»
            константой, и не обещает дату 14.06, которой у этой пары может не
            быть. Когда пустых слотов нет — подсказки тоже нет. */}
        {(() => {
          const urgent = (isCouple === true && !tipsQ.refreshing ? tipsQ.data?.items ?? [] : []).find(x => x.kind === 'deficit' || x.kind === 'blocking_slot')
          if (urgent) return <div className="mt-4"><AiTip text={`${urgent.title}. ${urgent.body}`} onPress={() => nav(urgent.link ?? '/search')} /></div>
          const empty = slots.filter(s => s.state === 'empty')
          if (!empty.length) return null
          const names = empty.slice(0, 2).map(s => `«${s.label ? t(s.label) : t('Подрядчик')}»`).join(t(' и '))
          return <div className="mt-4"><AiTip text={`${t('Пустой слот')} ${names}${t(' — подобрать свободных под ваш бюджет?')}`} onPress={() => nav(`/search/${empty[0]!.categoryId}?${new URLSearchParams({ slotId: empty[0]!.id })}`)} /></div>
        })()}
      </div>

      {role && <div className="px-5 mt-4"><AdditionalEventPosition /></div>}
      <div className="px-5">
        <SectionHead title={t('Сводка')} />
        {/* Сводка — только по пришедшей мозаике. «0 из 0» и «0 ₽» при лежащем
            сервере читаются как «команды нет и денег не отложено». Полоса
            бюджета ждёт ещё и бюджет: без него «0%» — тоже выдумка. */}
        <div className="card p-5 mt-2">
          <div className="flex justify-between text-[12px] mb-1.5"><span className="text-[var(--soft)]">{t('Команда собрана')}</span><b>{slotsReady ? `${booked} ${t('из')} ${slots.length}` : '—'}</b></div>
          {slotsReady && <Bar pct={pct(booked, slots.length)} />}
          <div className="flex justify-between text-[12px] mb-1.5 mt-4"><span className="text-[var(--soft)]">{t('Забронировано на сумму')}</span><b className="tabular">{isCouple === true && slotsReady ? fmt(committedTotal(slots)) : '—'}</b></div>
          {isCouple === true && !budget.refreshing && slotsReady && ready(budget) && budgetTotal > 0 && <Bar pct={pct(committedTotal(slots), budgetTotal)} />}
          {isCouple === false && <p className="text-[11px] text-[var(--soft)] mt-2">{t('Бюджет ведёт пара — у вашей роли к нему доступа нет.')}</p>}
          {/* Свадьбы нет — те же слова и кнопка в квиз, что у остальных разделов
              (FB6): красной строкой без выхода это читалось как поломка. */}
          {budget.error === t(NO_WEDDING)
            ? <AsyncState q={budget} />
            : budget.error && <p role="alert" className="text-[11px] text-[var(--rose-ink)] mt-2">{budget.error}</p>}
        </div>
      </div>
    </div>
  )
}

/* Деталь слота */
export function SlotDetail() {
  const { slots, slotsState, weddingsState, weddingId, weddingDate } = useStore()
  /* Идентификатор — из маршрута, а не разбором `location.pathname`: разбор
     руками ломается на первом же вложенном адресе. Подмены «не нашли — покажем
     первый слот» здесь нет: чужая ссылка должна открывать «не найдено», а не
     чужой слот. */
  const { id } = useParams()
  const [rowOwner] = useState(() => Symbol())
  const s = slots.find(x => x.id === id)
  const membershipScope = useLegacySessionKey(weddingId ?? '')
  const captureMembership = useLegacyActionScope(membershipScope, weddingId)
  const membership = useApi(() => weddingId ? listMyWeddings(captureMembership()) : Promise.resolve([]), [weddingId, captureMembership])
  const online = useLiveAccess(membership.reload, true)
  const slotWedding = membership.data?.find(w => w.id === weddingId)
  const lastRole = slotWedding?.role
  const eventContext = slotEventContext(s, weddingDate, slotWedding?.tz)
  const eventName = eventContext.explicit ? s?.programEvent?.name || t('Неизвестно') : t('Основной день')
  const eventDate = eventContext.date ? formatWeddingDate(eventContext.date) : t('Дата не задана')
  const eventLabel = [eventName, eventDate, eventContext.timeZone ?? t('Часовой пояс неизвестен')].join(' · ')
  const role = online && ready(membership) && !membership.refreshing ? lastRole : undefined
  const slotsReady = useSlotsForRole(role, id)
  const slotsMessage = slotsReady ? null : slotsState === 'error' ? t('Сервер недоступен. Попробуйте позже') : t('Загружаем…')
  const accessMessage = !online ? t('Нет связи с сервером')
    : membership.loading || membership.refreshing ? t('Проверяем доступ…')
    : membership.error ?? membership.forbiddenText ?? (!role ? t('Доступ к этой свадьбе закрыт') : slotsMessage)
  const scopeKey = useLegacySessionKey(JSON.stringify([weddingId, weddingDate, id, s, slotsState, lastRole]))
  /* Мозаика приходит с сервера, и до ответа слот не «пустой», а неизвестный:
     разница видна человеку — пустой предлагает выбрать подрядчика, неизвестный
     просит подождать, а недоступный сервер — сказать об этом прямо. */
  if (!s) return (
    <div className="pb-28">
      <TopBar back title={t('Слот команды')} />
      {/* Три разных случая, и раньше все три выглядели как «Загружаем…»:
          при лежащем сервере экран обещал загрузку до конца сеанса. */}
      <p className="px-5 mt-6 text-[13px] text-[var(--soft)]">
        {weddingId && online && ready(membership) && !membership.refreshing && !role
          ? t('Доступ к этой свадьбе закрыт')
          : slotsState === 'error'
          ? t('Сервер недоступен. Попробуйте позже')
          : slotsReady ? t('Слот не найден')
          : slotsState === 'idle' ? noWeddingText(weddingsState) : t('Загружаем…')}
      </p>
    </div>
  )
  return <SlotView key={scopeKey} s={s} isCouple={role === 'couple'} chatRestricted={vendorChatRestricted(s.vendorId, role)}
    accessMessage={accessMessage} eventLabel={eventLabel} rowOwner={rowOwner} />
}

/*
 * Мозаика не запрашивается (`idle`), и это четыре разных положения, а не
 * одно «без входа»: на новом устройстве свадьба не записана, пока список
 * свадеб едет; список мог не прийти; у вошедшего свадьбы может не быть
 * вовсе — партнёр отменил. Раньше все они читались как «Войдите» при живом
 * входе (ревью R3-03). Сюда попадает и «Назад» после выхода — ему «Войдите».
 * `idle` списка при живом входе — сверка ещё не началась, как на главной.
 * Те же слова — у экрана сделки (`Tools.tsx`): страницы экспортируют только
 * компоненты, общий модуль под пять строк не заводим.
 */
function noWeddingText(weddingsState: 'idle' | 'loading' | 'ready' | 'error'): string {
  if (!isAuthorized()) return t('Войдите, чтобы увидеть свою свадьбу')
  if (weddingsState === 'ready') return t('Свадьбы пока нет')
  if (weddingsState === 'error') return t('Сервер недоступен. Попробуйте позже')
  return t('Загружаем…')
}

function SlotCandidates({ s, eventLabel, rowOwner }: { s: Slot; eventLabel: string; rowOwner: symbol }) {
  const nav = useNavigate()
  const { key: historyKey } = useLocation()
  const navigationType = useNavigationType()
  const { weddingId, weddingDate, refreshSlots } = useStore()
  const scope = JSON.stringify([weddingId, weddingDate, s.id, s.dealId, s.state, s.programEvent])
  const capture = useLegacyActionScope(scope, weddingId)
  const currentSlot = useRef(s)
  useLayoutEffect(() => { currentSlot.current = s }, [s])
  const q = useApi(() => weddingId ? getShortlist(weddingId, s.id, { assertCurrent: capture().assertCurrent }) : noWedding(), [weddingId, s.id, capture])
  const needsMain7 = ready(q) && !q.refreshing && (q.data ?? []).some(entry =>
    entry.request && 'id' in entry.request && entry.request.programEvent != null)
  // Implicit slots deliberately omit programEvent. Obtain the actual main
  // material only for stored snapshots; legacy requests need no extra reader.
  const mainEvents = useApi(() => {
    if (!weddingId || s.programEvent !== undefined || !needsMain7) return Promise.resolve(null)
    const owner = capture()
    return getWeddingEvents(weddingId, { assertCurrent: () => {
      owner.assertCurrent()
      if (currentSlot.current !== s) throw new Error('Main event read source changed')
    } })
  }, [weddingId, s, capture, needsMain7, q.data])
  const mains = ready(mainEvents) && !mainEvents.refreshing ? mainEvents.data?.filter(event => event.isMain) : undefined
  const currentProgramEvent = s.programEvent === undefined ? mains?.length === 1 ? mains[0] : undefined : s.programEvent
  const roles = useApi(() => listMyWeddings({ assertCurrent: capture().assertCurrent }), [weddingId, capture])
  const currentWedding = roles.data?.find(w => w.id === weddingId)
  const eventContext = slotEventContext(s, weddingDate, currentWedding?.tz)
  const role = currentWedding?.role
  const canRemove = ready(roles) && (role === 'couple' || role === 'helper')
  const canBook = ready(roles) && role === 'couple'
  const [unchecked, setUnchecked] = useState<Record<string, boolean>>({})
  const [removingId, setRemovingId] = useState<string | null>(null)
  const removing = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const [error, setError] = useState<string | null>(null)
  const entries = ready(q) ? [...(q.data ?? [])].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)) : []
  const selected = entries.filter(e => e.available === true && e.vendor && !unchecked[e.id])
  const blocked = !ready(q) || q.refreshing || removingId !== null
  const captureRemoval = useLegacyActionScope(JSON.stringify([scope, role, ready(roles), roles.refreshing]), weddingId)
  const returnKey = JSON.stringify([historyKey, s.id, eventContext.key])
  const openCandidateView = (event: MouseEvent<HTMLButtonElement>, path: string, target: string) => {
    if (ready(roles) && !roles.refreshing && role) rememberWeddingRow(event, 'slot', weddingId, returnKey, rowOwner, target)
    nav(path)
  }
  useLayoutEffect(() => {
    if (navigationType !== 'POP' || !ready(roles) || roles.refreshing || !role || blocked) return
    const point = takeWeddingRow('slot', weddingId, null, rowOwner, returnKey)
    if (!point || document.activeElement !== document.body) return
    const target = document.getElementById(point.id)
    const focusTarget = target && !target.matches(':disabled') ? target : heading.current
    focusTarget?.focus()
  }, [blocked, navigationType, returnKey, role, roles, rowOwner, weddingId])

  const remove = async (entryId: string) => {
    if (!weddingId || !canRemove || blocked || removing.current) return
    const action = captureRemoval()
    if (!action.isCurrent()) return
    removing.current = true
    setRemovingId(entryId)
    setError(null)
    try {
      await removeShortlistCandidate(weddingId, s.id, entryId, { assertCurrent: action.assertCurrent })
      if (!action.isCurrent()) return
      q.reload()
      heading.current?.focus()
    } catch (e) {
      if (action.isCurrent()) setError(explainError(e))
    } finally {
      if (action.isCurrent()) { removing.current = false; setRemovingId(null) }
    }
  }

  return (
    <section className="card p-4 mt-3.5" aria-labelledby="slot-candidates-heading">
      <div className="flex items-center justify-between gap-2">
        <h2 ref={heading} tabIndex={-1} id="slot-candidates-heading" className="font-serif-d text-[18px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">{t('Кандидаты')}</h2>
        <span className="text-[11px] text-[var(--soft)] tabular" aria-live="polite">{ready(q) ? `${entries.length} / 3` : '—'}</span>
      </div>
      <AsyncState q={q} />
      <p className="text-[11px] text-[var(--soft)] mt-2 [overflow-wrap:anywhere]">{eventLabel}</p>
      {eventContext.undatedAdditional && <p className="text-[11px] text-[var(--soft)] mt-2">{t('Дата ещё не выбрана. Занятость на конкретный день не подтверждена. Первую дату нужно согласовать с исполнителем.')}</p>}
      {ready(q) && entries.length === 0 && <p className="text-[12px] text-[var(--soft)] mt-3">{t('Кандидатов пока нет — добавьте их из каталога')}</p>}
      {ready(q) && entries.length > 0 && (
        <div className="space-y-2.5 mt-3">
          {entries.map(entry => {
            const vendor = entry.vendor
            const live = entry.available === true && vendor !== null
            const resourceBooking = vendor?.bookingMode === 'resources'
            const name = vendor?.name ?? t('Анкета недоступна')
            const occupancyCurrent = !eventContext.explicit || (eventContext.known && entry.availabilityObservation?.date === eventContext.date)
            const occupancy = !occupancyCurrent || vendor?.bookingMode !== 'legacy_day' ? t('Занятость неизвестна') : entry.occupancy === 'free' ? t('Нет конфликта по календарю')
              : entry.occupancy === 'held' ? t('На вашу дату идут переговоры')
              : entry.occupancy === 'busy' ? t('Занят на вашу дату')
              : t('Занятость неизвестна')
            return (
              <div key={entry.id} className="card-s rounded-[16px] p-3">
                <div className="flex items-start gap-2.5">
                  {live ? (
                    <input
                      type="checkbox"
                      checked={!unchecked[entry.id]}
                      disabled={blocked}
                      onChange={e => setUnchecked(prev => ({ ...prev, [entry.id]: !e.target.checked }))}
                      aria-label={`${t('Сравнить кандидата')} ${name}`}
                      className="mt-1 h-4 w-4 accent-[var(--rose-deep)] shrink-0"
                    />
                  ) : <span className="w-4 shrink-0" aria-hidden="true" />}
                  <div className="flex-1 min-w-0">
                    <b className="text-[12.5px] block [overflow-wrap:anywhere]">{entry.position}. {name}</b>
                    {!live && vendor && <p className="text-[11px] text-[var(--rose-ink)] mt-1">{t('Анкета недоступна')}</p>}
                    {live && <p className="text-[11px] text-[var(--soft)] mt-1">{occupancy}</p>}
                    {entry.request && <div className="mt-2 text-[11px]"><OfferSummary request={entry.request} currentWeddingDate={eventContext.date} weddingTz={eventContext.timeZone} timeZoneKnown={eventContext.timeZoneKnown} /></div>}
                    {weddingId && <OfferAcceptance
                      key={`${weddingId}:${entry.request && 'id' in entry.request ? entry.request.offer?.id ?? entry.request.id : entry.id}`}
                      weddingId={weddingId} request={entry.request} currentWeddingDate={eventContext.date} weddingTz={eventContext.timeZone} eventContextKey={eventContext.key} programEventContext={eventContext.precondition} currentProgramEvent={currentProgramEvent}
                      canAccept={eventContext.acquisitionReady && canBook && !roles.refreshing && !blocked && live && (resourceBooking || entry.occupancy !== 'busy') && !s.dealId}
                      openResourceOrder={resourceBooking ? dealId => nav(`/deal/${dealId}`) : undefined}
                      onRefreshFocus={() => heading.current?.focus()}
                      onChanged={() => { mainEvents.reload(); q.reload(); refreshSlots() }}
                    />}
                  </div>
                </div>
                <div className="flex gap-2 mt-2.5 justify-end">
                  {canRemove && <button disabled={blocked} onClick={() => void remove(entry.id)} aria-label={`${t('Убрать кандидата')} ${entry.position}: ${name}`} className="press px-3 py-2 rounded-xl bg-[var(--track)] text-[11px] font-semibold text-[var(--rose-ink)] disabled:opacity-50">{removingId === entry.id ? t('Убираем…') : t('Убрать')}</button>}
                  {canBook && eventContext.acquisitionReady && live && entry.occupancy !== 'busy' && !s.dealId && <button disabled={blocked} id={`candidate-${entry.id}`} onClick={event => openCandidateView(event, `/vendor/${vendor.id}?${new URLSearchParams({ slotId: s.id })}`, `candidate-${entry.id}`)} aria-label={`${t('Забронировать кандидата')} ${name}`} className="press px-3 py-2 rounded-xl grad text-[var(--on-grad)] text-[11px] font-semibold disabled:opacity-50">{t('Забронировать')}</button>}
                  {canBook && eventContext.acquisitionReady && live && entry.occupancy !== 'busy' && !!s.dealId && s.dealState !== 'done' && vendor.id !== s.vendorId && <button disabled={blocked} id={`candidate-${entry.id}`} onClick={event => openCandidateView(event, `/vendor/${vendor.id}?${new URLSearchParams({ replaceSlot: s.id })}`, `candidate-${entry.id}`)} aria-label={`${t('Заменить исполнителя на')} ${name}`} className="press px-3 py-2 rounded-xl grad text-[var(--on-grad)] text-[11px] font-semibold disabled:opacity-50">{t('Заменить')}</button>}
                </div>
              </div>
            )
          })}
        </div>
      )}
      {canBook && s.dealId && s.dealState !== 'done' && ready(q) && entries.some(e => e.available === true && e.vendor?.id !== s.vendorId) && <p className="text-[11px] text-[var(--soft)] mt-2">{t('Выберите кандидата для замены, затем подтвердите новую бронь в его анкете')}</p>}
      {ready(q) && entries.length > 0 && (
        <>
          <button
            disabled={blocked || selected.length < 2}
            id="slot-compare-candidates"
            onClick={event => openCandidateView(event, `/compare?${new URLSearchParams({ slot: s.id, entries: selected.map(e => e.id).join(',') })}`, 'slot-compare-candidates')}
            className="press w-full mt-3 py-3 rounded-[16px] card-s text-[12px] font-semibold disabled:opacity-50"
          >{t('Сравнить')} ({selected.length})</button>
          {selected.length < 2 && <p className="text-[11px] text-[var(--soft)] mt-2">{t('Отметьте хотя бы двух доступных кандидатов')}</p>}
          {canBook && weddingId && selected.length > 0 && (
            <OfferRequestComposer weddingId={weddingId} slotId={s.id} entries={selected} currentWeddingDate={eventContext.date} weddingTz={eventContext.timeZone} eventContextKey={eventContext.key} programEventContext={eventContext.precondition} canRequest={canBook && eventContext.acquisitionReady} disabled={roles.refreshing || blocked} onChanged={q.reload} />
          )}
        </>
      )}
      {ready(q) && roles.loading && <p className="text-[11px] text-[var(--soft)] mt-2">{t('Проверяем доступ…')}</p>}
      {ready(q) && (roles.error || roles.forbidden) && <AsyncState q={roles} />}
      {error && <p role="alert" className="text-[11px] text-[var(--rose-ink)] mt-2">{error}</p>}
    </section>
  )
}

/* Тело экрана вынесено отдельно: состояние слота нужно до первого хука, а
   хуки нельзя объявлять после условного возврата. */
function SlotView({ s, isCouple, chatRestricted, accessMessage, eventLabel, rowOwner }: {
  s: Slot; isCouple: boolean; chatRestricted: boolean; accessMessage: string | null; eventLabel: string; rowOwner: symbol
}) {
  const nav = useNavigate()
  const location = useLocation()
  const { cancelBooking, removeExternalVendor, bookExternal, inviteExternal, unmarkPrebooked, weddingId, weddingDate } = useStore()
  const ownEventReady = s.programEvent === undefined || !!s.programEvent && (s.programEvent.isMain || !!s.programEvent.id && !!s.programEvent.date && !!s.programEvent.timeZone)
  const scope = JSON.stringify([weddingId, weddingDate, s])
  const [confirmCancel, setConfirmCancel] = useState(false)
  /* «Добавить подрядчика» на карточке «Уже забронировано» (фича 018) ведёт сюда с открытой
     формой своего подрядчика: пара уже сказала, что он есть, — искать его в каталоге незачем. */
  const [ownOpen, setOwnOpen] = useState(() => (location.state as { own?: boolean } | null)?.own === true)
  const ownFocus = useInlineFormFocus(ownOpen)
  const [ownName, setOwnName] = useState('')
  const [ownPrice, setOwnPrice] = useState('')
  const [ownPhone, setOwnPhone] = useState('')
  const [linkCopied, setLinkCopied] = useState(false)
  /* Ссылку выдаёт сервер — одноразовый токен на 30 дней. Собрать её из
     идентификатора слота нельзя: по такой ссылке никто никуда не войдёт.
     Пережить перезагрузку она не может — контракт не отдаёт уже выданную,
     и кнопка честно выпишет новую. */
  const [inviteLink, setInviteLink] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ownBusy, runOwn] = useBusy()
  // Снимок слота мог прийти при прежней роли. Разрешение берём из свежего списка свадеб.
  const canCancel = isCouple && (s.price !== undefined || s.paid !== undefined)
  const capture = useLegacyActionScope(JSON.stringify([scope, canCancel, isCouple, accessMessage === null]), weddingId)
  const ownAttempt = useRef<LegacyCommandAttempt<{ slotId: string; name: string; price: number; phone?: string }> | null>(null)
  const ownScope = useLegacySessionKey(JSON.stringify([scope, canCancel, isCouple, ownName.trim(), rub(Number(ownPrice)), ownPhone.trim()]))

  /* Любое действие здесь уходит на сервер и меняет чужой календарь. Ошибку
     показываем словами, а не глотаем: «сделали вид, что получилось» на
     необратимом действии дороже честного отказа. */
  /* Пока действие в пути — второго нет: «Точно отменить?» по двойному тапу на
     медленной сети уходил дважды, второй получал 409 и строку ошибки под
     только что отменённой бронью (ревью 015, FB7). Флаг — по ответу, а не по
     таймеру `useBusy`: запрос может идти дольше 700 мс. */
  const [acting, setActing] = useState(false)
  const actingRef = useRef(false)
  const guard = async (fn: (options: { assertCurrent: () => void }) => Promise<unknown>) => {
    if (actingRef.current) return
    const action = capture()
    if (!action.isCurrent()) return
    actingRef.current = true
    setActing(true)
    setErr(null)
    try { await fn({ assertCurrent: action.assertCurrent }) }
    catch (e) { if (action.isCurrent()) setErr(explainError(e)) }
    finally {
      // Перепроверка доступа может сменить контекст, пока этот запрос завершается.
      actingRef.current = false
      setActing(false)
    }
  }

  /* Адрес переписки выдаёт сервер, и он может отказать (429, истёкшая сессия,
     сеть). Раньше «Написать» и «Чат по сделке» были промисом без `catch`:
     кнопка молча не делала ничего, а ошибка уходила в `unhandledrejection`
     (RF-04, R-148). У своего подрядчика идентификатора каталога нет: тогда
     ведём в список чатов, где его переписка отдельной строкой. */
  const [chatBusy, setChatBusy] = useState<'grid' | 'card' | null>(null)
  /* Отказ из нижней карточки — под ней же, а не под сеткой кнопок выше:
     экран длинный, и строка у сетки оттуда не видна. */
  const [cardErr, setCardErr] = useState<string | null>(null)
  const openChat = (from: 'grid' | 'card') => void (async () => {
    if (chatRestricted || accessMessage || chatBusy !== null) return
    const action = capture()
    if (!action.isCurrent()) return
    setErr(null); setCardErr(null)
    setChatBusy(from)
    try {
      const route = await chatRouteForVendor(s.vendorId)
      if (action.isCurrent()) nav(route)
    } catch (e) {
      if (action.isCurrent()) (from === 'grid' ? setErr : setCardErr)(explainError(e))
    } finally { setChatBusy(null) }
  })()

  const addOwn = () => runOwn(async () => {
    if (!ownEventReady || !ownName.trim() || !Number(ownPrice)) return
    // поле «Цена, ₽» — рубли, на сервер уходят копейки
    await guard(async options => {
      if (ownAttempt.current?.scope !== ownScope || ownAttempt.current?.origin !== options.assertCurrent) ownAttempt.current = null
      const command = ownAttempt.current ?? legacyCommandAttempt(ownScope, { slotId: s.id, name: ownName.trim(),
        price: rub(Number(ownPrice)), phone: ownPhone.trim() || undefined }, slotEventPrecondition(s), options.assertCurrent)
      ownAttempt.current = command
      try {
        await bookExternal(command.body.slotId, command.body.name, command.body.price, command.body.phone,
          { ...options, idempotencyKey: command.key, programEventContext: command.programEventContext })
      } catch (error) {
        if (!uncertainLegacyCommand(error)) ownAttempt.current = null
        throw error
      }
      options.assertCurrent()
      ownAttempt.current = null
      setOwnOpen(false); setOwnName(''); setOwnPrice(''); setOwnPhone('')
    })
  })

  const errBlock = err && <p className="mt-3 text-[12px] text-[var(--rose-ink)]">{err}</p>

  /* Свой подрядчик: форма добавления/приглашения (пустой слот или внешний) */
  const ownBlock = (
    <div className="card p-4 mt-3.5">
      <span className="text-[10px] tracking-[.18em] uppercase text-[var(--soft)] font-semibold">{t('Свой подрядчик')}</span>
      <p className="text-[11px] text-[var(--soft)] leading-relaxed mt-1.5">
        {t('Нашли на Авито или по знакомству? Добавьте его сюда — он впишется в команду, бюджет и тайминг. Приложение ему не обязательно.')}
      </p>
      {!ownEventReady && <p className="text-[11px] text-[var(--soft)] mt-2">{t('Для своего специалиста сначала укажите дату и часовой пояс мероприятия.')}</p>}
      {!ownOpen ? (
        <button ref={ownFocus.triggerRef} disabled={!ownEventReady} onClick={() => setOwnOpen(true)} className="press mt-3 w-full card-s py-3 text-[12.5px] font-semibold flex items-center justify-center gap-2 disabled:opacity-50"><Plus size={14} />{t('Добавить своего специалиста')}</button>
      ) : (
        <div className="space-y-2.5 mt-3 fade-up">
          <input ref={ownFocus.fieldRef} value={ownName} onChange={e => setOwnName(e.target.value)} placeholder={t('Имя / название (напр. Фотограф Ирек)')} className="w-full h-11 px-4 rounded-[14px] bg-[var(--track)] text-[13px] outline-none" />
          {/* `min-w-0`: у поля ввода своя минимальная ширина (~20 знаков), и два поля в строке
              раздували страницу до 449 px на экране 390 px (ERR-0309). */}
          <div className="flex gap-2">
            <input value={ownPrice} onChange={e => setOwnPrice(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder={t('Цена, ₽')} className="flex-1 min-w-0 h-11 px-4 rounded-[14px] bg-[var(--track)] text-[13px] outline-none" />
            <input value={ownPhone} onChange={e => setOwnPhone(e.target.value)} inputMode="tel" placeholder={t('Телефон')} className="flex-1 min-w-0 h-11 px-4 rounded-[14px] bg-[var(--track)] text-[13px] outline-none" />
          </div>
          <div className="flex gap-2">
            <button onClick={() => setOwnOpen(false)} className="press flex-1 card-s py-3 text-[12px] font-semibold">{t('Отмена')}</button>
            <button disabled={ownBusy || acting || !ownEventReady} onClick={addOwn} className="press flex-1 py-3 rounded-[16px] grad text-[var(--on-grad)] text-[12px] font-bold disabled:opacity-50">{t('Добавить в команду')}</button>
          </div>
        </div>
      )}
      {errBlock}
    </div>
  )

  if (accessMessage !== null) return (
    <div className="pb-28">
      <TopBar back title={t('Слот команды')} />
      <p role="status" className="px-5 mt-6 text-[13px] text-[var(--soft)]">{accessMessage}</p>
    </div>
  )

  /*
   * «Уже забронировано вне приложения» из квиза (фича 018). Сделки нет, подрядчик найден без
   * приложения. Два исхода, и за каждым запрос (R-176): вписать его своим подрядчиком (форма
   * ниже — её кнопка шлёт `POST …/external`, бронь снимает отметку) или «Нет, ещё ищем»
   * (`DELETE …/prebooked`, слот становится пустым). Оба — только паре (R-270).
   */
  if (s.state === 'prebooked') {
    return (
      <div className="pb-28">
        <TopBar back title={t(s.label)} wrapTitle sub={eventLabel} />
        <div className="px-5 mt-3">
          <div className="card p-5 text-center">
            <div className={cn('w-16 h-16 rounded-[20px] mx-auto flex items-center justify-center', s.tile)}>{createElement(catIcon(s.categoryId), { size: 28, className: 'text-[var(--ink2)]' })}</div>
            <b className="font-serif-d text-[19px] block mt-3">{t('Уже забронировано')}</b>
            <p className="text-[11.5px] text-[var(--soft)] mt-1.5">{t('Вы отметили в квизе, что этот подрядчик уже есть. Добавьте его — он впишется в команду, бюджет и тайминг.')}</p>
          </div>
          {isCouple === true && ownBlock}
          {isCouple === true && (
            <button disabled={acting} onClick={() => void guard(options => unmarkPrebooked(s.id, options))} className="press w-full mt-3 card-s py-3.5 text-[13px] font-semibold text-[var(--rose-deep)] disabled:opacity-50">
              {acting ? t('Снимаем отметку…') : t('Нет, ещё ищем')}
            </button>
          )}
          {isCouple === false && <p className="text-[11.5px] text-[var(--soft)] mt-3 text-center">{t('Отметку ведёт пара')}</p>}
        </div>
      </div>
    )
  }

  if (s.state === 'empty') {
    return (
      <div className="pb-28">
        <TopBar back title={s.label} wrapTitle sub={eventLabel} />
        <div className="px-5 mt-3">
          <div className="card p-5 text-center">
            <div className={cn('w-16 h-16 rounded-[20px] mx-auto flex items-center justify-center', s.tile)}>{createElement(catIcon(s.categoryId), { size: 28, className: 'text-[var(--ink2)]' })}</div>
            <b className="font-serif-d text-[19px] block mt-3">{t('Исполнитель не выбран')}</b>
            <p className="text-[11.5px] text-[var(--soft)] mt-1.5">{t('Подберите в каталоге или добавьте своего')}</p>
          </div>
          <button onClick={() => nav(`/search/${s.categoryId}?${new URLSearchParams({ slotId: s.id })}`)} className="press w-full mt-3 py-4 rounded-[20px] grad text-[var(--on-grad)] text-[14px] font-semibold">{t('Выбрать из каталога')}</button>
          <SlotCandidates s={s} eventLabel={eventLabel} rowOwner={rowOwner} />
          {ownBlock}
        </div>
      </div>
    )
  }

  return (
    <div className="pb-28">
      <TopBar back title={s.label} wrapTitle sub={eventLabel} />
      <div className="px-5 mt-3">
        <div className="card p-5 text-center">
          <div className={cn('w-16 h-16 rounded-[20px] mx-auto flex items-center justify-center', s.tile)}>{createElement(catIcon(s.categoryId), { size: 28, className: 'text-[var(--ink2)]' })}</div>
          <b className="font-serif-d text-[19px] block mt-3">{s.vendor ?? t('Исполнитель не выбран')}</b>
          {isCouple && !!s.price && <span className="font-serif-d text-[17px] text-[var(--rose-deep)] block mt-1 tabular">{fmt(s.price)}</span>}
          <div className="flex justify-center gap-1.5 mt-2">
            {s.status && <span className="inline-block text-[10px] font-bold px-3 py-1.5 rounded-full bg-[var(--sage-soft)] text-[var(--sage-ink)]">{t(s.status)}</span>}
            {s.external && <span className="inline-block text-[10px] font-bold px-3 py-1.5 rounded-full bg-[var(--honey)] text-[var(--honey-ink)]">{t('не из каталога')}</span>}
          </div>
          {s.external && s.phone && <p className="text-[11px] text-[var(--soft)] mt-2">📞 {s.phone}</p>}
          {s.external && <p className="text-xs text-[var(--soft)] mt-2">{t('Сведения внесены парой. Подтверждения исполнителя нет.')}</p>}
        </div>

        <SlotCandidates s={s} eventLabel={eventLabel} rowOwner={rowOwner} />

        {/* Приглашение внешнего подрядчика в приложение (гость-подрядчик) */}
        {s.external && (
          <div className="card p-4 mt-3.5">
            <span className="text-[10px] tracking-[.18em] uppercase text-[var(--soft)] font-semibold">{t('Пригласить в приложение')}</span>
            <p className="text-[11px] text-[var(--soft)] leading-relaxed mt-1.5">
              {t('По ссылке он зайдёт как гость-подрядчик — без регистрации в каталоге: увидит дату, тайминг и чат с вами.')}
            </p>
            {inviteLink ? (
              <div className="flex items-center gap-2 mt-3">
                <code className="flex-1 text-[10.5px] bg-[var(--track)] rounded-[12px] px-3 py-2.5 truncate">{inviteLink}</code>
                <button onClick={() => { copyText(inviteLink); setLinkCopied(true); setTimeout(() => setLinkCopied(false), 1500) }} className="press text-[11px] font-bold px-3.5 py-2.5 rounded-[12px] grad text-[var(--on-grad)]">{linkCopied ? '✓' : t('Копия')}</button>
              </div>
            ) : (
              <button disabled={acting} onClick={() => void guard(async options => { const link = await inviteExternal(s.id, options); options.assertCurrent(); setInviteLink(link) })} className="press mt-3 w-full py-3 rounded-[16px] grad text-[var(--on-grad)] text-[12.5px] font-bold disabled:opacity-50">{t('Создать ссылку-приглашение')}</button>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5 mt-3">
          {chatRestricted ? (
            <p className="card-s px-3 py-3.5 text-center text-[13px] text-[var(--ink2)]">{t(VENDOR_CHAT_RESTRICTED)}</p>
          ) : (
            <button disabled={chatBusy !== null} onClick={() => openChat('grid')} className="press card-s py-3.5 text-[13px] font-semibold disabled:opacity-50">{chatBusy === 'grid' ? t('Открываем чат…') : t('Написать')}</button>
          )}
          <button disabled={!s.dealId} onClick={() => nav(`/deal/${s.dealId}${s.external ? '?agreement=1' : ''}`)} className="press card-s py-3.5 text-[13px] font-semibold disabled:opacity-50">{t(s.external ? 'Условия и контакт' : 'Сделка')}</button>
          <button onClick={() => nav(`/search/${s.categoryId}?${new URLSearchParams({ slotId: s.id })}`)} className="press card-s py-3.5 text-[13px] font-semibold">{t('Заменить')}</button>
          {/*
            * Отмена доступна подтверждённой паре по незавершённой сделке.
            * Выполненную сделку не отменяют (ревью D2-02).
            */}
          {s.dealState === 'done' ? (
            <div className="card-s py-3.5 text-[13px] font-semibold text-[var(--soft)] text-center">{t('Работа выполнена')}</div>
          ) : !canCancel ? null : confirmCancel ? (
            <div className="col-span-2 flex flex-wrap gap-2">
              <button disabled={acting} onClick={() => void guard(async options => {
                /* Для внешнего подрядчика операция также гасит ссылку-приглашение. */
                await (s.external ? removeExternalVendor(s.id, options) : cancelBooking(s.id, options))
                options.assertCurrent()
                nav('/wedding')
              })} className="press card-s min-h-11 px-4 py-3.5 text-[13px] font-bold bg-[var(--rose-deep)] text-[var(--card)] disabled:opacity-50">{acting
                ? t(s.external ? 'Удаляем…' : 'Отменяем…')
                : t(s.external ? 'Подтвердить удаление подрядчика' : 'Точно отменить?')}</button>
              <button disabled={acting} onClick={() => setConfirmCancel(false)} className="press card-s min-h-11 px-4 text-sm">{t('Отмена')}</button>
            </div>
          ) : (
            <button onClick={() => setConfirmCancel(true)} className="press card-s py-3.5 text-[13px] font-semibold text-[var(--rose-deep)]">{s.external ? t('Удалить подрядчика') : t('Отменить бронь')}</button>
          )}
        </div>
        {errBlock}

        {/*
          * Деньги показываем те, о которых знает сервер: сумму сделки и то,
          * внесён ли аванс. График «50% сейчас, 50% за неделю» здесь был
          * выдуман на клиенте — вместе с отметкой «✓ Оплачен», которая стояла
          * всегда, даже когда не платили ничего.
          */}
        {isCouple && s.price != null && (
          <div className="card p-4 mt-3.5">
            <span className="text-[10px] tracking-[.18em] uppercase text-[var(--soft)] font-semibold">{t('Деньги по сделке')}</span>
            <div className="flex items-center justify-between mt-3">
              <span className="text-[12px] text-[var(--ink2)]">{t('Сумма сделки')}</span>
              <b className="text-[12.5px] tabular">{fmt(s.price)}</b>
            </div>
            <div className="flex items-center justify-between mt-3">
              <span className="text-[12px] text-[var(--ink2)]">{t('Оплата')}</span>
              <span className={cn('text-[8.5px] font-bold px-2 py-1 rounded-full', s.dealState === 'paid_deposit' || s.dealState === 'done' ? 'bg-[var(--sage-soft)] text-[var(--sage-ink)]' : 'bg-[var(--honey)] text-[var(--honey-ink)]')}>
                {s.dealState === 'paid_deposit' || s.dealState === 'done' ? t('✓ Зафиксирована') : t('Ожидает')}
              </span>
            </div>
          </div>
        )}

        <div className="card px-4 py-1.5 mt-3.5">
          {[
            ['📄', 'bg-[var(--blue)]', t('Документы свадьбы'), '/wedding/documents'],
            ['🗓', 'bg-[var(--honey)]', t('Тайминг дня'), '/wedding/timeline'],
            /* Чат по сделке — переписка с этим же подрядчиком: адрес берём у
               сервера, как и у кнопки «Написать» выше. Прежний `ch1` вёл в
               выдуманную переписку. */
            ['💬', 'bg-[var(--sage-soft)]', t('Чат по сделке'), ''],
          ].filter(([, , , to]) => to || !chatRestricted).map(([ic, tile, l, to]) => (
            <button key={String(l)} disabled={!to && chatBusy !== null} onClick={() => (to ? nav(String(to)) : openChat('card'))}
              className="press w-full flex items-center gap-3 py-3 text-left border-b border-[var(--track)] last:border-b-0 disabled:opacity-50">
              <Tile icon={String(ic)} tile={String(tile)} size={34} />
              <span className="flex-1 text-[12px] font-medium">{!to && chatBusy === 'card' ? t('Открываем чат…') : l}</span>
            </button>
          ))}
        </div>
        {cardErr && <p role="alert" className="mt-3 text-[12px] text-[var(--rose-ink)]">{cardErr}</p>}
      </div>
    </div>
  )
}

/*
 * Тысячи рублей из копеек.
 *
 * Здесь стояло `сумма / 1000` — деление копеек на тысячу, то есть число в сто
 * раз больше настоящего: категория на 480 000 ₽ показывалась как «48000К».
 * Ошибка жила и в моке, и пережила переход на сервер, потому что «48000К»
 * выглядит правдоподобно, пока не сравнишь с итогом рядом.
 */
const thousands = (kopecks: number) => Math.round(kopecks / 100 / 1000)

/* Бюджет */
const numberLocale = () => getI18nLang() === 'en' ? 'en-GB' : 'ru-RU'
/* Доля и рубли в полях бюджета — через Intl, с разделителем языка (инвариант 7; ревью 018, BF-10). */
const percentText = (bps: number) => new Intl.NumberFormat(numberLocale(), { maximumFractionDigits: 2 }).format(bps / 100)
const wholeRubles = (kopecks: number) => new Intl.NumberFormat(numberLocale()).format(Math.round(kopecks / 100))

function BudgetPaymentSummary({ summary }: { summary: components['schemas']['PaymentSummary'] }) {
  const { cashFlow, remaining, recorded, amountIncomplete, unknownPrices } = summary
  return (
    <div className="text-xs text-[var(--soft)] mt-2 space-y-1.5">
      <dl className="grid grid-cols-2 gap-2">
        {cashFlow ? <>
          <div><dt>{t('Отмеченные оплаты по всем сделкам')}</dt><dd className="font-semibold tabular break-words">{fmt(BigInt(cashFlow.paid))}</dd></div>
          <div><dt>{t('Отмеченные возвраты по всем сделкам')}</dt><dd className="font-semibold tabular break-words">{fmt(BigInt(cashFlow.refunded))}</dd></div>
        </> : <div><dt>{t('Оплаты за вычетом возвратов')}</dt><dd className="font-semibold tabular">{fmt(recorded.amount)}</dd></div>}
        <div className={cashFlow ? 'col-span-2' : undefined}>
          <dt>{t('Осталось по действующим сделкам')}</dt>
          <dd><b className="tabular">{fmt(remaining.amount)}</b>{unknownPrices > 0 && <> ({t('без сделок, где цена не задана')}: {unknownPrices})</>}</dd>
        </div>
      </dl>
      {amountIncomplete && <p>{t('Есть платежи с неизвестной суммой. Фактические расходы и остаток бюджета могут быть неполными.')}</p>}
      <p>{t('Плановые этапы не увеличивают смету.')}</p>
    </div>
  )
}

function BudgetRentalDeposits({ summary }: { summary: components['schemas']['RentalDepositSummary'] }) {
  if (Object.values(summary).every(amount => amount === '0')) return null
  const values = [
    [t('Ещё внести залога'), summary.upcoming], [t('Внесено залога'), summary.paid],
    [t('Возвращено залога'), summary.refunded], [t('Остаётся у арендодателя'), summary.held],
    [t('Спорная часть залога'), summary.disputed],
  ] as const
  return <section className="card p-4 mt-2">
    <h2 className="font-semibold">{t('Залоги по аренде')}</h2>
    <dl className="grid grid-cols-2 gap-2 mt-2 text-xs">
      {values.map(([label, amount]) => <div key={label}><dt>{label}</dt><dd className="tabular font-semibold">{fmt(BigInt(amount))}</dd></div>)}
    </dl>
  </section>
}

/* Бюджет */
export function Budget() {
  const { weddingId } = useStore()
  const session = useLegacySessionKey(weddingId ?? '')
  return <BudgetContent key={session} weddingId={weddingId} />
}

function BudgetContent({ weddingId }: { weddingId: string | null }) {
  const nav = useNavigate()
  const draftLabelId = useId()
  const [adding, setAdding] = useState(false)
  const addFocus = useInlineFormFocus(adding)
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [cat, setCat] = useState('')
  const [linkedDeal, setLinkedDeal] = useState('')
  const [linkEdit, setLinkEdit] = useState<{ itemId: string; dealId: string; version: number } | null>(null)
  const [linkOpener, setLinkOpener] = useState<string | null>(null)
  const linkFocus = useInlineFormFocus<HTMLSelectElement>(linkEdit !== null, linkEdit?.itemId)
  const linkedItemFocus = useRef<string | null>(null)
  const [createUncertain, setCreateUncertain] = useState(false)
  const budgetItemKey = useRef<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  /* Где показать ошибку: у резерва и лимита — рядом с полем, остальное — под карточкой (ревью 018, BF-08). */
  const [errAt, setErrAt] = useState<string | null>(null)
  const [reserveDraft, setReserveDraft] = useState('')
  const [limitDrafts, setLimitDrafts] = useState<Record<string, string>>({})

  /*
   * Бюджет считает сервер, а не браузер.
   *
   * Он знает то, чего фронт знать не может: суммы сделок, внесённые авансы и
   * оплаты. Локальный расчёт из цен слотов был единственно возможным без
   * сервера, но повторяет его лишь до первой оплаты — дальше «потрачено»
   * расходится с тем, что реально ушло подрядчикам.
   */
  const membership = useApi(() => weddingId ? listMyWeddings() : Promise.resolve([]), [weddingId])
  const wasCouple = ready(membership) && membership.data?.some(w => w.id === weddingId && w.role === 'couple') === true
  const requestedAccessRevision = useRef(0)
  const [accessRevision, setAccessRevision] = useState(0)
  const budgetQ = useApi(async () => {
    if (!weddingId) return noWedding()
    const revision = requestedAccessRevision.current
    return wasCouple ? { value: await getBudget(weddingId), revision } : null
  }, [weddingId, wasCouple])
  const reloadMembership = membership.reload
  const reloadBudget = budgetQ.reload
  const verifyBudget = useCallback(() => {
    requestedAccessRevision.current += 1
    setAccessRevision(requestedAccessRevision.current)
    reloadMembership()
    reloadBudget()
  }, [reloadMembership, reloadBudget])
  const online = useLiveAccess(verifyBudget, true)
  const isCouple = online && ready(membership) && !membership.refreshing ? wasCouple : null
  // A budget response proves access only for the resume that requested it.
  const waitingForBudget = budgetQ.loading || (ready(budgetQ) && budgetQ.data?.revision !== accessRevision)
  const accessPending = !!weddingId && (isCouple !== true || waitingForBudget)
  const q = { ...budgetQ, data: accessPending ? null : budgetQ.data?.value ?? null }
  const beginBudgetAction = useLegacyActionScope(JSON.stringify([weddingId, accessPending]), weddingId)
  const tipsQ = useApi(() => !weddingId ? noWedding() : isCouple === true ? getTips(weddingId) : Promise.resolve({ items: [] }), [weddingId, isCouple])
  const server = q.data
  const canShowBudget = !accessPending && ready(q) && server !== null
  useLayoutEffect(() => {
    if (!linkedItemFocus.current || linkEdit || !canShowBudget || q.refreshing) return
    const target = document.getElementById(`budget-item-${linkedItemFocus.current}`)
    linkedItemFocus.current = null
    if (document.activeElement === document.body || document.activeElement === linkFocus.triggerRef.current) target?.focus()
  }, [canShowBudget, linkEdit, linkFocus.triggerRef, q.refreshing])
  const choices = server?.dealChoices ?? []
  /*
   * Общий бюджет может быть не задан: квиз с «пока не знаем» оставляет
   * колонку пустой, а сервер отдаёт `total: {amount: 0}` — контракт не
   * допускает `null`. Ноль здесь не сумма, а её отсутствие (R-178, ревью
   * D2-09): показывать «из 0 ₽ запланировано · 0%» значило бы говорить
   * паре, что денег нет. Вместо этого — «итог не задан» и поле ввода.
   */
  const budgetTotal = server?.total?.amount ?? 0
  const hasTotal = budgetTotal > 0
  /* Без ответа сервера показываем пусто, а не мок: подстановка мок-бюджета
     означала бы, что человек без свадьбы видит чужие 677 000 ₽ и верит им. */
  const cats = (server?.categories ?? []).map(c => {
    const items = [...(c.items ?? []), ...(c.linkedItems ?? [])].map(it => ({
      id: it.id ?? '',
      title: it.title ?? '',
      amount: it.amount?.amount ?? 0,
      custom: !!it.custom,
      linkedDealId: it.linkedDealId,
      linkedDealLabel: it.linkedDealLabel,
      dealLinkVersion: it.dealLinkVersion,
      purchaseId: it.purchaseId,
    }))
    return {
      id: c.id ?? '',
      name: c.title ?? '',
      /* Сумма категории — сделки плюс свои статьи, в одном месте (ревью
         D2-04): полоса и подсказка считаются от неё же. Раньше в строке
         стояли только сделки, и «Фейерверк» на 50 000 ₽ в «Прочем» давал
         «0К / 79К» при живой статье под той же строкой — категории не
         сходились с итогом на том же экране (ERR-0012, R-26). Сервер в
         `spent` статьи считает — считаем и здесь. */
      amount: c.committed?.amount ?? ((c.fromSlots ?? 0) + items.reduce((a, it) => a + (it.linkedDealId ? 0 : it.amount), 0)),
      unknownPrices: c.unknownPrices ?? 0,
      purchaseEstimate: c.estimatedPurchases?.amount,
      unknownPurchases: c.unknownPurchaseCosts ?? 0,
      limit: c.planned?.amount ?? 0,
      limitCustom: !!c.limitCustom,
      limitVersion: c.limitVersion ?? 0,
      color: c.color ?? 'var(--lav)',
      /* `live` в контракте — имена забронированной команды через разделитель,
         а не флаг: экран показывает их подписью «из команды». */
      live: c.live ?? undefined,
      items,
    }
  })
  /* Потрачено берём у сервера целиком: свои статьи он уже учёл. Раньше к
     серверной сумме прибавлялся локальный список `tt_budget_custom`, и одна и
     та же статья считалась дважды, как только доезжала на сервер. */
  const total = server?.spent?.amount ?? 0
  const unpricedCategories = cats.filter(category => category.unknownPrices > 0)
  const hasUnpricedDeals = unpricedCategories.length > 0
  const spentPct = pct(total, budgetTotal)
  /* Резерв на непредвиденное считает сервер — 10% от общего бюджета (План
     ч. 283). Доля на клиенте разошлась бы с серверной на первой правке. */
  const reserve = server?.reserve?.amount ?? 0
  const [totalDraft, setTotalDraft] = useState('')

  const write = async (id: string, fn: () => Promise<unknown>) => {
    /* Без свадьбы записывать некуда. Молчаливый выход отсюда читается как
       поломка: кнопка нажимается и ничего не происходит. */
    if (busyId || !canShowBudget || requestedAccessRevision.current !== accessRevision) return
    setErrAt(id)
    if (!weddingId) { setErr(t('Сначала создайте свадьбу — бюджет живёт в ней')); return }
    setBusyId(id)
    setErr(null)
    try { await fn(); q.reload() } catch (e) {
      /* Устаревшая версия резерва или лимита: бюджет перечитывается, черновик остаётся —
         иначе каждое следующее «Сохранить» шло со старой версией и снова получало 409
         (ревью 018, BF-08). */
      if (e instanceof ApiError && (e.code === 'stale_budget_settings' || e.code === 'stale_budget_limit' || e.code === 'stale_budget_item_link')) {
        if (e.code === 'stale_budget_item_link') setLinkEdit(null)
        q.reload()
        setErr(t('Бюджет изменился на другом устройстве — данные обновлены. Проверьте и сохраните ещё раз.'))
      } else setErr(explainError(e))
    } finally { setBusyId(null) }
  }
  /* Итог задаётся здесь же: до этого `budgetTotal` уходил только из квиза,
     и паре, ответившей «пока не знаем», задать его было негде. */
  const saveTotal = () => void write('total', async () => {
    const rubles = parseWholeRubles(totalDraft)
    if (rubles === null || rubles <= 0) { setErr(t('Введите бюджет целым числом рублей, например 150 000')); return }
    // поле «Общий бюджет, ₽» — рубли, на сервер уходят копейки
    await setBudgetTotal(weddingId!, rub(rubles))
    setTotalDraft('')
  })
  const add = () => void write('new', async () => {
    const rubles = parseWholeRubles(amount)
    if (rubles === null || rubles <= 0) { setErr(t('Введите сумму целым числом рублей, например 1 500')); return }
    const categoryId = cat || cats[0]?.id
    if (!name.trim() || !rubles || !categoryId) return
    // поле «Сумма, ₽» — рубли, на сервер уходят копейки
    const action = beginBudgetAction()
    const requestKey = budgetItemKey.current ??= newIdempotencyKey()
    try {
      await addBudgetItem(weddingId!, name.trim(), rub(rubles), categoryId, linkedDeal, requestKey, action.assertCurrent)
    } catch (error) {
      if (action.isCurrent()) {
        const uncertain = uncertainLegacyCommand(error)
        setCreateUncertain(uncertain)
        if (!uncertain) budgetItemKey.current = null
      }
      throw error
    }
    action.assertCurrent()
    budgetItemKey.current = null
    setCreateUncertain(false)
    setName(''); setAmount(''); setLinkedDeal(''); setAdding(false)
  })
  const saveLink = () => {
    if (!linkEdit) return
    void write('link-' + linkEdit.itemId, async () => {
      const action = beginBudgetAction()
      await setBudgetItemDealLink(weddingId!, linkEdit.itemId, { dealId: linkEdit.dealId || null, version: linkEdit.version }, action.assertCurrent)
      action.assertCurrent()
      linkedItemFocus.current = linkEdit.itemId
      setLinkEdit(null)
      tipsQ.reload()
    })
  }
  const removeItem = (id: string) => void write(id, () => deleteBudgetItem(weddingId!, id))
  const saveReserve = () => void write('reserve', async () => {
    if (!server) return
    const bps = parseReservePercent(reserveDraft)
    if (bps === null) { setErr(t('Резерв — число от 0 до 50, не больше двух знаков после запятой')); return }
    await setBudgetReserve(weddingId!, bps, server.settingsVersion)
    setReserveDraft('')
  })
  const saveLimit = (categoryId: string, version: number) => void write(`limit-${categoryId}`, async () => {
    const rubles = parseWholeRubles(limitDrafts[categoryId] ?? '')
    if (rubles === null) { setErr(t('Введите лимит целым числом рублей, например 150 000')); return }
    await setBudgetCategoryLimit(weddingId!, categoryId, { amount: rub(rubles), currency: 'RUB' }, version)
    setLimitDrafts(v => ({ ...v, [categoryId]: '' }))
  })
  const resetLimit = (categoryId: string, version: number) => void write(`limit-${categoryId}`, () => resetBudgetCategoryLimit(weddingId!, categoryId, version))

  return (
    <div className="pb-28">
      <TopBar back title={t('Бюджет')} sub={t('Распределение средств')} />
      {accessPending && <div className="px-5 mt-3">
        {!online ? <p role="status">{t('Подключитесь к интернету, чтобы открыть бюджет')}</p>
          : isCouple === false ? <p>{t('Бюджет ведёт пара — у вашей роли к нему доступа нет.')}</p>
          : membership.refreshing || (isCouple === true && waitingForBudget) ? <p role="status">{t('Загружаем…')}</p> : <AsyncState q={membership} />}
      </div>}
      {canShowBudget && <div className="px-5 mt-3"><button className="press w-full card p-4 text-left font-semibold" onClick={() => nav('/wedding/payments')}>{t('График платежей')} →</button>
        {server?.paymentSummary && <BudgetPaymentSummary summary={server.paymentSummary} />}
        <Link to="/wedding/purchases" className="press block w-full card p-4 mt-2 text-left font-semibold">{t('Покупки и аренда')} →</Link>
        {server?.rentalDeposits && <BudgetRentalDeposits summary={server.rentalDeposits} />}
      </div>}
      {!accessPending && <AsyncState q={q} forbiddenText={t('Бюджет ведёт пара — у вашей роли к нему доступа нет.')} />}
      <div className="px-5 mt-3">
        {/* Сводка — только когда бюджет пришёл. Без ответа здесь стояло
            «0 ₽ · 0% · из 0 ₽ запланировано», и это не «пусто», а
            «неизвестно»: такой экран пара читает как «денег не осталось». */}
        {canShowBudget && (
        <div className="card p-5">
          {hasUnpricedDeals && <p className="text-xs text-[var(--soft)]">{t('Известные обязательства')}</p>}
          <div className="flex justify-between items-end">
            <span className="text-[30px] font-extrabold tracking-tight tabular">{hasUnpricedDeals && total === 0 ? t('Не уточнено') : fmt(total)}</span>
            {hasTotal && (!hasUnpricedDeals || total > 0) && <span className="text-[var(--rose-deep)] font-bold">{spentPct}%</span>}
          </div>
          {hasTotal ? (
            <>
              <p className="text-[11.5px] text-[var(--soft)] mt-1">{hasUnpricedDeals
                ? <>{t('Лимит бюджета')} {fmt(budgetTotal)} · {t('Остаток уточняется')}</>
                : <>{t('из')} {fmt(budgetTotal)} {t('запланировано · осталось')} {fmt(Math.max(0, budgetTotal - total))}</>}</p>
              {hasUnpricedDeals && <div className="mt-2 space-y-1 text-xs text-[var(--soft)]">
                <p>{t('Цена уточняется по категориям')}</p>
                <ul className="space-y-0.5">
                  {unpricedCategories.map(category => <li key={category.id} className="[overflow-wrap:anywhere]">{category.name} · {category.unknownPrices}</li>)}
                </ul>
              </div>}
              {(!hasUnpricedDeals || total > 0) && <div className="mt-3"><Bar pct={spentPct} /></div>}
            </>
          ) : (
            <div className="mt-1">
              <p className="text-[11.5px] text-[var(--soft)]">{t('обязательств · итог не задан')}</p>
              <label htmlFor={`${draftLabelId}-total`} className="block mt-3 text-[11px] font-medium text-[var(--soft)]">{t('Общий бюджет, ₽')}</label>
              <div className="flex gap-2 mt-1">
                <input id={`${draftLabelId}-total`} value={totalDraft} onChange={e => setTotalDraft(e.target.value)} inputMode="numeric" placeholder={t('Общий бюджет, ₽')} className="flex-1 min-w-0 bg-[var(--bg)] rounded-xl px-4 py-3 text-[13px] placeholder:text-[var(--soft2)] tabular" />
                <button disabled={busyId === 'total'} onClick={saveTotal} className="press px-4 rounded-xl grad text-[var(--on-grad)] text-[12px] font-semibold disabled:opacity-50 shrink-0">{busyId === 'total' ? t('Сохраняем…') : t('Задать бюджет')}</button>
              </div>
              <p className="text-[10px] text-[var(--soft2)] mt-2 leading-relaxed">{t('Лимиты категорий и резерв появятся, когда задан общий бюджет.')}</p>
            </div>
          )}
          {hasTotal && <div className="mt-3 pt-3 border-t border-[var(--track)] space-y-2">
            <div className="flex justify-between items-center"><span className="text-[11.5px] text-[var(--soft)]">🛟 {t('Резерв на непредвиденное')}</span><b className="text-[12.5px] tabular">{fmt(reserve)}</b></div>
            {server && <p className="text-[11px] text-[var(--soft)]">{t('Сейчас')}: <span className="tabular">{percentText(server.reserveBps)} %</span></p>}
            <div className="flex gap-2 items-center"><input aria-label={t('Резерв, %')} value={reserveDraft} onChange={e => setReserveDraft(e.target.value)} inputMode="decimal" placeholder={server ? percentText(server.reserveBps) : ''} className="w-24 bg-[var(--bg)] rounded-lg px-3 py-2 text-xs" /><span className="text-xs">%</span><button disabled={busyId === 'reserve' || !reserveDraft.trim()} onClick={saveReserve} className="press px-3 py-2 rounded-lg bg-[var(--bg)] text-xs font-semibold disabled:opacity-50">{busyId === 'reserve' ? t('Сохраняем…') : t('Сохранить')}</button></div>
            {err && errAt === 'reserve' && <p role="alert" className="text-[11px] text-[var(--rose-ink)]">{err}</p>}
            <p className="text-[10px] text-[var(--soft2)]">{t('Можно выбрать от 0 до 50%. Резерв не увеличивает категории и не считается расходом.')}</p>
          </div>}
          {reserve > 0 && total > budgetTotal - reserve && (
            <p className="text-[10.5px] text-[var(--rose-ink)] mt-1.5">{t('Обязательства уже съели резерв — на неожиданности запаса нет')}</p>
          )}
          <div className="mt-4 space-y-4">
            {cats.map(b => (
              <div key={b.id}>
                <div className="flex justify-between text-[12.5px] items-center">
                  <span className="flex items-center gap-2"><i className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: b.color }} />{b.name}{b.live && <span className="text-[8.5px] font-bold px-1.5 py-0.5 rounded-full bg-[var(--sage-soft)] text-[var(--sage-ink)]">{t('из команды')}</span>}</span>
                  {/* Лимит категории — доля общего бюджета: без итога его нет,
                      и «/ 0К» с пустой полосой выдавали бы ноль за лимит. */}
                  <b className="tabular">{b.unknownPrices > 0
                    ? b.amount > 0 ? fmt(b.amount) : t('Не уточнено')
                    : <>{thousands(b.amount)}{t('К')}</>}
                    {hasTotal && <span className="text-[var(--soft)] font-normal text-[10.5px]">/ {thousands(b.limit)}{t('К')}</span>}
                  </b>
                </div>
                {b.unknownPrices > 0 && <p className="text-[10.5px] text-[var(--soft)] mt-1">
                  {t('Сделок с неуточнённой ценой')} <strong className="tabular">{b.unknownPrices}</strong>
                </p>}
                {b.purchaseEstimate !== undefined && <p className="text-[10.5px] text-[var(--soft)] mt-1">{t('Оценки покупок вне обязательств')} · <b>{fmt(b.purchaseEstimate)}</b></p>}
                {b.unknownPurchases > 0 && <p className="text-[10.5px] text-[var(--soft)] mt-1">{t('Покупок без стоимости')} <b>{b.unknownPurchases}</b></p>}
                {hasTotal && (b.unknownPrices === 0 || b.amount > 0) && (
                  <div className="h-1.5 rounded-full bg-[var(--track)] mt-1.5 overflow-hidden">
                    {/* Лимит 0 при расходах — полная полоса перерасхода, а не пустая (pct(x, 0) = 0; ревью 018, BF-11). */}
                    <div className="h-full rounded-full" style={{ width: `${b.limit > 0 ? Math.min(100, pct(b.amount, b.limit)) : b.amount > 0 ? 100 : 0}%`, background: b.amount > b.limit ? 'var(--rose-deep)' : b.color }} />
                  </div>
                )}
                {hasTotal && b.amount > b.limit && <p className="text-[10.5px] text-[var(--rose-ink)] mt-1">{t('Сверх лимита')}: <span className="tabular">{fmt(b.amount - b.limit)}</span></p>}
                {/* Лимит — своей строкой под категорией: третьим элементом в строке с названием
                    и суммой он сжимал её (ревью 018, BF-11). Имя категории — в доступных именах кнопок (BF-12). */}
                {hasTotal && <div className="flex flex-wrap gap-1 items-center mt-1.5">
                  <input aria-label={`${b.name} ${t('лимит, ₽')}`} value={limitDrafts[b.id] ?? ''} onChange={e => setLimitDrafts(v => ({...v,[b.id]:e.target.value}))} inputMode="numeric" placeholder={wholeRubles(b.limit)} className="w-28 bg-[var(--bg)] rounded-lg px-2 py-1.5 text-[11px] tabular" />
                  <button disabled={busyId === `limit-${b.id}` || !(limitDrafts[b.id] ?? '').trim()} onClick={() => saveLimit(b.id,b.limitVersion)} aria-label={`${t('Задать лимит')}: ${b.name}`} className="press px-2.5 py-1.5 rounded-lg bg-[var(--bg)] text-[11px] font-semibold disabled:opacity-50">{t('Лимит')}</button>
                  {b.limitCustom && <button disabled={busyId === `limit-${b.id}`} onClick={() => resetLimit(b.id,b.limitVersion)} aria-label={`${t('Вернуть автоматический лимит')}: ${b.name}`} className="press px-2.5 py-1.5 rounded-lg text-[11px] underline disabled:opacity-50">{t('Авто')}</button>}
                  {b.limitCustom && <span className="text-[10px] text-[var(--soft)]">{t('лимит задан вами')}</span>}
                </div>}
                {err && errAt === `limit-${b.id}` && <p role="alert" className="text-[11px] text-[var(--rose-ink)] mt-1">{err}</p>}
                {/* Свои статьи живут внутри своей категории: сервер помечает их
                    `custom`, и удалять можно только их. Прежний экран решал это
                    сравнением номера строки с длиной мок-списка — при другом
                    числе категорий крестик попадал не туда. */}
                {b.items.map(it => (
                  <div key={(it.purchaseId ? 'purchase-' : 'manual-') + it.id}
                    id={it.custom ? `budget-item-${it.id}` : undefined} tabIndex={it.custom ? -1 : undefined}
                    className="text-[11.5px] mt-1.5 pl-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)]">
                    <div className="flex justify-between items-center gap-2">
                      {it.purchaseId
                        ? <Link to={'/wedding/purchases?purchase=' + it.purchaseId} className="text-[var(--soft)] underline break-words min-w-0">{it.title}</Link>
                        : <span className="text-[var(--soft)] break-words min-w-0">{it.title}</span>}
                      <span className="flex items-center gap-1.5 shrink-0">
                        <b className="tabular">{fmt(it.amount)}</b>
                        {it.custom && (
                          <button disabled={!!busyId} onClick={() => removeItem(it.id)} className="press text-[var(--rose-deep)] text-[12px] disabled:opacity-50" aria-label={t('Удалить статью')}>×</button>
                        )}
                      </span>
                    </div>
                    {it.linkedDealId && <p className="mt-0.5 text-[var(--soft)]">
                      {t(choices.some(deal => deal.id === it.linkedDealId) ? 'Учтено в сделке' : 'Связано со сделкой')} <Link className="underline" to={'/deal/' + it.linkedDealId}>{it.linkedDealLabel || t('Открыть сделку')}</Link>
                      {!choices.some(deal => deal.id === it.linkedDealId) && <> · {t('Сделка не действует')}</>}
                    </p>}
                    {linkEdit?.itemId === it.id ? <div className="mt-1 flex flex-wrap gap-1">
                      <select ref={linkFocus.fieldRef} aria-label={t('Сделка для статьи')} value={linkEdit.dealId} disabled={!!busyId}
                        onChange={event => setLinkEdit({ ...linkEdit, dealId: event.target.value })}
                        className="min-w-0 max-w-full rounded-lg bg-[var(--bg)] px-2 py-1.5">
                        <option value="">{t('Учитывать отдельно')}</option>
                        {it.linkedDealId && !choices.some(deal => deal.id === it.linkedDealId) && <option value={it.linkedDealId}>{it.linkedDealLabel || t('Сделка не действует')}</option>}
                        {choices.map(deal => <option key={deal.id} value={deal.id}>{deal.label}</option>)}
                      </select>
                      <button disabled={!!busyId} onClick={saveLink} className="press rounded-lg bg-[var(--bg)] px-2 py-1.5 font-semibold">{t('Сохранить связь')}</button>
                      <button disabled={!!busyId} onClick={() => setLinkEdit(null)} className="press rounded-lg px-2 py-1.5">{t('Отмена')}</button>
                    </div> : it.custom && it.dealLinkVersion !== undefined && (it.linkedDealId || choices.length > 0) &&
                      <button ref={linkOpener === it.id ? linkFocus.triggerRef : undefined} disabled={!!busyId} onClick={() => {
                        setLinkOpener(it.id)
                        setLinkEdit({ itemId: it.id, dealId: it.linkedDealId ?? '', version: it.dealLinkVersion! })
                      }}
                        aria-label={`${t(it.linkedDealId ? 'Изменить связь со сделкой' : 'Связать со сделкой')} · ${it.title}`}
                        className="press underline text-[var(--soft)] mt-0.5">{t(it.linkedDealId ? 'Изменить связь со сделкой' : 'Связать со сделкой')}</button>}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
        )}
        {weddingId && wasCouple && ready(budgetQ) && budgetQ.data?.value && <FamilyContributions key={weddingId} weddingId={weddingId} checkingAccess={accessPending || budgetQ.refreshing} />}
        {canShowBudget && <>
        {import.meta.env.VITE_BUDGET_CURRENCY_ESTIMATE_ENABLED === 'true' && weddingId && !q.refreshing &&
          <BudgetCurrencyEstimate />}
        {/* Подсказка строится из настоящих чисел, а не вписана в разметку.
            Здесь стояло «Площадка и кейтеринг на 86% лимита. Зафиксируйте меню
            до 1 марта» — текст с процентом и датой, не связанными ни с чем.
            Показываем только когда есть о чём говорить: категория, которая
            реально подошла к своему лимиту. */}
        {/* Порог и текст — с сервера (правило §3.14 п. 3, 85 % плана): раньше
            экран считал свои 80 % по загруженной странице, и главная с бюджетом
            могли назвать разные проценты. */}
        {(isCouple === true && !tipsQ.refreshing ? tipsQ.data?.items ?? [] : []).filter(x => x.kind === 'budget').slice(0, 1).map(x => (
          <div key={x.categoryId ?? x.title} className="mt-3.5"><AiTip text={`${x.title}. ${x.body}`} /></div>
        ))}

        {/*
          * Блок «оплачено · предстоит · резерв» убран.
          *
          * Все три числа считались на клиенте по правилу «половина суммы
          * брони — аванс, вторая половина — доплата за 7 дней до даты».
          * Ни такого графика, ни резерва сервер не знает: он отдаёт цену
          * сделки и факт оплаты. Резерв «непредвиденное» 10% по плану ч. 283
          * заводится категорией бюджета — этого в ответе пока нет, и рисовать
          * его на клиенте значит показывать деньги, которых никто не отложил.
          */}

        {err && errAt !== 'reserve' && !errAt?.startsWith('limit-') && <p role="alert" className="text-[12px] text-[var(--rose-ink)] mt-3.5">{err}</p>}

        {adding ? (
          <div className="card p-4 mt-3.5 fade-up">
            <label htmlFor={`${draftLabelId}-expense-name`} className="block text-[11px] font-medium text-[var(--soft)]">{t('Название статьи расхода')}</label>
            <input id={`${draftLabelId}-expense-name`} ref={addFocus.fieldRef} value={name} disabled={createUncertain || !!busyId} onChange={e => setName(e.target.value)} placeholder={t('Статья расхода (например, «Фейерверк»)')} className="w-full bg-[var(--bg)] rounded-xl px-4 py-3 text-[13px] mt-1 placeholder:text-[var(--soft2)]" />
            <label htmlFor={`${draftLabelId}-expense-amount`} className="block mt-2.5 text-[11px] font-medium text-[var(--soft)]">{t('Сумма статьи, ₽')}</label>
            <input id={`${draftLabelId}-expense-amount`} value={amount} disabled={createUncertain || !!busyId} onChange={e => setAmount(e.target.value)} inputMode="numeric" placeholder={t('Сумма, ₽')} className="w-full bg-[var(--bg)] rounded-xl px-4 py-3 text-[13px] placeholder:text-[var(--soft2)] mt-1 tabular" />
            {/* Категорию спрашиваем, а не угадываем: сервер требует её при
                создании статьи, и «Прочее» по умолчанию спрятало бы расход не
                там, где его будут искать. */}
            <label htmlFor={`${draftLabelId}-expense-category`} className="block mt-2.5 text-[11px] font-medium text-[var(--soft)]">{t('Категория бюджета')}</label>
            <select id={`${draftLabelId}-expense-category`} disabled={createUncertain || !!busyId} value={cat || cats[0]?.id || ''} onChange={e => setCat(e.target.value)} className="w-full bg-[var(--bg)] rounded-xl px-4 py-3 text-[13px] mt-1">
              {cats.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            {(choices.length > 0 || linkedDeal) && <label className="block mt-2.5 text-[11.5px] text-[var(--soft)]">
              {t('Если расход уже входит в сделку')}
              <select value={linkedDeal} disabled={createUncertain || !!busyId} onChange={e => setLinkedDeal(e.target.value)}
                className="block w-full mt-1 bg-[var(--bg)] rounded-xl px-4 py-2.5 text-[13px] text-[var(--ink)]">
                <option value="">{t('Учитывать отдельно')}</option>
                {linkedDeal && !choices.some(deal => deal.id === linkedDeal) && <option value={linkedDeal}>{t('Сделка не действует')}</option>}
                {choices.map(deal => <option key={deal.id} value={deal.id}>{deal.label}</option>)}
              </select>
            </label>}
            {createUncertain && <p role="status" className="mt-2 text-xs">{t('Повторите сохранение с теми же данными.')}</p>}
            <div className="flex gap-2.5 mt-3">
              <button disabled={createUncertain || !!busyId} onClick={() => setAdding(false)} className="press flex-1 h-[44px] rounded-full bg-[var(--bg)] text-[12px] font-semibold text-[var(--soft)] disabled:opacity-50">{t('Отмена')}</button>
              <button disabled={!!busyId || !cats.length} onClick={add} className="press flex-1 h-[44px] rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold disabled:opacity-50">{busyId === 'new' ? t('Сохраняем…') : t(createUncertain ? 'Повторить сохранение' : 'Добавить')}</button>
            </div>
          </div>
        ) : (
          <button ref={addFocus.triggerRef} onClick={() => setAdding(true)} className="press w-full card-s mt-3.5 py-4 text-[13.5px] font-semibold flex items-center justify-center gap-2"><Plus size={16} />{t('Добавить расход')}</button>
        )}
        </>}
      </div>
    </div>
  )
}

/* Чек-лист */
type ChecklistReturn = {
  weddingId: string
  selectedWeddingId: string | null
  taskId: string
  period: string
  mineOnly: boolean
  unassignedOnly: boolean
}
type ChecklistLocation = { backToTask?: ChecklistReturn; restoreTask?: ChecklistReturn }

export function Checklist() {
  const store = useStore()
  const [params] = useSearchParams()
  const linkedWedding = params.get('wedding')
  const weddingId = linkedWedding && /^[0-9a-f-]{36}$/i.test(linkedWedding) ? linkedWedding : store.weddingId
  const linkedTask = params.get('task')
  const checklistScope = useLegacySessionKey(JSON.stringify([weddingId, store.weddingId]))
  const { state } = useLocation()
  const location = state as ChecklistLocation | null
  const sameContext = (target?: ChecklistReturn) => !!target && target.weddingId === weddingId && target.selectedWeddingId === store.weddingId
  const restoreTask = sameContext(location?.restoreTask) ? location?.restoreTask : undefined
  const backToTask = sameContext(location?.backToTask) ? location?.backToTask : undefined
  // A second notification can change only the query string on this same route.
  // Key the editor session by its target so filters and drafts cannot point at
  // the previous task/wedding. Reloading the URL uses the same initial target.
  return <ChecklistContent key={JSON.stringify([checklistScope, linkedTask])} scope={checklistScope}
    weddingId={weddingId} linkedWedding={linkedWedding} linkedTask={linkedTask}
    restoreTask={restoreTask?.weddingId === weddingId && restoreTask?.taskId === linkedTask ? restoreTask : undefined}
    backToTask={backToTask?.weddingId === weddingId && backToTask?.taskId !== linkedTask ? backToTask : undefined} />
}

function ChecklistContent({ weddingId, linkedWedding, linkedTask, scope, restoreTask, backToTask }: {
  weddingId: string | null; linkedWedding: string | null; linkedTask: string | null; scope: string
  restoreTask?: ChecklistReturn; backToTask?: ChecklistReturn
}) {
  const store = useStore()
  const navigate = useNavigate()
  const weddingQ = useApi(() => weddingId ? getWedding(weddingId) : Promise.resolve(null), [weddingId])
  const weddingDate = weddingQ.data?.date !== undefined ? weddingQ.data.date : linkedWedding ? null : store.weddingDate
  const [now] = useState(() => Date.now())
  const stage = checklistStage(weddingDate, weddingQ.data?.tz ?? 'Europe/Moscow', now)
  const [period, setPeriod] = useState(restoreTask?.period ?? 'all')
  const [adding, setAdding] = useState(false)
  const addFocus = useInlineFormFocus(adding)
  const [title, setTitle] = useState('')
  const [mineOnly, setMineOnly] = useState(restoreTask?.mineOnly ?? false)
  const [newPlan, setNewPlan] = useState<TaskPlanningValue>({ assigneeId: '', due: '', dueMode: 'relative' })
  const [planningId, setPlanningId] = useState<string | null>(null)
  const [exclusion, setExclusion] = useState<{ id: string; reason: string } | null>(null)
  const [dependencyOverride, setDependencyOverride] = useState<{ id: string; reason: string } | null>(null)
  const [taskOpeners, setTaskOpeners] = useState<Partial<Record<'plan' | 'rename' | 'exclude' | 'override', string>>>({})
  const rememberTaskOpener = (action: keyof typeof taskOpeners, taskId: string) =>
    setTaskOpeners(previous => ({ ...previous, [action]: taskId }))
  const [unassignedOnly, setUnassignedOnly] = useState(restoreTask?.unassignedOnly ?? false)
  const linkedTaskFocused = useRef(false)
  const captureChecklist = useLegacyActionScope(scope, store.weddingId)
  const writing = useRef(false)

  /* Чек-лист приходит с сервера: он собирается там при создании свадьбы вместе
     с мозаикой и таймингом, одной транзакцией. Локальные `tt_tasks_extra` и
     `tt_tasks_done` были заменой этому, пока сервера не было. */
  const meQ = useApi(() => getMe(), [])
  const membersQ = useApi(() => weddingId ? getMembers(weddingId) : Promise.resolve([]), [weddingId])
  const members = membersQ.data ?? []
  const membersReady = ready(membersQ) && !membersQ.refreshing
  const meReady = ready(meQ) && !!meQ.data?.id
  const canManageApplicability = meReady && membersReady && members.some(m => m.user?.id === meQ.data?.id && m.role === 'couple')
  const q = useApi(() => weddingId ? getTasks(weddingId, false, captureChecklist()) : noWedding(), [weddingId, captureChecklist])
  const applicabilityQ = useApi(() => weddingId && canManageApplicability ? getTasks(weddingId, true) : Promise.resolve([]), [weddingId, canManageApplicability])
  /* Пока запись идёт, строка не отзывается на повторные нажатия: два быстрых
     тапа по галочке — это две записи, и вторая отменяла бы первую. */
  const [busyId, setBusyId] = useState<string | null>(null)
  /* Ошибка помнит, чьё действие её вызвало: у раскрытой задачи она стоит под
     строкой, остальные — внизу списка (фича 008). */
  const [err, setErr] = useState<{ id: string; text: string } | null>(null)
  const [confirmDel, setConfirmDel] = useState<string | null>(null)
  /*
   * Деталь задачи (фича 008, План §20.1 экран 12 — «внутри»): тап по названию
   * раскрывает строку — срок, период, «Переименовать», «Удалить». Отдельного
   * маршрута нет: заметок у задачи в контракте нет, и экран из двух строк не
   * стоит перехода. Галочка при этом осталась галочкой — своей кнопкой слева.
   */
  const [openId, setOpenId] = useState<string | null>(linkedTask)
  const [renaming, setRenaming] = useState<string | null>(null)
  const localizedRenameDraft = useRef<{ id: string; title: string } | null>(null)
  const renameFocus = useInlineFormFocus(renaming !== null, renaming)
  const planFocus = useInlineFormFocus<HTMLElement>(planningId !== null, planningId)
  const exclusionFocus = useInlineFormFocus<HTMLTextAreaElement>(exclusion !== null, exclusion?.id)
  const overrideFocus = useInlineFormFocus<HTMLTextAreaElement>(dependencyOverride !== null, dependencyOverride?.id)
  const [draft, setDraft] = useState('')
  /* Поля контракта опциональны — приводим один раз здесь, чтобы дальше по
     экрану не тащить `?? ''` в каждом сравнении. */
  /* Срок считает сервер от даты свадьбы. Пока даты нет, срока нет ни у одной
     задачи — и это честнее выдуманного «через месяц». Признака срочности в
     контракте по-прежнему нет: цветной точки на строке не будет. */
  const applicabilityTasks = canManageApplicability ? applicabilityQ.data ?? [] : []
  const applicabilityById = new Map(applicabilityTasks.map(task => [task.id, task.applicability]))
  const allTasks = (q.data ?? []).map(x => ({
    id: x.id ?? '', title: x.title ?? '', period: x.period ?? '', done: !!x.done, custom: !!x.custom,
    due: x.due ?? null,
    dueMode: x.dueMode ?? 'relative',
    assignee: x.assignee ?? null,
    reminderDaysBefore: x.reminderDaysBefore ?? null, reminderTime: x.reminderTime ?? '09:00',
    applicability: applicabilityById.get(x.id),
    planPriority: x.planPriority,
    blockers: x.blockers ?? [],
  }))
  const activeTaskIds = new Set(allTasks.map(task => task.id))
  const excludedTasks = applicabilityTasks.filter(task => task.applicability?.reason && task.id && !activeTaskIds.has(task.id))
  const visibleTasks = mineOnly ? (meReady ? allTasks.filter(x => x.assignee?.userId === meQ.data!.id) : [])
    : unassignedOnly ? allTasks.filter(x => !x.assignee) : allTasks
  const filteredTasks = visibleTasks.filter(task => period === 'all' || task.period === period)
  const linkedRow = linkedTask && openId === linkedTask ? allTasks.find(task => task.id === linkedTask) : undefined
  const outsideFilter = !!restoreTask && !!linkedRow && (!mineOnly || meReady)
    && !filteredTasks.some(task => task.id === linkedTask)
  const list = outsideFilter && linkedRow ? [linkedRow, ...filteredTasks] : filteredTasks
  const done = allTasks.filter(t => t.done).map(t => t.id)
  const linkedRowReady = !!linkedRow && ready(q) && !q.refreshing && (!mineOnly || meReady)
  useLayoutEffect(() => {
    if (!linkedTask || !linkedRowReady || linkedTaskFocused.current) return
    const button = document.getElementById(`checklist-task-${linkedTask}`)
    if (!button) return
    linkedTaskFocused.current = true
    if (document.activeElement !== document.body) return
    button.focus({ preventScroll: true })
    button.scrollIntoView?.({ block: 'nearest' })
  }, [linkedTask, linkedRowReady])

  /* Галочка — общая на пару: её ставит один, а видят оба. Поэтому она едет на
     сервер, а не в `tt_tasks_done` на этом телефоне, и список перечитывается
     ответом сервера, а не подкручивается на месте. */
  const write = async (fn: () => Promise<unknown>, id: string): Promise<boolean> => {
    /* Без свадьбы записывать некуда — и молчать об этом нельзя: кнопка, которая
       ничего не делает и ничего не говорит, читается как поломка. */
    if (!weddingId) { setErr({ id, text: t('Сначала создайте свадьбу — задачи живут в ней') }); return false }
    if (writing.current || busyId || q.refreshing || !ready(q)) return false
    writing.current = true
    setBusyId(id)
    setErr(null)
    try {
      await fn()
      q.reload()
      if (canManageApplicability) applicabilityQ.reload()
      return true
    }
    catch (e) { setErr({ id, text: explainError(e) }); return false }
    finally { writing.current = false; setBusyId(null) }
  }
  const changeApplicability = (id: string, revision: string, reason: string | null) => void write(async () => {
    try {
      await setTaskApplicability(weddingId!, id, { expectedRevision: revision, reason })
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        q.reload()
        applicabilityQ.reload()
      }
      throw error
    }
    setExclusion(null)
    setDependencyOverride(null)
    if (reason !== null) setOpenId(null)
  }, id)
  /* Удалить можно только свою задачу: шаблонные сервер удалять не даёт (409
     `system_task`), и кнопки у них нет — кнопка с заведомым отказом равна
     кнопке без действия (R-176). Переименовать даёт любую. */
  const removeTask = (id: string) => void write(async () => {
    await deleteTask(weddingId!, id)
    setConfirmDel(null)
  }, id)
  const rename = (id: string) => void write(async () => {
    const title = draft.trim()
    if (!title) return
    // Не превращаем неизменённый перевод шаблонной задачи в новое сохранённое название.
    if (localizedRenameDraft.current?.id === id && localizedRenameDraft.current.title.trim() === title) {
      setRenaming(null)
      return
    }
    await renameTask(weddingId!, id, title)
    setRenaming(null)
  }, id)
  const addTask = () => void write(async () => {
    if (!title.trim() || (newPlan.reminderDaysBefore != null && !newPlan.reminderTime)) return
    await addTaskApi(weddingId!, {
      title: title.trim(),
      period: period === 'all' ? '9' : period,
      dueMode: newPlan.dueMode,
      ...(newPlan.reminderDaysBefore != null ? { reminderDaysBefore: newPlan.reminderDaysBefore, reminderTime: newPlan.reminderTime ?? '09:00' } : {}),
      ...(newPlan.due ? { due: newPlan.due } : newPlan.dueMode === 'fixed' ? { due: null } : {}),
      ...(membersReady && newPlan.assigneeId ? { assigneeId: newPlan.assigneeId } : {}),
    })
    setTitle(''); setNewPlan({ assigneeId: '', due: '', dueMode: 'relative' }); setAdding(false)
  }, 'new')
  const openTasks = allTasks.filter(task => !task.done && (!weddingDate || task.planPriority !== 'date'))
  const priorities = shortPreparationPriorities(openTasks, stage.period)
  const nextTask = (stage.days === null ? openTasks.find(task => task.planPriority === 'date') : undefined)
    ?? openTasks.find(task => task.period === stage.period)
    ?? (stage.days !== null && stage.days <= 0 ? undefined : openTasks.find(task => !['wedding_day', 'after_wedding'].includes(task.period)))
  const showTask = (task: (typeof allTasks)[number]) => {
    setMineOnly(false)
    setUnassignedOnly(false)
    setPeriod(task.period || 'all')
    setOpenId(task.id)
    setRenaming(null)
    setConfirmDel(null)
    setPlanningId(null)
    setExclusion(null)
    setDependencyOverride(null)
    requestAnimationFrame(() => {
      const button = document.getElementById(`checklist-task-${task.id}`)
      button?.scrollIntoView?.({ block: 'nearest' })
      button?.focus({ preventScroll: true })
    })
  }
  const backToTaskPath = backToTask
    ? '/wedding/checklist?' + new URLSearchParams({ task: backToTask.taskId, wedding: backToTask.weddingId })
    : null
  const returnAfterCompletion = async (id: string, work: () => Promise<unknown>) => {
    const origin = captureChecklist()
    const saved = await write(work, id)
    if (saved && origin.isCurrent() && backToTaskPath && backToTask && linkedTask === id) {
      void navigate(backToTaskPath, { replace: true, state: { restoreTask: backToTask } satisfies ChecklistLocation })
    }
  }
  const toggle = (task: (typeof allTasks)[number]) => {
    if (!task.done && task.blockers.length) { showTask(task); return }
    const updateTask = async () => {
      try { await setTaskDone(weddingId!, task.id, !task.done) }
      catch (error) {
        if (error instanceof ApiError && error.code === 'task_dependencies_pending') {
          q.reload()
          showTask(task)
        }
        throw error
      }
    }
    if (task.done) void write(updateTask, task.id)
    else void returnAfterCompletion(task.id, updateTask)
  }
  const showGuestReplies = () => {
    if (!weddingId) return
    if (store.weddingId !== weddingId) store.setWeddingId(weddingId)
    void navigate('/wedding/guests')
  }
  const completeWithReason = (id: string, reason: string) => void returnAfterCompletion(id, async () => {
    await patchTask(weddingId!, id, { done: true, dependencyOverrideReason: reason })
    setDependencyOverride(null)
  })

  return (
    <div className="pb-28">
      <TopBar back title={t('Чек-лист')} sub={t('Что уже сделано, что впереди')} right={
        <button ref={addFocus.triggerRef} disabled={!ready(q) || q.refreshing || !!busyId} onClick={() => setAdding(true)} className="press h-10 px-4 rounded-full bg-[var(--card)] text-[12px] font-semibold text-[var(--rose-deep)]" style={{ boxShadow: 'var(--shadow)' }}>{t('+ Задача')}</button>
      } />
      <AsyncState q={q} />
      {backToTaskPath && ready(q) && !q.refreshing && <Link replace to={backToTaskPath}
        state={{ restoreTask: backToTask } satisfies ChecklistLocation}
        className="mx-5 inline-flex min-h-11 items-center text-sm font-semibold underline">
        {t('Вернуться к ожидающей задаче')}
      </Link>}
      <div className="px-5 mt-3 space-y-3">
        <div className="card p-4 flex items-center gap-4">
          <div className="text-center shrink-0 w-[72px]">
            <b className="font-serif-d text-[28px] tabular leading-none">{stage.days === null ? '—' : Math.abs(stage.days)}</b>
            <p className="text-xs text-[var(--soft)] mt-1 break-words">{stage.days === null ? t('дата не выбрана') : stage.days < 0 ? t('дней после свадьбы') : t('дней до дня X')}</p>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-[11px] text-[var(--soft)]">{t('Ваш этап сейчас:')} <b className="text-[var(--ink)]">{taskPeriodLabel(stage.period)}</b></p>
            {priorities.length === 0 && nextTask && (
              <button onClick={() => showTask(nextTask)} className="press mt-2 w-full text-left bg-[var(--rose-soft)] rounded-xl px-3 py-2">
                <p className="text-xs font-bold uppercase tracking-wide text-[var(--rose-ink)] break-words">{t('Следующий шаг →')}</p>
                <p className="text-[12px] font-semibold mt-0.5 truncate">{nextTask.custom ? nextTask.title : t(nextTask.title)}</p>
              </button>
            )}
            {/* «Всё сделано» — утверждение о списке, и без списка его нет:
                при отказе сервера оно поздравляло с готовностью, которой не
                видело. */}
            {!nextTask && priorities.length === 0 && ready(q) && done.length === allTasks.length && <p className="text-[12px] font-semibold text-[var(--sage-deep)] mt-2">{allTasks.length ? t('Всё сделано — вы полностью готовы ✓') : t('Чек-лист пуст — добавьте первую задачу')}</p>}
          </div>
        </div>
        {priorities.length > 0 && (
          <section aria-label={t('Приоритеты подготовки')} className="card p-4">
            <h2 className="text-[13px] font-semibold">{t('Приоритеты подготовки')}</h2>
            <ul className="mt-2 space-y-1">
              {priorities.map(task => <li key={task.id}>
                <button onClick={() => showTask(task)} className="press w-full rounded-lg px-2 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">
                  <span className="block text-[13px] font-semibold">{task.custom ? task.title : t(task.title)}</span>
                  <span className="block text-[11px] text-[var(--soft)]">{task.blockers.length
                    ? t('Сначала проверьте условия задачи')
                    : task.planPriority === 'foundation' ? t('От этого зависят другие решения') : t('Нужно для ближайшего этапа')}</span>
                </button>
              </li>)}
            </ul>
          </section>
        )}
        {ready(q) && (
          <div className="card-s px-4 py-3 flex items-center gap-3">
            {/* Пустой список — это 0 из 0: деление на ноль рисовало «NaN%». */}
            <b className="text-[12px] whitespace-nowrap">{done.length} {t('из')} {allTasks.length}</b>
            <div className="flex-1 h-1.5 rounded-full bg-[var(--track)] overflow-hidden">
              <div className="h-full grad rounded-full transition-all duration-500" style={{ width: `${pct(done.length, allTasks.length)}%` }} />
            </div>
            <span className="text-[10px] font-bold text-[var(--sage-deep)] tabular">{pct(done.length, allTasks.length)}%</span>
          </div>
        )}
      </div>
      <div className="px-5 flex gap-2 mt-3 overflow-x-auto no-scrollbar">
        <button disabled={!meReady} aria-pressed={mineOnly} onClick={() => { setMineOnly(v => !v); setUnassignedOnly(false); setPeriod('all') }} className={cn('press px-4 py-2.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap disabled:opacity-50', mineOnly ? 'grad text-[var(--on-grad)]' : 'bg-[var(--card)] text-[var(--soft)]')}>{t('Мои задачи')}</button>
        <button aria-pressed={unassignedOnly} onClick={() => { setUnassignedOnly(v => !v); setMineOnly(false); setPeriod('all') }} className={cn('press px-4 py-2.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap', unassignedOnly ? 'grad text-[var(--on-grad)]' : 'bg-[var(--card)] text-[var(--soft)]')}>{t('Без ответственного')}</button>
        <button onClick={() => { setPeriod('all'); setMineOnly(false); setUnassignedOnly(false) }} className="press px-4 py-2.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap bg-[var(--card)]">{t('Все задачи')}</button>
        {CHECKLIST_PERIODS.map(id => (
          <button key={id} aria-pressed={period === id} onClick={() => { setPeriod(id); setMineOnly(false); setUnassignedOnly(false) }} className={cn('press px-4 py-2.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap', period === id ? 'grad text-[var(--on-grad)]' : 'bg-[var(--card)] text-[var(--soft)]')} style={{ boxShadow: 'var(--shadow)' }}>{taskPeriodLabel(id)}</button>
        ))}
      </div>
      <div className="px-5 mt-4">
        {adding && (
          <div role="group" aria-label={t('Новая задача')} className="card p-4 mb-3.5 fade-up">
            <label className="block">
              <span className="block mb-1 text-[11px] font-medium text-[var(--soft)]">{t('Название новой задачи')}</span>
              <input ref={addFocus.fieldRef} value={title} onChange={e => setTitle(e.target.value)} onKeyDown={e => e.key === 'Enter' && addTask()}
              placeholder={t('Новая задача…')} className="w-full bg-[var(--bg)] rounded-xl px-4 py-3 text-[13px] placeholder:text-[var(--soft2)]" />
            </label>
            <TaskPlanningFields value={newPlan} onChange={setNewPlan} members={members} membersReady={membersReady}
              hasWeddingDate={!!weddingDate} disabled={!!busyId || q.refreshing} />
            <div className="flex gap-2.5 mt-3">
              <button onClick={() => setAdding(false)} className="press flex-1 h-[42px] rounded-full bg-[var(--bg)] text-[12px] font-semibold text-[var(--soft)]">{t('Отмена')}</button>
              <button disabled={!!busyId || q.refreshing || !title.trim() || (newPlan.reminderDaysBefore != null && !newPlan.reminderTime)} onClick={addTask} className="press flex-1 h-[42px] rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold disabled:opacity-50">{busyId === 'new' ? t('Сохраняем…') : t('Добавить')}</button>
            </div>
          </div>
        )}
        <div className="card px-4 py-1.5">
          {list.map((task, i) => {
            const isDone = done.includes(task.id)
            const open = openId === task.id
            return (
              <div key={task.id} className={cn(i !== list.length - 1 && 'border-b border-[var(--track)]')}>
                <div className="flex items-center gap-1">
                  {/* Галочка и название — две кнопки, а не одна: кнопка внутри
                      кнопки невалидна, а тап по названию теперь раскрывает
                      строку, не отмечает задачу. */}
                  <button disabled={!!busyId || q.refreshing} onClick={() => toggle(task)} aria-label={isDone ? t('Снять отметку') : task.blockers.length ? t('Показать условия задачи') : t('Отметить выполненной')} className="py-3.5 pr-2 shrink-0 disabled:opacity-60">
                    <span className={cn('w-[26px] h-[26px] rounded-[9px] flex items-center justify-center text-[12px] shrink-0 transition-all',
                      isDone ? 'bg-[var(--sage-soft)] text-[var(--sage-ink)]' : 'bg-[var(--card)] border-[1.5px] border-[var(--line)] text-[var(--rose-deep)] font-bold text-[11px]')}>
                      {isDone ? '✓' : i + 1}
                    </span>
                  </button>
                  <button id={`checklist-task-${task.id}`} onClick={() => { setOpenId(open ? null : task.id); setRenaming(null); setConfirmDel(null); setPlanningId(null); setExclusion(null); setDependencyOverride(null) }} aria-expanded={open} className="flex-1 min-w-0 flex items-center gap-3 py-3.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">
                    <span className={cn('flex-1 text-[13px]', isDone && 'text-[var(--soft)] line-through')}>{task.custom ? task.title : t(task.title)}</span>
                    {/* Точка «важный срок» убрана: признака срочности в контракте
                        нет, и все точки были одного цвета при подписи о двух. */}
                    {task.due && <span className="text-[10.5px] text-[var(--soft)] tabular shrink-0">{shortWeddingDate(task.due)}</span>}
                  </button>
                </div>
                {open && (
                  <div className="pb-3.5 pl-9 fade-up">
                    {/* Срок считает сервер от даты свадьбы; без даты его нет ни у
                        одной задачи — и это говорится словами, не пустотой. */}
                    <p className="text-[11px] text-[var(--soft)]">
                      {t('Срок:')} {task.due ? formatWeddingDate(task.due) : t('Срок не задан')} {task.period && <>· {taskPeriodLabel(task.period)}</>}
                      {task.due && <> · {task.dueMode === 'fixed' ? t('фиксированный') : t('следует за свадьбой')}</>}
                    </p>
                    <p className="text-[11px] text-[var(--soft)] mt-1">{t('Ответственный:')} {task.assignee?.name || t('не назначен')}</p>
                    {task.blockers.length > 0 && (
                      <section aria-label={t('Условия завершения')} className="mt-2 rounded-xl bg-[var(--bg)] p-3">
                        <h3 className="text-[12px] font-semibold">{t('Условия завершения')}</h3>
                        <ul className="mt-1 space-y-1 text-[12px]">
                          {task.blockers.map(blocker => <li key={blocker.kind === 'task' ? blocker.taskId : blocker.kind}>
                            {blocker.kind === 'task' ? (
                              <Link className="text-[var(--rose-ink)] underline"
                                to={'/wedding/checklist?' + new URLSearchParams({ task: blocker.taskId, wedding: weddingId ?? '' })}
                                state={weddingId ? { backToTask: {
                                  weddingId, selectedWeddingId: store.weddingId, taskId: task.id, period, mineOnly, unassignedOnly,
                                } } satisfies ChecklistLocation : undefined}>
                                {t('Сначала выполните задачу')} «{t(blocker.title)}»
                              </Link>
                            ) : (
                              <button className="text-left text-[var(--rose-ink)] underline" onClick={showGuestReplies}>
                                {t('Ждём ответы гостей')} ({blocker.pendingCount})
                              </button>
                            )}
                          </li>)}
                        </ul>
                        {canManageApplicability && (dependencyOverride?.id === task.id ? (
                          <form className="mt-3 space-y-2" onSubmit={event => {
                            event.preventDefault()
                            const reason = dependencyOverride.reason.trim()
                            if (reason) completeWithReason(task.id, reason)
                          }}>
                            <label className="block text-[11px] text-[var(--soft)]">
                              {t('Почему завершаете сейчас')}
                              <textarea ref={overrideFocus.fieldRef} required maxLength={500} rows={2} value={dependencyOverride.reason}
                                onChange={event => setDependencyOverride({ id: task.id, reason: event.target.value })}
                                className="mt-1 w-full rounded-lg bg-[var(--card)] px-3 py-2 text-[13px]" />
                            </label>
                            <div className="flex flex-wrap gap-2">
                              <button disabled={!!busyId || q.refreshing || !dependencyOverride.reason.trim()}
                                className="press rounded-full grad px-3 py-1.5 text-[11px] font-semibold text-[var(--on-grad)] disabled:opacity-50">{t('Подтвердить завершение')}</button>
                              <button type="button" onClick={() => setDependencyOverride(null)} className="press rounded-full bg-[var(--card)] px-3 py-1.5 text-[11px]">{t('Отмена')}</button>
                            </div>
                          </form>
                        ) : (
                          <button ref={taskOpeners.override === task.id ? overrideFocus.triggerRef : undefined}
                            disabled={!!busyId || q.refreshing} onClick={() => {
                              rememberTaskOpener('override', task.id)
                              setDependencyOverride({ id: task.id, reason: '' })
                            }}
                            className="press mt-2 rounded-full bg-[var(--card)] px-3 py-1.5 text-[11px] font-semibold disabled:opacity-50">{t('Завершить с причиной')}</button>
                        ))}
                      </section>
                    )}
                    <button ref={taskOpeners.plan === task.id ? planFocus.triggerRef : undefined}
                      disabled={!!busyId || q.refreshing} onClick={() => {
                        rememberTaskOpener('plan', task.id)
                        setPlanningId(planningId === task.id ? null : task.id)
                      }}
                      className="press text-[11px] font-semibold px-3 py-2 mt-2 rounded-full bg-[var(--bg)] disabled:opacity-50">{t('Ответственный и срок')}</button>
                    {planningId === task.id && <TaskPlanningEditor key={task.id} task={task} members={members} membersReady={membersReady}
                      firstFieldRef={planFocus.fieldRef} hasWeddingDate={!!weddingDate} disabled={!!busyId || q.refreshing}
                      onSave={patch => write(() => patchTask(weddingId!, task.id, patch), task.id)} onCancel={() => setPlanningId(null)} />}
                    {renaming === task.id ? (
                      <div className="flex items-center gap-2 mt-2">
                        <input ref={renameFocus.fieldRef} value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={e => e.key === 'Enter' && rename(task.id)} aria-label={t('Название задачи')}
                          className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-[var(--bg)] text-[12.5px] outline-none" />
                        <button disabled={busyId === task.id || !draft.trim()} onClick={() => rename(task.id)} className="press text-[11px] font-bold text-[var(--sage-deep)] disabled:opacity-50">{busyId === task.id ? t('Сохраняем…') : t('Сохранить')}</button>
                        <button onClick={() => setRenaming(null)} className="press text-[11px] text-[var(--soft)]">{t('Отмена')}</button>
                      </div>
                    ) : (
                      <div className="flex gap-2 mt-2">
                        <button ref={taskOpeners.rename === task.id ? renameFocus.triggerRef : undefined}
                          onClick={() => {
                            const title = task.custom ? task.title : t(task.title)
                            localizedRenameDraft.current = !task.custom && title !== task.title ? { id: task.id, title } : null
                            rememberTaskOpener('rename', task.id); setRenaming(task.id); setDraft(title); setConfirmDel(null)
                          }}
                          className="press text-[11px] font-semibold px-3 py-1.5 rounded-full bg-[var(--bg)]">{t('Переименовать')}</button>
                        {task.custom && (
                          confirmDel === task.id
                            ? <button disabled={!!busyId || q.refreshing} onClick={() => removeTask(task.id)} className="press text-[11px] font-bold px-3 py-1.5 rounded-full bg-[var(--rose-deep)] text-[var(--card)] disabled:opacity-50">{busyId === task.id ? t('Удаляем…') : t('Удалить?')}</button>
                            : <button onClick={() => setConfirmDel(task.id)} className="press text-[11px] font-semibold px-3 py-1.5 rounded-full bg-[var(--bg)] text-[var(--rose-ink)]">{t('Удалить')}</button>
                        )}
                      </div>
                    )}
                    {task.applicability && !task.applicability.reason && (
                      exclusion?.id === task.id ? (
                        <form className="mt-2 space-y-2" onSubmit={event => {
                          event.preventDefault()
                          const reason = exclusion.reason.trim()
                          if (reason && task.applicability) changeApplicability(task.id, task.applicability.revision, reason)
                        }}>
                          <label className="block text-[11px] text-[var(--soft)]">
                            {t('Причина исключения')}
                            <textarea ref={exclusionFocus.fieldRef} required maxLength={500} rows={2} value={exclusion.reason}
                              onChange={event => setExclusion({ id: task.id, reason: event.target.value })}
                              className="mt-1 w-full rounded-lg bg-[var(--bg)] px-3 py-2 text-[13px]" />
                          </label>
                          <div className="flex flex-wrap gap-2">
                            <button disabled={!!busyId || q.refreshing || applicabilityQ.refreshing || !exclusion.reason.trim()} className="press rounded-full grad px-3 py-1.5 text-[11px] font-semibold text-[var(--on-grad)] disabled:opacity-50">{t('Исключить задачу')}</button>
                            <button type="button" onClick={() => setExclusion(null)} className="press rounded-full bg-[var(--bg)] px-3 py-1.5 text-[11px]">{t('Отмена')}</button>
                          </div>
                        </form>
                      ) : (
                        <button ref={taskOpeners.exclude === task.id ? exclusionFocus.triggerRef : undefined}
                          disabled={!!busyId || q.refreshing || applicabilityQ.refreshing} onClick={() => {
                            rememberTaskOpener('exclude', task.id)
                            setExclusion({ id: task.id, reason: '' })
                          }}
                          className="press mt-2 rounded-full bg-[var(--bg)] px-3 py-1.5 text-[11px] font-semibold disabled:opacity-50">{t('Не относится к свадьбе')}</button>
                      )
                    )}
                    {err?.id === task.id && <p role="alert" className="text-[11px] text-[var(--rose-ink)] mt-2 leading-relaxed">{err.text}</p>}
                  </div>
                )}
              </div>
            )
          })}
        </div>
        {outsideFilter && ready(q) && !q.refreshing && <p className="text-[12px] text-[var(--soft)] mt-3" role="status">{t('Открытая задача больше не входит в выбранный фильтр.')}</p>}
        {ready(q) && !list.length && (!mineOnly || meReady) && <p className="text-[12px] text-[var(--soft)] mt-3" role="status">{t('Нет задач по выбранному фильтру')}</p>}
        {canManageApplicability && (applicabilityQ.error || applicabilityQ.forbidden) && <AsyncState q={applicabilityQ} />}
        {excludedTasks.length > 0 && <details className="card mt-3 p-4">
          <summary className="cursor-pointer text-[13px] font-semibold">{t('Исключённые задачи')} ({excludedTasks.length})</summary>
          <ul className="mt-3 space-y-3">
            {excludedTasks.map(task => task.id && task.applicability && (
              <li key={task.id} className="border-t border-[var(--track)] pt-2">
                <p className="text-[13px] font-semibold">{task.title}</p>
                <p className="whitespace-pre-wrap break-words text-[12px] text-[var(--soft)]">{task.applicability.reason}</p>
                <button disabled={!!busyId || !ready(q) || q.refreshing || applicabilityQ.refreshing} onClick={() => {
                  if (task.id && task.applicability) changeApplicability(task.id, task.applicability.revision, null)
                }} className="press mt-2 rounded-full bg-[var(--bg)] px-3 py-1.5 text-[11px] font-semibold disabled:opacity-50">{t('Вернуть в план')}</button>
                {err?.id === task.id && <p role="alert" className="mt-2 text-[11px] text-[var(--rose-ink)]">{err.text}</p>}
              </li>
            ))}
          </ul>
        </details>}
        {meQ.error && <p className="text-[11px] text-[var(--soft)] mt-3">{t('Профиль не загрузился — фильтр «Мои задачи» недоступен')}</p>}
        {/* Ошибка раскрытой задачи стоит под её строкой; остальные — здесь. */}
        {err && err.id !== openId && !excludedTasks.some(task => task.id === err.id) && <p role="alert" className="text-[12px] text-[var(--rose-ink)] text-center mt-3">{err.text}</p>}
      </div>
    </div>
  )
}

/* Тайминг дня */
const timelineFocus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]'
export function Timeline() {
  const { weddingId } = useStore()
  const scope = useLegacySessionKey(weddingId ?? '')
  return <TimelineContent key={scope} scope={scope} />
}

function TimelineContent({ scope }: { scope: string }) {
  const { weddingId, weddingDate } = useStore()
  const capture = useLegacyActionScope(scope, weddingId)
  const { state, key: locationKey } = useLocation()
  const repair: TimelineRepairTarget | undefined = state?.timelineRepair
  const repairWeddingId = repair?.weddingId === weddingId ? weddingId : null
  const repairLocationKey = repairWeddingId ? locationKey : null
  const focusedRepairEntry = useRef<string | null>(null)
  const focusRepairButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button || focusedRepairEntry.current === locationKey) return
    focusedRepairEntry.current = locationKey
    button.focus()
  }, [locationKey])
  const guestVisibilityHelp = useId()
  const checkingDraft = useRef(false)
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [from, setFrom] = useState('')
  const [till, setTill] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [conflicts, setConflicts] = useState<string[] | null>(null)
  /* Галочка «Показывать гостям» у нового блока. По умолчанию включена — как
     умолчание контракта: программа праздника гостям видна, снимают её у
     «Сборов невесты» и «Монтажа арки» (План §8.8, фича 009). */
  const [forGuestsNew, setForGuestsNew] = useState(true)
  /* Черновик автоплана: показан, но ещё не применён. */
  const [draft, setDraft] = useState<TimelineDraft[] | null>(null)
  const [draftVersion, setDraftVersion] = useState<string | null>(null)

  /* Тайминг с сервера. Раньше он жил в `useState` и терялся при перезагрузке:
     добавленное событие исчезало вместе с вкладкой (единственный экран, где
     это было так). */
  const q = useApi(async () => {
    if (!weddingId) return noWedding()
    const timeline = await getTimelineSnapshot(weddingId)
    const contexts = timeline.data?.some(e => e.eventId) ? await getWeddingEventsSnapshot(weddingId) : null
    if (contexts && (!timeline.etag || contexts.etag !== timeline.etag)) throw new Error(t('Программа изменилась — обновите её перед правкой времени'))
    const repairAllowed = repairWeddingId !== null && await listMyWeddings({ requireList: true }).then(
      memberships => memberships.some(member => member.id === weddingId && member.role === 'couple'),
      () => false,
    )
    return { ...timeline, eventContexts: contexts?.data ?? [], repairAllowed }
  }, [weddingId, repairWeddingId, repairLocationKey])
  const online = useLiveAccess(q.reload, true)
  const membersQ = useApi(() => weddingId ? getMembers(weddingId) : Promise.resolve([]), [weddingId])
  const guestsQ = useApi(() => weddingId ? getGuests(weddingId) : Promise.resolve([]), [weddingId])
  const slotsQ = useApi(() => weddingId ? getSlots(weddingId) : Promise.resolve([]), [weddingId])
  const [blockEditor, setBlockEditor] = useState<{ weddingId: string; id: string; list: TimelineDraft[]; version: string } | null>(null)
  const editModeButton = useRef<HTMLButtonElement>(null)
  const editorTrigger = useRef<HTMLButtonElement | null>(null)
  const choices: TimelineChoice[] = [
    ...(membersQ.data ?? []).filter(m => m.user?.id && ['couple', 'helper', 'coordinator'].includes(m.role ?? '')).map(m => ({
      reference: { kind: 'member' as const, id: m.user!.id! }, name: `${t('Команда')}: ${m.user!.name || m.user!.id}`,
    })),
    ...(guestsQ.data ?? []).filter(g => g.id).map(g => ({ reference: { kind: 'guest' as const, id: g.id! }, name: `${t('Гости')}: ${g.name || g.id}` })),
    ...(slotsQ.data ?? []).filter(s => s.deal?.id && ['booked', 'paid_deposit', 'done'].includes(s.deal.state ?? '')).map(s => ({
      reference: { kind: 'deal' as const, id: s.deal!.id! }, name: `${s.label ?? t('Подрядчик')}: ${s.deal!.vendor?.name || s.deal!.externalName || s.deal!.id}`,
    })),
  ]
  const [conflictedVersion, setConflictedVersion] = useState<string | null>(null)
  /* Часовой пояс места свадьбы, а не зрителя: по нему живёт день X. Пара может
     смотреть тайминг из другого города, и «13:00» должно означать 13:00 на
     площадке. */
  const wq = useApi(() => weddingId ? getWedding(weddingId) : noWedding(), [weddingId])
  const tz = wq.data?.tz
  const raw = q.data?.data ?? []
  const updatedAt = q.data?.headers.get('X-Timeline-Updated-At')
  const updatedBy = q.data?.headers.get('X-Timeline-Updated-By')
  const author = updatedBy ? membersQ.data?.find(m => m.user?.id === updatedBy)?.user?.name || updatedBy : null
  const changedAt = updatedAt && !Number.isNaN(Date.parse(updatedAt))
    ? tz ? new Intl.DateTimeFormat(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', {
      dateStyle: 'medium', timeStyle: 'short', timeZone: tz,
    }).format(new Date(updatedAt)) : updatedAt : null
  const events = raw.map(e => ({
    id: e.id ?? '',
    /* Сервер отдаёт метку времени, экран показывает часы и минуты в поясе
       свадьбы. Пустое время — норма: блок есть, час ещё не назначен. */
    time: e.eventId ? programTime(e.startsAt, programZone(e, q.data?.eventContexts ?? [], tz), getI18nLang()) ?? '—'
      : e.startsAt ? formatTime(e.startsAt, tz) : '—',
    timeZone: programZone(e, q.data?.eventContexts ?? [], tz),
    name: e.name ?? '',
    loc: e.location ?? '',
    icon: e.icon ?? '📌',
    tile: 'bg-[var(--peach)]',
    who: e.who ?? '',
    /* Без поля в ответе — умолчание контракта «виден»: так же читает базу сервер. */
    forGuests: e.forGuests ?? true,
    planning: toTimelineDraft(e),
  }))

  /*
   * Последний список, который сервер принял, и ответ, который был на экране
   * в тот момент. Пока свежий ответ не заменил его — или пропал вовсе, если
   * перечитывание сорвалось, — следующий PUT строится отсюда, а не из
   * показанного: список на экране в это окно прежний, и собранный из него
   * PUT возвращал только что убранный блок или, при пустом экране, стирал
   * весь тайминг (ревью R3-02).
   */
  const [sent, setSent] = useState<{ weddingId: string; list: TimelineDraft[]; etag: string | null; shown: typeof q.data } | null>(null)

  /*
   * Тайминг сохраняется списком целиком: отдельного пути «добавить блок»
   * контракт не знает. Значит, отправлять надо всё, что пришло, — пропущенный
   * блок сервер понял бы как удалённый.
   */
  /* Возвращает, принял ли сервер список: форма нового блока очищается только
     по «да» — иначе отказ (сеть, 422) стирал набранное название и время
     (ревью 015). */
  const save = async (next: TimelineDraft[], fromVersion?: string | null): Promise<boolean> => {
    /* Без свадьбы записывать некуда. Молчаливый выход отсюда читается как
       поломка: кнопка нажимается и ничего не происходит. */
    if (!weddingId) { setErr(t('Сначала создайте свадьбу — тайминг живёт в ней')); return false }
    const version = fromVersion ?? (sent && sent.weddingId === weddingId && (sent.shown === q.data || q.data === null) ? sent.etag : q.data?.etag)
    if (!version) { setErr(t('Обновите программу перед сохранением')); return false }
    setBusy(true)
    setErr(null)
    try {
      const saved = await putTimeline(weddingId, next, version)
      setSent({ weddingId, list: saved.data.map(toTimelineDraft), etag: saved.etag, shown: q.data })
      setConflictedVersion(null)
      q.reload()
      return true
    } catch (e) {
      if (e instanceof ApiError && e.code === 'timeline_conflict') setConflictedVersion(version)
      const details = e instanceof ApiError && e.status === 422 ? Object.values(e.fields).map(t).join('. ') : ''
      setErr(details ? `${explainError(e)}: ${details}` : explainError(e)); return false
    } finally { setBusy(false) }
  }

  const accepted = sent && sent.weddingId === weddingId && (sent.shown === q.data || q.data === null) ? sent.list : null
  const asDraft = (): TimelineDraft[] => {
    if (accepted) return accepted
    return raw.map(toTimelineDraft)
  }
  /* Крестики и «Добавить» закрыты, пока список перечитывается: правка по
     прежнему списку откатила бы предыдущую. Закрыты и когда списка нет
     вовсе — первый GET упал и принятой копии нет: пустой экран здесь значит
     «не знаю», а не «пусто» (инвариант 13), и PUT из него стёр бы тайминг. */
  /* И пока не пришёл пояс площадки: время блока считается в нём, и до ответа
     «13:00» легло бы в чужой пояс (ревью 015, FB3). */
  const version = accepted ? sent?.etag : q.data?.etag
  const locked = busy || q.refreshing || !version || (q.data === null && !accepted) || !ready(wq) || conflictedVersion === version
  const activeEditor = blockEditor?.weddingId === weddingId ? blockEditor : null
  const draftStale = draft !== null && (!draftVersion || draftVersion !== version || draftVersion === conflictedVersion)
  const canApplyDraft = online && ready(q) && !locked && !activeEditor && !draftStale
  const editorEvent = activeEditor ? events.find(event => event.id === activeEditor.id) : undefined
  const editorMissing = !!activeEditor && ready(q) && !q.refreshing && !editorEvent
  const editorStale = !!activeEditor && (activeEditor.version === conflictedVersion || (!!version && version !== activeEditor.version))
  const repairTarget = repair && repairWeddingId && q.data?.repairAllowed && (wq.data?.date ?? null) === repair.currentDate
    ? events.find(event => event.id === repair.blockId && event.timeZone && q.data?.eventContexts
      .some(context => context.id === event.planning.eventId && context.isMain))
    : undefined
  useLayoutEffect(() => {
    if (activeEditor || !editorTrigger.current) return
    const trigger = editorTrigger.current
    editorTrigger.current = null
    if (document.activeElement === document.body) {
      if (trigger.isConnected) trigger.focus()
      else editModeButton.current?.focus()
    }
  }, [activeEditor])
  const closeEditor = () => { setBlockEditor(null); setErr(null) }

  const addEvent = () => void (async () => {
    if (!name.trim()) return
    const startsAt = from && weddingDate ? isoAtWeddingTime(weddingDate, from, tz) : ''
    if ((from || till) && !startsAt) { setErr(t('Укажите дату и время начала блока')); return }
    const endsAt = till && weddingDate ? isoAtWeddingTime(weddingDate, till, tz) : null
    if (till && !endsAt) { setErr(t('Время окончания блока недействительно')); return }
    if (startsAt && endsAt && Date.parse(endsAt) < Date.parse(startsAt)) {
      setErr(t('Окончание блока не может быть раньше начала')); return
    }
    const ok = await save([...asDraft(), { name: name.trim(), startsAt: startsAt || '', ...(endsAt ? { endsAt } : {}), forGuests: forGuestsNew }])
    if (!ok) return
    setName(''); setFrom(''); setTill(''); setForGuestsNew(true); setEditing(false)
  })()

  const removeEvent = (id: string) => void save(asDraft().filter(e => e.id !== id))
  /* Галочка — тот же PUT всего списка, что крестик: отдельного пути «показать
     гостям» контракт не знает. Список — из принятого сервером (`asDraft`), а
     не с экрана: иначе галочка сразу после крестика вернула бы убранный блок. */
  const toggleForGuests = (id: string) => void save(asDraft().map(e => (e.id === id ? { ...e, forGuests: !e.forGuests } : e)))

  /*
   * Автоплан сервер отдаёт предпросмотром и сам ничего не меняет — так же
   * ведёт себя и экран: показываем, что получилось и какие нашлись конфликты,
   * а заменяет тайминг пара отдельной кнопкой. Применять сразу нельзя: это
   * стирает уже расставленные блоки, о которых человек не просил.
   */
  const autoplan = () => void (async () => {
    /* Без свадьбы записывать некуда. Молчаливый выход отсюда читается как
       поломка: кнопка нажимается и ничего не происходит. */
    if (!weddingId) { setErr(t('Сначала создайте свадьбу — тайминг живёт в ней')); return }
    if (!online || locked) return
    const action = capture()
    if (!action.isCurrent()) return
    setBusy(true)
    setErr(null)
    try {
      const res = await autogenTimeline(weddingId)
      if (!action.isCurrent()) return
      setConflicts(res.data?.conflicts ?? [])
      setDraftVersion(res.etag)
      setDraft((res.data?.events ?? []).map(toTimelineDraft))
    } catch (e) {
      if (action.isCurrent()) setErr(explainError(e))
    } finally { if (action.isCurrent()) setBusy(false) }
  })()

  const applyDraft = () => void (async () => {
    if (!weddingId || !draft?.length || !draftVersion || !canApplyDraft || checkingDraft.current) return
    const action = capture()
    if (!action.isCurrent()) return
    checkingDraft.current = true
    setBusy(true)
    setErr(null)
    try {
      const current = await getTimelineSnapshot(weddingId)
      if (!action.isCurrent()) return
      if (current.etag !== draftVersion) {
        setConflictedVersion(draftVersion)
        q.reload()
        return
      }
      if (await save(draft, draftVersion) && action.isCurrent()) {
        setDraft(null); setDraftVersion(null); setConflicts(null)
      }
    } catch (e) {
      if (action.isCurrent()) setErr(explainError(e))
    } finally {
      checkingDraft.current = false
      if (action.isCurrent()) setBusy(false)
    }
  })()

  return (
    <div className="pb-28">
      <TopBar back title={t('День свадьбы')} sub={weddingDate ? `${t('Расписание ')}${formatWeddingDate(weddingDate)}` : t('Расписание дня · полный сценарий')} right={
        <button ref={editModeButton} disabled={!!activeEditor} onClick={() => setEditing(!editing)} className={`press h-10 px-4 rounded-full bg-[var(--card)] text-[12px] font-semibold text-[var(--rose-deep)] disabled:opacity-50 ${timelineFocus}`} style={{ boxShadow: 'var(--shadow)' }}>{editing ? t('Готово') : t('Править')}</button>
      } />
      <AsyncState q={q} />
      {repair && ready(q) && ready(wq) && !q.refreshing && !wq.refreshing && !repairTarget &&
        <p role="status" className="px-5 mt-2 text-sm">{t('Текущий выбор недоступен')}</p>}
      {ready(q) && q.data?.etag && <div aria-label={t('Версия программы')} className="px-5 mt-2 text-[11px] text-[var(--soft)] space-y-1 break-words">
        <Link to="/wedding/events" className="inline-flex items-center gap-2 py-2 text-[13px] font-semibold text-[var(--ink)]"><Clock3 size={16} />{t('Мероприятия')}</Link>
        <p>{t('Версия программы')}: {q.data.etag.replace(/^"|"$/g, '')}</p>
        <p>{author ? <>{t('Автор изменения')}: {author}</> : t('Автор изменения неизвестен')}</p>
        <p>{changedAt ? <>{t('Изменено')}: <time dateTime={updatedAt!}>{changedAt}</time></> : t('Время изменения неизвестно')}</p>
      </div>}
      {/* Прогноз погоды убран: здесь стояло «Прогноз на 14 июня: +22°, к вечеру
          кратковременный дождь» — выдуманный текст с чужой датой. Погоды нет ни
          в контракте, ни в источниках данных; показывать её нарисованной нельзя,
          потому что по ней принимают решение о плане Б. Вернётся, когда появится
          настоящий источник — MIGRATION-PLAN.md §2.8. */}
      <div className="px-5 mt-2 space-y-2.5 stagger">
        {editing && (
          <div className="card p-4 fade-up">
            <label className="block">
              <span className="block mb-1 text-[11px] font-medium text-[var(--soft)]">{t('Название нового блока')}</span>
              <input value={name} onChange={e => setName(e.target.value)} placeholder={t('Событие (например, «Первый танец»)')} className="w-full bg-[var(--bg)] rounded-xl px-4 py-3 text-[13px] placeholder:text-[var(--soft2)]" />
            </label>
            {/* Время вводится полями «с» и «до», а не одной строкой «19:00 —
                19:10»: сервер хранит две метки времени, и разбирать их из
                свободного текста значит гадать. */}
            <div className="flex gap-2.5 mt-2.5">
              <label className="block min-w-0 flex-1">
                <span className="block mb-1 text-[11px] font-medium text-[var(--soft)]">{t('Начало')}</span>
                <input value={from} onChange={e => setFrom(e.target.value)} type="time" className="w-full min-w-0 bg-[var(--bg)] rounded-xl px-4 py-3 text-[13px] tabular" />
              </label>
              <label className="block min-w-0 flex-1">
                <span className="block mb-1 text-[11px] font-medium text-[var(--soft)]">{t('Конец')}</span>
                <input value={till} onChange={e => setTill(e.target.value)} type="time" className="w-full min-w-0 bg-[var(--bg)] rounded-xl px-4 py-3 text-[13px] tabular" />
              </label>
            </div>
            {/* Видят ли блок гости в день X: снятая галочка — блок только для
                команды («Сборы невесты», «Монтаж арки»), гостю его не отдаёт
                сервер (`GET /join/{t}/day`). */}
            <label className="flex items-center gap-2 mt-2.5 text-[12px] font-medium">
              <input type="checkbox" aria-describedby={guestVisibilityHelp} checked={forGuestsNew} onChange={e => setForGuestsNew(e.target.checked)} className="accent-[var(--rose)]" />
              {t('Показывать гостям')}
            </label>
            <p id={guestVisibilityHelp} className="mt-1 text-[11px] text-[var(--soft)]">{t('Гости увидят изменение после сохранения блока.')}</p>
            {weddingDate && !ready(wq) && <p className="text-[11px] text-[var(--soft)] mt-2">{wq.loading ? t('Загружаем часовой пояс площадки…') : t('Часовой пояс площадки не загрузился — время блока считать не в чем')}</p>}
            <button disabled={locked || !!activeEditor} onClick={addEvent} className="press w-full h-[44px] rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold mt-3 disabled:opacity-50">{busy ? t('Сохраняем…') : t('Добавить в тайминг')}</button>
          </div>
        )}
        {err && !activeEditor && <p role="alert" className="text-[12px] text-[var(--rose-ink)]">{err}</p>}
        {activeEditor && !q.refreshing && (!ready(q) || !editorEvent?.timeZone) && (
          <div className="card p-4 space-y-2">
            {editorMissing && <p role="alert" className="text-[12px] text-[var(--rose-ink)]">{t('Открытый блок удалён в другой сессии')}</p>}
            <button type="button" onClick={closeEditor}
              className={`press text-[12px] font-semibold text-[var(--rose-deep)] ${timelineFocus}`}>{t('Закрыть черновик')}</button>
          </div>
        )}
        {ready(q) && !q.data?.etag && <p role="alert" className="text-[12px] text-[var(--rose-ink)]">{t('Обновите программу перед сохранением')}</p>}
        {conflictedVersion !== null && <button type="button" aria-disabled={q.refreshing} onClick={() => { if (!q.refreshing) q.reload() }} className={`press flex items-center gap-2 text-[12px] text-[var(--rose-deep)] aria-disabled:opacity-50 ${timelineFocus}`}><RefreshCw size={14} />{t('Обновить')}</button>}
        {/* Пустой тайминг — состояние, а не пустое место: без этой строки экран
            без событий и экран без ответа сервера выглядели одинаково. */}
        {!events.length && ready(q) && (
          <p className="text-[12px] text-[var(--soft)] text-center py-4">{t('Тайминг пуст — добавьте событие или соберите автоплан по команде')}</p>
        )}
        {events.map(e => (
          <div key={e.id} className="card-s p-4 flex gap-3 fade-up items-start">
            <Tile icon={e.icon} tile={e.tile} size={42} />
            <div className="min-w-0 flex-1">
              <b id={`timeline-block-name-${encodeURIComponent(e.id)}`} className="break-words text-[13.5px]">{e.name}</b>
              <p className="text-[11px] text-[var(--soft)] mt-0.5">{e.loc}</p>
              <p className="text-[11px] text-[var(--rose-deep)] font-semibold mt-1 tabular">{e.time}</p>
              <p className="text-[10px] text-[var(--sage-deep)] mt-0.5">{e.who}</p>
              <div className="mt-1 space-y-1 text-[11px] text-[var(--soft)]">
                {e.planning.durationMinutes != null && <p>{t('Длительность, мин')}: {e.planning.durationMinutes}</p>}
                {e.planning.fixed && <p className="flex items-center gap-1"><LockKeyhole size={12} />{t('Фиксированное начало')}</p>}
                {!!e.planning.travelMinutes && <p>{t('Переезд, мин')}: {e.planning.travelMinutes}</p>}
                {!!e.planning.bufferMinutes && <p>{t('Запас, мин')}: {e.planning.bufferMinutes}</p>}
                {e.planning.responsible && <p className="break-words">{t('Ответственный')}: {choices.find(c => c.reference.kind === e.planning.responsible!.kind && c.reference.id === e.planning.responsible!.id)?.name || e.planning.responsible.id}</p>}
                {!!e.planning.participants?.length && <p className="break-words">{t('Участники блока')}: {e.planning.participants.map(r => choices.find(c => c.reference.kind === r.kind && c.reference.id === r.id)?.name || r.id).join(', ')}</p>}
                {!!e.planning.dependsOn?.length && <p className="break-words">{t('Зависит от блоков')}: {e.planning.dependsOn.map(id => raw.find(r => r.id === id)?.name || id).join(', ')}</p>}
              </div>
              {/* Пометка — по ответу сервера, а не по галочке на экране: гость
                  этого блока в своей программе не увидит. */}
              {!e.forGuests && <p className="text-[10px] text-[var(--soft)] mt-0.5">{t('скрыт от гостей')}</p>}
              {!e.timeZone && <p className="text-[10px] text-[var(--soft)] mt-0.5">{t('Часовой пояс мероприятия неизвестен')}</p>}
              {editing && (
                <div className="mt-1.5 text-[11px] text-[var(--soft)]">
                  <label className="flex min-h-11 items-center gap-1.5">
                    <input type="checkbox" checked={e.forGuests} disabled={locked || !!activeEditor} onChange={() => toggleForGuests(e.id)}
                      aria-describedby={`timeline-guest-visibility-${encodeURIComponent(e.id)}`} className="accent-[var(--rose)]" />
                    {t('Показывать гостям')}
                  </label>
                  <p id={`timeline-guest-visibility-${encodeURIComponent(e.id)}`}>{t('Переключатель сохраняет видимость в личных приглашениях сразу после ответа сервера.')}</p>
                </div>
              )}
              {(editing || e === repairTarget) && <button type="button" title={t('Изменить блок')} aria-label={`${t('Изменить блок')}: ${e.name}`}
                ref={e === repairTarget && !locked && !wq.refreshing ? focusRepairButton : undefined}
                aria-disabled={locked || !!activeEditor || !e.timeZone || (!editing && wq.refreshing)}
                className={`press mt-2 h-11 ${editing ? 'w-11' : 'gap-2 px-3 rounded-lg bg-[var(--card)]'} inline-flex items-center justify-center text-[var(--rose-deep)] aria-disabled:opacity-50 ${timelineFocus}`}
                onClick={event => {
                  if (!weddingId || !version || locked || activeEditor || !e.timeZone || (!editing && wq.refreshing)) return
                  editorTrigger.current = event.currentTarget
                  setEditing(true)
                  setBlockEditor({ weddingId, id: e.id, list: asDraft(), version })
                }}><Pencil size={16} />{!editing && t('Изменить блок')}</button>}
              {editing && activeEditor && activeEditor.id === e.id && e.timeZone && <TimelinePlanningEditor
                key={`${activeEditor.weddingId}:${activeEditor.id}:${activeEditor.version}`} event={activeEditor.list.find(r => r.id === e.id)!}
                events={activeEditor.list} choices={choices} timeZone={e.timeZone}
                referencesReady={ready(membersQ) && ready(guestsQ) && ready(slotsQ)}
                referencesError={membersQ.error || guestsQ.error || slotsQ.error}
                serverError={err ?? (editorStale ? t('Программа уже изменена — обновите её и проверьте свои правки') : null)}
                disabled={locked || editorStale}
                onCancel={closeEditor} onSave={next => save(activeEditor.list.map(r => r.id === next.id ? next : r), activeEditor.version)} />}
              {editing && (
                <div className="mt-3 pt-2 border-t border-[var(--track)] flex justify-end">
                  <button disabled={locked || !!activeEditor} onClick={() => removeEvent(e.id)} className={`press h-11 w-11 shrink-0 inline-flex items-center justify-center text-[var(--rose-deep)] text-[14px] disabled:opacity-50 ${timelineFocus}`} aria-label={t('Убрать из тайминга')} aria-describedby={`timeline-block-name-${encodeURIComponent(e.id)}`}>×</button>
                </div>
              )}
            </div>
          </div>
        ))}
        {/* Автоплан и конфликты — с сервера. Здесь стояло «Автоплан готов:
            конфликтов нет. План Б на дождь — шатёр уже включён в аренду
            усадьбы»: текст показывался всегда и ничего не проверял. */}
        <button disabled={!online || locked} onClick={autoplan} className="press w-full card-s py-4 text-[13.5px] font-semibold flex items-center justify-center gap-2 disabled:opacity-50">✨ {busy ? t('Считаем…') : t('Собрать автоплан по команде')}</button>
        {conflicts !== null && (
          <div className="card p-4">
            <h2 className="text-sm font-semibold">{t('Предложение автоплана')}</h2>
            {draftStale && <p role="status" className="mt-2 text-xs text-[var(--rose-ink)]">{t('Предложение устарело. Соберите автоплан заново.')}</p>}
            {conflicts.length
              ? <ul className="mt-2 space-y-1.5">{conflicts.map(c => <li key={c} className="text-[11.5px] text-[var(--rose-ink)]">• {c}</li>)}</ul>
              : <p className="text-[11.5px] text-[var(--sage-deep)] mt-2">{t('Конфликтов не нашлось')}</p>}
            {draft?.length ? (
              <>
                <div className="mt-3 space-y-1 border-t border-[var(--track)] pt-3">
                  {draft.map(e => (
                    <div key={`${e.name}-${e.startsAt}`} className="flex justify-between text-[11.5px]">
                      <span className="min-w-0 [overflow-wrap:anywhere]">{e.name}</span>
                      <b className="tabular shrink-0 ml-2">{e.startsAt ? formatTime(e.startsAt, tz) : '—'}</b>
                    </div>
                  ))}
                </div>
                {/* Заменять тайминг целиком — решение пары: у неё уже могут
                    стоять свои блоки, и молча стирать их нельзя. */}
                <div className="flex gap-2.5 mt-3">
                  <button disabled={busy} onClick={() => { setDraft(null); setDraftVersion(null); setConflicts(null) }} className="press flex-1 h-[42px] rounded-full bg-[var(--bg)] text-[12px] font-semibold text-[var(--soft)]">{t('Отмена')}</button>
                  <button disabled={!canApplyDraft} onClick={applyDraft} className="press flex-1 min-h-11 rounded-[8px] bg-[var(--primary-action)] px-3 text-[12px] font-semibold text-[var(--primary-action-ink)] disabled:opacity-50">{t('Заменить тайминг')}</button>
                </div>
              </>
            ) : null}
          </div>
        )}
        {weddingId && ready(q) && !q.refreshing && q.data?.etag && <TimelineAcknowledgments key={weddingId} weddingId={weddingId} timelineVersion={q.data.etag} refreshTimeline={q.reload} />}
        {weddingId && ready(q) && <MusicBriefCard weddingId={weddingId} refreshing={q.refreshing} />}
        <OwnedPdfButton weddingId={weddingId} snapshot={{ data: q.data, date: weddingDate, tz, members: membersQ.data, guests: guestsQ.data, slots: slotsQ.data }} disabled={!ready(q) || !ready(wq) || !ready(membersQ) || !ready(guestsQ) || !ready(slotsQ) || busy || editing || !!activeEditor || draft !== null}
          label={t('Скачать PDF для координатора')} verifyAccess={() => getTimelineSnapshot(weddingId!)}
          createDocument={() => ({ title: t('Программа свадьбы'), body: programPdfBody(events.map(e => ({ ...e, details: [
            e.planning.durationMinutes != null ? `${t('Длительность, мин')}: ${e.planning.durationMinutes}` : '',
            e.planning.fixed ? t('Фиксированное начало') : '',
            e.planning.travelMinutes ? `${t('Переезд, мин')}: ${e.planning.travelMinutes}` : '',
            e.planning.bufferMinutes ? `${t('Запас, мин')}: ${e.planning.bufferMinutes}` : '',
            e.planning.responsible ? `${t('Ответственный')}: ${choices.find(c => c.reference.kind === e.planning.responsible!.kind && c.reference.id === e.planning.responsible!.id)?.name || e.planning.responsible.id}` : '',
            e.planning.participants?.length ? `${t('Участники блока')}: ${e.planning.participants.map(r => choices.find(c => c.reference.kind === r.kind && c.reference.id === r.id)?.name || r.id).join(', ')}` : '',
            e.planning.dependsOn?.length ? `${t('Зависит от блоков')}: ${e.planning.dependsOn.map(id => raw.find(r => r.id === id)?.name || id).join(', ')}` : '',
            !e.forGuests ? t('скрыт от гостей') : '',
          ].filter(Boolean) })), [weddingDate ? formatWeddingDate(weddingDate) : '', tz ?? ''].filter(Boolean).join(' · ')), filename: 'tili-program.pdf' })}
          className="press w-full card-s py-4 text-[13.5px] font-semibold flex items-center justify-center gap-2 disabled:opacity-50" />
      </div>
    </div>
  )
}

/*
 * Гости: список, RSVP и добавление — всё на сервере.
 *
 * Что здесь было неправдой:
 *  — до ответа сервера список подменялся моком из `lib/data.ts`, и человек
 *    видел чужих «Ольгу и Дениса» как своих гостей;
 *  — добавление и смена статуса писались в `tt_guests` на этом телефоне: у
 *    второго из пары список оставался прежним, и никто об этом не узнавал;
 *  — «веган / аллергия / трансфер» переключались кнопками пары и хранились в
 *    `tt_rsvp`. Эти поля заполняет сам гость в своей форме RSVP, и контракт
 *    правку их парой не принимает — теперь они только показываются;
 *  — строка «✓ Автоматически уйдёт кейтерингу и площадке 1 июня» обещала
 *    рассылку, которой нет;
 *  — подсказка «8 гостей не ответили» считала до восьми независимо от списка,
 *    а кнопка «отправить напоминание» только меняла надпись на экране.
 */
interface GuestRow {
  id: string
  name: string
  group?: string | null
  status: 'yes' | 'no' | 'pending'
  plus: boolean
  partyId: string
  partyPosition: number
  partySize: number
  isPrimary: boolean
  isPlaceholder: boolean
  tableId?: string | null
  /** Телефон вводит пара — по нему уходит SMS-напоминание молчащим. */
  phone?: string | null
  /* Номер видит только пара (152-ФЗ, контракт v0.29.0): помощнику и
     координатору приходит лишь факт «телефон записан» — его и показываем,
     без цифр и без поля ввода (фича 005). */
  hasPhone?: boolean
  /* Что гость написал в RSVP. До фичи 005 писалось и нигде не читалось
     (D3-25); приходит только паре — нет поля, нет и строки. */
  comment?: string | null
  diet?: string | null
  dietNote?: string | null
  childNeeds?: string | null
  accessibilityNeeds?: string | null
  transfer?: string | null
}

/** Ровно десять цифр после +7 — так контракт описывает телефон. */
const PHONE_DIGITS = 10

/** Потолок одного импорта — `maxItems` контракта: больше сервер отвечает 422 без имён. */
const IMPORT_MAX = 300

/** Подписи ограничений по еде: ключ словаря — русская строка (R-07). */
const DIET_LABEL: Record<string, string> = {
  vegetarian: 'вегетарианец',
  vegan: 'веган',
  halal: 'халяль',
  kosher: 'кошер',
  gluten_free: 'без глютена',
  other: 'особое меню',
}

const RSVP_NEXT: Record<GuestRow['status'], 'yes' | 'no' | 'pending'> = { yes: 'no', no: 'pending', pending: 'yes' }

type GuestFilter = 'all' | GuestRow['status']

export type GuestFamilyLocation = { guestFamily: {
  weddingId: string
  partyId: string
  guestIds: string[]
  filter: GuestFilter
} }

export function Guests() {
  const { weddingId } = useStore()
  const guestScope = useLegacySessionKey(weddingId ?? '')
  return <GuestsContent key={guestScope} weddingId={weddingId} guestScope={guestScope} />
}

function GuestsContent({ weddingId, guestScope }: { weddingId: string | null; guestScope: string }) {
  const nav = useNavigate()
  const { state, key: locationKey } = useLocation()
  const targetFamily = (state as GuestFamilyLocation | null)?.guestFamily
  const returnFamily = targetFamily?.weddingId === weddingId ? targetFamily : null
  const captureGuests = useLegacyActionScope(guestScope, weddingId)
  const captureGuestDraft = useLegacyActionScope(guestScope)
  const q = useApi(() => weddingId ? getGuests(weddingId, captureGuests()) : noWedding(), [weddingId, captureGuests])
  const guestListLive = useLiveAccess(q.reload, true) && ready(q) && !q.refreshing
  const notesVisible = guestListLive

  /* Приводим ответ сервера к тому, что рисует экран: у него `plusOne` вместо
     `plus` и `pending` вместо `wait`. Подмены моком нет — пустой список это
     пустой список. */
  const list: GuestRow[] = useMemo(
    () => (q.data ?? []).map((g, i): GuestRow => ({
      id: g.id ?? String(i),
      name: g.name ?? '',
      group: g.group,
      status: g.status === 'yes' ? 'yes' : g.status === 'no' ? 'no' : 'pending',
      plus: !!g.plusOne,
      partyId: g.partyId ?? g.id ?? String(i),
      partyPosition: g.partyPosition ?? 1,
      partySize: g.partySize ?? (g.plusOne ? 2 : 1),
      isPrimary: g.isPrimary ?? (g.partyPosition ?? 1) === 1,
      isPlaceholder: g.isPlaceholder ?? false,
      tableId: g.tableId,
      phone: g.phone,
      hasPhone: g.hasPhone,
      comment: g.comment,
      diet: g.diet,
      dietNote: notesVisible ? g.dietNote : undefined,
      childNeeds: notesVisible ? g.childNeeds : undefined,
      accessibilityNeeds: notesVisible ? g.accessibilityNeeds : undefined,
      transfer: g.transfer,
    })),
    [q.data, notesVisible],
  )

  const [busyId, setBusyId] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const filter = returnFamily?.filter ?? 'all'
  const [filterOverride, setFilterOverride] = useState<{ key: string; value: GuestFilter } | null>(null)
  const currentFilter = filterOverride?.key === locationKey ? filterOverride.value : filter
  const restoredFamily = useRef<string | null>(null)
  const [adding, setAdding] = useState(false)
  const addFocus = useInlineFormFocus(adding)
  const [name, setName] = useState('')
  const [familyMember, setFamilyMember] = useState('')
  const [familyAddFor, setFamilyAddFor] = useState<string | null>(null)
  const [familyOpener, setFamilyOpener] = useState<string | null>(null)
  const familyFocus = useInlineFormFocus(familyAddFor !== null, familyAddFor)
  const [familyDraft, setFamilyDraft] = useState('')
  /* Телефон гостя — десять цифр после +7. Раньше ввести его было негде, и
     «Напомнить не ответившим» не находила ни одного адресата: сервер честно
     отвечал «без телефона» на каждого. */
  const [phone, setPhone] = useState('')
  const [phoneEdit, setPhoneEdit] = useState<string | null>(null)
  const [phoneOpener, setPhoneOpener] = useState<string | null>(null)
  const phoneFocus = useInlineFormFocus(phoneEdit !== null, phoneEdit)
  const [phoneDraft, setPhoneDraft] = useState('')
  const [confirmDel, setConfirmDel] = useState<string | null>(null)
  const [reminded, setReminded] = useState<string | null>(null)
  /*
   * Списком (фича 008, экран 29). На свадьбе в сотню гостей заводить их по
   * одному — час работы, а список у пары уже есть: заметки, таблица, чат.
   * Разбор — на клиенте (`lib/guestsImport.ts`), предпросмотр без запроса;
   * уходит один `POST …/guests/import` только с чистыми строками. Итог —
   * из ответа сервера, не из предпросмотра: что дубликат, решает он
   * (инвариант §5.13). Отказ — его словами, здесь же, под кнопкой.
   */
  const [bulk, setBulk] = useState(false)
  const bulkPanelId = useId()
  const bulkButton = useRef<HTMLButtonElement>(null)
  const [bulkText, setBulkText] = useState('')
  const [bulkFormat, setBulkFormat] = useState<GuestListFormat>('text')
  const [bulkErr, setBulkErr] = useState<string | null>(null)
  const [bulkResult, setBulkResult] = useState<{ created: number; skipped: { name: string; reason: 'duplicate' | 'invalid' }[] } | null>(null)
  const [readingFile, setReadingFile] = useState(false)
  const fileRead = useRef(0)
  const setBulkDraft = (draft: string, format: GuestListFormat) => {
    setBulkText(draft)
    setBulkFormat(format)
    setBulkErr(null)
    setBulkResult(null)
  }
  function pasteBulkList(event: ClipboardEvent<HTMLTextAreaElement>) {
    const { selectionStart, selectionEnd, value } = event.currentTarget
    if (selectionStart !== 0 || selectionEnd !== value.length) return
    const text = event.clipboardData.getData('text/plain')
    if (!text) return
    const draft = preparePastedGuestList(text, bulkFormat)
    if (draft?.format === 'text' && bulkFormat === 'text') return
    event.preventDefault()
    if (!draft) {
      setBulkErr(t('В заголовке смешаны разделители. Используйте один для всех столбцов.'))
      return
    }
    setBulkDraft(draft.text, draft.format)
  }
  function closeBulk() {
    fileRead.current++
    setReadingFile(false)
    setBulk(false)
  }
  async function loadBulkFile(input: HTMLInputElement) {
    const file = input.files?.[0]
    input.value = ''
    if (!file || readingFile || busyId === 'import') return
    const scope = captureGuestDraft()
    if (!scope.isCurrent()) return
    if (!/\.(csv|txt)$/i.test(file.name)) { setBulkErr(t('Выберите файл CSV или TXT.')); return }
    if (file.size > GUEST_FILE_MAX_BYTES) { setBulkErr(t('Файл больше 1 МБ. Разделите список.')); return }
    const request = ++fileRead.current
    const isCurrent = () => request === fileRead.current && scope.isCurrent()
    setReadingFile(true)
    setBulkErr(null)
    try {
      const text = decodeGuestFile(await file.arrayBuffer())
      if (!isCurrent() || !input.isConnected) return
      const csv = /\.csv$/i.test(file.name)
      // Allow the optional CSV heading but bound the number of preview rows.
      const limit = csv ? IMPORT_MAX + 1 : IMPORT_MAX
      let entries = 0
      for (const [line] of text.matchAll(/[^\r\n]+/g)) {
        if (line.trim() && ++entries > limit) break
      }
      if (entries > limit) { setBulkErr(t('В одном файле не больше 300 гостей. Разделите список.')); return }
      const draft = csv ? prepareGuestCsv(text) : { text, format: 'text' as const }
      if (!draft) { setBulkErr(t('В CSV неоднозначный разделитель. Добавьте строку «Имя, Телефон, +1».')); return }
      const rows = parseGuestList(draft.text, draft.format)
      if (rows.length > IMPORT_MAX) { setBulkErr(t('В одном файле не больше 300 гостей. Разделите список.')); return }
      if (!rows.length) { setBulkErr(t('В файле нет строк с гостями.')); return }
      if (rows.some(row => row.error === 'format')) {
        setBulkErr(t('Проверьте кавычки в файле. Каждый гость должен быть на отдельной строке.'))
        return
      }
      setBulkDraft(draft.text, draft.format)
    } catch {
      if (isCurrent() && input.isConnected) setBulkErr(t('Не удалось прочитать файл. Сохраните его в UTF-8 и повторите.'))
    } finally {
      if (isCurrent()) setReadingFile(false)
    }
  }
  /* Пометка «уже в списке» — тем же правилом, что у сервера: имя без регистра
     и пробелов, телефон как `+7…`. Повтор внутри вставленного текста — тоже
     дубликат, сервер завёл бы лишь первого. Список не пришёл — пометок нет,
     дедупликацию сделает сервер и назовёт её в `skipped`. */
  const preview = useMemo(() => {
    const names = new Set(list.map(g => guestNameKey(g.name)))
    const phones = new Set(list.map(g => g.phone).filter((p): p is string => !!p))
    return parseGuestList(bulkText, bulkFormat).map(row => {
      const phone = row.phone ? normalizeRuPhone(row.phone) : null
      const dup = !row.error && (names.has(guestNameKey(row.name)) || (!!phone && phones.has(phone)))
      if (!row.error && !dup) { names.add(guestNameKey(row.name)); if (phone) phones.add(phone) }
      return { ...row, dup, normalizedPhone: phone }
    })
  }, [bulkText, bulkFormat, list])
  const clean = preview.filter(r => !r.error && !r.dup)
  const importList = async () => {
    /* Без свадьбы записывать некуда — те же слова, что у добавления одного. */
    if (!weddingId) { setBulkErr(t('Сначала создайте свадьбу — гости живут в ней')); return }
    if (readingFile || busyId === 'import' || clean.length === 0) return
    /* Предел сервера — 300 строк за раз (`maxItems`): длиннее — 422 на весь
       список без единого добавленного; лучше сказать до запроса (ревью 015). */
    if (clean.length > 300) { setBulkErr(t('За один раз — не больше 300 гостей: вставьте список частями')); return }
    const scope = captureGuestDraft()
    if (!scope.isCurrent()) return
    setBusyId('import')
    setBulkErr(null)
    setBulkResult(null)
    try {
      const rows: GuestImportRow[] = clean.map(r => ({
        name: r.name,
        ...(r.normalizedPhone ? { phone: r.normalizedPhone } : {}),
        ...(r.plusOne ? { plusOne: true } : {}),
        ...(r.group ? { group: r.group } : {}),
      }))
      const res = await importGuests(weddingId, rows, scope)
      if (!scope.isCurrent()) return
      /* 201 без тела — не «добавлено 0»: итог без ответа не называем. */
      if (!res) throw new Error('пустой ответ')
      setBulkResult({ created: res.created.length, skipped: res.skipped })
      const invalid = new Set(res.skipped.flatMap(row => {
        const submitted = clean[row.index]
        return row.reason === 'invalid' && submitted ? [submitted.index] : []
      }))
      const remaining = preview.filter(row => row.error || invalid.has(row.index)).map(row => row.raw)
      setBulkText(remaining.join('\n'))
      if (!remaining.length) setBulkFormat('text')
      q.reload()
    } catch (e) { if (scope.isCurrent()) setBulkErr(explainError(e)) }
    finally { if (scope.isCurrent()) setBusyId(null) }
  }
  /*
   * Своя роль — из списка свадеб, как на экране команды (D1-25). «Напомнить
   * не ответившим» тратит SMS-лимит свадьбы, и сервер отдаёт её только паре
   * (403 остальным, фича 005): помощнику и координатору кнопки нет — кнопка
   * с заведомым отказом равна кнопке без действия (R-176). Пока роль едет
   * или не пришла — на её месте состояние запроса, а не кнопка (RF-03).
   */
  const mine = useApi(() => listMyWeddings(), [])
  const iAmCouple = mine.data?.find(w => w.id === weddingId)?.role === 'couple'
  const canPrepareFamily = !!weddingId && guestListLive && ready(mine) && !mine.refreshing && iAmCouple
  const reloadMembership = mine.reload
  useLiveAccess(reloadMembership, true)
  const showFamilyId = canPrepareFamily ? returnFamily?.partyId : null
  const familyEvents = useApi(() => weddingId && showFamilyId
    ? getWeddingEvents(weddingId, captureGuests())
    : Promise.resolve([]), [weddingId, showFamilyId, captureGuests])

  useLayoutEffect(() => {
    if (!showFamilyId || restoredFamily.current === locationKey) return
    const trigger = document.getElementById(`guest-family-${showFamilyId}`)
    if (trigger) {
      restoredFamily.current = locationKey
      trigger.focus()
    }
  }, [locationKey, showFamilyId, currentFilter])

  const openFamily = (partyId: string, guestIds: string[], filter: GuestFilter) => {
    if (!weddingId) return
    const state: GuestFamilyLocation = { guestFamily: { weddingId, partyId, guestIds, filter } }
    nav('/wedding/guests', { state, replace: true, preventScrollReset: true })
  }

  const write = async (id: string, fn: () => Promise<unknown>) => {
    /* Без свадьбы записывать некуда. Молчаливый выход отсюда читается как
       поломка: кнопка нажимается и ничего не происходит. */
    if (!weddingId) { setErr(t('Сначала создайте свадьбу — гости живут в ней')); return }
    // Enter в поле по второму разу не шлёт второй запрос, пока идёт первый (ревью 015).
    if (busyId) return
    setBusyId(id)
    setErr(null)
    try { await fn(); q.reload() } catch (e) { setErr(explainError(e)) } finally { setBusyId(null) }
  }
  const add = () => {
    if (!name.trim()) return
    /* Недобранный номер — не «без телефона»: раньше семь цифр молча
       выбрасывались, и гость заводился без SMS-напоминания (ревью 015). */
    if (phone.length > 0 && phone.length !== PHONE_DIGITS) { setErr(t('Телефон — десять цифр после +7, или оставьте поле пустым')); return }
    void write('new', async () => {
      const scope = captureGuests()
      const created = await addGuest(weddingId!, {
        name: name.trim(),
        ...(familyMember.trim() ? { members: [{ name: familyMember.trim() }] } : {}),
        ...(phone.length === PHONE_DIGITS ? { phone: `+7${phone}` } : {}),
      })
      if (!scope.isCurrent()) return
      setName(''); setFamilyMember(''); setPhone(''); setAdding(false)
      if (iAmCouple && created?.id && created.partyId) openFamily(created.partyId, [created.id], 'all')
    })
  }
  /* Пустое поле стирает номер (`null`): контракт различает «не трогать» и «убрать». */
  const savePhone = (g: GuestRow) => void write(g.id, async () => {
    await patchGuest(weddingId!, g.id, { phone: phoneDraft.length === PHONE_DIGITS ? `+7${phoneDraft}` : null })
    setPhoneEdit(null)
  })
  const addMember = (g: GuestRow) => {
    const memberName = familyDraft.trim()
    if (!memberName || !g.isPrimary || g.partySize >= 10) return
    void write(`family-${g.id}`, async () => {
      await addGuestMember(weddingId!, g.id, memberName)
      setFamilyDraft('')
      setFamilyAddFor(null)
    })
  }
  const cycle = (g: GuestRow) => void write(g.id, () => patchGuest(weddingId!, g.id, { status: RSVP_NEXT[g.status] }))
  const remove = (g: GuestRow) => void write(g.id, async () => {
    await deleteGuest(weddingId!, g.id)
    setConfirmDel(null)
  })

  const yes = list.filter(g => g.status === 'yes').length
  // 020: одна строка списка = одна реальная персона. Скрытого +1 больше нет.
  const persons = (status: string) => list.filter(g => g.status === status).length
  const shown = currentFilter === 'all' ? list : list.filter(g => g.status === currentFilter)
  const families = new Map<string, { primary: string; members: string[] }>()
  if (canPrepareFamily) {
    for (const guest of q.data ?? []) {
      if (!guest.id || !guest.partyId) continue
      const family = families.get(guest.partyId) ?? { primary: '', members: [] }
      family.members.push(guest.id)
      if (guest.isPrimary !== false && (guest.partyPosition ?? 1) === 1) family.primary = guest.id
      families.set(guest.partyId, family)
    }
  }
  const familyRows = new Map<string, string>()
  for (const guest of shown) {
    if (guest.isPrimary || !familyRows.has(guest.partyId)) familyRows.set(guest.partyId, guest.id)
  }
  const waiting = list.filter(g => g.status === 'pending').length

  return (
    <div className="pb-28">
      {/* Числа появляются вместе с ответом сервера. «0 в списке · 0
          подтвердили» при отказе читается как «нам никто не ответил». */}
      <TopBar back title={t('Гости')} sub={ready(q) ? `${list.length}${t(' в списке · ')}${yes}${t(' подтвердили')}` : undefined} right={
        <div className="flex shrink-0 gap-2">
          <button ref={addFocus.triggerRef} onClick={() => { setAdding(!adding); closeBulk() }} className="press h-10 w-10 rounded-full bg-[var(--card)] flex items-center justify-center" style={{ boxShadow: 'var(--shadow)' }} aria-label={t('Добавить гостя')}><Plus size={16} /></button>
          {/* Списком — рядом с добавлением одного: одна панель за раз. */}
          <button
            ref={bulkButton}
            onClick={() => { if (bulk) closeBulk(); else setBulk(true); setAdding(false) }}
            className={cn('press h-10 w-10 rounded-full flex items-center justify-center', bulk ? 'grad text-[var(--on-grad)]' : 'bg-[var(--card)]')}
            style={{ boxShadow: 'var(--shadow)' }}
            aria-label={t('Добавить списком')}
            title={t('Добавить списком')}
            aria-expanded={bulk}
            aria-controls={bulk ? bulkPanelId : undefined}
          ><ListPlus size={16} /></button>
          <button onClick={() => nav('/wedding/invites')} aria-label={t('Пригласить')} title={t('Пригласить')} className="press h-10 w-10 shrink-0 sm:w-auto sm:px-4 rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold flex items-center justify-center gap-1.5"><Send size={16} /><span className="hidden sm:inline">{t('Пригласить')}</span></button>
        </div>
      } />
      <AsyncState q={q} />
      {bulk && (
        <div id={bulkPanelId} className="px-5 mt-3 fade-up">
          <div className="card p-4 space-y-2.5">
            <p className="text-[12.5px] font-semibold">{t('Добавить списком')}</p>
            <label className="block text-[12px] font-medium">
              {t('Загрузить список из файла')}
              <input type="file" accept=".csv,.txt" disabled={readingFile || busyId === 'import'}
                className="block w-full mt-1 text-[12px]" onChange={event => void loadBulkFile(event.currentTarget)} />
            </label>
            <p className="text-[10.5px] text-[var(--soft2)]">
              {t('CSV или TXT в UTF-8. Файл заменит текст в поле списка.')}{' '}
              {t('Для групп гостей добавьте в CSV колонку «Группа» или «Сторона».')}
              {' '}{t('Таблицу с заголовками можно вставить из буфера.')}
            </p>
            {readingFile && <p role="status" className="text-[11px] text-[var(--soft)]">{t('Читаем список гостей…')}</p>}
            <textarea autoFocus value={bulkText} disabled={readingFile || busyId === 'import'} onPaste={pasteBulkList}
              onChange={e => setBulkDraft(e.target.value, e.target.value ? bulkFormat : 'text')} rows={5} aria-label={t('Список гостей')}
              placeholder={t('Каждый гость — с новой строки. В строке через запятую: имя, телефон, +1')}
              className="w-full rounded-2xl bg-[var(--bg)] px-4 py-3 text-[13px] outline-none placeholder:text-[var(--soft2)] resize-y" />
            <p className="text-[10.5px] text-[var(--soft2)]">{t('Например: Анна Петрова, +7 917 000-11-22, +1')}</p>
            {/* Предпросмотр: строка с ошибкой показывается как написана, чтобы
                было видно, что именно не разобралось. */}
            {preview.length > 0 && (
              <ul className="space-y-1">
                {preview.map(r => (
                  <li key={r.index} className="flex items-center gap-2 text-[12px]">
                    <div className={cn('flex-1 min-w-0', (r.error || r.dup) && 'text-[var(--soft)]')}>
                      <span className="block truncate">
                        {r.error ? r.raw : [r.name, r.phone, r.plusOne ? t('с +1') : null].filter(Boolean).join(' · ')}
                      </span>
                      {!r.error && r.group && <span className="block break-words text-[10px] text-[var(--soft)]">
                        {t('Группа')} · {r.group}
                      </span>}
                    </div>
                    {r.error === 'name' && <span className="text-[10px] font-bold text-[var(--rose-ink)] shrink-0">{t('нет имени')}</span>}
                    {r.error === 'phone' && <span className="text-[10px] font-bold text-[var(--rose-ink)] shrink-0">{t('телефон не распознан')}</span>}
                    {r.error === 'format' && <span className="text-[10px] font-bold text-[var(--rose-ink)] shrink-0">{t('проверьте кавычки')}</span>}
                    {r.error === 'group' && <span className="text-[10px] font-bold text-[var(--rose-ink)] shrink-0">{t('группа длиннее 60 символов')}</span>}
                    {r.dup && <span className="text-[10px] font-bold text-[var(--honey-ink)] shrink-0">{t('уже в списке')}</span>}
                  </li>
                ))}
              </ul>
            )}
            {clean.length > IMPORT_MAX && <p className="text-[11px] text-[var(--rose-ink)]">{t('За раз — не больше 300 гостей: разделите список')}</p>}
            {bulkErr && <p role="alert" className="text-[11.5px] text-[var(--rose-ink)] leading-relaxed">{bulkErr}</p>}
            {bulkResult && (
              <div className="text-[11.5px] text-[var(--ink2)] leading-relaxed">
                <p className="font-semibold">{t('Добавлено')} {bulkResult.created} · {t('пропущено')} {bulkResult.skipped.length}</p>
                {bulkResult.skipped.map((s, i) => (
                  <p key={i} className="text-[var(--soft)]">{s.name} — {s.reason === 'duplicate' ? t('уже в списке') : t('строка не прошла проверку')}</p>
                ))}
              </div>
            )}
            <div className="flex items-center gap-2">
              <div className="flex-1" />
              <button onClick={() => { closeBulk(); bulkButton.current?.focus() }} className="press px-4 py-2 text-[12px] font-semibold text-[var(--soft)]">{t('Закрыть')}</button>
              <button disabled={readingFile || busyId === 'import' || clean.length === 0 || clean.length > IMPORT_MAX} onClick={() => void importList()} className="press px-5 py-2 rounded-full grad text-[var(--on-grad)] text-[12px] font-bold disabled:opacity-50">
                {busyId === 'import' ? t('Добавляем…') : `${t('Добавить')} ${clean.length} ${plural(clean.length, t('гостя'), t('гостей'), t('гостей'))}`}
              </button>
            </div>
          </div>
        </div>
      )}
      {adding && (
        <div className="px-5 mt-3 fade-up">
          <div className="card p-4 space-y-2.5">
            <label className="block">
              <span className="block mb-1 text-[11px] font-medium text-[var(--soft)]">{t('Имя гостя или семьи')}</span>
              <input ref={addFocus.fieldRef} value={name} onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && add()} placeholder={t('Имя гостя или семьи')} className="w-full h-11 px-4 rounded-full bg-[var(--bg)] text-[13px]" />
            </label>
            <label className="block">
              <span className="block mb-1 text-[11px] font-medium text-[var(--soft)]">{t('Телефон — для SMS-напоминания (необязательно)')}</span>
              <span className="flex items-center gap-2 h-11 px-4 rounded-full bg-[var(--bg)]">
              <span className="text-[13px] text-[var(--soft)] tabular">+7</span>
              <input value={phone} onChange={e => setPhone(e.target.value.replace(/\D/g, '').slice(0, PHONE_DIGITS))} onKeyDown={e => e.key === 'Enter' && add()} inputMode="tel" placeholder={t('Телефон — для SMS-напоминания (необязательно)')} className="flex-1 min-w-0 bg-transparent text-[13px] tabular" />
            </span>
            </label>
            <label className="block">
              <span className="block mb-1 text-[11px] font-medium text-[var(--soft)]">{t('Второй человек семьи')}</span>
              <input value={familyMember} onChange={e => setFamilyMember(e.target.value)} onKeyDown={e => e.key === 'Enter' && add()}
              placeholder={t('Второй человек семьи (необязательно)')}
              className="w-full h-11 px-4 rounded-full bg-[var(--bg)] text-[13px]" />
            </label>
            <p className="text-[10.5px] text-[var(--soft)]">{t('У каждого человека будет отдельный RSVP, меню, место и трансфер; ссылка у семьи одна.')}</p>
            <div className="flex items-center gap-2">
              <div className="flex-1" />
              <button onClick={() => setAdding(false)} className="press px-4 py-2 text-[12px] font-semibold text-[var(--soft)]">{t('Отмена')}</button>
              <button disabled={busyId === 'new'} onClick={add} className="press px-5 py-2 rounded-full grad text-[var(--on-grad)] text-[12px] font-bold disabled:opacity-50">{busyId === 'new' ? t('Сохраняем…') : t('Добавить')}</button>
            </div>
          </div>
        </div>
      )}
      <div className="px-5 mt-3 grid grid-cols-3 gap-2.5">
        {/* Прочерк, пока список не пришёл: «0 придут · 0 ждём · 0 не смогут»
            при отказе сервера — три выдуманных нуля подряд. */}
        {[[num(q, persons('yes')), t('придут'), 'text-[var(--sage-deep)]'], [num(q, persons('pending')), t('ждём ответ'), 'text-[var(--honey-deep)]'], [num(q, persons('no')), t('не смогут'), 'text-[var(--rose-deep)]']].map(([v, l, c]) => (
          <div key={l} className="card-s p-3.5 text-center">
            <b className={cn('text-[20px] tabular', c)}>{v}</b>
            <span className="text-xs text-[var(--soft)] block mt-0.5 break-words">{l}</span>
          </div>
        ))}
      </div>
      <div className="px-5 flex gap-2 mt-3 overflow-x-auto no-scrollbar">
        {([['all', t('Все')], ['yes', t('Придут')], ['pending', t('Ждём')], ['no', t('Не придут')]] as const).map(([id, l]) => (
          <button key={id} type="button" aria-pressed={currentFilter === id} onClick={() => setFilterOverride({ key: locationKey, value: id })} className={cn('press px-4 py-2.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap', currentFilter === id ? 'grad text-[var(--on-grad)]' : 'bg-[var(--card)] text-[var(--soft)]')} style={{ boxShadow: 'var(--shadow)' }}>{l}</button>
        ))}
      </div>
      <div className="px-5 mt-4">
        {err && <p className="text-[12px] text-[var(--rose-ink)] mb-2.5">{err}</p>}
        <div className="card px-4 py-1.5">
          {!shown.length && ready(q) && <p className="py-4 text-[12px] text-[var(--soft)] text-center">{list.length ? t('В этом фильтре пусто') : t('Список пуст — добавьте первого гостя')}</p>}
          {shown.map((g, i) => {
            const family = familyRows.get(g.partyId) === g.id ? families.get(g.partyId) : undefined
            const familyOpen = showFamilyId === g.partyId
            const journey: GuestFamilyLocation | undefined = weddingId && family?.primary
              ? { guestFamily: { weddingId, partyId: g.partyId, guestIds: family.members, filter: currentFilter } }
              : undefined
            const primaryName = list.find(person => person.id === family?.primary)?.name ?? g.name
            return <div key={g.id} className={cn('flex items-center gap-3 py-3', i !== shown.length - 1 && 'border-b border-[var(--track)]')}>
              <div className={cn('w-9 h-9 rounded-full flex items-center justify-center text-[13px] font-serif-d text-[var(--on-grad)] shrink-0',
                g.status === 'yes' ? 'bg-[var(--sage)]' : g.status === 'no' ? 'bg-[var(--rose)]' : 'bg-[var(--gold-soft)]')}>
                {g.name[0]}
              </div>
              <div className="flex-1 min-w-0">
                <b className="text-[12.5px] block truncate">{g.name}</b>
                {g.group && <p className="text-[10px] text-[var(--soft)] break-words">{t('Группа')} · {g.group}</p>}
                <span className="text-[10px] text-[var(--soft)]">
                  {g.isPrimary
                    ? g.partySize > 1
                      ? `${t('Семейное приглашение')} · ${g.partySize} ${t('чел.')}`
                      : t('Один человек в приглашении')
                    : t('Человек семьи')}
                </span>
                {journey && family && <div className="mt-1">
                  <button id={`guest-family-${g.partyId}`} type="button" aria-expanded={familyOpen}
                    onClick={() => {
                      if (familyOpen) nav('/wedding/guests', { replace: true, preventScrollReset: true, state: {
                        guestFamily: { ...journey.guestFamily, partyId: '', guestIds: [] },
                      } })
                      else openFamily(g.partyId, family.members, currentFilter)
                    }}
                    className="press min-h-11 text-left text-xs font-semibold text-[var(--rose-ink)]">
                    {t('Приглашения')} · {primaryName}
                  </button>
                  {familyOpen && <div className="mb-1 space-y-1 border-l border-[var(--line)] pl-3">
                    <Link to="/wedding/invites" state={journey} className="inline-flex min-h-11 items-center text-xs font-semibold underline">
                      {t('Подготовить приглашение')} · {primaryName}
                    </Link>
                    <AsyncState q={familyEvents} />
                    {(ready(familyEvents) && !familyEvents.refreshing ? familyEvents.data ?? [] : [])
                      .filter(event => !event.isMain && event.id)
                      .map(event => <Link key={event.id} to={`/wedding/events/${encodeURIComponent(event.id)}/invitations`} state={journey}
                        className="flex min-h-11 items-center break-words text-xs font-semibold underline [overflow-wrap:anywhere]">
                        {t('Приглашённые')} · {event.name}
                      </Link>)}
                  </div>}
                </div>}
                {g.isPrimary && g.partySize < 10 && familyAddFor !== g.id && (
                  <button
                    ref={familyOpener === g.id ? familyFocus.triggerRef : undefined}
                    onClick={() => { setFamilyOpener(g.id); setFamilyAddFor(g.id); setFamilyDraft('') }}
                    className="press block min-h-11 min-w-11 max-w-full text-left text-[12px] mt-1 text-[var(--sage-deep)] font-semibold"
                  >
                    + {t('Добавить человека в семью')}
                  </button>
                )}
                {familyAddFor === g.id && (
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                    <label htmlFor="guest-inline-family-name" className="w-full text-[11px] font-medium text-[var(--soft)]">{t('Имя человека')}</label>
                    <input
                      id="guest-inline-family-name"
                      ref={familyFocus.fieldRef}
                      value={familyDraft}
                      onChange={e => setFamilyDraft(e.target.value)}
                      onKeyDown={e => e.key === 'Enter' && addMember(g)}
                      placeholder={t('Имя человека')}
                      className="w-full min-w-0 min-h-11 px-2.5 rounded-lg bg-[var(--bg)] text-[12px]"
                    />
                    <button
                      disabled={busyId === `family-${g.id}` || !familyDraft.trim()}
                      onClick={() => addMember(g)}
                      className="press min-h-11 min-w-11 px-2 text-[12px] font-bold text-[var(--sage-deep)] disabled:opacity-50"
                    >
                      {t('Добавить')}
                    </button>
                    <button onClick={() => { setFamilyAddFor(null); setFamilyDraft('') }} className="press min-h-11 min-w-11 px-2 text-[12px] text-[var(--soft)]">
                      {t('Отмена')}
                    </button>
                  </div>
                )}
                {/* Телефон — единственное, что пара вводит за гостя: по нему
                    уходит напоминание. Пустое поле стирает номер. */}
                {phoneEdit === g.id ? (
                  <div className="flex flex-wrap items-center gap-1.5 mt-1">
                    <label htmlFor="guest-inline-phone-number" className="w-full text-[11px] font-medium text-[var(--soft)]">{t('Телефон гостя')}</label>
                    <div className="flex w-full min-w-0 items-center gap-1.5">
                      <span className="text-[10px] text-[var(--soft)] tabular">+7</span>
                      <input id="guest-inline-phone-number" ref={phoneFocus.fieldRef} value={phoneDraft} onChange={e => setPhoneDraft(e.target.value.replace(/\D/g, '').slice(0, PHONE_DIGITS))} onKeyDown={e => e.key === 'Enter' && savePhone(g)} inputMode="tel" className="flex-1 min-w-0 min-h-11 px-2 rounded-lg bg-[var(--bg)] text-[12px] tabular" />
                    </div>
                    <button disabled={busyId === g.id || (phoneDraft.length !== 0 && phoneDraft.length !== PHONE_DIGITS)} onClick={() => savePhone(g)} className="press min-h-11 min-w-11 px-2 text-[12px] font-bold text-[var(--sage-deep)] disabled:opacity-50">{t('Сохранить')}</button>
                    <button onClick={() => setPhoneEdit(null)} className="press min-h-11 min-w-11 px-2 text-[12px] text-[var(--soft)]">{t('Отмена')}</button>
                  </div>
                ) : g.phone == null && g.hasPhone ? (
                  <span className="block text-[10px] mt-0.5 text-[var(--soft)]">{t('телефон записан')}</span>
                ) : (
                  <button ref={phoneOpener === g.id ? phoneFocus.triggerRef : undefined}
                    onClick={() => { setPhoneOpener(g.id); setPhoneEdit(g.id); setPhoneDraft((g.phone ?? '').replace(/^\+7/, '')) }} className="press block min-h-11 min-w-11 max-w-full text-left text-[12px] mt-0.5 text-[var(--sage-deep)] tabular">
                    {g.phone ?? t('+ телефон для напоминания')}
                  </button>
                )}
                {/* Слова гостя из RSVP — как написал, без правки за него. */}
                {g.comment && <p className="text-[10.5px] text-[var(--ink2)] mt-1 leading-snug italic">«{g.comment}»</p>}
                {/* Еда и трансфер — ответы самого гостя в его форме RSVP:
                    пара их видит, но не правит за него. */}
                {(g.diet || g.transfer === 'need') && (
                  <div className="flex gap-1.5 mt-1.5 flex-wrap">
                    {g.diet && (
                      <span className="text-[9px] font-bold px-2 py-0.5 rounded-full bg-[var(--lav)] text-[var(--lav-ink)]">
                        🍽 {t(DIET_LABEL[g.diet] ?? g.diet)}
                      </span>
                    )}
                    {g.transfer === 'need' && (
                      <span className="text-[9px] font-bold px-2 py-0.5 rounded-full bg-[var(--blue)] text-[var(--blue-ink)]">🚌 {t('трансфер')}</span>
                    )}
                  </div>
                )}
                {g.dietNote && <p className="mt-1 text-[11px] break-words">{t('Ограничения по еде')} · {g.dietNote}</p>}
                {g.childNeeds && <p className="mt-1 text-[11px] break-words">{t('Потребности ребёнка')} · {g.childNeeds}</p>}
                {g.accessibilityNeeds && <p className="mt-1 text-[11px] break-words">{t('Условия доступности')} · {g.accessibilityNeeds}</p>}
              </div>
              {confirmDel === g.id ? (
                <button disabled={busyId === g.id} onClick={() => remove(g)} className="press text-[9px] font-bold px-2.5 py-1 rounded-full bg-[var(--rose-deep)] text-[var(--card)] disabled:opacity-50">{t('Удалить?')}</button>
              ) : (
                <button onClick={() => setConfirmDel(g.id)} className="press text-[9px] font-bold px-2 py-1 rounded-full text-[var(--soft)]" aria-label={t('Удалить гостя')}>×</button>
              )}
              <button disabled={busyId === g.id} onClick={() => cycle(g)} title={t('Нажмите, чтобы сменить статус')} className={cn('press text-[9px] font-bold px-2.5 py-1 rounded-full transition-all disabled:opacity-50',
                g.status === 'yes' ? 'bg-[var(--sage-soft)] text-[var(--sage-ink)]' : g.status === 'no' ? 'bg-[var(--rose-soft)] text-[var(--rose-ink)]' : 'bg-[var(--honey)] text-[var(--honey-ink)]')}>
                {g.status === 'yes' ? t('Придёт') : g.status === 'no' ? t('Не придёт') : t('Ждём')}
              </button>
            </div>
          })}
        </div>
        <div className="grid grid-cols-2 gap-2.5 mt-3.5">
          <button onClick={() => nav('/wedding/seating')} className="press card-s py-4 text-[12.5px] font-semibold flex items-center justify-center gap-2"><Armchair size={15} />{t('Рассадка')}</button>
          <button onClick={() => {
            /* Заголовок и «да/нет» — через словарь, как и статусы: иначе в
               английском интерфейсе файл выходил смешанным (R-07, ревью D3-21). */
            const cell = (value: string) => {
              // Как в выгрузке оплат: табличный редактор должен прочитать ячейку как текст.
              const formulaLike = /^\s*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value)
              const text = formulaLike ? `'${value}` : value
              return formulaLike || /[;"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
            }
            const csv = [t('Имя;Статус;Семья').split(';'), ...list.map(g => [g.name,
              g.status === 'yes' ? t('Придёт') : g.status === 'no' ? t('Не придёт') : t('Ждём'),
              g.partySize > 1 ? t('да') : t('нет')])].map(row => row.map(cell).join(';')).join('\n')
            const a = document.createElement('a')
            const href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }))
            a.href = href
            /* Имя файла общее: пара в нём не названа, а прежнее «alina-timur»
               доставалось всем скачавшим. Номер стола убран из выгрузки —
               рассадка живёт отдельным списком столов. */
            a.download = 'gosti.csv'
            try { a.click() } finally { window.setTimeout(() => URL.revokeObjectURL(href), 1000) }
          }} className="press card-s py-4 text-[12.5px] font-semibold flex items-center justify-center gap-2"><Download size={15} />{t('Список CSV')}</button>
        </div>
        <OwnedPdfButton weddingId={weddingId} snapshot={q.data} disabled={!ready(q) || busyId !== null} label={t('Список гостей PDF')}
          verifyAccess={() => getGuests(weddingId!)}
          createDocument={() => ({ title: t('Список гостей'), body: guestListPdfBody(list), filename: 'tili-guests.pdf' })}
          className="press card-s w-full py-4 mt-3 text-[12.5px] font-semibold flex items-center justify-center gap-2 disabled:opacity-50" />
        {/* Сводка для кейтеринга — только по пришедшему списку: «0 персон · 0
            особое меню» без сервера площадка прочла бы как заказ. */}
        {ready(q) && <div className="mt-3.5">
          {(() => {
            const yesGuests = list.filter(g => g.status === 'yes')
            const special = yesGuests.filter(g => g.diet || g.dietNote).length
            const transfer = yesGuests.filter(g => g.transfer === 'need').length
            const seats = yesGuests.length
            return (
              <div className="card p-4">
                <p className="text-[12px] font-semibold mb-1.5">🍽 {t('Для кейтеринга')}</p>
                <p className="text-[11px] text-[var(--soft)] leading-relaxed">
                  {seats} {t('персон')} · {special} {t('особое меню')} · {transfer} {t('нужен трансфер')}
                </p>
                {/* Прежняя строка обещала автоматическую отправку кейтерингу
                    «1 июня». Такой рассылки нет — числа сводки пара передаёт
                    сама. */}
                <p className="text-[10px] text-[var(--soft2)] mt-1.5">{t('Цифры обновляются по ответам гостей — покажите их площадке и кейтерингу сами.')}</p>
              </div>
            )
          })()}
        </div>}
        {waiting > 0 && (
          <div className="mt-3.5 space-y-2">
            {/* Число — из списка, а не «8» константой. */}
            <AiTip text={`${waiting} ${plural(waiting, t('гость ещё не ответил'), t('гостя ещё не ответили'), t('гостей ещё не ответили'))}`} onPress={() => nav('/wedding/invites')} />
            {/* Одно СМС каждому молчащему — вместо обхода списка руками.
                Кому не уйдёт, сервер называет отдельно: без телефона и с уже
                открытой ссылкой (новая ссылка увела бы за собой выбор гостя).
                Только паре — см. `mine` выше. */}
            <AsyncState q={mine} />
            {iAmCouple && <button disabled={busyId === 'remind'} onClick={() => void write('remind', async () => {
              /* Итог прошлой попытки убираем сразу: иначе рядом с отказом
                 висит «Отправлено: 1» и читается как успех. */
              setReminded(null)
              const res = await remindGuests(weddingId!)
              const parts = [`${t('Отправлено:')} ${res?.sent ?? 0}`]
              if (res?.skippedNoPhone) parts.push(`${t('без телефона:')} ${res.skippedNoPhone}`)
              if (res?.skippedLinkUsed) parts.push(`${t('ссылку уже открыли:')} ${res.skippedLinkUsed}`)
              if (res?.failed) parts.push(`${t('Не отправлено:')} ${res.failed}`)
              setReminded(parts.join(' · '))
            })} className="press w-full card-s py-3.5 text-[12.5px] font-semibold disabled:opacity-50">
              {busyId === 'remind' ? t('Отправляем…') : t('Напомнить не ответившим')}
            </button>}
            {reminded && <p role="status" className="text-[11px] text-[var(--soft)] px-1">{reminded}</p>}
          </div>
        )}
      </div>
    </div>
  )
}

/* Общий фотоальбом гостей: QR на столах + модерация парой */
export function Album() {
  const { weddingId } = useStore()
  const scope = useLegacySessionKey(JSON.stringify([weddingId]))
  return <AlbumContent key={scope} weddingId={weddingId} scope={scope} />
}

function AlbumContent({ weddingId, scope }: { weddingId: string | null; scope: string }) {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const capture = useLegacyActionScope(scope, weddingId)
  const loadImage = useCallback((photoId: string, signal: AbortSignal) => {
    if (!weddingId) return noWedding()
    return getTeamAlbumImage(weddingId, photoId, { assertCurrent: capture().assertCurrent, signal })
  }, [weddingId, capture])
  const membership = useApi(() => weddingId ? listMyWeddings({ assertCurrent: capture().assertCurrent }) : Promise.resolve([]), [weddingId, capture])

  /*
   * Кадры гостей приходят с сервера.
   *
   * Раньше альбом жил в `tt_album` браузера пары и наполнялся кнопкой
   * «Загрузить фото (демо)», которая добавляла эмодзи из списка. Гость,
   * снявший что-то на свадьбе, до пары не доходил вовсе.
   */
  const q = useApi(() => weddingId ? getAlbum(weddingId, capture().assertCurrent) : noWedding(), [weddingId, capture])
  const { reload: reloadAlbum } = q
  const { reload: reloadMembership } = membership
  const refresh = useCallback(() => { reloadAlbum(); reloadMembership() }, [reloadAlbum, reloadMembership])
  const online = useLiveAccess(refresh)
  const checking = q.refreshing || membership.refreshing
  const fresh = online && ready(q) && !checking
  const canRemove = fresh && ready(membership) && membership.data?.some(w => w.id === weddingId && w.role === 'couple')
  const photos = fresh ? q.data ?? [] : []
  const pending = photos.filter(p => !p.approved).length
  const pendingWrite = useRef(false)

  const write = async (id: string, send: (wedding: string, assertCurrent: () => void) => Promise<unknown>) => {
    if (!weddingId || !navigator.onLine || !fresh || pendingWrite.current) return
    const action = capture()
    if (!action.isCurrent()) return
    pendingWrite.current = true
    setBusyId(id)
    setErr(null)
    try {
      await send(weddingId, action.assertCurrent)
    } catch (error) {
      if (action.isCurrent()) setErr(explainError(error))
    } finally {
      pendingWrite.current = false
      if (action.isCurrent()) {
        setBusyId(null)
        q.reload()
      }
    }
  }

  return (
    <div className="pb-28">
      <TopBar back title={t('Фотоальбом гостей')} sub={fresh ? `${photos.length} ${plural(photos.length, t('кадр'), t('кадра'), t('кадров'))} · ${pending} ${t('на модерации')}` : undefined} />
      {!online ? <p role="status" className="px-5 text-sm">{t('Нет связи с сервером')}</p>
        : checking ? <p role="status" className="px-5 text-sm">{t('Проверяем доступ…')}</p>
        : <AsyncState q={q} forbiddenText={q.forbiddenText} />}
      <div className="px-5 mt-3 space-y-3">
        {fresh && err && <p role="alert" className="text-[12px] text-[var(--rose-ink)]">{err}</p>}
        {canRemove && weddingId && <AlbumTableCardButton weddingId={weddingId} scope={scope} />}
        {pending > 0 && (
          <div className="card p-3.5 flex items-center justify-between">
            <p className="text-[12px] font-medium">{t('Новых на модерации:')} {pending}</p>
            <button disabled={busyId !== null || (!canRemove && photos.every(photo => photo.approved || photo.managed))}
              onClick={() => void write('all', (id, assertCurrent) => setAlbumApproved(id, true, assertCurrent))}
              className="press text-[11px] font-bold px-3.5 py-2 rounded-full grad text-[var(--on-grad)] disabled:opacity-50">{busyId === 'all' ? t('Одобряем…') : t('Одобрить все')}</button>
          </div>
        )}
        {!photos.length && fresh && (
          <p className="text-[12px] text-[var(--soft)] text-center py-4">{t('Кадров пока нет')}</p>
        )}
      </div>
      <div className="px-5 mt-4 grid grid-cols-3 gap-2.5">
        {photos.map((p, i) => (
          <div key={p.id} className="min-w-0">
            <button disabled={busyId !== null || (p.managed && !canRemove)} onClick={() => void write(p.id, (id, assertCurrent) => setPhotoApproved(id, p.id, !p.approved, assertCurrent))}
              aria-label={p.approved ? t('Скрыть кадр') : t('Одобрить кадр')}
              className={cn('press relative block w-full aspect-square rounded-[20px] overflow-hidden bg-[var(--track)] disabled:opacity-40', !p.approved && 'opacity-50')}
              style={{ animationDelay: `${i * 30}ms`, boxShadow: 'var(--shadow)' }}>
              <AlbumPhotoImage photo={p} load={loadImage} alt="" />
              <span className={cn('absolute top-1.5 right-1.5 text-[8px] font-bold px-1.5 py-0.5 rounded-full', p.approved ? 'bg-[var(--sage)] text-[var(--on-grad)]' : 'bg-[var(--ink)] text-[var(--bg)]')}>
                {p.approved ? '✓' : '…'}
              </span>
            </button>
            {canRemove && p.id && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <button type="button" disabled={busyId !== null || q.refreshing} className="press min-h-11 w-full rounded-xl text-[11px] font-semibold text-[var(--rose-ink)] disabled:opacity-50">
                    {t('Убрать из альбома')}
                  </button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogTitle>{t('Убрать фото из альбома?')}</AlertDialogTitle>
                  <AlertDialogDescription>{p.managed ? t('Кадр исчезнет из альбома свадьбы. Удаление файла из хранилища будет поставлено в очередь.')
                    : t('Кадр исчезнет из альбома свадьбы. Исходный файл по внешней ссылке останется у его владельца.')}</AlertDialogDescription>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t('Отмена')}</AlertDialogCancel>
                  <AlertDialogAction onClick={() => { if (p.id && canRemove) void write(p.id, (id, assertCurrent) => removeAlbumPhoto(id, p.id, assertCurrent)) }}>{t('Убрать из альбома')}</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </div>
        ))}
      </div>
      {photos.length > 0 && (
        <p className="px-6 mt-3 text-center text-[10.5px] text-[var(--soft)]">{t('Тап по фото — одобрить/скрыть. Скрытые видите только вы.')}</p>
      )}
    </div>
  )
}

/* Документы */
/* Код шаблона сервера → название карточки: список показывал «photographer»
   вместо «Договор с фотографом» (ERR-0241). Ключи — те же строки словаря. */
const CONTRACT_TITLE: Record<string, string> = {
  photographer: key('Договор с фотографом'),
  venue: key('Аренда площадки'),
  host: key('Договор с ведущим'),
  universal: key('Универсальный договор услуг'),
}

export function Documents() {
  const { weddingId } = useStore()
  const scope = useLegacySessionKey(weddingId ?? '')
  return <DocumentsContent key={scope} weddingId={weddingId} />
}

function DocumentsContent({ weddingId }: { weddingId: ReturnType<typeof useStore>['weddingId'] }) {
  const [params] = useSearchParams()
  const documentId = params.get('document')
  // Даты согласований загружаются при раскрытии редакции.
  const q = useApi(() => weddingId ? getDocuments(weddingId) : noWedding(), [weddingId])
  const online = useLiveAccess(q.reload)
  const auditAccessRevoked = q.failure && [401, 403, 404, 410].includes(q.failure.status)
  const documents = q.data ?? []
  const selected = documentId ? documents.find(document => document.id === documentId) : undefined
  const ordered = selected ? [selected, ...documents.filter(document => document !== selected)] : documents
  const selectedRow = useRef<HTMLDivElement>(null)
  const freshSelection = online && ready(q) && !q.refreshing ? selected?.id : undefined
  useLayoutEffect(() => {
    if (freshSelection && document.activeElement === document.body) selectedRow.current?.focus()
  }, [freshSelection])
  return (
    <div className="pb-28">
      <TopBar back title={t('Документы')} sub={t('Договоры из шаблонов — за 2 минуты')} />
      <AsyncState q={q} forbiddenText={t('Документы ведёт пара — у вашей роли к ним доступа нет.')} />
      {ready(q) && ordered.length > 0 && (
        <div className="px-5 mt-3">
          <span className="text-[10px] tracking-[.16em] uppercase text-[var(--soft)] font-semibold px-1">{t('Редакции договоров')}</span>
          <div className="space-y-2 mt-2">
            {ordered.map((d, k) => (
              <div key={d.id ?? k} ref={d === selected ? selectedRow : undefined}
                role="group" tabIndex={d === selected ? -1 : undefined}
                aria-labelledby={`contract-edition-${k}`} aria-current={freshSelection && d === selected ? 'true' : undefined}
                className="card-s p-3.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)]">
                <div className="flex items-center gap-3">
                  <FileText size={15} className="text-[var(--sage-deep)] shrink-0" />
                  <div id={`contract-edition-${k}`} className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <b className="text-[12.5px] [overflow-wrap:anywhere]">{t((d.templateCode && CONTRACT_TITLE[d.templateCode]) ?? d.templateCode ?? key('Договор'))}</b>
                    <span className="text-[10px] text-[var(--soft)]">{t('Редакция договора')} {d.version}</span>
                  </div>
                </div>
                {d.dealId && d.id && <ContractAttachments key={weddingId} dealId={d.dealId} documentId={d.id}
                  weddingId={weddingId ?? undefined} initiallyOpen={d === selected} />}
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="px-5 mt-3 space-y-2.5 stagger">
        {contractTemplates.map(c => (
          <Link key={c.id} to={{ pathname: '/wedding/documents/new', search: '?' + new URLSearchParams({ template: c.id }).toString() }}
            className="press card-s flex min-h-12 w-full items-center gap-3 p-4 text-left fade-up">
            <Tile icon={c.icon} tile={c.tile} />
            <div className="flex-1 min-w-0">
              <b className="text-[13.5px] block">{t(c.name)}</b>
              <span className="text-[10.5px] text-[var(--soft)]">{t(c.desc)}</span>
            </div>
            <span className="shrink-0 rounded-full bg-[var(--rose-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--rose-ink)]">{t('Выбрать')}</span>
          </Link>
        ))}
      </div>

      {weddingId && !auditAccessRevoked && <VenueCostAudit checking={!online || !ready(q) || !q.data || q.refreshing} />}

      {/* Здесь стоял второй, выдуманный список «Подписанные»: «Договор с
          фотографом · подписан обеими сторонами · PDF» и «Аренда усадьбы
          «Липовый сад»». Нажатие скачивало .doc, в котором заказчиком значились
          «Алина Козлова и Тимур Волков» — чужие имена в документе, который
          человек мог отнести подрядчику. Настоящий список договоров (черновиков) стоит
          выше и приходит с сервера. */}

      <p className="px-6 mt-4 text-[10.5px] text-[var(--soft)] leading-relaxed text-center">
        {t('Шаблоны носят информационный характер и не заменяют консультацию юриста. Данные подставляются автоматически из сделки.')}
      </p>
    </div>
  )
}
