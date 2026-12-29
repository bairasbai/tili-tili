import { useCallback, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { X, Clock, Send, Star, TrendingUp, Eye, MessageCircle, CalendarCheck, ChevronRight } from 'lucide-react'
import { Bar, Tile, TopBar } from '@/components/chrome'
import { AsyncState, CabinetDenied, ready } from '@/components/AsyncState'
import { ComplaintSheet } from '@/components/ComplaintSheet'
import { OrderDraft } from '@/components/OrderDraft'
import { BanquetMenuAgreement } from '@/components/BanquetMenuAgreement'
import { OrderDelivery } from '@/components/OrderDelivery'
import { OrderStaffDuties } from './VendorStaff'
import { OrderTerms } from '@/components/OrderTerms'
import { DealEventMoveLinks } from '@/components/EventMoveReview'
import { DealJournalView } from '@/components/DealJournal'
import { OrderResourceCommitments } from '@/components/OrderResourceCommitments'
import { OrderResourcePlan } from '@/components/OrderResourcePlan'
import { explainError, useApi } from '@/lib/api/useApi'
import { newIdempotencyKey } from '@/lib/api/client'
import { getVendorAnalytics, getVendorDeals, getVendorLeads, getVendorOfferRequests, getVendorProfile, getVendorReviews, leadAction, replyToReview, type VendorOfferRequest } from '@/lib/api/vendor'
import { getDealEvents } from '@/lib/api/slots'
import { getOrderCatalog, getVendorOrderNextAction } from '@/lib/api/orders'
import { cn, pct, plural } from '@/lib/utils'
import { fmt } from '@/lib/money'
import { getI18nLang, t } from '@/lib/i18n'
import { formatWeddingDate } from '@/lib/weddingDate'
import { VendorOfferEditor } from '@/components/VendorOfferEditor'
import { OfferSummary } from '@/components/OfferSummary'
import { OfferPriceBreakdownView } from '@/components/OfferPriceBreakdown'
import { OrderPricePreview } from '@/components/OrderPricePreview'
import { OfferComparisonTerms } from '@/components/OfferComparisonTerms'
import { VendorPaymentHistory } from '@/components/VendorPaymentHistory'
import { ContractAttachments } from '@/components/ContractAttachments'
import type { components } from '@/lib/api/schema'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useVendorReturn, useVendorReturnContext } from './useVendorReturn'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'

/** Локаль дат — по языку интерфейса, а не «ru-RU» навсегда (R-07). */
const dateLocale = () => (getI18nLang() === 'en' ? 'en-GB' : 'ru-RU')

/*
 * Заявка подрядчика.
 *
 * Экран был словарём из трёх выдуманных пар: `ch1`, `ch2`, `ch3` — какой бы
 * идентификатор ни стоял в адресе, показывалась «Алина и Тимур». Быстрые
 * ответы никуда не уходили, «Hold 72 ч» и «Отклонить» переключали состояние
 * внутри экрана, а пара об этом не узнавала.
 *
 * Теперь заявка настоящая, а каждое действие уходит в `POST /vendor/leads/{id}`.
 * Что именно делает сервер, важно называть точно: ответ уходит сообщением в
 * чат пары и поднимает ей уведомление, а hold и отказ живут у самой заявки —
 * дату они не бронируют и паре не пишут. Экран говорит это словами, потому
 * что подрядчик планирует свой месяц по этим пометкам.
 */
/*
 * Карточка сделки подрядчика (План §8.2: «статус, мини-таймлайн, договор,
 * отметки оплат»). До сверки планов 2026-09-18 строка списка не открывалась:
 * подрядчик видел сумму и статус, а что происходило со сделкой и сколько
 * пришло платежами — нет. Переходы состояний делает пара (`PATCH /deals` —
 * только ей); подрядчику здесь — журнал, оплаты, договор, чат и спор.
 */
const DEAL_STATE_LABEL: Record<string, string> = {
  candidate: 'Не связывались', contacted: 'Написали', negotiating: 'Переговоры', booked: 'Забронировано',
  paid_deposit: 'Аванс получен', done: 'Завершена', cancelled: 'Отменена',
}

const orderNextAction: Record<components['schemas']['VendorOrderNextAction']['action'], { label: string; section?: string }> = {
  prepare_brief: { label: 'Заполнить бриф', section: 'vendor-order-draft' },
  publish_terms: { label: 'Опубликовать условия для согласования', section: 'order-terms' },
  update_terms: { label: 'Проверить и обновить условия', section: 'order-terms' },
  review_terms: { label: 'Проверить предложенные условия', section: 'order-terms' },
  wait_terms: { label: 'Ждём согласия пары по условиям', section: 'order-terms' },
  terms_unavailable: { label: 'Согласование условий сейчас недоступно', section: 'order-terms' },
  wait_booking: { label: 'Ждём подтверждения брони' },
  submit_delivery: { label: 'Передать результат', section: 'vendor-order-delivery' },
  wait_delivery: { label: 'Пара проверяет результат', section: 'vendor-order-delivery' },
  revise_delivery: { label: 'Посмотреть правки и сдать результат повторно', section: 'vendor-order-delivery' },
  delivered: { label: 'Результат принят', section: 'vendor-order-delivery' },
  closed: { label: 'Заказ отменён' },
}

function openOrderSection(id: string | undefined) {
  if (!id) return
  const section = document.getElementById(id)
  const control = section?.querySelector<HTMLElement>('summary, button')
  if (!control) return
  const details = control.closest('details')
  if (details ? !details.open : control.getAttribute('aria-expanded') === 'false') control.click()
  control.focus({ preventScroll: true })
  control.scrollIntoView?.({ block: 'nearest' })
}

function requestCloseReason(reason: VendorOfferRequest['closeReason']): string {
  if (reason === 'removed') return t('Пара отозвала запрос')
  if (reason === 'booked_other') return t('Пара выбрала другого исполнителя')
  if (reason === 'booked') return t('Ваше предложение выбрано')
  if (reason === 'resource_agreement') return t('Пара выбрала ваше предложение. Предложите время и ресурсы в сделке.')
  if (reason === 'wedding_cancelled') return t('Свадьба отменена')
  if (reason === 'date_changed') return t('Дата свадьбы изменилась')
  if (reason === 'vendor_erased') return t('Анкета подрядчика удалена')
  return t('Запрос закрыт')
}

