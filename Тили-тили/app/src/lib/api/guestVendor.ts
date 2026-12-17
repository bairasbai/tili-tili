import { api, url } from './client'
import type { ChatMessageEditInput } from './chats'

/*
 * Свой подрядчик слота — без регистрации, по ссылке из приглашения.
 *
 * Пара приглашает уже знакомого им подрядчика в свой слот отдельной ссылкой
 * (`POST /weddings/{weddingId}/slots/{slotId}/external/invite`, `Wedding.tsx`,
 * карточка «Пригласить в приложение»). Подрядчик открывает её без аккаунта —
 * его опознаёт токен в самой ссылке, как гостя. Экран (`pages/GuestVendor.tsx`)
 * видит только дату свадьбы, свой слот, назначенную программу и чат с парой
 * (план §11) — ни гостей, ни бюджета, ни остальной команды здесь нет.
 */

const linkScope = (signal?: AbortSignal) => ({
  auth: false as const,
  signal,
  // A previous view must not publish a refusal into a newer view of the same link.
  assertCurrent: () => signal?.throwIfAborted(),
})

/** Кабинет гостя-подрядчика: дата свадьбы, слот, срок мягкой брони, тайминг дня. 410 — ссылка истекла или отозвана. */
export const getGuestVendor = (token: string, signal?: AbortSignal) =>
  api.get(url('/guest-vendor/{token}', { token }), linkScope(signal))

export const getExternalProgram = (token: string, signal?: AbortSignal) =>
  api.getSnapshot(url('/guest-vendor/{token}/timeline', { token }), linkScope(signal))

export const acknowledgeExternalProgram = (token: string, readToken: string, etag: string, signal?: AbortSignal) =>
  api.post(url('/guest-vendor/{token}/timeline/ack', { token }), { readToken }, { ...linkScope(signal), ifMatch: etag })

/** Переписка своего подрядчика с парой; `cursor` — курсор следующей страницы (контракт: `nextCursor`). */
export const getGuestVendorMessages = (token: string, cursor?: string, signal?: AbortSignal) =>
  api.get(`${url('/guest-vendor/{token}/messages', { token })}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}` as '/guest-vendor/{token}/messages', linkScope(signal))

export const getGuestVendorMessageRevisions = (token: string, ids: string[], signal?: AbortSignal) =>
  api.get(`${url('/guest-vendor/{token}/messages', { token })}?ids=${encodeURIComponent(ids.join(','))}` as '/guest-vendor/{token}/messages', linkScope(signal))

export const editGuestVendorMessage = (token: string, messageId: string, body: ChatMessageEditInput, signal?: AbortSignal) =>
  api.patch(url('/guest-vendor/{token}/messages/{messageId}', { token, messageId }), body, linkScope(signal))

/** Повтор одной отправки возвращает прежнюю квитанцию. */
export const postGuestVendorMessage = (token: string, text: string, idempotencyKey: string, signal: AbortSignal) =>
  api.post(url('/guest-vendor/{token}/messages', { token }), { text }, { ...linkScope(signal), idempotencyKey })
