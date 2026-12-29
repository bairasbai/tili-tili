import { api, ApiError, newIdempotencyKey, url } from './client'
import { safeGet, safeSet } from '../usePersist'
import type { ChatMessageEditInput } from './chats'
import { acceptGuestDayRead, guestDayGeneration, guestDayIsCurrent, guestDayTokenChanged, forgetGuestMainCopy, guestMainCopyFence, refuseGuestDay, rememberGuestDay,
  acceptGuestEventRead, guestEventIsCurrent, guestEventNamespace, guestEventReadTicket, refuseGuestEvent, rememberGuestEvent, trackGuestEventRead,
  guestEventStorageFence, reserveGuestRead, type GuestEventSelector, type GuestEventReadTicket } from '../guestDayOffline'

/*
 * Гость без аккаунта.
 *
 * Гость не входит в приложение и членом свадьбы не является: его опознаёт
 * персональный токен, полученный по ссылке из приглашения. Поэтому здесь свой
 * слой запросов — он ходит по путям `/rsvp/{token}` и `/join/{token}/…`,
 * которым заголовок `Authorization` не нужен и не помогает.
 *
 * Обмен происходит один раз: пара присылает одноразовый код, браузер меняет
 * его на токен, код гаснет. Повторный переход по той же ссылке отдаёт 410 —
 * и это не поломка, а защита: ссылка, попавшая в общий чат, не пустит второго.
 */

const TOKEN_KEY = 'tt_guest_token'

/** Токен этого гостя на этом устройстве. Null — ссылку ещё не открывали. */
export function guestToken(): string | null {
  return safeGet(TOKEN_KEY)
}

export function saveGuestToken(token: string | null): void {
  const previous = guestToken()
  safeSet(TOKEN_KEY, token ?? '')
  guestDayTokenChanged(previous, guestToken())
}

export interface GuestWedding {
  title?: string
  date?: string | null
  city?: { name?: string; region?: string }
  inviteText?: string
  inviteThemeId?: number
  venue?: string | null
}

/**
 * Обменять код из ссылки на постоянный токен гостя.
 *
 * Сервер допускает повтор после потери ответа в пределах окна обмена.
 * Экран сохраняет токен после проверки, что попытка всё ещё актуальна.
 */
export async function redeemInvite(shareCode: string): Promise<string> {
  const res = await api.get(url('/invite/{shareCode}', { shareCode }), { auth: false })
  const token = res?.guestToken
  if (typeof token !== 'string' || !token || token.trim() !== token) {
    throw new ApiError('http', 503, 'guest_token_missing', 'Сервер недоступен. Попробуйте позже')
  }
  return token
}

/** Страница гостя: имя, свадьба и его текущий ответ. */
function assertGuestReadCurrent(token: string, generation: number, active: boolean): void {
  if (active && !guestDayIsCurrent(token, generation)) throw new ApiError('http', 410, 'guest_link_changed', 'Ссылка больше не действует')
}

function assertGuestPermit(active: boolean, permit: ReturnType<typeof reserveGuestRead>): void {
  if (!active) return
  if (!permit) throw new ApiError('http', 503, 'guest_read_storage_unavailable', 'Не удалось проверить выбранную программу')
  if (!permit.current()) throw new ApiError('http', 410, 'guest_read_invalidated', 'Ссылка больше не действует')
}

function refuseGuestCopy(token: string, generation: number, error: unknown): void {
  if (error instanceof ApiError && error.code !== 'guest_read_invalidated'
    && [401, 403, 404, 410].includes(error.status) && guestDayIsCurrent(token, generation)) refuseGuestDay(token, error)
}

export async function getRsvp(token: string) {
  const generation = guestDayGeneration()
  const active = guestToken() === token
  const permit = active ? reserveGuestRead() : null
  try {
    const page = await api.get(url('/rsvp/{guestToken}', { guestToken: token }), { auth: false, assertCurrent: () => assertGuestReadCurrent(token, generation, active) })
    assertGuestPermit(active, permit)
    return page
  } catch (error) { refuseGuestCopy(token, generation, error); throw error }
  finally { permit?.release() }
}

export interface RsvpPrivateNotes {
  dietNote?: string | null
  childNeeds?: string | null
  accessibilityNeeds?: string | null
}

/** Еда и трансфер гостя — то, что он сам сообщает в RSVP. */
export interface RsvpExtra extends RsvpPrivateNotes {
  diet?: string | null
  transfer?: 'need' | 'own'
}

export interface FamilyRsvpMember extends RsvpPrivateNotes {
  guestId: string
  status?: 'yes' | 'no'
  diet?: string | null
  transfer?: 'need' | 'own' | null
}

/** 020: сохраняет только перечисленные поля конкретных участников. */
export async function sendFamilyRsvp(token: string, members: FamilyRsvpMember[], generation: number) {
  try {
    return await api.post(url('/rsvp/{guestToken}', { guestToken: token }), { members }, {
      auth: false, assertCurrent: () => assertGuestReadCurrent(token, generation, true),
    })
  } catch (error) {
    // A 404 on write may mean someone was removed from the family, rather than a dead link.
    if (error instanceof ApiError && [401, 410].includes(error.status)) refuseGuestCopy(token, generation, error)
    throw error
  }
}

