import { api, url } from './client'
import type { components } from './schema'

export type NotificationPush = NonNullable<components['schemas']['Notification']['push']>

/*
 * Центр уведомлений.
 *
 * Экран был витриной из пяти выдуманных строк: «Артём Краснов получил
 * 30 000 ₽», «Ольга и Денис Соколовы подтвердили приезд с +1», «Студия
 * «Пион»: мягкая бронь истекает через 12 часов». Ни одного из этих людей не
 * существовало, а «прочитано» копилось в `tt_notif_read` номерами строк —
 * на другом устройстве всё снова горело непрочитанным.
 *
 * Теперь список ведёт сервер: он же решает, что критично, а что ждёт конца
 * тихих часов (§18.6).
 */

type SessionOptions = { assertCurrent?: () => void }

export const getNotifications = (options?: SessionOptions) => api.get('/notifications', options)

export const getNotificationChannels = (assertCurrent: () => void) => api.get('/notifications/channels', { assertCurrent })

export const markNotificationRead = (id: string, options?: SessionOptions) =>
  api.post(url('/notifications/{id}/read', { id }), {}, options)

/** «Прочитать все» одним запросом (план миграции §2.3): ответ — сколько стало прочитанными. */
export const markAllNotificationsRead = (options?: SessionOptions) => api.post('/notifications/read-all', {}, options)

export const cateringPath = '/wedding/catering'
export const unscopedCateringNoticePath = `${cateringPath}?notice=legacy`

export function cateringNoticeWedding(link: string): string | undefined {
  return /^\/wedding\/catering\?wedding=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
    .exec(link)?.[1]?.toLowerCase()
}

const dealIdSegment = '[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}'
const deliveryNoticePattern = new RegExp(`^/deal/(${dealIdSegment})\\?delivery=1$`)
const vendorDealNoticePattern = new RegExp(`^/vendor-app/deals/${dealIdSegment}$`)
const weddingCancellationPattern = /^\/wedding\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\/cancellation\?requestedAt=(\d{4}-\d{2}-\d{2}T\d{2}%3A\d{2}%3A\d{2}\.\d{3}Z)$/

export function weddingCancellationNotice(link: string) {
  const match = weddingCancellationPattern.exec(link)
  if (!match || match[0] !== link) return null
  const weddingId = match[1]!
  const requestedAt = decodeURIComponent(match[2]!)
  const date = new Date(requestedAt)
  return Number.isFinite(date.getTime()) && date.toISOString() === requestedAt ? { weddingId, requestedAt } : null
}

export function deliveryNoticeDealId(link: string): string | undefined {
  return deliveryNoticePattern.exec(link)?.[1]
}

export function isExplicitDealNotice(link: string): boolean {
  return deliveryNoticePattern.test(link) || vendorDealNoticePattern.test(link)
}

/**
 * Куда ведёт уведомление.
 *
 * Сервер называет место смыслом, а не маршрутом приложения: `/deal/{id}`,
 * `/guests`, `/checklist`, `/chats/{id}`, `/dayx`. У пары и у подрядчика эти
 * места лежат по разным адресам, поэтому перевод — дело клиента.
 *
 * Незнакомый адрес — не повод никуда вести: `null` значит «просто отметить
 * прочитанным». Пускать человека по адресу, которого в приложении нет, хуже,
 * чем не пускать никуда: он попадёт на «страница не найдена».
 */
export function notificationRoute(link?: string | null, opts: { vendor?: boolean } = {}): string | null {
  if (!link) return null
  const vendor = !!opts.vendor
  const task = /^\/wedding\/checklist\?task=([0-9a-f-]{36})&wedding=([0-9a-f-]{36})$/i.exec(link)
  // The target wedding is resolved by the task API's membership check, not by active UI mode.
  if (task) return link
  if (deliveryNoticeDealId(link)) return link
  if (weddingCancellationNotice(link)) return link
  if (cateringNoticeWedding(link)) return link
  if (link === '/catering') return unscopedCateringNoticePath
  if (/^\/us\/chats\/[\w-]+$/.test(link)) return link
  const chat = /^\/chats\/([\w-]+)$/.exec(link)
  /* У подрядчика переписка живёт в кабинете (`/vendor-app/chats`, фича 007):
     маршрут пары открывал ему экран с чужой навигацией (ревью 015). */
  if (chat) return vendor ? `/vendor-app/chats/${chat[1]}` : `/us/chats/${chat[1]}`
  /* У подрядчика экрана одной сделки нет — его сделки списком в кабинете.
     Раньше подрядчика вели на `/deal/{id}` пары, где ему показывалось
     «сделка не найдена» (аудит 2026-09-07, блок 8). */
  const deal = /^\/deal\/([\w-]+)$/.exec(link)
  if (deal) return vendor ? '/vendor-app/deals' : `/deal/${deal[1]}`
  if (link === '/guests') return vendor ? null : '/wedding/guests'
  if (link === '/checklist') return vendor ? null : '/wedding/checklist'
  if (link === '/dayx') return vendor ? '/vendor-app' : '/dayx'
  /* Перенос даты (`/wedding`) и обновления кабинета (`/vendor-app`) сервер
     шлёт с блока 2 — без перевода уведомление некуда было вести. */
  if (link === '/wedding') return vendor ? '/vendor-app' : '/wedding'
  if (link === '/vendor-app') return '/vendor-app'
  if (link === '/support' || link === '/support/moderation') return link
  /* 019: сервер называет смысл (`/vendor/offer-requests`), а UI кабинета
     живёт под единым префиксом `/vendor-app`. Пару в кабинет не пускаем. */
  if (link === '/vendor/offer-requests') return vendor ? '/vendor-app/offer-requests' : null
  const slot = /^\/wedding\/slot\/([\w-]+)$/.exec(link)
  if (slot) return `/wedding/slot/${slot[1]}`
  /* Решение по документам (`/vendor-app/verification`) и другие экраны
     кабинета сервер называет своими маршрутами — они и есть адреса. */
  if (/^\/vendor-app\/[\w/-]+$/.test(link)) return link
  // Консьерж подобрал варианты — в поиск, откуда заявка и ушла (ревью 015, V5).
  if (link === '/search') return vendor ? null : '/search'
  /* Фоновые задачи «после свадьбы» (план бэкенда §5,
     сверка планов 2026-09-18) называют разделы коротко, как `/guests`. */
  if (link === '/after') return vendor ? null : '/after'
  if (link === '/album') return vendor ? null : '/wedding/album'
  if (link === '/home') return vendor ? '/vendor-app' : '/home'
  /* `/deal` без идентификатора приходит от старых записей: конкретную сделку
     по нему не открыть, поэтому ведём в мозаику — там все сделки видны. */
  if (link === '/deal') return vendor ? '/vendor-app/deals' : '/wedding'
  return null
}