const offerReplyFocus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]'

/** Новый экран 019: запросы пары и версии ответа подрядчика. */
export function VendorOfferRequests() {
  const key = useLegacySessionKey('vendor-offer-requests')
  return <VendorOfferRequestsView key={key} />
}
function VendorOfferRequestsView() {
  const capture = useLegacyActionScope('vendor-offer-requests')
  const q = useApi(() => getVendorOfferRequests({ assertCurrent: capture().assertCurrent }), [])
  const profile = useApi(() => getVendorProfile({ assertCurrent: capture().assertCurrent }), [])
  const requests = [...(q.data ?? [])].sort((a, b) => Number(b.status === 'open') - Number(a.status === 'open') || b.createdAt.localeCompare(a.createdAt))
  const packages = profile.data?.packages ?? []

  return (
    <div className="pb-28">
      <TopBar back fallback="/vendor-app" title={t('Запросы предложений')} sub={ready(q) ? `${requests.filter(item => item.status === 'open').length} ${t('открыто')}` : undefined} />
      <div className="px-5 mt-3">
        <AsyncState q={q} denied={<CabinetDenied />} />
        <AsyncState q={profile} denied={<CabinetDenied />} />
        {ready(q) && requests.length === 0 && <p className="py-8 text-center text-[12px] text-[var(--soft)]">{t('Запросов пока нет — они появятся, когда пара выберет вас кандидатом')}</p>}
        <div className="space-y-3">
          {(ready(q) ? requests : []).map(request => {
            const event = request.programEvent
            const eventDate = event ? event.date : request.weddingDate
            const date = eventDate ? formatWeddingDate(eventDate) : t('Дата ещё не выбрана')
            return (
            <article key={request.id} tabIndex={-1} className={cn('card p-4', offerReplyFocus)}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 break-words [overflow-wrap:anywhere]">
                  <b className="text-[13.5px]">{[event?.name, date].filter(Boolean).join(' · ')}</b>
                  {event && (event.timeZone || event.location) && <p className="text-[10.5px] text-[var(--soft)] mt-0.5">{[event.timeZone, event.location].filter(Boolean).join(' · ')}</p>}
                  <p className="text-[10.5px] text-[var(--soft)] mt-0.5">{event?.isMain === false && <>{t('Общий план свадьбы')}: </>}{[request.city, request.guests == null ? null : `${request.guests} ${t('гостей')}`].filter(Boolean).join(' · ') || t('Условия пока не указаны')}</p>
                </div>
                <span className={cn('text-[9px] font-bold px-2.5 py-1.5 rounded-full shrink-0', request.status === 'open' ? 'bg-[var(--sage-soft)] text-[var(--sage-ink)]' : 'bg-[var(--track)] text-[var(--track-ink)]')}>{request.status === 'open' ? t('Открыт') : t('Закрыт')}</span>
              </div>
              {request.wishes && <div className="mt-3"><span className="text-[9px] uppercase tracking-wide text-[var(--soft)] font-semibold">{t('Пожелания')}</span><p className="text-[12px] text-[var(--ink2)] whitespace-pre-wrap mt-1">{request.wishes}</p></div>}
              {request.budgetHint && <p className="text-[11px] mt-2"><span className="text-[var(--soft)]">{t('Ориентир бюджета')}:</span> <b className="tabular">{fmt(request.budgetHint.amount)}</b></p>}
              {request.offer && <div className="mt-3 border-t border-[var(--track)] pt-3 text-[11px]"><OfferSummary request={request} showRequestContext={false} /></div>}
              {request.status === 'closed' ? <div className="mt-3 space-y-1 text-[11px] font-semibold">
                <p className="text-[var(--soft)]">{requestCloseReason(request.closeReason)}</p>
                {request.closeReason === 'resource_agreement' && <>
                  <p className="break-words [overflow-wrap:anywhere]">{[event?.name, date].filter(Boolean).join(' · ')}</p>
                  <Link to="/vendor-app/deals" className={cn('inline-flex min-h-11 items-center underline', offerReplyFocus)}>{t('Открыть сделки')}</Link>
                </>}
              </div>
                : ready(profile) && <VendorOfferEditor key={JSON.stringify([profile.data?.id, request.id, request.weddingDate, request.programEvent])} request={request} packages={packages} refreshing={q.refreshing} onReload={q.reload}
                  onReplyFocus={() => document.activeElement?.closest('article')?.focus()} />}
            </article>
            )
          })}
        </div>
      </div>
    </div>
  )
}

export function VendorDealCard() {
  const { id = '' } = useParams()
  const key = useLegacySessionKey(id)
  return <VendorDealCardReader key={key} id={id} />
}