/** Ответ гостя. `plusOne` — приедет ли он с парой; `extra` — еда и трансфер. */
export const sendRsvp = (token: string, status: 'yes' | 'no', plusOne?: boolean, comment?: string, extra: RsvpExtra = {}) =>
  api.post(url('/rsvp/{guestToken}', { guestToken: token }), {
    status,
    ...(plusOne !== undefined ? { plusOne } : {}),
    ...(comment ? { comment } : {}),
    ...(extra.diet !== undefined ? { diet: extra.diet } : {}),
    ...(extra.dietNote !== undefined ? { dietNote: extra.dietNote } : {}),
    ...(extra.childNeeds !== undefined ? { childNeeds: extra.childNeeds } : {}),
    ...(extra.accessibilityNeeds !== undefined ? { accessibilityNeeds: extra.accessibilityNeeds } : {}),
    ...(extra.transfer ? { transfer: extra.transfer } : {}),
  })

/** Отельные блоки, доступные гостю. */
export const getGuestHotels = (token: string) =>
  api.get(url('/join/{guestToken}/hotels', { guestToken: token }), { auth: false })

/*
 * Место в автобусе и номер в отеле занимаются атомарно: при переполнении
 * сервер отвечает 409. Ключ идемпотентности обязателен — без него повторное
 * нажатие на плохой связи занимает два места одному человеку.
 */
export const joinShuttle = (token: string, busId: string, guestId?: string) =>
  api.post(
    url('/join/{guestToken}/shuttle', { guestToken: token }),
    { busId, ...(guestId ? { guestId } : {}) },
    { idempotencyKey: newIdempotencyKey() },
  )

export const bookHotelRoom = (token: string, hotelId: string, expectedHotelId: string | null) =>
  api.post(url('/join/{guestToken}/hotels', { guestToken: token }), { hotelId, expectedHotelId },
    { auth: false, idempotencyKey: newIdempotencyKey() })

/** Выбор горячего в опросе меню. */
export const voteMenu = (token: string, optionId: string, guestId?: string) =>
  api.post(
    url('/join/{guestToken}/menu-vote', { guestToken: token }),
    { optionId, ...(guestId ? { guestId } : {}) },
  )

/** Маршруты трансфера и место, которое гость уже занял. */
export function getGuestShuttle(token: string) {
  const path = url('/join/{guestToken}/shuttle', { guestToken: token })
  return api.get(`${path}?includeTrips=true` as typeof path)
}

/** Опрос по горячему: вопрос, варианты и выбор самого гостя. */
export const getGuestMenu = (token: string) =>
  api.get(url('/join/{guestToken}/menu-vote', { guestToken: token }))

/** Кто работал на свадьбе: нужен, чтобы гость выбрал, кого оценивает. */
export const getGuestTeam = (token: string) =>
  api.get(url('/join/{guestToken}/team', { guestToken: token }), { auth: false })

/**
 * Отзыв гостя о подрядчике.
 *
 * Токен идёт параметром строки запроса — так описан этот путь в контракте
 * (у него нет заголовка авторизации вовсе). Один отзыв на подрядчика: повтор
 * редактирует прежний, а не заводит второй.
 */
export const sendGuestReview = (weddingId: string, token: string, vendorId: string, stars: number, text?: string) =>
  api.post(
    `${url('/weddings/{weddingId}/guest-reviews', { weddingId })}?guestToken=${encodeURIComponent(token)}` as '/weddings/{weddingId}/guest-reviews',
    { vendorId, stars, ...(text ? { text } : {}) },
    { auth: false },
  )

/*
 * День X глазами гостя (фича 009, контракт v0.32.0).
 *
 * Одним запросом всё, что нужно гостю в день свадьбы: программа (только блоки,
 * которые пара пометила «для гостей»), адрес и дресс-код, свой стол, свой
 * автобус с перевозчиком, координатор с телефоном и окно чата дня. Телефона
 * пары здесь нет — «звонить координатору, не жениху» (План §8.8). 410 —
 * ссылка отозвана.
 */
export async function getGuestDaySnapshot(token: string) {
  const generation = guestDayGeneration()
  const copyFence = guestMainCopyFence()
  const active = guestToken() === token
  const permit = active ? reserveGuestRead() : null
  try {
    const snapshot = await api.getSnapshot(url('/join/{guestToken}/day', { guestToken: token }), { auth: false, assertCurrent: () => assertGuestReadCurrent(token, generation, active) })
    assertGuestPermit(active, permit)
    acceptGuestDayRead(token, generation)
    if (snapshot.data.date !== null) {
      await rememberGuestDay(token, snapshot.data, snapshot.etag, generation,
        () => guestMainCopyFence() === copyFence && (!permit || permit.current()), permit?.key)
    }
    assertGuestReadCurrent(token, generation, active)
    assertGuestPermit(active, permit)
    if (snapshot.data.date === null && active && guestMainCopyFence() === copyFence) {
      forgetGuestMainCopy(snapshot.data.capturedAt)
    }
    return snapshot
  } catch (error) { refuseGuestCopy(token, generation, error); throw error }
  finally { permit?.release() }
}

