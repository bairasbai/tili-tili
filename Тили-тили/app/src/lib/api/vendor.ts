import { absoluteApiUrl, api, url } from './client'
import type { components } from './schema'
import { ARTIST_CATEGORY_ID, type ArtistGenre } from '../artistProfile'
import type { VendorComparisonRate } from '../vendorComparisonRate'

/*
 * Кабинет подрядчика.
 *
 * Вторая сторона рынка: пока анкета живёт в браузере, пара бронирует пустоту.
 * Прежний кабинет был витриной целиком — «Елена Смирнова», 7 заявок, 4.9
 * звезды и календарь в `tt_vendor_busy` — и ни одна цифра не относилась к тому,
 * кто на него смотрел.
 *
 * Здесь всё идёт на сервер: анкета, публикация, занятость, заявки, отзывы,
 * сделки, обновления от пар и аналитика.
 */

/** Своя анкета. 404 — анкеты ещё нет, это нормальный ответ для нового подрядчика. */
export const getVendorProfile = (options?: { assertCurrent?: () => void }) => api.get('/vendor/profile', options)

/** Пакет услуг в черновике анкеты (019, FR-006). */
export interface VendorDraftPackage {
  /** id сервера. С ним пакет остаётся тем же, и брони, которые на него ссылаются, называют
   *  его после правки анкеты; без него пакет новый. Мастер переносит id из ответа `PUT`. */
  id?: string
  name: string
  /** Копейки; `null` — цена не названа (пакет заведён вне мастера: сервер хранит и отдаёт
   *  его без цены). Мастер `null` не подменяет нулём и сам пакет без цены не заводит
   *  (ERR-0281, R-281). */
  price: number | null
  comparisonRate?: VendorComparisonRate | null
  /** Что входит — пунктами. Мастер, не знавший состава, стирал его при каждом «Далее». */
  includes: string[]
}

export interface VendorDraft {
  name: string
  categoryId: string
  city: { name: string; region?: string }
  about?: string
  /** Рабочий телефон: отдельное поле анкеты, а не номер входа. */
  phone?: string
  /** Цена «от» в копейках. */
  priceFrom?: number
  /** Пакеты услуг — в порядке показа. */
  packages?: VendorDraftPackage[]
  /**
   * Права на фото и видео портфолио и согласие снятых (152-ФЗ, план бэкенда §7).
   * Только `true` что-то значит — сервер ставит момент и не снимает его;
   * `false` не отправляем: подтверждение не отзывается сохранением имени.
   */
  mediaRights?: boolean
  artistGenre?: ArtistGenre | null
  artistSetDuration?: string | null
  artistRider?: string | null
}

export const saveVendorProfile = (draft: VendorDraft, options?: { assertCurrent?: () => void; expectedRevision?: string | null }) =>
  api.put('/vendor/profile', {
    name: draft.name,
    categoryId: draft.categoryId,
    city: draft.city,
    expectedRevision: options?.expectedRevision,
    ...(draft.about ? { about: draft.about } : {}),
    ...(draft.phone ? { phone: draft.phone } : {}),
    ...(draft.priceFrom ? { priceFrom: { amount: draft.priceFrom, currency: 'RUB' } } : {}),
    ...(draft.mediaRights ? { mediaRights: true } : {}),
    ...(draft.categoryId === ARTIST_CATEGORY_ID ? {
      artistGenre: draft.artistGenre,
      artistSetDuration: draft.artistSetDuration,
      artistRider: draft.artistRider,
    } : {}),
    /* Пакеты отправляем всегда, даже пустым списком: правило сервера —
       «поля нет, значит не трогай». Без этого удалённый последний пакет
       остался бы жить в анкете. Портфолио, наоборот, не отправляем вовсе —
       мастер им не занимается, и стирать его нечем. */
    /* Пакет без цены уходит без поля `price`: контракт `VendorPackageInput` знает
       только отсутствие цены, а `null` сервер отвергает 422 (`MONEY_SCHEMA` без
       `nullable`, routes/vendor.ts). Отсутствующее поле он хранит как `null` — цена
       остаётся не названной, а не становится «0 ₽» (ERR-0281, R-281).
       `id` и состав уходят всегда: без `id` сервер заводит пакет заново, и брони
       теряют его (019, FR-006, ERR-0318); без состава — стирает, что входит. */
    packages: (draft.packages ?? []).map(p => ({
      ...(p.id ? { id: p.id } : {}),
      name: p.name,
      ...(p.price === null ? {} : { price: { amount: p.price, currency: 'RUB' } }),
      ...(p.comparisonRate === undefined ? {} : { comparisonRate: p.comparisonRate }),
      includes: p.includes,
    })),
  }, options)

/** Публикация: анкета появляется в каталоге, модерация идёт следом (пост-модерация). */
export const publishVendorProfile = (options?: { assertCurrent?: () => void }) => api.post('/vendor/profile/publish', {}, options)

/* ── занятость ── */

/** Месяц в виде `2027-06`. Дни без отметки или брони в ответ не входят. */
export const getVendorCalendar = (month: string) =>
  api.get(`/vendor/calendar?month=${encodeURIComponent(month)}` as '/vendor/calendar')

/**
 * Поставить или снять ручную отметку занятости. `free` снимает отметку.
 *
 * Занятость от сделки сервер ставит сам и руками её не снять: `source` у такой
 * записи — `deal`, и подрядчик, «открывший» забронированный день, увёл бы у
 * пары дату, о которой они договорились.
 */
export const setVendorBusy = (dates: string[], status: 'busy' | 'free') =>
  api.post('/vendor/calendar/busy', { dates, status })

export const confirmVendorFreeDates = (dates: string[]) => api.put('/vendor/calendar/availability', { dates })