function VendorDealCardReader({ id }: { id: string }) {
  const nav = useNavigate()
  const capture = useLegacyActionScope(id)
  const menuRequestKeys = useRef(new Map<string, string>())
  const [accessRevision, setAccessRevision] = useState(0)
  const [complaintOpen, setComplaintOpen] = useState(false)
  const recheck = useCallback(() => {
    setComplaintOpen(false)
    setAccessRevision(value => value + 1)
  }, [])
  const online = useLiveAccess(recheck)
  const q = useApi(async () => ({
    deals: await getVendorDeals({ assertCurrent: capture().assertCurrent }), accessRevision,
  }), [capture, accessRevision])
  const events = useApi(() => getDealEvents(id, { assertCurrent: capture().assertCurrent }), [id, capture, accessRevision])
  const [publishedPrice, setPublishedPrice] = useState<{ dealId: string; termsId: string } | null>(null)
  const priceProposal = publishedPrice?.dealId === id ? publishedPrice.termsId : null
  const checked = online && ready(q) && q.data?.accessRevision === accessRevision
  const d = checked ? q.data?.deals.items?.find(x => x.id === id) : undefined
  const activeDealId = d?.id
  const next = useApi(() => activeDealId ? getVendorOrderNextAction(activeDealId, capture()) : Promise.resolve(null), [activeDealId, capture])
  const reloadNext = next.reload
  const action = ready(next) && !next.refreshing && next.data ? orderNextAction[next.data.action] : undefined
  const pendingDealId = ['candidate', 'contacted', 'negotiating'].includes(d?.state ?? '') ? activeDealId : undefined
  const catalog = useApi(() => pendingDealId ? getOrderCatalog(pendingDealId, capture()) : Promise.resolve(null), [pendingDealId, capture, accessRevision])
  const checkedCatalog = ready(catalog) && !catalog.refreshing && catalog.data?.actorRole === 'vendor' ? catalog.data : null
  const replacement = pendingDealId ? checkedCatalog?.resourceReplacement : undefined
  const showOrderActions = !pendingDealId || checkedCatalog && !replacement?.stale
  const price = d?.price?.amount ?? null
  const paid = d?.paid?.amount ?? null
  const serviceDate = d?.programEvent !== undefined ? d.programEvent?.date : d?.weddingDate
  const locale = dateLocale()

  return (
    <div className="pb-28">
      <TopBar back fallback="/vendor-app/deals" title={d?.coupleName ?? t('Сделка')} sub={serviceDate ? formatWeddingDate(serviceDate) : undefined} />
      <div className="px-5 mt-3 space-y-3">
        {!online ? <p role="status">{t('Нет связи с сервером')}</p>
          : ready(q) && !checked ? <p role="status">{t('Проверяем доступ…')}</p>
          : <AsyncState q={q} denied={<CabinetDenied />} />}
        {checked && !d && <p className="text-[12px] text-[var(--soft)] py-6 text-center">{t('Сделка не найдена')}</p>}
        {d && (
          <>
            {d.programEvent && <p className="text-sm text-[var(--ink2)] [overflow-wrap:anywhere]">{[d.programEvent.name, d.programEvent.timeZone, d.programEvent.location].filter(Boolean).join(' · ')}</p>}
            <section className="card p-4 text-sm" aria-label={t('Следующий шаг по заказу')} aria-live="polite" aria-busy={next.loading || next.refreshing}>
              <h2 className="text-xs font-semibold mb-1">{t('Следующий шаг по заказу')}</h2>
               {replacement?.stale ? <p>{t('Прежняя бронь пары изменилась. Пара может закрыть согласование.')}</p>
                 : !showOrderActions ? <p>{t(catalog.loading || catalog.refreshing ? 'Проверяем состояние заказа…' : 'Следующий шаг пока неизвестен')}</p>
                 : action ? action.section
                ? <button type="button" className="press min-h-12 w-full rounded-[8px] bg-[var(--primary-action)] px-4 py-3 text-left text-base font-semibold text-[var(--primary-action-ink)]" onClick={() => openOrderSection(action.section)}>{t(action.label)}</button>
                : <p>{t(action.label)}</p>
                : <p>{t(next.loading || next.refreshing ? 'Проверяем состояние заказа…' : 'Следующий шаг пока неизвестен')}</p>}
            </section>
            {(d.state === 'booked' || d.state === 'paid_deposit') && <BanquetMenuAgreement dealId={id} requestKeys={menuRequestKeys} />}
            {(d.leadId || d.acceptedOffer) && <section className="card p-5 space-y-3 text-[12px]">
              <h2 className="text-sm font-semibold">{t('Обращение и предложение')}</h2>
              {d.leadId && <Link className="underline" to={`/vendor-app/leads/${d.leadId}`}>{t('Открыть обращение пары')}</Link>}
              {d.acceptedOffer && <>
                <div>
                  <p className="font-semibold">{t('Исходный запрос пары')}</p>
                  <p className="text-[var(--soft)]">{[formatWeddingDate(d.acceptedOffer.request.createdAt.slice(0, 10)),
                    d.acceptedOffer.request.city, d.acceptedOffer.request.guests == null ? null : `${t('Гостей')}: ${d.acceptedOffer.request.guests}`].filter(Boolean).join(' · ')}</p>
                  {d.acceptedOffer.request.date && <p>{t('Дата мероприятия')} · {formatWeddingDate(d.acceptedOffer.request.date)}</p>}
                  {d.acceptedOffer.request.wishes && <p className="whitespace-pre-wrap break-words">{d.acceptedOffer.request.wishes}</p>}
                </div>
                <div>
                  <p className="font-semibold">{t('Принятое предложение')} · {formatWeddingDate(d.acceptedOffer.offer.acceptedAt.slice(0, 10))}</p>
                  <p className="break-words">{d.acceptedOffer.offer.title} · {fmt(d.acceptedOffer.offer.amount)}</p>
                  {d.acceptedOffer.offer.message && <p className="whitespace-pre-wrap break-words">{d.acceptedOffer.offer.message}</p>}
                </div>
              </>}
            </section>}
            <div className="card p-5">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[10px] tracking-[.2em] uppercase text-[var(--soft)] font-semibold">{t('Состояние')}</span>
                <span className="text-[9px] font-bold px-2.5 py-1.5 rounded-full bg-[var(--rose-soft)] text-[var(--rose-ink)]">
                  {t(d.state === 'candidate' && d.acceptedOffer ? 'Согласование времени и ресурсов' : DEAL_STATE_LABEL[d.state ?? ''] ?? d.state ?? '')}
                </span>
              </div>
              {d.packageName && <p className="text-[12px] mt-2">{t('Пакет:')} <b>{d.packageName}</b></p>}
              {d.packageIncludes && d.packageIncludes.length > 0 && <ul className="mt-2 list-disc pl-4 text-[11px] text-[var(--ink2)]">{d.packageIncludes.map((part, index) => <li key={index}>{part}</li>)}</ul>}
              <OfferComparisonTerms terms={d.comparisonTerms} />
              <OfferPriceBreakdownView breakdown={d.priceBreakdown} />
               {showOrderActions && d.state !== 'cancelled' && d.state !== 'done' && <OrderPricePreview key={id} dealId={id} breakdown={d.priceBreakdown}
                onPublished={termsId => { setPublishedPrice({ dealId: id, termsId }); reloadNext() }} />}
              {d.holdUntil && <p className="text-[11px] text-[var(--honey-deep)] mt-1">{t('держим до')} {new Date(d.holdUntil).toLocaleString(locale, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</p>}
              {/* Только раскрытые подрядчику известные суммы; без ответа — прочерк. */}
              <div className="grid grid-cols-3 gap-2 mt-4">
                <div><span className="text-[9.5px] text-[var(--soft)] block">{t('Сумма')}</span><b className="tabular text-[13px]">{price === null ? '—' : fmt(price)}</b></div>
                <div><span className="text-[9.5px] text-[var(--soft)] block">{t(d.unknownAmountPayments ? 'Известные оплаты' : 'Оплачено')}</span><b className="tabular text-[13px]">{paid === null ? '—' : fmt(paid)}</b></div>
                <div><span className="text-[9.5px] text-[var(--soft)] block">{t('Остаток')}</span><b className="tabular text-[13px]">{price === null || paid === null ? '—' : fmt(Math.max(0, price - paid))}</b></div>
              </div>
              {!d.unknownAmountPayments && price !== null && paid !== null && price > 0 && <div className="mt-2.5"><Bar pct={pct(Math.min(paid, price), price)} /></div>}
              {!!d.unknownAmountPayments && <p role="status" className="text-[11px] text-[var(--honey-deep)] mt-2"><span>{t('Есть оплаты с неизвестной суммой')}</span> · {d.unknownAmountPayments}<br /><span>{t('Числовой остаток их не учитывает.')}</span></p>}
              <p className="text-[10.5px] text-[var(--soft)] mt-2 leading-relaxed">{t('Показаны только платежи, которыми пара поделилась с вами.')}</p>
            </div>

            <VendorPaymentHistory key={id} dealId={id} />

            {/* Договор: заголовок последней редакции. Полей сторон здесь нет —
                их видит пара на экране документов. */}
            <div className="card p-5">
              <span className="text-[10px] tracking-[.2em] uppercase text-[var(--soft)] font-semibold">{t('Договор')}</span>
              {d.contract ? (
                <p className="text-[12.5px] mt-2">
                  {t('Редакция')} {d.contract.version}
                  {d.contract.status === 'sent' && ` · ${t('отправлен')}`}
                  {d.contract.status === 'signed' && ` · ${t('подписан')}`}
                  {d.contract.createdAt && <span className="text-[10.5px] text-[var(--soft2)] block mt-0.5">{new Date(d.contract.createdAt).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' })}</span>}
                </p>
              ) : (
                <p className="text-[12px] text-[var(--soft)] mt-2 leading-relaxed">{t('Договора пока нет — его оформляет пара из шаблона в своей карточке сделки.')}</p>
              )}
              {d.contract && <ContractAttachments key={id} dealId={id} />}
            </div>

             {showOrderActions && <>
               <div id="vendor-order-draft"><OrderDraft dealId={id} onChanged={reloadNext} /></div>
               {d.state !== 'cancelled' && <OrderStaffDuties dealId={id} event={d.programEvent} />}
               <div id="vendor-order-delivery"><OrderDelivery dealId={id} onChanged={reloadNext} /></div>
               <OrderResourcePlan dealId={id} onChanged={reloadNext} />
               <OrderTerms key={priceProposal} dealId={id} initiallyOpen={priceProposal !== null} onChanged={reloadNext}
                 onPriceChanged={() => { q.reload(); events.reload() }} />
               <DealEventMoveLinks dealId={id} />
               <OrderResourceCommitments dealId={id} onChanged={() => { q.reload(); reloadNext() }} />
             </>}
            {d.busRoutes && d.busRoutes.length > 0 && (
              <div className="card p-5">
                <span className="text-[10px] tracking-[.2em] uppercase text-[var(--soft)] font-semibold">{t('Маршруты для гостей')}</span>
                <div className="mt-2 space-y-1.5">
                  {d.busRoutes.map(r => (
                    <p key={r.id} className="text-[12px] tabular">{r.name}{r.time ? ` · ${r.time}` : ''} · {r.taken ?? 0} {t('из')} {r.seats ?? 0}</p>
                  ))}
                </div>
              </div>
            )}

            <DealJournalView events={events} vendor />

            <div className="flex gap-2.5">
              <button disabled={!d.chatId} onClick={() => d.chatId && nav(`/vendor-app/chats/${d.chatId}`)} className="press flex-1 h-[48px] rounded-full grad text-[var(--on-grad)] text-[13px] font-semibold disabled:opacity-50">
                {d.chatId ? t('Написать паре') : t('Пара ещё не писала')}
              </button>
              <button onClick={() => setComplaintOpen(true)} className="press px-5 min-h-[48px] rounded-full bg-[var(--card)] text-[12.5px] font-semibold" style={{ boxShadow: 'var(--shadow)' }}>{t('Пожаловаться на сделку')}</button>
            </div>
            {complaintOpen && <ComplaintSheet target="deal" targetId={id} title={`${t('Сделка')}: ${d.coupleName ?? ''}`} onClose={() => setComplaintOpen(false)} />}
          </>
        )}
      </div>
    </div>
  )
}

export function VendorLead() {
  const { id } = useParams()
  const key = useLegacySessionKey(id ?? 'vendor-lead')
  return <VendorLeadView key={key} id={id} />
}

function VendorLeadView({ id }: { id?: string }) {
  const capture = useLegacyActionScope(id ?? 'vendor-lead')
  const q = useApi(() => getVendorLeads({ assertCurrent: capture().assertCurrent }), [capture])
  const lead = (q.data ?? []).find(l => l.id === id)
  const { region: leadRegion, row: leadRow, open: openLead } = useVendorReturn('lead', !!lead && ready(q) && !q.refreshing)
  const [reply, setReply] = useState('')
  const [declineReason, setDeclineReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const inFlight = useRef(false)
  const declineAttempt = useRef<{ text: string | undefined; key: string } | null>(null)
  const disabled = busy || q.refreshing

  const act = (action: 'reply' | 'hold' | 'decline' | 'reopen', text?: string) => void (async () => {
    if (!id || inFlight.current || q.refreshing) return
    const origin = capture()
    if (!origin.isCurrent()) return
    if (action === 'decline' && (!declineAttempt.current || declineAttempt.current.text !== text)) {
      declineAttempt.current = { text, key: newIdempotencyKey() }
    }
    const idempotencyKey = action === 'decline' ? declineAttempt.current?.key : undefined
    inFlight.current = true
    setBusy(true)
    setErr(null)
    try {
      await leadAction(id, action, text, { assertCurrent: origin.assertCurrent, idempotencyKey })
      if (!origin.isCurrent()) return
      declineAttempt.current = null
      setReply('')
      setDeclineReason('')
      q.reload()
    } catch (e) {
      if (origin.isCurrent()) setErr(explainError(e))
    } finally {
      inFlight.current = false
      if (origin.isCurrent()) setBusy(false)
    }
  })()

  if (!lead) return (
    <div className="pb-28">
      <TopBar back fallback="/vendor-app" title={t('Заявка')} />
      <AsyncState q={q} denied={<CabinetDenied />} />
      {ready(q) && <p className="px-5 mt-6 text-[13px] text-[var(--soft)]">{t('Заявка не найдена')}</p>}
    </div>
  )

  const status = lead.status ?? 'new'
  const templates = [
    t('Здравствуйте! Дата свободна, с радостью обсудим детали 💛'),
    t('Спасибо за интерес! Предлагаю созвониться — когда удобно?'),
    t('К сожалению, на эту дату я занят. Могу порекомендовать коллег.'),
  ]

  return (
    <div className="min-h-dvh flex flex-col pb-28">
      <TopBar back fallback="/vendor-app" title={lead.coupleName ?? t('Заявка')} sub={lead.weddingDate ? formatWeddingDate(lead.weddingDate) : t('дата не назначена')} />
      <div ref={leadRegion} tabIndex={-1} className="flex-1 px-5 mt-3 space-y-3">
        <div className="card p-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-full grad flex items-center justify-center text-[var(--on-grad)] font-serif-d text-[17px]">{(lead.coupleName ?? '?')[0]}</div>
            <div className="flex-1 min-w-0">
              <b className="text-[14px]">{lead.coupleName}</b>
              <p className="text-[10.5px] text-[var(--soft)]">{lead.city ?? t('город не указан')}</p>
            </div>
            {status === 'hold' && <span className="text-[9px] font-bold px-2.5 py-1.5 rounded-full bg-[var(--honey)] text-[var(--honey-ink)]">{t('⏳ Держим дату')}</span>}
            {status === 'declined' && <span className="text-[9px] font-bold px-2.5 py-1.5 rounded-full bg-[var(--rose-soft)] text-[var(--rose-ink)]">{t('Отклонена')}</span>}
            {status === 'won' && <span className="text-[9px] font-bold px-2.5 py-1.5 rounded-full bg-[var(--sage-soft)] text-[var(--sage-ink)]">{t('Сделка')}</span>}
          </div>
          {lead.message && <div className="card-s p-3.5 mt-3 text-[12.5px] text-[var(--ink2)] leading-relaxed">{lead.message}</div>}
          {/* Срок — ваш собственный: сервер держит его у заявки и ничего не
              бронирует. Бронь появляется только со сделкой. */}
          {status === 'hold' && lead.holdUntil && (
            <p className="text-sm font-semibold text-[var(--ink)] mt-2.5">{t('Держите до')}{' '}
              <time dateTime={lead.holdUntil}>{new Date(lead.holdUntil).toLocaleString(dateLocale(), { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })}</time>
            </p>
          )}
          {/* Переписка по заявке (`Lead.chatId`, контракт v0.30.1, фича 007):
              ответ ложится в чат пары, и продолжить разговор можно там же.
              Чат называет сервер — это переход в существующий, не создание;
              у заявки без чата (выигранной без переписки) кнопки нет. */}
          {lead.chatId && (
            <button type="button" ref={button => leadRow(lead.chatId, button)} onClick={() => openLead(lead.chatId ?? undefined, `/vendor-app/chats/${lead.chatId}`)} className="press w-full min-h-11 mt-3 rounded-[8px] bg-[var(--bg)] text-sm font-semibold text-[var(--rose-ink)] flex items-center justify-center gap-1.5">
              <MessageCircle size={13} />{t('Открыть чат')}
            </button>
          )}
        </div>

        {err && <p role="alert" className="text-[12px] text-[var(--rose-ink)]">{err}</p>}

        {(status === 'new' || status === 'replied') && (
          <>
            <div>
              <h2 className="text-base font-semibold">{t('Быстрые ответы')}</h2>
              <p className="text-sm text-[var(--ink2)]">{t('Нажатие сразу отправит текст паре.')}</p>
            </div>
            <div className="space-y-2">
              {templates.map(x => (
                <button key={x} disabled={disabled} onClick={() => act('reply', x)} className="press w-full card-s px-4 py-3 text-left text-[12px] text-[var(--ink2)] disabled:opacity-50">{x}</button>
              ))}
            </div>
            {/* Ответ уходит отсюда — полем ниже — и ложится в чат пары; сама
                переписка открывается кнопкой «Открыть чат» в карточке выше,
                по `chatId` от сервера (фича 007). Прежняя «В чат» вела в
                выдуманный `ch1` и была снята вместе с моками. */}
            {lead.chatId && (
              <label className="block text-[12px] font-semibold text-[var(--ink2)]">
                {t('Причина отказа (необязательно)')}
                <textarea className="card-s block w-full mt-1 px-3 py-2" rows={2} maxLength={4000}
                  disabled={disabled} value={declineReason} onChange={event => setDeclineReason(event.target.value)} />
              </label>
            )}
            <p className="text-sm text-[var(--ink2)]">{t('Пометка действует 72 часа. Бронь появится, когда пара подтвердит сделку.')}</p>
            <div className="flex flex-wrap gap-2.5">
              <button type="button" disabled={disabled} onClick={() => act('hold')} className="press min-h-12 flex-1 basis-48 rounded-[8px] bg-[var(--honey)] text-[var(--honey-ink)] px-3 py-2 text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50"><Clock aria-hidden="true" size={16} />{t('Держать дату 72 часа')}</button>
              <button type="button" disabled={disabled} onClick={() => act('decline', declineReason.trim() || undefined)} className="press min-h-12 flex-1 basis-28 rounded-[8px] bg-[var(--rose-soft)] text-[var(--rose-ink)] px-3 py-2 text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50"><X aria-hidden="true" size={16} />{t('Отклонить')}</button>
            </div>
          </>
        )}
        {/* Выигранная заявка — уже сделка, и действий над ней здесь нет.
            Без этой строки экран выглядит пустым и сломанным: ни кнопок, ни
            объяснения, куда делась заявка. */}
        {status === 'won' && (
          <div className="card-s p-4 text-center">
            <b className="text-[13px]">{t('Заявка стала сделкой')}</b>
            <p className="text-[11px] text-[var(--soft)] mt-1">{t('Пара забронировала вас — дальше всё в разделе «Сделки»: сумма, аванс и состояние.')}</p>
            <button type="button" ref={button => leadRow('orders', button)} onClick={() => openLead('orders', '/vendor-app/deals')} className="press mt-3 min-h-12 rounded-[8px] bg-[var(--primary-action)] px-4 text-sm font-semibold text-[var(--primary-action-ink)]">{t('Открыть сделки →')}</button>
          </div>
        )}
        {(status === 'hold' || status === 'declined') && (
          <div className="card-s p-4 text-center">
            <b role="status" className="text-base">{status === 'hold' ? t('Ждём решения пары') : t('Заявка отклонена')}</b>
            {(status === 'hold' || lead.chatId) && (
              <p className="text-[11px] text-[var(--soft)] mt-1">{status === 'hold' ? t('Это ваша пометка со сроком. Бронь даты появится, когда пара подтвердит сделку — напишите ей, чтобы не потерять время.') : t('Пара видит отказ в чатах.')}</p>
            )}
            <button disabled={disabled} onClick={() => act('reopen')} className="press mt-3 text-[11px] font-bold text-[var(--rose-deep)] disabled:opacity-50">{t('Вернуть в работу')}</button>
          </div>
        )}
      </div>
      {(status === 'new' || status === 'replied') && (
        <div className="px-5 pt-3 flex gap-2">
          <input aria-label={t('Написать паре…')} value={reply} onChange={e => setReply(e.target.value)} onKeyDown={e => e.key === 'Enter' && reply.trim() && act('reply', reply.trim())} placeholder={t('Написать паре…')} className="flex-1 min-w-0 h-12 px-4 rounded-[8px] bg-[var(--card)] text-base" style={{ boxShadow: 'var(--shadow)' }} />
          <button type="button" aria-label={t('Отправить')} disabled={disabled || !reply.trim()} onClick={() => act('reply', reply.trim())} className="press w-12 h-12 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] flex items-center justify-center shrink-0 disabled:opacity-50"><Send size={16} aria-hidden="true" /></button>
        </div>
      )}
    </div>
  )
}

/*
 * Отзывы о подрядчике.
 *
 * Три отзыва стояли в состоянии экрана, рейтинг «4.9» — в разметке, а ответ
 * подрядчика оставался в браузере и до пары не доходил. Теперь отзывы читаются
 * с сервера, а ответ уходит в `POST /vendor/reviews/{id}/reply` и виден всем в
 * карточке анкеты.
 *
 * Число слева — та же серверная оценка, что видит пара в каталоге
 * (`GET /vendor/profile` → `rating`): взвешенная, с затуханием, с порогом в
 * три отзыва. Своё среднее по видимым отзывам давало второе число рядом с
 * первым, и подрядчик с одним гостевым 5★ видел «5» здесь и «Новый на
 * платформе» в каталоге (ревью D5-17). Пока оценки нет — прочерк (R-178).
 */
export function VendorReviews() {
  const key = useLegacySessionKey('vendor-reviews')
  return <VendorReviewsView key={key} />
}

function VendorReviewsView() {
  const capture = useLegacyActionScope('vendor-reviews')
  const q = useApi(() => getVendorReviews(), [])
  const profile = useApi(() => getVendorProfile(), [])
  const reviews = ready(q) ? q.data ?? [] : []
  const [answering, setAnswering] = useState<string | null>(null)
  const [opener, setOpener] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, { text: string; error?: string }>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const submitting = useRef(false)
  const replyFocus = useInlineFormFocus(answering !== null, answering)
  /* Жалоба на отзыв (§18.2): чужие фото, оскорбление, отзыв не про эту работу. */
  const [complaint, setComplaint] = useState<{ id: string; author: string } | null>(null)

  const answered = reviews.filter(r => r.reply).length
  const rating = ready(profile) ? (profile.data?.rating ?? null) : null

  const save = (reviewId: string) => void (async () => {
    const text = drafts[reviewId]?.text.trim()
    if (!text || submitting.current || q.refreshing || !ready(q)) return
    const origin = capture()
    if (!origin.isCurrent()) return
    const article = replyFocus.fallbackRef.current
    const ownedFocus = article?.contains(document.activeElement)
    submitting.current = true
    setBusy(reviewId)
    setDrafts(previous => ({ ...previous, [reviewId]: { text: previous[reviewId]!.text } }))
    try {
      await replyToReview(reviewId, text)
      if (!origin.isCurrent()) return
      if (ownedFocus && (document.activeElement === document.body || article?.contains(document.activeElement))) {
        article?.focus()
      }
      setAnswering(current => current === reviewId ? null : current)
      setDrafts(previous => {
        const next = { ...previous }
        delete next[reviewId]
        return next
      })
      q.reload()
    } catch (error) {
      if (origin.isCurrent()) setDrafts(previous => ({ ...previous, [reviewId]: { text: previous[reviewId]!.text, error: explainError(error) } }))
    } finally {
      submitting.current = false
      if (origin.isCurrent()) setBusy(null)
    }
  })()

  return (
    <div className="pb-28">
      <TopBar back fallback="/vendor-app" title={t('Отзывы')} sub={reviews.length ? `${reviews.length} ${plural(reviews.length, t('отзыв'), t('отзыва'), t('отзывов'))} · ${t('отвечено')} ${answered}` : ''} />
      <AsyncState q={q} denied={<CabinetDenied />} />
      <div className="px-5 mt-3">
        {!reviews.length && ready(q) && (
          <p className="text-[12px] text-[var(--soft)] py-3">{t('Отзывов пока нет. Их оставляют пары после завершённой сделки и гости — после свадьбы.')}</p>
        )}
        {reviews.length > 0 && (
          <div className="card p-4 flex items-center gap-4">
            <div className="text-center">
              <b className="font-serif-d text-[30px] tabular">{rating ?? '—'}</b>
              <p className="text-xs text-[var(--soft)]">{t('оценка в каталоге')}</p>
              {(profile.error || profile.forbidden) && <p role="alert" className="text-xs text-[var(--rose-ink)] mt-0.5">{t('не загрузилась')}</p>}
            </div>
            <div className="flex-1">
              <Bar pct={pct(answered, reviews.length)} />
              <p className="text-xs text-[var(--soft)] mt-2">{t('Отвечено на')} {answered} {t('из')} {reviews.length}. {t('Ответ виден парам в карточке анкеты.')}</p>
              {/* Оценка взвешенная, со скидкой на давность и на вес гостя, и
                  появляется только с третьего отзыва — один отзыв от знакомого
                  не должен делать пятёрку. */}
              {ready(profile) && rating === null && (
                <p className="text-xs text-[var(--soft2)] mt-1">{t('В каталоге оценка появится с третьего отзыва')}</p>
              )}
            </div>
          </div>
        )}
        <div className="space-y-2.5 mt-3.5 stagger">
          {reviews.map(r => (
            <article key={r.id} ref={opener === r.id ? replyFocus.fallbackRef : undefined} tabIndex={-1}
              aria-label={r.authorName ?? undefined} className="card p-4 fade-up">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="w-9 h-9 shrink-0 rounded-full bg-[var(--rose-soft)] flex items-center justify-center text-[13px] font-serif-d text-[var(--rose-ink)]">{(r.authorName ?? '?')[0]}</div>
                <div className="flex-1 basis-20 min-w-0 break-words">
                  <b className="text-[12.5px]">{r.authorName}</b>
                  <p className="text-xs text-[var(--soft)]">{r.createdAt ? new Date(r.createdAt).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'long', year: 'numeric' }) : ''}</p>
                </div>
                {/* Гость и пара весят в рейтинге по-разному — значок об этом
                    честно предупреждает (§15). */}
                {r.source === 'guest' && <span className="text-xs font-bold px-2 py-1 rounded-full bg-[var(--blue)] text-[var(--blue-ink)]">{t('Гость')}</span>}
                <span className="text-xs text-[var(--honey-deep)]">{'★'.repeat(r.rating ?? 0)}{'☆'.repeat(5 - (r.rating ?? 0))}</span>
              </div>
              {r.text && <p className="text-[12px] text-[var(--ink2)] leading-relaxed mt-2.5">{r.text}</p>}
              {r.reply ? (
                <div className="mt-2.5 pl-3 border-l-2 border-[var(--sage)]">
                  <p className="text-xs font-bold text-[var(--sage-deep)] mb-0.5">{t('Ваш ответ')}</p>
                  <p className="text-[11.5px] text-[var(--ink2)] leading-relaxed">{r.reply.text}</p>
                </div>
              ) : r.id && (answering === r.id ? (
                <form className="mt-2.5 space-y-2" onSubmit={event => { event.preventDefault(); save(r.id!) }}>
                  <p className="break-words text-sm font-semibold">{t('Публичный ответ')} · {r.authorName}</p>
                  <p className="text-xs text-[var(--soft)]">{t('Ответ виден парам в карточке анкеты.')}</p>
                  <div className="flex gap-2">
                    <input ref={replyFocus.fieldRef} aria-label={t('Ответить…')} value={drafts[r.id]?.text ?? ''}
                      onChange={event => { const text = event.target.value; setDrafts(previous => ({ ...previous, [r.id!]: { text } })) }}
                      onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); save(r.id!) } }}
                      disabled={busy === r.id} placeholder={t('Ответить…')}
                      className="flex-1 min-w-0 h-11 px-4 rounded-full bg-[var(--bg)] text-[12px] focus-visible:outline-[var(--rose-ink)]" />
                    <button type="button" aria-label={t('Отправить')} disabled={busy !== null || q.refreshing} onClick={() => save(r.id!)}
                      className="press min-w-11 min-h-11 shrink-0 rounded-full bg-[var(--primary-action)] text-[var(--primary-action-ink)] flex items-center justify-center disabled:opacity-50"><Send size={13} aria-hidden="true" /></button>
                    <button type="button" className="press min-h-11 px-2 text-sm" onClick={() => setAnswering(null)}>{t('Отмена')}</button>
                  </div>
                  {drafts[r.id]?.error && <p role="alert" className="text-xs text-[var(--rose-ink)]">{drafts[r.id]?.error} {t('Отправьте ответ ещё раз.')}</p>}
                </form>
              ) : (
                <button ref={opener === r.id ? replyFocus.triggerRef : undefined} type="button" onClick={() => { setOpener(r.id!); setAnswering(r.id!) }}
                  className="press mt-2.5 min-h-11 text-sm font-bold text-[var(--rose-ink)]">{t('Ответить →')}</button>
              ))}
              {r.id && <button type="button" onClick={() => setComplaint({ id: r.id!, author: r.authorName ?? '' })}
                className="press block mt-2 min-h-11 text-xs font-semibold text-[var(--soft)] underline underline-offset-2">{t('Пожаловаться на отзыв')}</button>}
            </article>
          ))}
        </div>
        {complaint && <ComplaintSheet target="review" targetId={complaint.id} title={`${t('Отзыв')}: ${complaint.author}`} onClose={() => setComplaint(null)} />}
      </div>
    </div>
  )
}