/** Existing callers retain the body-only result. */
export const getGuestDay = async (token: string) => (await getGuestDaySnapshot(token)).data

/** Exact invited person and additional event; selectors are never access proof. */
export async function getGuestEventDaySnapshot(token: string, selector: GuestEventSelector,
  ticket: GuestEventReadTicket = guestEventReadTicket(token, selector), currentRead?: () => boolean) {
  selector = { eventId: selector.eventId.toLowerCase(), guestId: selector.guestId.toLowerCase() }
  const active = guestToken() === token
  const readOrder = active ? trackGuestEventRead(ticket) : null
  let namespace: string | null = null
  let fence: string | null | undefined
  const currentFence = () => fence === undefined || guestEventStorageFence(namespace) === fence
  const assertCurrent = () => {
    if ((active && !guestEventIsCurrent(ticket)) || !currentFence() || readOrder?.hasNewerAcceptance() || currentRead?.() === false)
      throw new ApiError('http', 410, 'guest_selection_changed', 'Выбранная программа изменилась')
  }
  if (ticket.token !== token || ticket.selector.eventId !== selector.eventId || ticket.selector.guestId !== selector.guestId)
    throw new ApiError('http', 502, 'guest_programme_mismatch', 'Не удалось проверить выбранную программу')
  assertCurrent()
  // A guest can close the tab as soon as a refusal arrives. Resolve the storage key before sending the request.
  if (active) {
    namespace = await guestEventNamespace(token, selector)
    fence = guestEventStorageFence(namespace)
  }
  const permit = active ? reserveGuestRead(namespace) : null
  try {
    assertCurrent()
    const path = url('/join/{guestToken}/day', { guestToken: token })
    // Transport ownership is global: a real link refusal still matters after navigation.
    // Successful data remains bound to the stricter selection/scope/store ticket below.
    const snapshot = await api.getSnapshot(`${path}?eventId=${encodeURIComponent(selector.eventId)}&guestId=${encodeURIComponent(selector.guestId)}` as typeof path,
      { auth: false, assertCurrent: () => assertGuestReadCurrent(token, ticket.generation, active) }).catch((error: unknown) => {
      if (error instanceof ApiError && active) {
        if ([401, 410].includes(error.status)) refuseGuestCopy(token, ticket.generation, error)
        else if ([403, 404].includes(error.status) && currentFence() && !readOrder?.hasNewerAcceptance()) {
          refuseGuestEvent(ticket, error, namespace)
        }
      }
      throw error
    })
    assertCurrent()
    assertGuestPermit(active, permit)
    const programme = snapshot.data.programme
    if (programme?.kind !== 'additional' || programme.eventId !== selector.eventId || programme.guestId !== selector.guestId
      || !Array.isArray(snapshot.data.timeline) || snapshot.data.timeline.some(block => Object.hasOwn(block, 'eventId') || block.forGuests !== true))
      throw new ApiError('http', 502, 'guest_programme_mismatch', 'Не удалось проверить выбранную программу')
    if (active) {
      readOrder?.markAccepted()
      acceptGuestEventRead(ticket)
      await rememberGuestEvent(ticket, snapshot.data, snapshot.etag,
        () => permit?.current() === true && currentFence() && currentRead?.() !== false, namespace, permit?.key)
      assertCurrent()
      assertGuestPermit(active, permit)
    }
    return snapshot
  } finally {
    permit?.release()
  }
}

/**
 * Хвост чата дня X по токену гостя — та же лента, что у пары и команды.
 * Вне окна (с 09:00 кануна по конец дня после свадьбы) сервер отвечает 423
 * `chat_closed_for_guests`, и его текст годится на экран как есть.
 */
export const getGuestDayMessages = (token: string, limit = 50) =>
  api.get(`${url('/join/{guestToken}/day-chat/messages', { guestToken: token })}?limit=${limit}` as '/join/{guestToken}/day-chat/messages', { auth: false })

export const getGuestDayMessageRevisions = (guestToken: string, ids: string[], signal?: AbortSignal) =>
  api.get(`${url('/join/{guestToken}/day-chat/messages', { guestToken })}?ids=${encodeURIComponent(ids.join(','))}` as '/join/{guestToken}/day-chat/messages', { auth: false, signal })

export const editGuestDayMessage = (guestToken: string, messageId: string, body: ChatMessageEditInput, signal?: AbortSignal) =>
  api.patch(url('/join/{guestToken}/day-chat/messages/{messageId}', { guestToken, messageId }), body, { auth: false, signal })

/** Реплика гостя в общий чат дня: сервер подписывает её именем гостя (`guestName`). */
export const postGuestDayMessage = (token: string, text: string) =>
  api.post(url('/join/{guestToken}/day-chat/messages', { guestToken: token }), { text }, { auth: false })