export const importVendorCalendar = (calendar: string, timeZone: string, options?: { assertCurrent?: () => void }) =>
  api.put('/vendor/calendar/import', { calendar, timeZone }, options)

export const downloadVendorCalendar = (month: string, options?: { assertCurrent?: () => void }) =>
  api.getBlob(`/vendor/calendar/export?month=${encodeURIComponent(month)}` as '/vendor/calendar/export', options)

type ScopedRequest = { assertCurrent: () => void }

export const getCalendarFeedStatus = (options: ScopedRequest) => api.get('/vendor/calendar/feed', options)

export const issueCalendarFeed = (expectedRevision: string | null, options: ScopedRequest) =>
  api.put('/vendor/calendar/feed', { expectedRevision }, options)

export const revokeCalendarFeed = (revision: string, options: ScopedRequest) =>
  api.delete(url('/vendor/calendar/feed/{revision}', { revision }), options)

export const calendarFeedUrl = (token: string) => absoluteApiUrl(url('/calendar-feed/{token}/availability.ics', { token }))

export const addVendorExternalCalendar = (periods: { start: string; end: string }[], timeZone: string) =>
  api.post('/vendor/calendar/external', { periods, timeZone })

export const getVendorExternalCalendar = () => api.get('/vendor/calendar/external')

export const removeVendorExternalCalendar = (start: string, end: string) =>
  api.delete(`/vendor/calendar/external?${new URLSearchParams({ start, end })}` as '/vendor/calendar/external')

/* ── заявки ── */

export const getVendorLeads = (options?: { assertCurrent?: () => void }) => api.get('/vendor/leads', options)

/* ── запросы предложений (019) ── */

export type VendorOfferRequest = components['schemas']['OfferRequest']
export type VendorOfferInput = components['schemas']['OfferInput']

/** Только запросы текущего подрядчика; чужие кандидаты в ответ не входят. */
export const getVendorOfferRequests = (options?: { assertCurrent?: () => void }) => api.get('/vendor/offer-requests', options)

/** Одна попытка ответа. Ключ приходит с формы и переживает сетевой повтор. */
export const sendVendorOffer = (
  requestId: string,
  body: VendorOfferInput,
  idempotencyKey: string,
  options?: { assertCurrent?: () => void },
) => api.post(
  url('/vendor/offer-requests/{requestId}/offers', { requestId }),
  body,
  { ...options, idempotencyKey },
)

/** `hold` — пометка подрядчика на 72 часа. */
export const leadAction = (
  leadId: string,
  action: 'reply' | 'hold' | 'decline' | 'reopen',
  text?: string,
  options?: { assertCurrent?: () => void; idempotencyKey?: string },
) => api.post(url('/vendor/leads/{leadId}', { leadId }), { action, ...(text ? { text } : {}) }, options)

/* ── отзывы ── */

export const getVendorReviews = () => api.get('/vendor/reviews')

export const replyToReview = (reviewId: string, text: string) =>
  api.post(url('/vendor/reviews/{reviewId}/reply', { reviewId }), { text })

/* ── сделки, обновления, аналитика ── */

export const getVendorDeals = (options?: { assertCurrent?: () => void }) => api.get('/vendor/deals', options)

/** Только явно раскрытые подрядчику платежи собственной сделки. */
export const getVendorPayments = (dealId: string) =>
  api.get(url('/vendor/deals/{dealId}/payments', { dealId }))

export const getVendorPaymentReceipt = (dealId: string, paymentId: string, receiptId: string) =>
  api.get(url('/vendor/deals/{dealId}/payments/{paymentId}/receipts/{receiptId}/content', { dealId, paymentId, receiptId }))

/** Что поменяли пары по забронированным свадьбам: рассадка, меню, тайминг, гости. */
export const getVendorUpdates = () => api.get('/vendor/updates')

/** Подтверждение убирает строку из списка; повтор ничего не меняет. */
export const ackVendorUpdate = (updateId: string) =>
  api.post(url('/vendor/updates/{updateId}/ack', { updateId }), {})

export type VendorProgram = components['schemas']['VendorProgramSnapshot']
export type VendorProgramAck = components['schemas']['VendorProgramAck']

type ProgramReadScope = { assertCurrent: () => void }

export const getVendorPrograms = (cursor?: string, scope?: ProgramReadScope) =>
  api.get((cursor ? `/vendor/programs?cursor=${encodeURIComponent(cursor)}` : '/vendor/programs') as '/vendor/programs', scope)

export const getVendorProgram = (weddingId: string, scope?: ProgramReadScope) =>
  api.getSnapshot(url('/vendor/weddings/{weddingId}/timeline', { weddingId }), scope)

export const acknowledgeVendorProgram = (weddingId: string, readToken: string, etag: string) =>
  api.post(url('/vendor/weddings/{weddingId}/timeline/ack', { weddingId }), { readToken }, { ifMatch: etag })

export const getVendorAnalytics = (period: 'month' | 'season' | 'year' = 'season') =>
  api.get(`/vendor/analytics?period=${period}` as '/vendor/analytics')

/* ── верификация ── */

/**
 * Состояние последней заявки на верификацию.
 *
 * Отвечает на вопрос, на который галочка не отвечает: дошли ли документы и
 * что с ними решили. Ни ссылки на документ, ни ИНН в ответе нет — они свои,
 * но экрану не нужны, и на устройстве им не место.
 *
 * Без анкеты — 403, как и остальные пути кабинета: заявки просто не может
 * быть. Экран читает это как «заявки нет», а не как поломку.
 */
export const getVerificationStatus = (options?: { assertCurrent?: () => void }) => api.get('/vendor/verification', options)