export function VendorAnalytics() {
  const key = useLegacySessionKey('vendor-analytics')
  return <VendorAnalyticsView key={key} />
}

type AnalyticsPeriod = 'month' | 'season' | 'year'

function VendorAnalyticsView() {
  const returnedPeriod = useVendorReturnContext<AnalyticsPeriod>('vendor-analytics')
  const [period, setPeriod] = useState<AnalyticsPeriod>(returnedPeriod ?? 'season')
  const q = useApi(() => getVendorAnalytics(period), [period])
  const current = ready(q) && !q.refreshing
  const { region, row, open } = useVendorReturn<AnalyticsPeriod>('vendor-analytics', current)
  const a = q.data
  const f = a?.funnel
  const activity = [
    { label: t('Новые чаты'), value: f?.contacts, Icon: Star, tile: 'bg-[var(--honey)]' },
    { label: t('Новые заявки'), value: f?.leads, Icon: MessageCircle, tile: 'bg-[var(--rose-soft)]' },
    { label: t('Новые сделки с бронью'), value: f?.deals, Icon: CalendarCheck, tile: 'bg-[var(--sage-soft)]' },
  ]

  return (
    <div className="pb-28">
      <TopBar back fallback="/vendor-app" title={t('Аналитика')} sub={t(PERIOD_LABEL[period])} />
      <AsyncState q={q} denied={<CabinetDenied />} />
      <div ref={region} tabIndex={-1} className="px-5 mt-3">
        <div className="flex gap-2">
          {(['month', 'season', 'year'] as const).map(x => (
            <button key={x} onClick={() => setPeriod(x)} aria-pressed={period === x} className={cn('press flex-1 h-9 rounded-full text-[11.5px] font-semibold', period === x ? 'grad text-[var(--on-grad)]' : 'bg-[var(--bg)] text-[var(--soft)]')}>{t(PERIOD_LABEL[x])}</button>
          ))}
        </div>
        {q.refreshing && <p role="status" className="mt-3 text-sm">{t('Загружаем…')}</p>}
        {current && (
        <div className="card p-5 grad text-[var(--on-grad)] mt-3">
          <div className="flex justify-between items-baseline">
            <p className="text-[10px] tracking-[.18em] uppercase opacity-80 font-semibold">
              <span>{t(a?.revenueIncomplete && a.revenue != null ? 'Доход по известным суммам' : 'Доход')}</span> · {t(PERIOD_LABEL[period])}
            </p>
            {a?.revenue != null && !a.revenueIncomplete && a.revenueDeltaPct != null && (
              <span className="text-[10px] font-bold px-2 py-1 rounded-xl bg-[var(--card)]/25 flex flex-wrap items-center gap-x-1">
                <TrendingUp size={10} aria-hidden="true" /> <span>{a.revenueDeltaPct > 0 ? '+' : ''}{Math.round(a.revenueDeltaPct)}%</span>
                <span>{t('к предыдущему периоду той же длительности')}</span>
              </span>
            )}
          </div>
          <b className="font-serif-d text-[30px] block mt-1 tabular">{a?.revenue?.amount == null ? t('Сумма неизвестна') : fmt(a.revenue.amount)}</b>
          <p className="text-[10px] opacity-80 mt-1">{t('поступившие платежи за период')} {t('за вычетом возвратов')}</p>
          {a?.revenueIncomplete && <p role="status" className="text-[11px] mt-2">{t('Есть оплаты с неизвестной суммой')}</p>}
          <p className="text-[10px] opacity-80 mt-1">{t('Показаны только платежи, которыми пара поделилась с вами.')}</p>
        </div>

        )}

        {current && (<>
        <h2 className="font-serif-d text-[19px] px-1 mt-6 mb-2"><span>{t('Активность за период')}</span> · {t(PERIOD_LABEL[period])}</h2>
        <div className="card p-4 space-y-3">
          {activity.map(({ label, value, Icon, tile }) => (
            <div key={label} className="flex items-center gap-3">
              <div className={cn('w-9 h-9 rounded-[12px] flex items-center justify-center shrink-0', tile)}><Icon size={15} className="text-[var(--ink2)]" /></div>
              <div className="flex flex-1 justify-between text-[11px]"><span className="text-[var(--soft)]">{label}</span><b className="tabular">{value ?? t('Нет данных')}</b></div>
            </div>
          ))}
          <p className="text-[11px] text-[var(--soft)]">{t('Чат считается при открытии, заявка — при создании. В сделки входят созданные за период заказы с действующей или завершённой бронью.')}</p>
        </div>
        <div className="card p-4 mt-3 flex items-center gap-3">
          <div className="w-9 h-9 rounded-[12px] flex items-center justify-center shrink-0 bg-[var(--blue)]"><Eye size={15} className="text-[var(--ink2)]" /></div>
          <div className="flex-1 text-[11px]">
            <div className="flex justify-between"><span>{t('Просмотры анкеты за всё время')}</span><b className="tabular">{f?.views ?? t('Нет данных')}</b></div>
            <p className="text-[var(--soft)] mt-1">{t('Повторные открытия анкеты тоже учитываются.')}</p>
          </div>
        </div>
        </>)}

        <button ref={node => row('profile', node)} type="button" onClick={() => open('profile', '/vendor-app/profile', undefined, period)}
          className="press w-full card-s p-4 mt-3.5 flex items-center gap-3 text-left">
          <span aria-hidden="true"><Tile icon="🚀" tile="bg-[var(--rose-soft)]" size={42} /></span>
          <div className="flex-1">
            <b className="text-[13px]">{t('Открыть анкету')}</b>
          </div>
          <ChevronRight size={16} className="text-[var(--soft)]" />
        </button>
      </div>
    </div>
  )
}

const PERIOD_LABEL: Record<string, string> = { month: 'Месяц', season: 'Сезон', year: 'Год' }
