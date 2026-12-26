import { createElement, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { Download, Check, FileText, Plus, Armchair, Bus, Pencil, Trash2, RefreshCw } from 'lucide-react'
import { contractTemplates } from '@/lib/contractTemplates'
import { dressPalettes } from '@/lib/dressPalettes'
import { fmt } from '@/lib/money'
import type { DealState, Slot } from '@/lib/types'
import { inviteThemes } from '@/lib/inviteThemes'
import { useStore } from '@/lib/store'
import { Bar, Tile, TopBar } from '@/components/chrome'
import { AsyncState } from '@/components/AsyncState'
import { ComplaintSheet } from '@/components/ComplaintSheet'
import { OfferComparisonTerms } from '@/components/OfferComparisonTerms'
import { OfferPriceBreakdownView } from '@/components/OfferPriceBreakdown'
import { OrderPricePreview } from '@/components/OrderPricePreview'
import { explainError, useApi, type AsyncData } from '@/lib/api/useApi'
import { OrderDraft } from '@/components/OrderDraft'
import { OrderDelivery } from '@/components/OrderDelivery'
import { OrderTerms } from '@/components/OrderTerms'
import { DealEventMoveLinks } from '@/components/EventMoveReview'
import { DealJournal } from '@/components/DealJournal'
import { OrderResourcePlan } from '@/components/OrderResourcePlan'
import { OrderResourceCommitments } from '@/components/OrderResourceCommitments'
import { ResourceReplacementDeal, ResumeResourceReplacement } from '@/components/OrderResourceReplacement'
import { getVendorBookingPolicy } from '@/lib/api/orders'
import { deliveryNoticeDealId } from '@/lib/api/notifications'
import { listMyWeddings, saveInviteDesign } from '@/lib/api/wedding'
import { createContract, guestInviteLink } from '@/lib/api/weddingWrite'
import { chatRouteForVendor } from '@/lib/api/chats'
import { ApiError, beginLocalSessionAction, isAuthorized, newIdempotencyKey, onSessionChanged, onSessionExpired } from '@/lib/api/client'
import { ready } from '@/components/AsyncState'
import { getBuses, getGuests, getWedding, getDocuments } from '@/lib/api/weddingData'
import { addTable, deleteTable, patchGuest, patchTable } from '@/lib/api/weddingWrite'
import { catIcon } from '@/lib/icons'
import { cn, escapeHtml, pct } from '@/lib/utils'
import { isGuestInviteUrl } from '@/lib/guestInviteUrl'
import { getI18nLang, t } from '@/lib/i18n'
import { formatWeddingDate } from '@/lib/weddingDate'
import { useSeating, type SeatingRead } from '@/lib/useSeating'
import { useLiveAccess, useRegisteredProgramNamespace } from '@/lib/offlineProgramHooks'
import { offlineGeneration, onOfflineSeatingRefused } from '@/lib/offlineAccess'
import { OwnedPdfButton } from '@/components/OwnedPdfButton'
import { SeatingPdfButton } from '@/components/SeatingPdfButton'
import { SeatingFloorPlan } from '@/components/SeatingFloorPlan'
import { SeatingHallImport, type HallImportFeedback } from '@/components/SeatingHallImport'
import { BanquetSummaryCard } from '@/components/BanquetSummaryCard'
import { ToolTabs } from '@/components/ToolTabs'
import { contractDateHeader, contractPdfBody } from '@/lib/documentPdf'
import { InvitationDesigner } from '@/components/InvitationDesigner'
import { GuestInviteQr } from '@/components/GuestInviteQr'
import { GuestInviteCopy } from '@/components/GuestInviteCopy'
import { GuestInviteShare } from '@/components/GuestInviteShare'
import { WeddingMicrositeSettings } from '@/components/WeddingMicrositeSettings'
import { slotEventContext, slotEventPrecondition } from '@/lib/slotEventContext'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'
import { legacyCommandAttempt, uncertainLegacyCommand, type LegacyCommandAttempt } from '@/lib/legacyCommandAttempt'

/*
 * Карточка сделки.
 *
 * Экран был полностью выдуман: имя подрядчика, даты платежей, история из
 * четырёх событий и слот `s4` в обработчиках — всё это стояло в разметке
 * константами и не зависело ни от какой сделки. Теперь он показывает одну
 * настоящую сделку, найденную по идентификатору из адреса.
 *
 * Шесть состояний — решение владельца 2026-09-02, План §8.1. Двигать их можно
 * только вперёд по цепочке: сервер отвечает 409 на любой другой переход,
 * поэтому кнопка предлагает ровно один следующий шаг.
 */
const DEAL_STEPS: ReadonlyArray<{ state: DealState; label: string }> = [
  { state: 'candidate', label: 'Не связывались' },
  { state: 'contacted', label: 'Написали' },
  { state: 'negotiating', label: 'Переговоры' },
  { state: 'booked', label: 'Забронировано' },
  { state: 'paid_deposit', label: 'Аванс внесён' },
  { state: 'done', label: 'Выполнено' },
]

export function Deal() {
  const { slots, slotsState, slotsRefreshing, weddingsState, weddingId, refreshSlots } = useStore()
  const { id } = useParams()
  const { pathname, search, hash } = useLocation()
  const deliveryDealId = deliveryNoticeDealId(pathname + search + hash)
  if (deliveryDealId) return (
    <div className="pb-28">
      <TopBar back title={t('Сделка')} fallback="/notifications" />
      <div className="px-5"><OrderDelivery dealId={deliveryDealId} initiallyOpen /></div>
    </div>
  )

  const s = slots.find(x => x.dealId === id)
  const [replacementMode, ...extraModes] = new URLSearchParams(search).getAll('replacement')
  if (id && replacementMode === '1' && extraModes.length === 0) {
    return <ResourceReplacementDeal dealId={id} selected={!!s} onChanged={scope => { if (weddingId === scope) refreshSlots() }} />
  }
  if (!s) return (
    <div className="pb-28">
      <TopBar back title={t('Сделка')} />
      {/* Три случая, и раньше все три выглядели как «Загружаем…»: при
          недоступном сервере экран обещал загрузку до конца сеанса. */}
      <p className="px-5 mt-6 text-[13px] text-[var(--soft)]">
        {slotsRefreshing ? t('Загружаем…') : slotsState === 'error'
          ? t('Сервер недоступен. Попробуйте позже')
          : slotsState === 'ready' ? t('Сделка не найдена')
          : slotsState === 'idle' ? noWeddingText(weddingsState) : t('Загружаем…')}
      </p>
    </div>
  )
  return <DealView key={s.dealId} s={s} />
}

/*
 * Мозаика не запрашивается (`idle`) — это не только «без входа»: на новом
 * устройстве свадьба не записана, пока список свадеб едет; список мог не
 * прийти; у вошедшего свадьбы может не быть вовсе. Раньше по адресу сделки
 * из закладки вошедший читал «Войдите» (ревью R3-03). Те же слова у экрана
 * слота (`Wedding.tsx`); `idle` списка при живом входе — сверка ещё не
 * началась, как на главной.
 */
function noWeddingText(weddingsState: 'idle' | 'loading' | 'ready' | 'error'): string {
  if (!isAuthorized()) return t('Войдите, чтобы увидеть свою свадьбу')
  if (weddingsState === 'ready') return t('Свадьбы пока нет')
  if (weddingsState === 'error') return t('Сервер недоступен. Попробуйте позже')
  return t('Загружаем…')
}

/*
 * Видит ли этот человек деньги сделки.
 *
 * Помощнику и координатору сервер не отдаёт ни `price`, ни `paid` (в ответе
 * этих полей нет вовсе), паре `paid` приходит всегда — даже нулём. По этому
 * признаку и различаем роли: рисовать помощнику «Оплачено 0 ₽» значит выдать
 * скрытое за факт (R-178), а кнопки оплаты и отмены для его роли всегда 403.
 */
const seesMoney = (s: Slot): boolean => s.price !== undefined || s.paid !== undefined

/*
 * Маршруты для гостей у транспортной сделки (контракт v0.30.0, фича 006).
 *
 * Перевозчик — подрядчик, маршрут — его работа глазами гостей: до этого пара
 * бронировала «Автобусы Уфы» и отдельно руками заводила «Автобус №1», и никто
 * не подсказывал сделать маршрут. Список — из `GET …/logistics/buses` по
 * `dealId` этой сделки; «занято» считает сервер. До ответа — ничего: «пока
 * нет» без ответа было бы нулём вместо «неизвестно» (R-178). Кнопка ведёт в
 * логистику с `?deal=` — форма там раскрывается с этим перевозчиком, а
 * `POST` уходит уже из неё (§5 п. 5: за кнопкой запрос, здесь — переход).
 */
function DealRoutes({ dealId }: { dealId: string }) {
  const nav = useNavigate()
  const { weddingId } = useStore()
  const q = useApi(() => weddingId ? getBuses(weddingId) : Promise.resolve([]), [weddingId])
  const mine = (q.data ?? []).filter(b => b.dealId === dealId)
  return (
    <div className="card p-5">
      <span className="text-[10px] tracking-[.2em] uppercase text-[var(--soft)] font-semibold">{t('Маршруты для гостей')}</span>
      <AsyncState q={q} />
      {ready(q) && !mine.length && (
        <p className="text-[12px] text-[var(--soft)] mt-3">{t('Маршрутов для гостей пока нет')}</p>
      )}
      <div className="mt-3 space-y-2.5">
        {mine.map(b => (
          <div key={b.id} className="flex items-center gap-3">
            <div className="flex-1 min-w-0">
              <b className="text-[12.5px] block truncate">{b.name}</b>
              <p className="text-[10.5px] text-[var(--soft)]">{[b.from, b.time].filter(Boolean).join(' · ')}</p>
            </div>
            <span className="text-[11px] font-bold text-[var(--ink2)] shrink-0 tabular">{t('занято')} {b.taken} {t('из')} {b.seats}</span>
          </div>
        ))}
      </div>
      <button onClick={() => nav(`/wedding/logistics?deal=${encodeURIComponent(dealId)}`)} className="press mt-3 w-full h-11 rounded-full bg-[var(--bg)] text-[12px] font-semibold flex items-center justify-center gap-2">
        <Bus size={14} />{t('Добавить маршрут для гостей')}
      </button>
    </div>
  )
}

function DealView({ s }: { s: Slot }) {
  const nav = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const paymentReturnClaimed = useRef(false)
  const claimPaymentReturn = useCallback(() => {
    if (paymentReturnClaimed.current || searchParams.get('safeDealReturn') !== '1') return false
    paymentReturnClaimed.current = true
    const next = new URLSearchParams(searchParams)
    next.delete('safeDealReturn')
    setSearchParams(next, { replace: true })
    return true
  }, [searchParams, setSearchParams])
  const { weddingId, weddingDate, paySlot, cancelBooking, advanceDealTo, refreshSlots } = useStore()
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [complaintOpen, setComplaintOpen] = useState(false)
  /* Занятость — по ответу сервера, а не по таймеру `useBusy` (700 мс): отмена
     на медленной сети идёт дольше, и второй тап уходил вторым запросом
     (ревью 015, FB7). */
  const [busy, setBusy] = useState(false)
  const [resourceOpenRequest, setResourceOpenRequest] = useState(0)
  const [priceProposal, setPriceProposal] = useState<string | null>(null)
  const inFlight = useRef(false), active = useRef(false), sessionGeneration = useRef(0)
  const currentScope = JSON.stringify([weddingId, weddingDate, s, seesMoney(s)])
  const advanceScope = useLegacySessionKey(currentScope)
  const captureAdvance = useLegacyActionScope(advanceScope, weddingId)
  const advanceAttempt = useRef<LegacyCommandAttempt<{ dealId: string; state: string }> | null>(null)
  const scope = useRef(currentScope)
  scope.current = currentScope
  useEffect(() => {
    active.current = true
    const invalidate = () => { sessionGeneration.current++; active.current = false }
    const changed = onSessionChanged(invalidate), expired = onSessionExpired(invalidate)
    return () => { invalidate(); changed(); expired() }
  }, [])
  const run = (fn: () => Promise<unknown>) => void (async () => {
    if (inFlight.current || !active.current) return
    inFlight.current = true
    setBusy(true)
    try { await fn() } finally { inFlight.current = false; if (active.current) setBusy(false) }
  })()

  const at = DEAL_STEPS.findIndex(x => x.state === s.dealState)
  const next = at >= 0 ? DEAL_STEPS[at + 1] : undefined
  const cancelled = s.dealState === 'cancelled'
  /* Выполненную сделку не отменяют: услуга оказана и оплачена, дата прошла.
     Сервер отвечает на такой переход 409, и кнопки здесь быть не должно. */
  const finished = s.dealState === 'done'
  const money = seesMoney(s)

  /* Каждое действие здесь необратимо на той стороне: двигает сделку, освобождает
     дату в календаре подрядчика или фиксирует деньги. Ошибку показываем словами. */
  const guard = (fn: () => Promise<unknown>) => run(async () => {
    const selected = scope.current
    setErr(null)
    try { await fn() } catch (e) { if (active.current && scope.current === selected) setErr(explainError(e)) }
  })
  const cancel = () => guard(async () => {
    const session = beginLocalSessionAction(), initialScope = currentScope, gen = sessionGeneration.current
    const check = () => {
      session.assertCurrent()
      if (!active.current || sessionGeneration.current !== gen || scope.current !== initialScope || JSON.parse(localStorage.getItem('tt_wedding_id') ?? 'null') !== weddingId) throw new Error('Deal scope changed')
    }
    try { check(); await cancelBooking(s.id, { assertCurrent: check, expectedSelectedDealId: s.dealId }); check(); setConfirmCancel(false); nav('/wedding') }
    finally { session.close() }
  })

  // Discover the current strategy only on the person's explicit action.
  // The server transaction remains authoritative for financial transitions.
  const advance = async (state: string, reviewBooking = false) => {
    if (!s.dealId || !weddingId || !money) return
    const origin = captureAdvance()
    const session = beginLocalSessionAction(), selectedScope = currentScope, selectedSession = sessionGeneration.current
    const assertCurrent = () => {
      origin.assertCurrent(); session.assertCurrent()
      if (!active.current || !isAuthorized() || scope.current !== selectedScope || sessionGeneration.current !== selectedSession
        || JSON.parse(localStorage.getItem('tt_wedding_id') ?? 'null') !== weddingId) throw new Error('Deal scope changed')
    }
    let sent = false
    try {
      assertCurrent()
      if (reviewBooking) {
        const weddings = await listMyWeddings({ assertCurrent })
        assertCurrent()
        if (weddings.find(w => w.id === weddingId)?.role !== 'couple') {
          setErr(t('Бронирование может согласовать только текущая пара. Обновите сведения.')); return
        }
        if (s.vendorId) {
          const policy = await getVendorBookingPolicy(s.vendorId, { assertCurrent })
          assertCurrent()
          if (!policy || !['legacy_day', 'resources'].includes(policy.mode) || typeof policy.revision !== 'string' ||
            !/^(0|[1-9]\d{0,18})$/.test(policy.revision) || BigInt(policy.revision) > 9223372036854775807n ||
            (policy.mode === 'resources' && policy.revision === '0')) {
            setErr(t('Способ бронирования пока неизвестен. Повторите проверку перед действием.')); return
          }
          if (policy.mode === 'resources') { setResourceOpenRequest(n => n + 1); return }
        }
      }
      assertCurrent()
      const intent = JSON.stringify([advanceScope, state])
      if (advanceAttempt.current?.scope !== intent || advanceAttempt.current?.origin !== origin) advanceAttempt.current = null
      const command = advanceAttempt.current ?? legacyCommandAttempt(intent, { dealId: s.dealId, state }, slotEventPrecondition(s), origin)
      advanceAttempt.current = command
      sent = true
      await advanceDealTo(command.body.dealId, command.body.state,
        { assertCurrent, idempotencyKey: command.key, programEventContext: command.programEventContext })
      assertCurrent(); advanceAttempt.current = null
    } catch (e) {
      try { assertCurrent() } catch { return }
      if (sent && !uncertainLegacyCommand(e)) advanceAttempt.current = null
      if (reviewBooking && e instanceof ApiError && e.code === 'resource_booking_required') {
        setResourceOpenRequest(n => n + 1); return
      }
      throw e
    } finally { session.close() }
  }
  const agreeBooking = () => advance('booked', true)

  /* Адрес переписки выдаёт сервер, и он может отказать (429, истёкшая сессия,
     сеть). Раньше промис висел без `catch`: кнопка молча не делала ничего, а
     ошибка уходила в `unhandledrejection` (RF-04, R-148). */
  const [chatBusy, setChatBusy] = useState(false)
  const openChat = async () => {
    setErr(null)
    setChatBusy(true)
    try { nav(await chatRouteForVendor(s.vendorId)) } catch (e) { setErr(explainError(e)) } finally { setChatBusy(false) }
  }

  return (
    <div className="pb-28">
      <TopBar back title={t('Сделка')} sub={`${t(s.label)} · ${s.vendor ?? t('Исполнитель не выбран')}`} />
      <div className="px-5 mt-3 space-y-3.5">
        <div className="card p-5">
          <div className="flex items-center gap-3">
            <div className={cn('w-[52px] h-[52px] rounded-[18px] flex items-center justify-center shrink-0', s.tile)}>
              {createElement(catIcon(s.categoryId), { size: 24, className: 'text-[var(--ink2)]' })}
            </div>
            <div className="flex-1 min-w-0">
              <b className="font-serif-d text-[17px] block truncate">{s.vendor ?? t('Исполнитель не выбран')}</b>
              <p className="text-[11px] text-[var(--soft)]">{t(s.label)}</p>
              {/* Пакет из брони (`Deal.packageName`, фича 005) — только когда он есть. */}
              {s.packageName && <p className="text-[11px] text-[var(--ink2)] mt-0.5 truncate">{t('Пакет:')} {s.packageName}</p>}
              {s.packageIncludes && s.packageIncludes.length > 0 && <ul className="mt-2 list-disc pl-4 text-[11px] text-[var(--ink2)]">{s.packageIncludes.map((part, index) => <li key={index}>{part}</li>)}</ul>}
            </div>
            {s.status && <span className="text-[9px] font-bold px-2.5 py-1.5 rounded-full bg-[var(--honey)] text-[var(--honey-ink)] shrink-0">{t(s.status)}</span>}
          </div>
          <OfferComparisonTerms terms={s.comparisonTerms} />
          <OfferPriceBreakdownView breakdown={s.priceBreakdown} />
          {money && s.dealId && !cancelled && !finished && <OrderPricePreview key={s.dealId} dealId={s.dealId} breakdown={s.priceBreakdown}
            onPublished={setPriceProposal} />}
          <div className="grid grid-cols-6 gap-1 mt-5">
            {DEAL_STEPS.map((step, k) => {
              /* Пройденным считаем шаг не позже текущего: «выполнено» ставилось
                 галочкой всем шестерым сразу, включая те, до которых не дошли. */
              const done = at >= 0 && k <= at
              return (
                <div key={step.state} className="min-w-0 flex flex-col items-center">
                    <span className={cn('w-5 h-5 rounded-full flex items-center justify-center text-[9px] font-bold', done ? 'grad text-[var(--on-grad)]' : 'bg-[var(--track)] text-[var(--track-ink)]')}>{done ? '✓' : k + 1}</span>
                    <span className={cn('text-[8px] leading-tight mt-1 text-center break-words w-full', done ? 'text-[var(--sage-deep)] font-bold' : 'text-[var(--soft2)]')}>{t(step.label)}</span>
                </div>
              )
            })}
          </div>
        </div>

        {/* Сумма — та, что записана в сделке, и та, что по ней уже внесена.
            Этапы и сроки живут на экране «График платежей» (018-A) — отсюда
            ссылка на него, а не своя копия графика: раньше здесь стояли «аванс
            10 фев» и «доплата 14 июн» с суммами, не связанными ни с какой
            сделкой. */}
        <div className="card p-5">
          <span className="text-[10px] tracking-[.2em] uppercase text-[var(--soft)] font-semibold">{t('Оплаты')}</span>
          {money ? (
            <>
              {/* Сумму платежей считает сервер: до этого её в ответе не было, и
                  строка могла показать только факт оплаты, но не остаток долга. */}
              <div className="flex justify-between items-center mt-3">
                <span className="text-[12.5px]">{t('Оплачено')}</span>
                <b className={cn('tabular text-[13px]', (s.paid ?? 0) > 0 ? 'text-[var(--sage-deep)]' : 'text-[var(--soft)]')}>
                  {fmt(s.paid ?? 0)}{s.price != null && ` ${t('из')} ${fmt(s.price)}`}
                </b>
              </div>
              {s.price != null && s.price > 0 && (
                <div className="mt-2.5">
                  <Bar pct={pct(s.paid ?? 0, s.price)} />
                  <p className="text-[10.5px] text-[var(--soft)] mt-1.5">
                    {s.price - (s.paid ?? 0) > 0
                      ? `${t('осталось')} ${fmt(s.price - (s.paid ?? 0))}`
                      : t('оплачено полностью')}
                  </p>
                </div>
              )}
              <div className="h-[1.5px] bg-[var(--track)] my-3" />
              <div className="flex justify-between items-center">
                <b className="text-[13px]">{t('Итого по договору')}</b>
                <b className="font-serif-d text-[17px] text-[var(--rose-deep)] tabular">{s.price != null ? fmt(s.price) : '—'}</b>
              </div>
              {/* Оплата отсюда пишет весь остаток без этапа; разнести деньги по этапам и
                  отметить часть суммы — на графике (ревью 018, F-03). */}
              <Link to="/wedding/payments" className="block text-[12px] underline mt-3">{t('График платежей')} →</Link>
            </>
          ) : (
            /* Сервер не отдал денег — их не показываем и не выдумываем нулём:
               помощник и координатор сумм не видят по матрице доступа. */
            <p className="text-[12px] text-[var(--soft)] mt-3 leading-relaxed">{t('Суммы и оплаты по сделке видит только пара.')}</p>
          )}
        </div>

        {/* `revision` — состояние и оплаченное: после действия на этом же
            экране журнал обязан перечитаться, иначе он показывает историю до
            последнего шага и выглядит так, будто шага не было. */}
      {money && s.dealId && <OrderDraft dealId={s.dealId} initiallyOpen={s.external && searchParams.get('agreement') === '1'} onExternalContactChanged={refreshSlots} />}
      {money && s.dealId && !s.external && <OrderDelivery dealId={s.dealId}
        claimPaymentReturn={searchParams.get('safeDealReturn') === '1' ? claimPaymentReturn : undefined} />}
        {money && s.dealId && <OrderResourcePlan dealId={s.dealId} />}
        {money && s.dealId && <OrderTerms key={priceProposal ?? s.dealId} dealId={s.dealId} initiallyOpen={priceProposal !== null} onPriceChanged={refreshSlots} paymentScheduleWeddingId={weddingId} />}
        {money && s.dealId && <DealEventMoveLinks dealId={s.dealId} />}
        {money && s.dealId && <OrderResourceCommitments dealId={s.dealId} onChanged={refreshSlots} openRequest={resourceOpenRequest} />}
        {money && s.dealId && (s.dealState === 'booked' || s.dealState === 'paid_deposit') && (
          <ResumeResourceReplacement dealId={s.dealId} initiallyOpen={searchParams.get('replacement') === 'resume'} />
        )}
        {money && s.dealId && <DealJournal dealId={s.dealId} revision={`${s.dealState ?? ''}:${s.paid ?? 0}:${s.price ?? ''}`} />}

        {/* Маршруты для гостей — только у живой брони в слоте «Транспорт»: до
            брони перевозчик не утверждён (форма маршрута его и не предложит),
            после отмены сервер сам снимает сделку с маршрутов, и список здесь
            был бы всегда пуст. Лимузин пары — та же сделка без маршрута. */}
        {s.categoryId === 'transport' && s.dealId && (s.dealState === 'booked' || s.dealState === 'paid_deposit' || finished) && (
          <DealRoutes dealId={s.dealId} />
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <button disabled={chatBusy} onClick={() => void openChat()} className="press card-s py-3.5 text-[13px] font-semibold disabled:opacity-50">{chatBusy ? t('Открываем чат…') : t('Написать')}</button>
          <button onClick={() => nav(`/wedding/documents/new?deal=${s.dealId ?? ''}`)} className="press card-s py-3.5 text-[13px] font-semibold flex items-center justify-center gap-1.5"><FileText size={14} />{t('Договор')}</button>
          {/* «Внести аванс» — отдельный путь контракта, остальные шаги двигает
              PATCH сделки. Разные адреса, поэтому и кнопки разные. Двигать
              сделку и отменять её может только пара: остальным ролям эти
              кнопки не рисуем — сервер ответил бы им 403 (ревью D2-21). */}
          {cancelled ? (
            <div className="card-s py-3.5 text-[13px] font-semibold text-[var(--soft)] text-center">{t('Сделка отменена')}</div>
          ) : !money ? (
            <div className="card-s col-span-2 py-3.5 text-[12.5px] font-semibold text-[var(--soft)] text-center">{t('Только просмотр — шаги, оплату и отмену делает пара')}</div>
          ) : s.resourceAgreementPending ? (
            <div className="card-s py-3.5 text-[13px] font-semibold text-center">{t('Согласование времени и ресурсов')}</div>
          ) : s.dealState === 'booked' ? (
            <button disabled={busy} onClick={() => guard(() => paySlot(s.id, undefined, s.dealId))} className="press card-s py-3.5 text-[13px] font-semibold text-[var(--sage-deep)] disabled:opacity-50">{busy ? t('Проводим…') : t('✓ Отметить оплату')}</button>
          ) : next ? (
            <button disabled={busy || !s.dealId} onClick={() => guard(() => next.state === 'booked' ? agreeBooking() : advance(next.state))} className="press card-s py-3.5 text-[13px] font-semibold disabled:opacity-50">{busy ? t('Проводим…') : t(next.state === 'booked' ? 'Согласовать бронирование' : next.label)}</button>
          ) : (
            <div className="card-s py-3.5 text-[13px] font-semibold text-[var(--sage-deep)] text-center">{t('✓ Выполнено')}</div>
          )}
          {cancelled ? (
            <div className="card-s py-3.5 text-[13px] font-semibold text-[var(--soft)] text-center">{t('Заказ отменён')}</div>
          ) : !money ? null : finished ? (
            /* Выполненное не отменяется (ревью D2-02): работа сделана, деньги
               внесены — сервер отвечает 409, и предлагать это нечестно. */
            <div className="card-s py-3.5 text-[13px] font-semibold text-[var(--soft)] text-center">{t('Работа выполнена — отмена невозможна')}</div>
          ) : confirmCancel ? (
            <button disabled={busy} onClick={cancel} className="press py-3.5 rounded-[18px] bg-[var(--rose-deep)] text-[var(--card)] text-[13px] font-semibold disabled:opacity-50">{t('Точно отменить?')}</button>
          ) : (
            <button onClick={() => setConfirmCancel(true)} className="press card-s py-3.5 text-[13px] font-semibold text-[var(--rose-deep)]">{t('Отменить сделку')}</button>
          )}
        </div>
        {err && <p role="alert" className="text-[12px] text-[var(--rose-ink)]">{err}</p>}

        <div className="card p-5">
          <span className="text-[10px] tracking-[.2em] uppercase text-[var(--soft)] font-semibold">{t('Защита сделки')}</span>
          <div className="mt-3 space-y-2.5 text-[12px] text-[var(--soft)] leading-relaxed">
            <p>💸 <b className="text-[var(--ink)]">{t('Прямая оплата:')}</b> {t('деньги идут напрямую подрядчику — приложение фиксирует факт оплаты, но не держит их у себя.')}</p>
            <p>📅 <b className="text-[var(--ink)]">{t('Отмена:')}</b> {t('условия возврата — в договоре со сторонами. Отмена снимает бронь этого заказа; другие заказы и их обязательства сохраняются.')}</p>
            <p>⚖️ <b className="text-[var(--ink)]">{t('Жалоба:')}</b> {t('Модерация рассмотрит жалобу. Переписка и договор останутся доступны в приложении.')}</p>
          </div>
          <button onClick={() => setComplaintOpen(true)} className="press mt-3 w-full h-11 rounded-full bg-[var(--bg)] text-[12px] font-semibold">{t('Пожаловаться на сделку')}</button>
          {complaintOpen && s.dealId && <ComplaintSheet target="deal" targetId={s.dealId} title={`${t('Сделка')}: ${s.label}`} onClose={() => setComplaintOpen(false)} />}
        </div>
        {/* Правила «30 дней» и «блокировки до решения модерации» в коде нет:
            отзыв о сделке принимается только по завершённой, отменённую не
            оценить ни одной из сторон — это и говорим. */}
        <p className="text-[10px] text-[var(--soft2)] text-center leading-relaxed">{t('Отзыв о сделке возможен только по завершённой: после отмены его не оставит ни одна из сторон.')}</p>
      </div>
    </div>
  )
}

/*
 * Журнал сделки: что и когда с ней происходило.
 *
 * Раньше на этом экране стояла выдуманная история из четырёх событий —
 * одинаковая у всех пар. Настоящие события писались в базу с самого начала,
 * но прочитать их было негде: при споре «мы договаривались о другой сумме»
 * доказательство лежало и молчало.
 *
 * Автор события приходит ролью, а не именем: ни пара, ни подрядчик не
 * получают отсюда чужой идентификатор.
 */
/*
 * Договор из шаблона.
 *
 * Документ оформляет сервер: `POST /deals/{dealId}/contract` подставляет
 * стороны, дату, сумму и город и кладёт запись в документы свадьбы —
 * экран «Документы» показывает её черновиком. До ревью D2-03 кнопка
 * «Сгенерировать договор» меняла только экран: запрос не уходил, поле
 * паспортных данных было неуправляемым, и введённое исчезало, а список
 * документов оставался пустым (R-176, R-174).
 *
 * Скачивание DOCX (Word-совместимый HTML) и PDF (локальный файл) остаётся на
 * клиенте: файлы на сервере появятся вместе с хранилищем (`pdfUrl` честно
 * `null`). Текст собирается из тех же данных, что ушли на сервер, — в нём
 * стоят ФИО из формы, а не название свадьбы. Раньше здесь были константы:
 * «г. Уфа», «Алина Козлова и Тимур Волков» и «торжество 14.06.2027».
 */
export interface ContractFacts {
  city: string
  customer: string
  /** Паспортные данные заказчика — так, как введены в форме. */
  passport: string
  vendor: string
  date: string
  amount: string
}

function contractHTML(name: string, f: ContractFacts) {
  // строки переводим заранее: внутри шаблонной строки работает только ${…}
  const [cust, exec, subject, price, p3, p4] = [
    t('Заказчик:'), t('Исполнитель:'),
    t('1. Предмет договора: услуги на свадебное торжество '),
    t('2. Стоимость услуг: '),
    t('3. Ответственность сторон и форс-мажор — по ГК РФ.'),
    t('4. Сформировано в приложении «Тили-тили» (tili-tili.ru).'),
  ]
  // f.vendor — чужая анкета (имя подрядчика), f.customer/f.passport — форма
  // пользователя: оба идут в HTML не как код, а как экранированная строка
  // (R-273, F-RL5-01 — document.write отдавал их разметке без экранирования).
  const customer = f.passport ? `${f.customer}, ${f.passport}` : f.customer
  return `<h1>${escapeHtml(name)}</h1><p>${escapeHtml(contractDateHeader(f.city, new Date().toLocaleDateString('ru-RU')))}</p>
  <p><b>${cust}</b> ${escapeHtml(customer)}<br><b>${exec}</b> ${escapeHtml(f.vendor)}</p>
  <p>${subject}${escapeHtml(f.date)}.</p><p>${price}${escapeHtml(f.amount)}.</p><p>${p3}</p><p>${p4}</p>`
}

/*
 * Шаблон экрана → код шаблона сервера. У сервера пять шаблонов, у экрана
 * шесть карточек: декоратор и кондитер идут универсальным договором.
 */
const TEMPLATE_CODE: Record<string, string> = {
  c1: 'photographer',
  c2: 'venue',
  c3: 'host',
  c4: 'universal',
  c5: 'universal',
  c6: 'universal',
}
function downloadDocx(name: string, f: ContractFacts) {
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"></head><body style="font-family:Georgia,serif">${contractHTML(name, f)}</body></html>`
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['﻿', html], { type: 'application/msword' }))
  a.download = 'dogovor-tili-tili.doc'
  a.click(); URL.revokeObjectURL(a.href)
}

/* Мастер договора: шаблон → данные → запрос на сервер → готово */
export function ContractWizard() {
  const { weddingDate, weddingId, slots, slotsState, weddingsState } = useStore()
  /* Договор всегда про конкретную сделку: её идентификатор приходит из адреса
     (`?deal=`), имя исполнителя и сумма берутся из мозаики. Без сделки
     оформлять нечего — сервер принимает договор только по ней. */
  const [params, setParams] = useSearchParams()
  const dealId = params.get('deal')
  const slot = dealId ? slots.find(x => x.dealId === dealId) : undefined
  /*
   * Без `?deal=` — выбор сделки из мозаики (фича 005): мастер открывают и с
   * экрана «Документы», а не только из карточки сделки, и «недоступно»
   * там читалось как поломка. Предлагаются только те, по которым сервер
   * договор примет — забронированные, с авансом и выполненные (иначе 409
   * `not_booked`). Выбор пишется в адрес: дальше мастер работает как из
   * карточки. Мозаика не пришла — «не знаю», а не «сделок нет».
   */
  const contractable = slots.filter(x => x.dealId && (x.dealState === 'booked' || x.dealState === 'paid_deposit' || x.dealState === 'done'))
  const wq = useApi(() => weddingId ? getWedding(weddingId) : Promise.resolve(null), [weddingId])
  const [step, setStep] = useState(0)
  const [tpl, setTpl] = useState(0)
  /* Стороны договора — поля формы (сервер требует оба), паспортные данные
     уходят вместе с ними в `fields`. Исполнитель подставляется из сделки,
     но правится: в договоре стоит ФИО, а в каталоге — название студии. */
  const [customerName, setCustomerName] = useState('')
  const [performerDraft, setPerformerDraft] = useState<string | null>(null)
  const [passport, setPassport] = useState('')
  const [created, setCreated] = useState<{ id?: string; version?: number } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const ctpl = contractTemplates[tpl]
  const performerName = performerDraft ?? slot?.vendor ?? ''
  const serviceDate = slotEventContext(slot, weddingDate).date

  const facts: ContractFacts = {
    /* «г.» отдельным ключом переводить нечего — в английском такого сокращения
       нет, а пустой перевод неотличим от забытого. Пишем полной строкой. */
    city: wq.data?.city?.name ? `${t('Город: ')}${wq.data.city.name} · ` : '',
    customer: customerName.trim() || t('уточняется'),
    passport: passport.trim(),
    vendor: performerName.trim() || '______________________',
    date: serviceDate ? formatWeddingDate(serviceDate) : t('уточняется'),
    amount: slot?.price != null ? fmt(slot.price) : t('уточняется'),
  }

  /* Пока запрос идёт, кнопка выключена: второе нажатие оформило бы вторую
     версию того же договора. */
  const generate = () => void (async () => {
    if (!dealId || busy) return
    setBusy(true)
    setErr(null)
    try {
      const doc = await createContract(dealId, TEMPLATE_CODE[ctpl.id] ?? 'universal', {
        customerFullName: customerName.trim(),
        performerFullName: performerName.trim(),
        ...(passport.trim() ? { customerPassport: passport.trim() } : {}),
      })
      setCreated({ id: doc?.id, version: doc?.version })
    } catch (e) {
      /* 409 `not_booked`, 422 `fields_missing`, 403 для команды — словами
         сервера: он один знает, чего не хватило. */
      setErr(explainError(e))
    } finally { setBusy(false) }
  })()

  if (created) return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center fade-up">
      <div className="w-[92px] h-[92px] rounded-full grad flex items-center justify-center text-[var(--on-grad)] pop" style={{ boxShadow: 'var(--shadow-lift)' }}><Check size={38} strokeWidth={2.5} /></div>
      <h1 className="font-serif-d text-[28px] mt-7">{t('Договор готов')}</h1>
      <p className="text-[13px] text-[var(--soft)] mt-3 font-light leading-relaxed">
        «{t(ctpl.name)}»{created.version != null ? ` · ${t('версия')} ${created.version}` : ''}{t(' — черновик сохранён. Скачайте текст для подписания вне приложения. Подписанный PDF можно приложить к редакции, если загрузка доступна.')}
      </p>
      <div className="flex gap-2.5 mt-8 w-full">
        <OwnedPdfButton weddingId={weddingId} snapshot={facts} disabled={!ready(wq)} label="PDF"
          verifyAccess={() => getDocuments(weddingId!)}
          createDocument={() => ({ title: t(ctpl.name), body: contractPdfBody(facts, new Date().toLocaleDateString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU')), filename: 'tili-contract.pdf' })}
          className="press flex-1 h-[52px] rounded-full bg-[var(--card)] font-semibold text-[13px] flex items-center justify-center gap-2 disabled:opacity-50" />
        <button onClick={() => downloadDocx(t(ctpl.name), facts)} className="press flex-1 h-[52px] rounded-full bg-[var(--card)] font-semibold text-[13px] flex items-center justify-center gap-2" style={{ boxShadow: 'var(--shadow)' }}><Download size={15} /> DOCX</button>
      </div>
      <Link to={{ pathname: '/wedding/documents', search: created.id ? '?' + new URLSearchParams({ document: created.id }).toString() : '' }}
        className="press w-full h-[52px] rounded-full grad text-[var(--on-grad)] font-semibold text-[13.5px] mt-2.5 flex items-center justify-center"
        style={{ boxShadow: 'var(--shadow-lift)' }}>{t('Открыть редакцию')}</Link>
    </div>
  )

  const canGenerate = !!dealId && !busy

  /* `pb-28` под таб-бар: с `pb-10` «Далее» на телефоне лежала под ним (живая проверка 2026-09-18). */
  return (
    <div className="min-h-dvh flex flex-col pb-28">
      <TopBar back title={t('Новый договор')} sub={`${t('Шаг ')}${step + 1}${t(' из 2')}`} />
      {/* Заказчик и город берутся из свадьбы: если она не пришла, «уточняется»
          в договоре должно сопровождаться причиной, а не молчанием. */}
      {wq.error && <p role="alert" className="px-5 mt-2 text-[12px] text-[var(--rose-ink)] leading-relaxed">{wq.error}</p>}
      {/* Без сделки кнопка недоступна, и человек выбирает сделку здесь — а не
          жмёт в пустоту (см. `contractable`). */}
      {!dealId && (
        <div className="px-5 mt-2">
          <p className="text-[12px] text-[var(--rose-ink)] leading-relaxed">{t('Договор оформляется по сделке — выберите, с кем он:')}</p>
          {slotsState === 'ready' && !contractable.length && (
            <p className="text-[12px] text-[var(--soft)] leading-relaxed mt-1.5">{t('Забронированных сделок пока нет — договор появится вместе с первой бронью.')}</p>
          )}
          {slotsState === 'error' && <p role="alert" className="text-[12px] text-[var(--rose-ink)] leading-relaxed mt-1.5">{t('Сервер недоступен. Попробуйте позже')}</p>}
          {slotsState === 'loading' && <p className="text-[12px] text-[var(--soft)] mt-1.5">{t('Загружаем…')}</p>}
          {slotsState === 'idle' && <p className="text-[12px] text-[var(--soft)] mt-1.5">{noWeddingText(weddingsState)}</p>}
          <div className="space-y-2 mt-2.5">
            {contractable.map(x => (
              <button key={x.dealId} onClick={() => setParams({ deal: x.dealId! }, { replace: true })} className="press w-full card-s p-3.5 flex items-center gap-3 text-left">
                <div className="flex-1 min-w-0">
                  <b className="text-[13px] block truncate">{x.vendor ?? t('Исполнитель не выбран')}</b>
                  <p className="text-[10.5px] text-[var(--soft)]">{t(x.label)}{x.price != null ? ` · ${fmt(x.price)}` : ''}</p>
                </div>
                <FileText size={14} className="text-[var(--soft)] shrink-0" />
              </button>
            ))}
          </div>
        </div>
      )}
      {step === 0 ? (
        <div className="px-5 mt-3 space-y-2.5 stagger">
          {contractTemplates.map((c, k) => (
            <button key={c.id} type="button" aria-pressed={tpl === k} onClick={() => setTpl(k)} className={cn('press w-full card-s p-4 flex items-center gap-3 text-left fade-up', tpl === k && 'ring-2 ring-[var(--rose)]')}>
              <Tile icon={c.icon} tile={c.tile} size={42} />
              <div className="flex-1"><b className="text-[13px]">{t(c.name)}</b><p className="text-[10.5px] text-[var(--soft)]">{t(c.desc)}</p></div>
              <span className={cn('w-5 h-5 rounded-full border-2', tpl === k ? 'bg-[var(--rose)] border-[var(--rose)]' : 'border-[var(--line)]')} />
            </button>
          ))}
        </div>
      ) : (
        <div className="px-5 mt-3 fade-up">
          <div className="card p-5 space-y-3.5">
            {/* Аванс из списка убран: его размер брался константой 30 000 ₽ и
                не был связан ни с какой сделкой. */}
            <label className="block">
              <span className="text-[10px] tracking-[.14em] uppercase text-[var(--rose-deep)] font-semibold">{t('Заказчик *')}</span>
              <input value={customerName} onChange={e => setCustomerName(e.target.value)} placeholder={t('ФИО заказчика — как в паспорте')} className="w-full mt-1 bg-[var(--bg)] rounded-xl px-4 py-3 text-[13px] placeholder:text-[var(--soft2)]" />
            </label>
            <label className="block">
              <span className="text-[10px] tracking-[.14em] uppercase text-[var(--rose-deep)] font-semibold">{t('Исполнитель *')}</span>
              <input value={performerName} onChange={e => setPerformerDraft(e.target.value)} placeholder={t('ФИО или название исполнителя')} className="w-full mt-1 bg-[var(--bg)] rounded-xl px-4 py-3 text-[13px] placeholder:text-[var(--soft2)]" />
            </label>
            {[[t('Дата оказания услуги'), facts.date], [t('Сумма'), facts.amount]].map(([l, v]) => (
              <div key={l}>
                <span className="text-[10px] tracking-[.14em] uppercase text-[var(--soft)] font-semibold">{l}</span>
                <p className="text-[13.5px] font-medium mt-0.5">{v}</p>
              </div>
            ))}
            <label className="block">
              <span className="text-[10px] tracking-[.14em] uppercase text-[var(--soft)] font-semibold">{t('Паспортные данные заказчика')}</span>
              <input value={passport} onChange={e => setPassport(e.target.value)} placeholder={t('Заполните перед подписанием')} className="w-full mt-1 bg-[var(--bg)] rounded-xl px-4 py-3 text-[13px] placeholder:text-[var(--soft2)]" />
            </label>
          </div>
          <p className="text-[10px] text-[var(--soft2)] mt-3 text-center">{t('Шаблон — информационный, не заменяет консультацию юриста')}</p>
          {err && <p role="alert" className="text-[12px] text-[var(--rose-ink)] mt-3 text-center leading-relaxed">{err}</p>}
        </div>
      )}
      <div className="px-5 mt-auto pt-6">
        {step === 0 ? (
          <button disabled={!dealId} onClick={() => { if (dealId) setStep(1) }} className="press w-full h-[52px] rounded-full grad text-[var(--on-grad)] font-semibold text-[13.5px] disabled:opacity-50" style={{ boxShadow: 'var(--shadow-lift)' }}>{t('Далее')}</button>
        ) : (
          <button disabled={!canGenerate} onClick={generate} className="press w-full h-[52px] rounded-full grad text-[var(--on-grad)] font-semibold text-[13.5px] disabled:opacity-50" style={{ boxShadow: 'var(--shadow-lift)' }}>
            {busy ? t('Оформляем…') : t('Сгенерировать договор ✨')}
          </button>
        )}
      </div>
    </div>
  )
}

/* Рассадка */
/*
 * Рассадка: столы и гости с сервера.
 *
 * Место гостя — поле `tableId` у самого гостя, а не отдельная карта в браузере:
 * рассаживают вдвоём, и `tt_seating` на одном телефоне второй из пары не видел.
 * «Без стола» по-прежнему вычисляется, а не хранится — иначе гость оказывался
 * бы одновременно за столом и в списке нерассаженных.
 *
 * Значок горячего убран: он выдавался хешем от имени гостя и подписывался «из
 * опроса меню». Настоящий ответ гостя лежит в `diet`, и показываем теперь его.
 */
const DIET_ICON: Record<string, string> = {
  vegetarian: '🥦',
  vegan: '🥦',
  halal: '🍽',
  kosher: '🍽',
  gluten_free: '🌾',
  other: '🍽',
}

const TABLE_FULL_MESSAGE = 'Стол заполнен — выберите другой или добавьте стол'

export function Seating() {
  const { weddingId } = useStore()
  const namespace = useRegisteredProgramNamespace()
  const scope = useLegacySessionKey(JSON.stringify([weddingId, namespace]))
  return <SeatingReader key={scope} weddingId={weddingId} scope={scope} />
}

type SeatingAssignment = { guestId: string; tableId: string }
type SeatingAttemptNotice = { saved: number; interrupted: boolean; error: unknown }

function SeatingReader({ weddingId, scope }: { weddingId: string | null; scope: string }) {
  const { q, copy, live, online, refusal } = useSeating(weddingId)
  const captureAction = useLegacyActionScope(scope, weddingId)
  const hallAttempt = useRef<{ stamp: string; key: string } | null>(null)
  const [hallFeedback, setHallFeedback] = useState<HallImportFeedback | null>(null)
  function getHallAttemptKey(stamp: string) {
    if (hallAttempt.current?.stamp !== stamp) hallAttempt.current = { stamp, key: newIdempotencyKey() }
    return hallAttempt.current.key
  }
  const autoRunning = useRef(false)
  const [previousAutoRead, setPreviousAutoRead] = useState<SeatingRead | null>(null)
  const needsFreshRead = q.data === previousAutoRead
  const [autoBusy, setAutoBusy] = useState(false)
  const [autoNotice, setAutoNotice] = useState<SeatingAttemptNotice | null>(null)
  const saveAssignments = async (assignments: SeatingAssignment[]) => {
    if (!weddingId || !live || !q.data || needsFreshRead || !navigator.onLine || autoRunning.current || !assignments.length) return
    const generation = q.data.generation
    const action = captureAction()
    if (!action.isCurrent() || generation !== offlineGeneration()) return

    // A reader can remain mounted during disconnect or access refusal. A later
    // successful response must never send the next guest under those conditions.
    let disconnected = false
    let refused = false
    const disconnect = () => { disconnected = true }
    window.addEventListener('offline', disconnect)
    const stopRefusal = onOfflineSeatingRefused(weddingId, () => { refused = true })
    const isInterrupted = () => disconnected || !navigator.onLine || generation !== offlineGeneration()
    const assertCurrent = () => {
      action.assertCurrent()
      if (refused || isInterrupted()) throw new Error('Seating snapshot invalidated')
    }

    autoRunning.current = true
    setAutoBusy(true)
    setPreviousAutoRead(q.data)
    setAutoNotice(null)
    let saved = 0
    try {
      for (const { guestId, tableId } of assignments) {
        await patchGuest(weddingId, guestId, { tableId, expectedTableId: null }, { assertCurrent })
        saved++
      }
    } catch (error) {
      if (!refused && action.isCurrent()) {
        setAutoNotice({ saved, interrupted: isInterrupted(), error })
      }
    } finally {
      stopRefusal()
      window.removeEventListener('offline', disconnect)
      autoRunning.current = false
      if (action.isCurrent()) {
        if (!refused && navigator.onLine) q.reload()
        setAutoBusy(false)
      }
    }
  }

  const denied = refusal || q.forbidden || (q.failure && [401, 403, 404, 410].includes(q.failure.status))
  const hallNotice = !denied && hallFeedback && <p role={hallFeedback.kind === 'error' ? 'alert' : 'status'}
    className="mx-5 mt-3 text-sm">{hallFeedback.text}</p>
  const failureDetail = autoNotice && !autoNotice.interrupted && (
    autoNotice.error instanceof ApiError && autoNotice.error.code === 'table_full'
      ? t(TABLE_FULL_MESSAGE) : explainError(autoNotice.error)
  )
  const notice = !denied && autoNotice && <p role="alert" className="px-5 mt-3 text-[12px] text-[var(--rose-ink)]">
    {autoNotice.saved > 0 && t(q.refreshing
      ? 'Часть гостей уже рассажена. Список обновляется — проверьте места перед повтором.'
      : 'Часть гостей уже рассажена. Проверьте места перед повтором.')}
    {autoNotice.saved === 0 && autoNotice.interrupted && t('Автоматическая рассадка прервана. Проверьте места перед повтором.')}
    {failureDetail && `${autoNotice.saved > 0 ? ' ' : ''}${failureDetail}`}
  </p>
  const attending = copy?.guests.filter(g => g.status !== 'no') ?? []
  const fallback = (onFocus?: () => void) => <div className="pb-28" onFocusCapture={onFocus}>
    <TopBar back title={t('Рассадка')} />
    {notice}
    {hallNotice}
    {refusal ? <p role="alert" className="px-5 py-4 text-[12px]">{explainError(refusal)}</p> : <AsyncState q={q} />}
    {!refusal && copy && <div className="px-5 space-y-4">
      <div role="status" className="py-3 border-b border-[var(--line)] text-[12px] leading-relaxed">
        <p>{t('Сохранённая рассадка — только чтение')}</p>
        <p>{t('Актуальность и доступ не проверены.')}</p>
        <p>{t('Гости и столы прочитаны отдельно; единая версия не подтверждена')}</p>
        <p>{t('Гости: ')}{new Date(copy.guestsReadAt).toLocaleString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU')}</p>
        <p>{t('Столы: ')}{new Date(copy.tablesReadAt).toLocaleString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU')}</p>
      </div>
      <section>
        <h2 className="text-[13px] font-semibold">{t('Без стола:')}</h2>
        {attending.filter(g => !g.tableId).map(g => <p key={g.id} className="text-[12px] break-words">{g.name}</p>)}
        {!attending.some(g => !g.tableId) && <p className="text-[12px]">{attending.length ? t('все рассажены ✓') : t('гостей пока нет')}</p>}
      </section>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {copy.tables.map(tb => {
          const people = attending.filter(g => g.tableId === tb.id)
          return <section key={tb.id} className="border-t border-[var(--line)] pt-3 min-w-0">
            <h2 className="text-[14px] font-semibold break-words">{tb.name}</h2>
            <p className="text-[12px] tabular">{people.length}/{tb.capacity}</p>
            {people.map(g => <p key={g.id} className="text-[12px] break-words py-1">{g.name}</p>)}
            {!people.length && <p className="text-[12px]">{t('Пусто')}</p>}
          </section>
        })}
      </div>
    </div>}
    {!refusal && !copy && !online && <p className="px-5 py-3 text-[12px]">{t('Сохранённой рассадки для этой сессии и свадьбы нет')}</p>}
    {!refusal && online && !q.loading && !q.refreshing && !q.error && !q.forbidden && !live && <button onClick={q.reload} aria-label={t('Перечитать рассадку')} title={t('Перечитать рассадку')} className="mx-5 h-11 w-11 flex items-center justify-center"><RefreshCw size={18} /></button>}
  </div>
  if (!weddingId || !online || denied) return fallback()
  // Keep same-session edits in memory while seating and access are refreshed.
  return <SeatingEditor weddingId={weddingId} q={q} live={live} fallback={fallback} captureAction={captureAction}
    autoBusy={autoBusy} autoBlocked={needsFreshRead} autoNotice={notice} saveAssignments={saveAssignments}
    getHallAttemptKey={getHallAttemptKey} hallNotice={hallNotice} onHallFeedback={setHallFeedback}
    clearAutoNotice={() => setAutoNotice(null)} />
}

function SeatingEditor({ weddingId, q, live, fallback, captureAction, autoBusy, autoBlocked, autoNotice, saveAssignments, clearAutoNotice,
  getHallAttemptKey, hallNotice, onHallFeedback }: {
  weddingId: string
  q: AsyncData<SeatingRead>
  live: boolean
  fallback: (onFocus?: () => void) => ReactNode
  captureAction: ReturnType<typeof useLegacyActionScope>
  autoBusy: boolean
  autoBlocked: boolean
  autoNotice: ReactNode
  saveAssignments: (assignments: SeatingAssignment[]) => Promise<void>
  clearAutoNotice: () => void
  getHallAttemptKey: (stamp: string) => string
  hallNotice: ReactNode
  onHallFeedback: (message: HallImportFeedback | null) => void
}) {
  const [selected, setSelected] = useState<string | null>(null)
  const [manualBusy, setBusy] = useState(false)
  const busy = manualBusy || autoBusy
  const [err, setErr] = useState<string | null>(null)
  const pendingFocus = useRef<{ preferred: string; fallback: string } | null>(null)
  useLayoutEffect(() => {
    if (!live || busy || !pendingFocus.current) return
    const target = pendingFocus.current
    pendingFocus.current = null
    if (document.activeElement !== document.body) return
    const preferred = document.getElementById(target.preferred)
    const alternate = document.getElementById(target.fallback) ?? document.getElementById('seating-unassigned')
    const element = preferred && !(preferred instanceof HTMLButtonElement && preferred.disabled) ? preferred : alternate
    element?.focus()
  }, [live, busy, q.data])

  const guestsQ = { ...q, data: q.data?.guests ?? null }
  const tablesQ = { ...q, data: q.data?.tables ?? null }

  // Рассаживать начинают до того, как ответят все, поэтому за столы попадают и
  // ждущие ответа. Исключаются только отказавшиеся.
  //
  // WP02: every row is one person; plusOne describes a primary family member.
  const attending = (guestsQ.data ?? [])
    .filter(g => g.status !== 'no')
    .map(g => ({ id: g.id ?? '', name: g.name ?? '', tableId: g.tableId ?? null, diet: g.diet ?? null, persons: 1 }))

  const tables = (tablesQ.data ?? []).map(tb => {
    const guests = attending.filter(g => g.tableId === tb.id)
    const capacity = tb.capacity ?? 8
    const seated = guests.reduce((a, g) => a + g.persons, 0)
    return {
      id: tb.id ?? '',
      name: tb.name ?? '',
      capacity,
      initialPlacement: tb.initialPlacement,
      guests,
      seated,
      available: capacity - seated,
    }
  })
  const unseated = attending.filter(g => !g.tableId)
  const autoDisabled = busy || autoBlocked || !unseated.length || !tables.some(tb => tb.available > 0)
  const selectedGuest = unseated.find(g => g.id === selected)
  if (live && selected && !selectedGuest) setSelected(null)
  /* One selected person occupies one seat. */
  const fits = (tb: { available: number }) => !!selectedGuest && selectedGuest.persons <= tb.available

  const write = async (fn: (assertCurrent: () => void) => Promise<unknown>, onFailure: (e: unknown) => void = e => setErr(explainError(e))) => {
    /* Без свадьбы записывать некуда. Молчаливый выход отсюда читается как
       поломка: кнопка нажимается и ничего не происходит. */
    if (!weddingId) { setErr(t('Сначала создайте свадьбу — рассадка живёт в ней')); return }
    if (busy || !live || !navigator.onLine) return
    const action = captureAction()
    if (!action.isCurrent()) return
    setBusy(true)
    setErr(null)
    clearAutoNotice()
    try {
      await fn(action.assertCurrent)
      if (action.isCurrent()) q.reload()
    } catch (e) {
      if (action.isCurrent()) {
        onFailure(e)
        if (e instanceof ApiError && (e.isDown || e.code === 'seating_changed' || e.code === 'seating_not_empty')) q.reload()
      }
    } finally {
      if (action.isCurrent()) setBusy(false)
    }
  }
  const seat = (tableId: string, trigger?: HTMLButtonElement) => {
    const tb = tables.find(x => x.id === tableId)
    if (!selectedGuest || !tb || busy) return
    const fullMessage = `${tb.name} · ${t(TABLE_FULL_MESSAGE)}`
    /* Второе устройство может занять последнее место после чтения списка. */
    if (!fits(tb)) { setErr(fullMessage); return }
    void write(
      async assertCurrent => {
        await patchGuest(weddingId, selectedGuest.id, { tableId, expectedTableId: null }, { assertCurrent })
        if (trigger === document.activeElement) {
          pendingFocus.current = { preferred: `seating-table-${tableId}`, fallback: 'seating-unassigned' }
        }
        setSelected(null)
      },
      error => {
        setErr(error instanceof ApiError && error.code === 'table_full' ? fullMessage : explainError(error))
        if (trigger === document.activeElement) {
          pendingFocus.current = { preferred: `seating-choose-${tableId}`, fallback: `seating-table-${tableId}` }
        }
      },
    )
  }
  /* Снятие со стола шлёт именно `null`: пропущенное поле сервер читает как
     «не трогать», и гость остался бы сидеть там, откуда его убрали. */
  const unseat = (guestId: string, tableId: string) => void write(assertCurrent =>
    patchGuest(weddingId, guestId, { tableId: null, expectedTableId: tableId }, { assertCurrent }))

  const addNewTable = () => void write(() => addTable(weddingId!, `${t('Стол №')}${tables.length + 1}`, 8))

  /*
   * Переименовать, сменить вместимость, убрать стол (контракт v0.29.0,
   * фича 005). До этого промах по «Добавить стол» жил в рассадке навсегда.
   * Правка идёт в карточке стола, и её отказ — там же, под «Сохранить»:
   * вместимость меньше числа посаженных сервер отклоняет 409 `table_full`
   * своими словами. Удаление — через второй тап: гости стола уходят в
   * «без стола» на сервере, экран после ответа перечитывает оба списка.
   */
  const [editId, setEditId] = useState<string | null>(null)
  const [editOpenerId, setEditOpenerId] = useState<string | null>(null)
  const editFocus = useInlineFormFocus(editId !== null, editId)
  const [nameDraft, setNameDraft] = useState('')
  const [capDraft, setCapDraft] = useState('')
  const [editErr, setEditErr] = useState<string | null>(null)
  const [confirmDel, setConfirmDel] = useState<string | null>(null)
  const deleteFocus = useRef<{ tableId: string; target: 'cancel' | 'trigger' } | null>(null)
  useLayoutEffect(() => {
    const pending = deleteFocus.current
    deleteFocus.current = null
    if (!pending) return
    const expected = pending.target === 'cancel' ? confirmDel === pending.tableId : confirmDel === null
    if (!expected) return
    const id = pending.target === 'cancel' ? `seating-cancel-delete-${pending.tableId}` : `seating-delete-${pending.tableId}`
    const button = document.getElementById(id)
    if (button instanceof HTMLButtonElement && button.isConnected && !button.disabled) button.focus()
  }, [confirmDel])
  const openEdit = (tb: { id: string; name: string; capacity: number }) => {
    setEditOpenerId(tb.id)
    setEditId(tb.id); setNameDraft(tb.name); setCapDraft(String(tb.capacity)); setEditErr(null); setConfirmDel(null)
  }
  const saveTable = (tableId: string) => {
    const name = nameDraft.trim()
    const capacity = parseInt(capDraft, 10)
    if (!name || !Number.isFinite(capacity) || capacity < 1) return
    setEditErr(null)
    void write(async () => {
      await patchTable(weddingId!, tableId, { name, capacity })
      setEditId(null)
    }, e => setEditErr(explainError(e)))
  }
  const removeTable = (tableId: string) => void write(async () => {
    await deleteTable(weddingId!, tableId)
    setConfirmDel(null)
    if (editId === tableId) setEditId(null)
  })

  /* Each mutation addresses one explicit person; never queue offline writes. */
  const autoSeat = (trigger: HTMLButtonElement) => {
    if (autoDisabled) return
    const free = tables.map(tb => ({ id: tb.id, left: tb.available }))
    const assignments: SeatingAssignment[] = []
    for (const g of unseated) {
      const spot = free.find(f => f.left >= g.persons)
      if (!spot) continue
      assignments.push({ guestId: g.id, tableId: spot.id })
      spot.left -= g.persons
    }
    if (document.activeElement === trigger) {
      pendingFocus.current = { preferred: 'seating-auto', fallback: 'seating-unassigned' }
    }
    setErr(null)
    void saveAssignments(assignments)
  }

  const selectedName = selectedGuest?.name
  const exportDisabled = busy || editId !== null || selected !== null || !ready(q)
  const toolLink = 'press card-s flex min-h-11 items-center px-4 py-2 text-sm font-semibold'

  if (!live) return fallback(() => { pendingFocus.current = null })
  return (
    <div className="pb-28">
      <TopBar back title={t('Рассадка')} sub={selectedName ? `${t('Сажаем: ')}${selectedName}${t(' — выберите стол')}` : t('Выберите гостя, затем стол')} />
      {hallNotice}
      <AsyncState q={guestsQ} />
      {/* Столы — второй запрос со своими состояниями: раньше его отказ
          выглядел как «столов пока нет». */}
      {ready(guestsQ) && <AsyncState q={tablesQ} />}
      {q.data && <div className="mx-5">
        <SeatingHallImport weddingId={weddingId} tableCount={tables.length} busy={busy} captureAction={captureAction}
          write={write} getAttemptKey={getHallAttemptKey} onFeedback={onHallFeedback} />
        <ToolTabs title={t('Инструменты банкета')} tabs={[
          { id: 'hall', label: t('Зал и печать'), content: <>
            {!!tables.length && <SeatingFloorPlan weddingId={weddingId} generation={q.data.generation} tables={tables} reload={q.reload} />}
            <SeatingPdfButton weddingId={weddingId} data={q.data} disabled={exportDisabled} />
            <SeatingPdfButton placeCards weddingId={weddingId} data={q.data} disabled={exportDisabled} />
            <BanquetSummaryCard weddingId={weddingId} />
          </> },
          { id: 'program', label: t('Ведущий, музыка и речи'), content: <>
            <Link className={toolLink} to="/dayx">{t('День X')}</Link>
            <Link className={toolLink} to="/tools/speech">{t('Клятвы и тосты')}</Link>
          </> },
          { id: 'planning', label: t('Площадки, договоры и стиль'), content: <>
            <Link className={toolLink} to="/compare">{t('Сравнение подрядчиков')}</Link>
            <Link className={toolLink} to="/wedding">{t('Свадьба')}</Link>
            <Link className={toolLink} to="/notes">{t('Заметки и идеи')}</Link>
          </> },
        ]} />
      </div>}
      <div className="px-5 mt-3">
        <div className="px-1 py-3 flex flex-wrap items-center gap-2 border-b border-[var(--line)]">
          <h2 id="seating-unassigned" tabIndex={-1} className="text-[10px] tracking-[.14em] uppercase text-[var(--soft)] font-semibold shrink-0 focus-visible:outline-2">{t('Без стола:')}</h2>
          {unseated.map(g => (
            <button key={g.id} type="button" aria-pressed={selected === g.id} disabled={busy}
              onClick={() => setSelected(s => s === g.id ? null : g.id)}
              className={cn('press text-[12px] font-medium px-3 py-2 rounded-lg max-w-full break-words text-left transition-all disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]', selected === g.id ? 'grad text-[var(--on-grad)]' : 'bg-[var(--card)]')}>
              {g.name}
            </button>
          ))}
          {/* «все рассажены» и «гостей пока нет» — только по пришедшему списку. */}
          {!unseated.length && <span className="text-[10.5px] text-[var(--sage-deep)] font-semibold">{!ready(guestsQ) ? '—' : attending.length ? t('все рассажены ✓') : t('гостей пока нет')}</span>}
        </div>
      </div>
      <p role="status" className="px-5 text-[12px] text-[var(--soft)]">{busy && t('Сохраняем рассадку…')}</p>
      {autoNotice}
      {err && <p role="alert" className="px-5 mt-3 text-[12px] text-[var(--rose-ink)]">{err}</p>}
      {/* Состав столов и «N/M» — только по пришедшему списку гостей (ревью
          D3-12): пока он грузится или упал, «0/8» и «Пусто» под честным
          «Сервер недоступен» читались как факт о рассадке. */}
      {ready(guestsQ) && (
      <div className="px-5 mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 stagger">
        {tables.map(tb => (
          <div key={tb.id} className={cn('card p-4 min-w-0 text-left fade-up transition-all', fits(tb) && 'ring-2 ring-[var(--sage)]')}>
            {editId === tb.id ? (
              <div className="space-y-1.5">
                <input ref={editFocus.fieldRef} value={nameDraft} onChange={e => setNameDraft(e.target.value.slice(0, 60))} onKeyDown={e => e.key === 'Enter' && saveTable(tb.id)} aria-label={t('Название стола')} className="w-full min-h-11 min-w-0 px-2.5 rounded-lg bg-[var(--bg)] text-base font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]" />
                <div className="flex flex-wrap items-center gap-1.5">
                  <Armchair size={10} className="text-[var(--soft)]" />
                  <input value={capDraft} onChange={e => setCapDraft(e.target.value.replace(/\D/g, '').slice(0, 3))} onKeyDown={e => e.key === 'Enter' && saveTable(tb.id)} inputMode="numeric" aria-label={t('Мест за столом')} className="w-16 min-h-11 px-2 rounded-lg bg-[var(--bg)] text-base tabular focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]" />
                  <span className="text-xs text-[var(--soft)]">{t('мест')}</span>
                  <div className="flex-1" />
                  <button disabled={busy || !nameDraft.trim() || !parseInt(capDraft, 10)} onClick={() => saveTable(tb.id)} className="press min-h-11 min-w-11 px-2 text-[12px] font-bold text-[var(--sage-deep)] disabled:opacity-50">{t('Сохранить')}</button>
                  <button onClick={() => setEditId(null)} className="press min-h-11 min-w-11 px-2 text-[12px] text-[var(--soft)]">{t('Отмена')}</button>
                </div>
                {editErr && <p role="alert" className="text-[10.5px] text-[var(--rose-ink)] leading-snug">{editErr}</p>}
              </div>
            ) : (
              <div>
                <h2 id={`seating-table-${tb.id}`} tabIndex={-1} aria-label={tb.name}
                  className="font-serif-d text-[16px] font-bold break-words focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">
                  {selectedGuest ? (
                    <button id={`seating-choose-${tb.id}`} type="button" aria-disabled={busy}
                      className="press block min-h-11 w-full cursor-pointer text-left break-words aria-disabled:cursor-default aria-disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]"
                      aria-label={`${t('Посадить за стол')} ${tb.name}`}
                      onClick={e => seat(tb.id, e.currentTarget)}>{tb.name}</button>
                  ) : tb.name}
                </h2>
                <div className="flex flex-wrap items-center gap-1.5 min-h-11">
                <span className="text-xs text-[var(--soft)] flex items-center gap-1 shrink-0"><Armchair size={10} /> {tb.seated}/{tb.capacity}</span>
                <span className="flex-1" />
                <button ref={editOpenerId === tb.id ? editFocus.triggerRef : undefined} onClick={e => { e.stopPropagation(); openEdit(tb) }} className="press h-11 w-11 flex items-center justify-center text-[var(--soft)] shrink-0" aria-label={t('Переименовать стол')} title={t('Переименовать стол')}><Pencil size={15} /></button>
                {confirmDel === tb.id ? (
                  <>
                    <button disabled={busy} onClick={e => { e.stopPropagation(); removeTable(tb.id) }} className="press min-h-11 min-w-11 text-[11px] font-bold px-2 rounded-full bg-[var(--rose-deep)] text-[var(--card)] shrink-0 disabled:opacity-50">{t('Удалить?')}</button>
                    <button id={`seating-cancel-delete-${tb.id}`} type="button" disabled={busy} onClick={e => { e.stopPropagation(); if (busy) return; deleteFocus.current = { tableId: tb.id, target: 'trigger' }; setConfirmDel(null) }}
                      className="press min-h-11 min-w-11 px-2 text-[12px] font-semibold text-[var(--soft)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">{t('Отмена')}</button>
                  </>
                ) : (
                  <button id={`seating-delete-${tb.id}`} type="button" aria-disabled={busy} onClick={e => { e.stopPropagation(); if (busy) return; deleteFocus.current = { tableId: tb.id, target: 'cancel' }; setConfirmDel(tb.id) }} className="press h-11 w-11 flex items-center justify-center text-[var(--soft)] shrink-0" aria-label={t('Удалить стол')} title={t('Удалить стол')}><Trash2 size={15} /></button>
                )}
                </div>
              </div>
            )}
            <div className="mt-2.5 space-y-1.5 min-h-[60px]">
              {tb.guests.length ? tb.guests.map(g => (
                <button key={g.id} disabled={busy} onClick={e => { e.stopPropagation(); unseat(g.id, tb.id) }} className="press w-full text-left text-[12px] bg-[var(--bg)] rounded-lg px-2.5 py-2 flex items-center gap-1.5 disabled:opacity-50">
                  {g.diet && <span className="text-[10px] shrink-0">{DIET_ICON[g.diet] ?? '🍽'}</span>}
                  <span className="min-w-0 break-words">{g.name}</span>
                </button>
              )) : <div className="text-[10.5px] text-[var(--soft2)] py-3 text-center border-[1.5px] border-dashed border-[var(--line)] rounded-xl">{t('Пусто')}</div>}
            </div>
          </div>
        ))}
        {!tables.length && ready(tablesQ) && <p className="col-span-full text-[12px] text-[var(--soft)] text-center py-4">{t('Столов пока нет — добавьте первый')}</p>}
      </div>
      )}
      <div className="px-5 mt-4 space-y-3">
        <button id="seating-auto" type="button" onClick={e => autoSeat(e.currentTarget)} disabled={autoDisabled} className="press w-full h-[52px] rounded-full grad text-[var(--on-grad)] font-semibold text-[13.5px] flex items-center justify-center gap-2 disabled:opacity-40" style={{ boxShadow: 'var(--shadow-lift)' }}>✨ {t('Рассадить автоматически')}</button>
        {/* Легенда описывает то, что гость сам указал в RSVP. Прежняя обещала
            «из опроса меню» три значка, которые выдавались хешем имени. */}
        <div className="px-1 py-3 flex flex-wrap items-center gap-3 text-[10.5px] text-[var(--soft)] border-t border-[var(--line)]">
          <span className="font-semibold tracking-[.12em] uppercase shrink-0">{t('Легенда:')}</span>
          <span>🥦 {t('вег')}</span><span>🌾 {t('без глютена')}</span><span>🍽 {t('особое меню')}</span>
          <span className="ml-auto">{t('из ответа гостя')}</span>
        </div>
        <button disabled={busy} onClick={addNewTable} className="press w-full card-s py-4 text-[13px] font-semibold flex items-center justify-center gap-2 disabled:opacity-50"><Plus size={15} />{t('Добавить стол')}</button>
      </div>
    </div>
  )
}

/* Редактор приглашений: сценарий → текст → вопросы гостям → именные ссылки */
export function InviteEditor() {
  const { weddingId } = useStore()
  const scope = useLegacySessionKey(JSON.stringify(['invitations', weddingId]))
  return <InviteEditorContent key={scope} />
}

function InviteEditorContent() {
  const nav = useNavigate()
  const { weddingDate, weddingId } = useStore()
  /*
   * Текст, тема и дресс-код хранятся у свадьбы: их видит гость. Редактор
   * начинается с того, что лежит на сервере, — правка живёт в состоянии
   * экрана до «Сохранить оформление». До ревью D3-04 текст и тема читались
   * из `tt_invite_*` этого браузера: второй из пары видел умолчания, превью
   * «то, что увидит гость» врало, а сохранение перезаписывало на сервере то,
   * что гость уже видел. Пока `tt_dress` жил в браузере, гость точно так же
   * получал палитру по умолчанию и принимал её за выбор пары.
   */
  const wq = useApi(() => weddingId ? getWedding(weddingId) : Promise.resolve(null), [weddingId])
  const [textDraft, setTextDraft] = useState<string | null>(null)
  const [themeDraft, setThemeDraft] = useState<number | null>(null)
  /* Текст по умолчанию — заготовка для свадьбы, где пара ещё ничего не
     написала (сервер отдаёт пустое поле): она попадёт к гостю только после
     «Сохранить оформление». */
  const inviteText = textDraft ?? wq.data?.inviteText ?? t('Мы хотим разделить с вами самый особенный день нашей жизни. Для нас будет честью видеть вас рядом в этот важный момент.')
  const theme = themeDraft ?? wq.data?.inviteThemeId ?? 0
  /* Чужой номер темы — от старого сценария или испорченного ответа — не
     роняет редактор в ErrorBoundary: берём первую, как и гостевая страница. */
  const th = inviteThemes[theme] ?? inviteThemes[0]!
  const [dress, setDress] = useState<string | null>(null)
  const [dressNote, setDressNote] = useState<string | null>(null)
  /* Палитра по умолчанию подставляется, только когда свадьба пришла и палитры
     у неё нет. До ответа галочка на «d1» выдавала бы за выбор пары то, чего
     сервер не говорил. */
  const dressId = dress ?? (ready(wq) ? (wq.data?.dressCode ?? 'd1') : null)
  const dressText = dressNote ?? wq.data?.dressNote ?? ''
  /* «Сохранено ✓» — пока оформление совпадает с тем, что ушло на сервер: после
     правки текста или темы галочка гаснет, а не висит навсегда (ревью 015). */
  const [savedSnap, setSavedSnap] = useState<string | null>(null)
  const designSnap = JSON.stringify([inviteText, inviteThemes.indexOf(th), dressId ?? 'd1', dressText])
  const saved = savedSnap === designSnap
  const [busyId, setBusyId] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  /* Локальная выдача нужна только до замены снимка, на котором её запустили. */
  const [issuedLink, setIssuedLink] = useState<{
    guestId: string; url: string; previous: Awaited<ReturnType<typeof getGuests>> | null
  } | null>(null)
  /* Перевыпуск открытой ссылки — необратимое действие: первое нажатие
     только предупреждает, и предупреждение стоит у конкретного гостя. */
  const [reissueFor, setReissueFor] = useState<string | null>(null)

  /* Гости — с сервера: ссылка именная, и выдаётся она конкретной записи. */
  const gq = useApi(() => weddingId ? getGuests(weddingId) : Promise.resolve([]), [weddingId])
  const guestList = gq.data ?? []

  /*
   * Своя роль — из списка свадеб, как на экране команды (ревью RF-09).
   * Оформление (`PATCH /weddings/{id}`) и ссылки (`POST …/invite-link`)
   * сервер принимает только от пары; помощник и координатор открывали полный
   * редактор с «Сохранить оформление» и «Выдать ссылку» у каждого гостя —
   * и получали 403 после нажатия. Им — превью и список гостей без кнопок.
   * Пока роль едет — «Загружаем…», не пришла — причина и «Повторить».
   */
  const mine = useApi(() => listMyWeddings(), [])
  const roleKnown = ready(mine) && !!mine.data
  const iAmCouple = roleKnown && mine.data?.find(w => w.id === weddingId)?.role === 'couple'
  const inviteRoleReady = iAmCouple && !mine.refreshing
  const reloadGuests = gq.reload
  const reloadMembership = mine.reload
  const inviteCheck = useRef(0)
  const resetCopy = useRef<(() => void) | null>(null)
  const startCopy = (reset: () => void) => {
    setErr(null)
    resetCopy.current?.()
    resetCopy.current = reset
  }
  const recheckInvites = useCallback(() => {
    inviteCheck.current++
    resetCopy.current?.()
    resetCopy.current = null
    setIssuedLink(null)
    setReissueFor(null)
    reloadGuests()
    reloadMembership()
  }, [reloadGuests, reloadMembership])
  const invitesOnline = useLiveAccess(recheckInvites)
  useEffect(() => {
    const visible = () => { if (document.visibilityState === 'visible') recheckInvites() }
    const restored = (event: PageTransitionEvent) => { if (event.persisted) recheckInvites() }
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('pageshow', restored)
    return () => {
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('pageshow', restored)
    }
  }, [recheckInvites])
  const captureInvite = useLegacyActionScope(weddingId ?? '', weddingId)
  const invalidateInvite = (reason: string) => {
    setErr(reason)
    recheckInvites()
  }

  const run = async (id: string, fn: () => Promise<unknown>) => {
    if (!weddingId) { setErr(t('Сначала создайте свадьбу — приглашения живут в ней')); return }
    if (busyId) return // второй запрос, пока идёт первый (Enter, двойной тап) — ревью 015
    setBusyId(id)
    setErr(null)
    try { await fn() } catch (e) { setErr(explainError(e)) } finally { setBusyId(null) }
  }

  /* Текст и тему сохраняем на сервере: гость открывает приглашение со своего
     устройства, и в localStorage пары заглянуть не может. Уходит номер той
     темы, что показана в превью, — чужой номер с сервера не возвращается ему же. */
  const saveDesign = () => void run('design', async () => {
    await saveInviteDesign(weddingId!, inviteText, inviteThemes.indexOf(th), dressId ?? 'd1', dressText)
    wq.reload()
    setSavedSnap(designSnap)
  })

  /*
   * Ссылка одноразовая и именная. Повторный выпуск гасит прежнюю — и токен
   * гостя вместе с ней: страница гостя перестаёт открываться, а триггер
   * снимает его резерв подарка. Поэтому у гостя, который ссылку уже открыл,
   * стоит не «Выдать ссылку», а «Перевыпустить» с подтверждением словами; у
   * гостя с выданной, но не открытой ссылкой — «Копировать» без запроса
   * (ревью D3-05).
   */
  const issueLink = (guestId: string) => void run(guestId, async () => {
    if (!inviteRoleReady || !invitesOnline || !navigator.onLine || !ready(gq) || gq.refreshing) return
    const action = captureInvite()
    if (!action.isCurrent()) return
    const check = inviteCheck.current
    const res = await guestInviteLink(weddingId!, guestId, action).catch(error => {
      if (action.isCurrent() && navigator.onLine) recheckInvites()
      throw error
    })
    if (!action.isCurrent() || !navigator.onLine) return
    if (inviteCheck.current === check && res?.url) setIssuedLink({ guestId, url: res.url, previous: gq.data })
    setReissueFor(null)
    gq.reload()
  })

  return (
    <div className="pb-28">
      <TopBar back title={t('Приглашения')} sub={t('10 сценариев · ссылка · RSVP')} />
      {weddingId && ready(wq) && roleKnown && <div className="px-5"><InvitationDesigner weddingId={weddingId} legacyText={inviteText} canEdit={iAmCouple} /></div>}
      {weddingId && ready(wq) && wq.data && roleKnown && iAmCouple && <WeddingMicrositeSettings weddingId={weddingId} />}
      {/* Свадьба — свой запрос: название, город, текст, тема и дресс-код
          приходят из него. Пока он не ответил, редактора нет: редактировать
          умолчания вместо серверного текста и есть та ошибка, которую здесь
          чинили, — «Сохранить» стирало бы то, что гость уже видит. */}
      <AsyncState q={wq} />
      <div className="px-5 mt-3">
        {ready(wq) && (
        <>
        {/* Превью сценария */}
        <div className="card p-6 text-center relative overflow-hidden">
          <div className="absolute inset-x-0 top-0 h-2" style={{ background: th.accentGrad }} />
          {/*
            * Превью показывает то, что увидит гость, а не мок. Здесь стояли
            * «А♥Т», «Дорогая Марина Ивановна!», имена и город из `lib/data.ts`
            * — пара смотрела на чужую свадьбу. Имя гостя осталось подписью-
            * образцом и названо образцом: у каждого гостя оно своё.
            */}
          <div className="w-[52px] h-[52px] rounded-full mx-auto flex items-center justify-center text-white font-serif-d text-[16px]" style={{ background: th.accentGrad }}>♥</div>
          <p className="font-serif-d italic text-[14px] text-[var(--soft)] mt-4">{t('Имя гостя')}</p>
          <h2 className="font-serif-d text-[26px] mt-2">{wq.data?.title ?? t('Название свадьбы')}</h2>
          <p className="text-[10px] tracking-[.24em] uppercase font-semibold mt-1.5 text-[var(--rose-deep)]">
            {[weddingDate ? formatWeddingDate(weddingDate) : t('дата уточняется'), wq.data?.city?.name].filter(Boolean).join(' · ')}
          </p>
          <p className="text-[11.5px] text-[var(--ink2)] font-light leading-relaxed mt-3">{inviteText}</p>
          {/* Кнопка «Смотреть как гость» убрана: гостевая страница открывается
              по личному токену, и у пары его нет — переход упирался в
              «Нужна ссылка из приглашения». */}
        </div>

        {/* Роль ещё не пришла или не пришла вовсе — на месте редактора
            состояние запроса, а не пустота (R-179). */}
        {weddingId && <AsyncState q={{ ...mine, reload: recheckInvites }} />}
        {roleKnown && !iAmCouple && (
          <p className="text-[12px] text-[var(--soft)] leading-relaxed px-1 mt-4">{t('Оформление и ссылки — у пары')}</p>
        )}

        {iAmCouple && <>
        {/* 10 сценариев */}
        <div className="flex items-baseline justify-between px-1 mt-6 mb-2">
          <h2 className="font-serif-d text-[19px]">{t('Сценарий приглашения')}</h2>
          <span className="text-[10px] text-[var(--soft)]">{t('10 авторских')}</span>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          {inviteThemes.map((x, k) => (
            <button key={x.id} type="button" aria-pressed={th === x} onClick={() => setThemeDraft(k)} className={cn('press rounded-[20px] p-2 text-left bg-[var(--card)]', th === x && 'ring-2 ring-[var(--rose)]')} style={{ boxShadow: 'var(--shadow)' }}>
              <div className="h-[64px] rounded-[14px] flex items-center justify-center text-[22px]" style={{ background: x.overlay }}>{x.emoji}</div>
              <b className="text-[11.5px] block mt-2 px-1">«{t(x.name)}»</b>
              <span className="text-xs text-[var(--soft)] block px-1 pb-1 leading-tight break-words">{t(x.desc)}</span>
            </button>
          ))}
        </div>

        {/* Дресс-код и палитра */}
        <div className="card p-4 mt-4">
          <span className="text-[10px] tracking-[.18em] uppercase text-[var(--soft)] font-semibold">{t('Дресс-код и палитра')}</span>
          <div className="space-y-2.5 mt-3">
            {dressPalettes.map(p => (
              <button key={p.id} type="button" aria-pressed={dressId === p.id} onClick={() => setDress(p.id)} className={cn('press w-full flex items-center gap-3 rounded-[14px] p-2 text-left', dressId === p.id && 'ring-2 ring-[var(--rose)] bg-[var(--track)]')}>
                <span className="flex -space-x-1.5">
                  {p.colors.map(c => <span key={c} className="w-6 h-6 rounded-full border-2 border-[var(--card)]" style={{ background: c }} />)}
                </span>
                <span className="text-[12px] font-medium flex-1">{t(p.name)}</span>
                {dressId === p.id && <span className="text-[var(--sage-deep)] text-[13px]">✓</span>}
              </button>
            ))}
          </div>
          <label className="block mt-3">
            <span className="text-[10px] tracking-[.18em] uppercase text-[var(--soft)] font-semibold">{t('Дресс-код')} · {t('Комментарий')}</span>
            <input value={dressText} onChange={e => setDressNote(e.target.value)} placeholder={t('Комментарий: например, дамы — без белого')}
              className="w-full bg-[var(--track)] rounded-[12px] px-3.5 py-2.5 text-[12.5px] mt-1" />
          </label>
        </div>

        {/* Текст */}
        <div className="card p-4 mt-4">
          <label className="block">
            <span className="text-[10px] tracking-[.18em] uppercase text-[var(--soft)] font-semibold">{t('Текст приглашения')}</span>
            <textarea value={inviteText} onChange={e => setTextDraft(e.target.value)} rows={3}
              className="w-full mt-2 bg-[var(--bg)] rounded-xl px-4 py-3 text-[12.5px] leading-relaxed resize-none" />
          </label>
          <p className="text-[9.5px] text-[var(--soft2)] mt-1.5">{t('Имя гостя подставляется автоматически в начало')}</p>
        </div>
        </>}
        </>
        )}

        {/* Что спросит гостя приглашение, решает не тумблер, а содержимое
            свадьбы. Три переключателя «Придёте с +1? · Предпочтения по еде ·
            Нужен ли трансфер» жили в состоянии экрана и никуда не уходили:
            форма гостя их не читала, а пара думала, что настроила опрос
            (аудит 2026-09-07, блок 5). */}
        <div className="card p-4 mt-4">
          <span className="text-[10px] tracking-[.18em] uppercase text-[var(--soft)] font-semibold">{t('Что спросит приглашение')}</span>
          <p className="text-[11.5px] text-[var(--ink2)] mt-2 leading-relaxed">
            {t('Придёт ли гость, с +1 ли, ограничения по еде и нужен ли трансфер — всегда. Выбор блюда — если составлен опрос, автобус и отель — если добавлены маршруты и блоки.')}
          </p>
          <div className="flex gap-2 mt-3">
            <button onClick={() => nav('/wedding/catering')} className="press flex-1 card-s py-2.5 text-[11.5px] font-semibold">{t('Опрос по меню →')}</button>
            <button onClick={() => nav('/wedding/logistics')} className="press flex-1 card-s py-2.5 text-[11.5px] font-semibold">{t('Трансфер и отели →')}</button>
          </div>
        </div>

        {/* Сохранение оформления: текст и тему видит гость, значит они на
            сервере. Без ответа свадьбы кнопки нет — сохранять было бы нечего,
            кроме умолчаний. Не паре сервер ответит 403 — кнопки нет (RF-09). */}
        {ready(wq) && iAmCouple && (
        <button disabled={busyId === 'design'} onClick={saveDesign} className="press w-full h-[52px] rounded-full grad text-[var(--on-grad)] font-semibold text-[13.5px] mt-4 flex items-center justify-center gap-2 disabled:opacity-50" style={{ boxShadow: 'var(--shadow-lift)' }}>
          <Check size={15} /> {busyId === 'design' ? t('Сохраняем…') : saved ? t('Оформление сохранено ✓') : t('Сохранить оформление')}
        </button>
        )}

        {/*
          * Именные ссылки и их QR.
          *
          * Здесь стояли счётчик «гостей в рассылке» с кнопками ±, нарисованный
          * общая ссылка `tili-tili.ru/i/alina-timur` и кнопка
          * «Разослать приглашения», которая меняла только надпись на экране.
          * Ничего не отправлялось, и ссылки такой не существовало.
          *
          * Пара может отправить именную ссылку напрямую гостю или его семье.
          */}
        <div className="card p-5 mt-4">
          <span className="text-[10px] tracking-[.18em] uppercase text-[var(--soft)] font-semibold">{t('Именные ссылки')}</span>
          <p className="text-[10.5px] text-[var(--soft)] mt-2 leading-relaxed">
            {t('Именная ссылка открывает приглашение гостя. Отправьте её лично гостю или его семье.')}
            {' '}{t('Семья получает одну ссылку на основного гостя.')}
          </p>
          {err && <p role="alert" className="text-[12px] text-[var(--rose-ink)] mt-2">{err}</p>}
          {!invitesOnline && <p role="status" className="mt-2 text-[11px] text-[var(--soft)]">{t('Нет связи. Именные ссылки скрыты.')}</p>}
          <div className="mt-3 space-y-2">
            {weddingId && <AsyncState q={{ ...gq, reload: recheckInvites }} />}
            {!guestList.length && ready(gq) && (
              <p className="text-[12px] text-[var(--soft)] py-2">{t('Список гостей пуст — добавьте гостей, чтобы выдать ссылки')}</p>
            )}
            {guestList.map(g => {
              if (g.isPrimary === false || (g.partyPosition ?? 1) !== 1) {
                return <div key={g.id} className="truncate text-[12.5px]"><span>{g.name}</span></div>
              }
              const id = g.id ?? ''
              /* Выданная и ещё не открытая ссылка приходит в списке гостей —
                 её копируют, а не выпускают заново. */
              const nextUrl = gq.refreshing && issuedLink?.guestId === id && issuedLink.previous === gq.data
                ? issuedLink.url : null
              const url = nextUrl ?? (!gq.refreshing ? g.inviteUrl : null)
              const actionsReady = inviteRoleReady && invitesOnline && ready(gq) && (!gq.refreshing || !!nextUrl)
              const busyHere = busyId === id
              return (
                <div key={g.id} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 text-[12.5px] truncate">{g.name}</span>
                  {/* Не паре ссылки сервер не отдаёт и выдавать не даёт: только
                      факт, что гость уже открыл свою (RF-09). */}
                  {!iAmCouple ? (
                    g.inviteUrlUsed ? <span className="text-[10.5px] text-[var(--sage-deep)] font-semibold shrink-0">{t('Открыта ✓')}</span> : null
                  ) : !actionsReady ? null : url != null && !isGuestInviteUrl(url, window.location.origin) ? (
                    <span role="alert" className="text-[10.5px] text-[var(--rose-ink)]">{t('Не удалось проверить именную ссылку.')}</span>
                  ) : url ? (
                    <>
                    {weddingId && id && g.inviteUrl && ready(gq) && !gq.refreshing && ready(mine) && !mine.refreshing && <>
                      <GuestInviteQr weddingId={weddingId} guestId={id} guestName={g.name} issuedUrl={g.inviteUrl}
                        onAccessCheckFailed={invalidateInvite} />
                      <GuestInviteShare weddingId={weddingId} guestId={id} issuedUrl={g.inviteUrl}
                        onAccessCheckFailed={invalidateInvite} />
                    </>}
                    {weddingId && id && <GuestInviteCopy weddingId={weddingId} guestId={id} url={url} onCopyStarted={startCopy} />}
                    </>
                  ) : g.inviteUrlUsed ? (
                    reissueFor === id ? (
                      <button disabled={busyHere} onClick={() => issueLink(id)} className="press text-[10.5px] font-bold px-3 py-1.5 rounded-full bg-[var(--rose-deep)] text-[var(--card)] text-left leading-tight disabled:opacity-50">
                        {busyHere ? t('Выдаём…') : t('Точно перевыпустить? Гость потеряет ссылку и резерв подарка')}
                      </button>
                    ) : (
                      <>
                        <span className="text-[10.5px] text-[var(--sage-deep)] font-semibold shrink-0">{t('Открыта ✓')}</span>
                        <span className="text-[10.5px] text-[var(--soft2)]">·</span>
                        <button onClick={() => setReissueFor(id)} className="press text-[11px] font-bold px-3 py-1.5 rounded-full bg-[var(--bg)] text-[var(--rose-deep)]">{t('Перевыпустить')}</button>
                      </>
                    )
                  ) : (
                    <button disabled={busyHere} onClick={() => issueLink(id)} className="press text-[11px] font-bold px-3 py-1.5 rounded-full grad text-[var(--on-grad)] disabled:opacity-50">
                      {busyHere ? t('Выдаём…') : t('Выдать ссылку')}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          <button onClick={() => nav('/wedding/guests')} className="press mt-4 w-full card-s py-3 text-[12px] font-semibold">{t('К списку гостей →')}</button>
        </div>
      </div>
    </div>
  )
}
