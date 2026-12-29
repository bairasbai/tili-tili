import { api, newIdempotencyKey, url, type EventWriteOptions } from './client'
import type { components, paths } from './schema'

/*
 * Запись данных свадьбы: чек-лист, гости, бюджет, столы, тайминг.
 *
 * Всё это правит общий на всю пару список, а не настройку устройства: галочку
 * ставит один, а видят оба. Поэтому после каждой записи экран перечитывает
 * список с сервера, а не подкручивает свою копию — иначе на втором телефоне
 * останется старое, и разойдётся оно молча.
 *
 * Статьи бюджета используют один ключ на попытку, чтобы повтор не удвоил сумму.
 */

/* ── Чек-лист ── */

export type TaskDraft = components['schemas']['TaskCreate']
export type TaskPatch = components['schemas']['TaskPatch']

export const addTask = (weddingId: string, draft: TaskDraft) =>
  api.post(url('/weddings/{weddingId}/tasks', { weddingId }), draft)

export const patchTask = (weddingId: string, taskId: string, patch: TaskPatch, options?: { assertCurrent?: () => void }) =>
  api.patch(url('/weddings/{weddingId}/tasks/{taskId}', { weddingId, taskId }), patch, options)

export const setTaskApplicability = (weddingId: string, taskId: string, value: components['schemas']['TaskApplicabilityWrite']) =>
  api.put(url('/weddings/{weddingId}/tasks/{taskId}/applicability', { weddingId, taskId }), value)

export const setTaskDone = (weddingId: string, taskId: string, done: boolean, options?: { assertCurrent?: () => void }) =>
  patchTask(weddingId, taskId, { done }, options)

export const deleteTask = (weddingId: string, taskId: string) =>
  api.delete(url('/weddings/{weddingId}/tasks/{taskId}', { weddingId, taskId }))

/**
 * Переименовать задачу (фича 008, деталь задачи).
 *
 * `PATCH { title }` в контракте был с самого начала, а экран умел только
 * ставить галочку: опечатка в своей задаче жила до удаления. Шаблонные
 * задачи сервер переименовывать тоже даёт — удалять их нельзя (409
 * `system_task`), поэтому у них «Переименовать» есть, а «Удалить» нет.
 */
export const renameTask = (weddingId: string, taskId: string, title: string) =>
  patchTask(weddingId, taskId, { title })

/* ── Гости ── */

export interface GuestDraft {
  name: string
  plusOne?: boolean
  members?: { name: string }[]
  group?: string
  /** E.164 (`+7…`) — для SMS-напоминаний; вводит пара. */
  phone?: string
}

export const addGuest = (weddingId: string, draft: GuestDraft) =>
  api.post(url('/weddings/{weddingId}/guests', { weddingId }), {
    name: draft.name,
    ...(draft.plusOne !== undefined ? { plusOne: draft.plusOne } : {}),
    ...(draft.members?.length ? { members: draft.members } : {}),
    ...(draft.group ? { group: draft.group } : {}),
    /* Телефон — для SMS-напоминания молчащим (`POST …/guests/remind`):
       без него у кнопки «Напомнить» не было ни одного адресата. */
    ...(draft.phone ? { phone: draft.phone } : {}),
  })

/**
 * Правка гостя. `tableId: null` — снять с места за столом.
 *
 * Снятое значение уходит именно как `null`: пропущенное поле сервер читает как
 * «не трогать», и гость остался бы сидеть за столом, с которого его убрали.
 */
export const patchGuest = (
  weddingId: string,
  guestId: string,
  patch: { name?: string; plusOne?: boolean; status?: 'yes' | 'no' | 'pending'; tableId?: string | null; expectedTableId?: string | null; phone?: string | null },
  options?: { assertCurrent?: () => void },
) => api.patch(url('/weddings/{weddingId}/guests/{guestId}', { weddingId, guestId }), patch, options)

export const deleteGuest = (weddingId: string, guestId: string) =>
  api.delete(url('/weddings/{weddingId}/guests/{guestId}', { weddingId, guestId }))

/** Добавить отдельную персону в уже существующее семейное приглашение. */
export const addGuestMember = (weddingId: string, primaryGuestId: string, name: string) =>
  api.post(
    url('/weddings/{weddingId}/guests/{guestId}/members', { weddingId, guestId: primaryGuestId }),
    { name },
  )


/** Одна строка вставленного списка гостей — уже разобранная экраном (`lib/guestsImport.ts`). */
export type GuestImportRow = { name: string; phone?: string; plusOne?: boolean; members?: { name: string }[]; group?: string }

/**
 * Завести гостей списком (контракт v0.31.0, фича 008).
 *
 * Один запрос на весь список, до 300 строк: сервер заводит их одной
 * транзакцией под замком свадьбы, сам приводит телефон к `+7…` и сам решает,
 * что дубликат — по имени без регистра и пробелов или по телефону, с уже
 * заведёнными гостями и с более ранней строкой того же списка. Пропущенные
 * приходят в `skipped` с причиной; итог на экране — только из этого ответа,
 * не из предпросмотра (инвариант §5.13).
 */
export const importGuests = (weddingId: string, guests: GuestImportRow[], options?: { assertCurrent?: () => void }) =>
  api.post(url('/weddings/{weddingId}/guests/import', { weddingId }), { guests }, options)

/* ── Бюджет ── */

/** Своя статья расхода. Сумма — в копейках, как её хранит сервер. */
export const addBudgetItem = (weddingId: string, title: string, amount: number, categoryId: string,
  linkedDealId: string, idempotencyKey: string, assertCurrent: () => void) =>
  api.post(url('/weddings/{weddingId}/budget/items', { weddingId }), {
    title,
    amount: { amount, currency: 'RUB' },
    categoryId,
    ...(linkedDealId ? { linkedDealId } : {}),
  }, { idempotencyKey, assertCurrent })

export const setBudgetItemDealLink = (weddingId: string, itemId: string,
  body: components['schemas']['BudgetDealLinkWrite'], assertCurrent: () => void) =>
  api.put(url('/weddings/{weddingId}/budget/items/{itemId}/deal-link', { weddingId, itemId }), body, { assertCurrent })

export const deleteBudgetItem = (weddingId: string, itemId: string) =>
  api.delete(url('/weddings/{weddingId}/budget/items/{itemId}', { weddingId, itemId }))

/* ── Столы ── */

export const getTables = (weddingId: string, options?: { assertCurrent?: () => void }) =>
  api.get(url('/weddings/{weddingId}/tables', { weddingId }), options)

export const importSeatingHall = (
  weddingId: string,
  body: { vendorId: string; hallId: string; version: number },
  options: { idempotencyKey: string; assertCurrent: () => void },
) => api.post(url('/weddings/{weddingId}/tables/import-hall-plan', { weddingId }), body, options)

/** Стол. Поле вместимости в контракте называется `capacity`, не `seats`. */
export const addTable = (weddingId: string, name: string, capacity: number) =>
  api.post(url('/weddings/{weddingId}/tables', { weddingId }), { name, capacity })

/**
 * Переименовать стол или сменить вместимость (контракт v0.29.0, фича 005).
 *
 * До этого промах по «Добавить стол» жил в рассадке навсегда: ни переименовать,
 * ни убрать. Вместимость меньше числа уже посаженных — 409 `table_full`,
 * текст сервера показывается под кнопкой.
 */
export const patchTable = (weddingId: string, tableId: string, patch: { name?: string; capacity?: number }) =>
  api.patch(url('/weddings/{weddingId}/tables/{tableId}', { weddingId, tableId }), patch)

/** Удалить стол: гости с него уходят в «без стола» на сервере. */
export const deleteTable = (weddingId: string, tableId: string) =>
  api.delete(url('/weddings/{weddingId}/tables/{tableId}', { weddingId, tableId }))

/* ── Тайминг ── */

export type TimelineReference = { kind: 'member' | 'guest' | 'deal'; id: string }
export interface TimelineDraft {
  id?: string
  eventId?: string
  name: string
  startsAt: string
  endsAt?: string
  who?: string
  location?: string
  icon?: string
  outdoor?: boolean
  durationMinutes?: number | null
  fixed?: boolean
  travelMinutes?: number
  bufferMinutes?: number
  dependsOn?: string[]
  responsible?: TimelineReference | null
  participants?: TimelineReference[]
  /**
   * Видят ли блок гости в день X (`TimelineEvent.forGuests`, контракт
   * v0.32.0, фича 009). Обязательное, а не `?`: тайминг пишется списком
   * целиком, и блок без поля сервер вернул бы к умолчанию «виден» — снятая
   * галочка у «Сборов невесты» воскресала бы при следующей правке соседа.
   */
  forGuests: boolean
}

export function toTimelineDraft(e: components['schemas']['TimelineEvent']): TimelineDraft {
  return {
    id: e.id, name: e.name, startsAt: e.startsAt ?? '',
    ...(e.eventId !== undefined ? { eventId: e.eventId } : {}),
    ...(e.endsAt ? { endsAt: e.endsAt } : {}), ...(e.who ? { who: e.who } : {}),
    ...(e.location ? { location: e.location } : {}), ...(e.icon ? { icon: e.icon } : {}),
    outdoor: e.outdoor ?? false, forGuests: e.forGuests ?? true,
    durationMinutes: e.durationMinutes ?? null, fixed: e.fixed ?? false,
    travelMinutes: e.travelMinutes ?? 0, bufferMinutes: e.bufferMinutes ?? 0,
    dependsOn: e.dependsOn ?? [], responsible: e.responsible ?? null, participants: e.participants ?? [],
  }
}

/**
 * Заменить тайминг целиком.
 *
 * Контракт умеет только замену списком: отдельного пути «сдвинуть один блок»
 * нет, есть общий сдвиг (`/timeline/shift`). Поэтому экран отправляет весь
 * список — и обязан отправлять его полным, иначе пропущенные блоки исчезнут.
 */
export const putTimeline = (weddingId: string, events: TimelineDraft[], version: string) =>
  api.putSnapshot(url('/weddings/{weddingId}/timeline', { weddingId }), events, { ifMatch: version })

/**
 * Автоплан дня по забронированной команде.
 *
 * Возвращает предпросмотр и список конфликтов, но ничего не применяет —
 * применение это отдельный `putTimeline`.
 */
export const autogenTimeline = (weddingId: string) =>
  api.postSnapshot(url('/weddings/{weddingId}/timeline/autogen', { weddingId }))

/* ── Логистика ── */

/**
 * Маршрут для гостей. `dealId` — сделка с перевозчиком из слота «Транспорт»
 * (контракт v0.30.0, фича 006): по ней сервер подписывает маршрут именем
 * перевозчика и шлёт ему заметку. Без перевозчика поле не уходит вовсе —
 * у нового маршрута снимать нечего.
 */
export type ShuttleTripFields = components['schemas']['ShuttleTripFields']
type ShuttleTripSession = Pick<EventWriteOptions, 'assertCurrent'>
export const addBus = (weddingId: string, name: string, from: string, time: string, seats: number,
  dealId?: string | null, trip?: ShuttleTripFields, options?: ShuttleTripSession) =>
  api.post(url('/weddings/{weddingId}/logistics/buses', { weddingId }), {
    name,
    ...(from ? { from } : {}),
    ...(time ? { time } : {}),
    seats,
    ...(dealId ? { dealId } : {}),
    ...trip,
  }, options)

/**
 * Правка маршрута (контракт v0.30.0, фича 006).
 *
 * До этого маршрут можно было только завести и удалить — опечатка во времени
 * стоила записей гостей. Мест меньше занятых персон — 409 `bus_full`, сделка
 * не из слота «Транспорт» — 422 `not_transport`, отменённая — 409
 * `deal_cancelled`; текст сервера показывается под «Сохранить». Снятый
 * перевозчик уходит именно `null`: пропущенное поле сервер читает как «не
 * трогать» (инвариант §5.3).
 */
export const patchBus = (
  weddingId: string,
  busId: string,
  /* `from`/`time` — `null` снимает (контракт: nullable, R-17), пропуск оставляет прежнее. */
  patch: ShuttleTripFields & { name?: string; from?: string | null; time?: string | null; seats?: number; dealId?: string | null },
  options?: ShuttleTripSession,
) => api.patch(url('/weddings/{weddingId}/logistics/buses/{busId}', { weddingId, busId }), patch, options)

export const deleteBus = (weddingId: string, busId: string, options?: ShuttleTripSession) =>
  api.delete(url('/weddings/{weddingId}/logistics/buses/{busId}', { weddingId, busId }), options)

export const addHotel = (weddingId: string, name: string, rooms: number, price?: number, deadline?: string, promo?: string) =>
  api.post(url('/weddings/{weddingId}/logistics/hotels', { weddingId }), {
    name,
    rooms,
    ...(price != null ? { price: { amount: price, currency: 'RUB' } } : {}),
    ...(deadline ? { deadline } : {}),
    ...(promo ? { promo } : {}),
  })

export const deleteHotel = (weddingId: string, hotelId: string) =>
  api.delete(url('/weddings/{weddingId}/logistics/hotels/{hotelId}', { weddingId, hotelId }))

/**
 * Чем кончилась рассылка (ответ `broadcast` на сервере, статус 202).
 *
 * Два числа, а не одно: `recipients` — скольких гостей касается рассылка,
 * `notified` — скольким членам команды ушло уведомление в приложении. Гостям
 * не доставляется ничего: аккаунта у них нет, SMS и почта не подключены
 * (хвост владельца), а таблицу `broadcasts` не читает ни одна задача. Экран
 * обязан говорить ровно это (ревью D3-06, R-172). `debounced` — повтор в
 * окне 30 секунд, команде второй раз не писали.
 *
 * С контракта v0.29.0 тело 202 описано схемой `BroadcastResult` — тип берётся
 * оттуда, а не называется руками (фича 005).
 */
export type BroadcastResult = components['schemas']['BroadcastResult']

/** Сообщить команде о точках сбора: уведомление в приложении, гостям — нет. */
export const notifyPickup = (weddingId: string, options?: ShuttleTripSession) =>
  api.post(url('/weddings/{weddingId}/logistics/notify-pickup', { weddingId }), {}, { ...options, idempotencyKey: newIdempotencyKey() })

/* ── Опрос по меню ── */

type MenuPollWrite = components['schemas']['MenuPollWrite']

/** Опрос заменяется целиком: отдельного пути «добавить вариант» контракт не знает. */
export const putMenuPoll = (weddingId: string, body: MenuPollWrite, assertCurrent: () => void) =>
  api.put(url('/weddings/{weddingId}/menu-poll', { weddingId }), body, { assertCurrent })

/** Напомнить о меню: уведомление команде в приложении, гостям — нет (см. `BroadcastResult`). */
export const remindMenuPoll = (weddingId: string, assertCurrent: () => void) =>
  api.post(url('/weddings/{weddingId}/menu-poll/remind', { weddingId }), {}, { idempotencyKey: newIdempotencyKey(), assertCurrent })

/* ── Договоры ── */

/**
 * Оформить договор по сделке из шаблона сервера.
 *
 * Стороны, дату, сумму и город подставляет сервер; в `fields` уходят ФИО
 * сторон (обязательны — без них 422 `fields_missing`) и паспортные данные.
 * По незабронированной сделке — 409 `not_booked`, команде свадьбы — 403.
 * Документ ложится в `GET /weddings/{id}/documents` черновиком новой версии.
 */
export const createContract = (dealId: string, templateCode: string, fields: Readonly<Record<string, string>>,
  { idempotencyKey = newIdempotencyKey(), assertCurrent }: Pick<EventWriteOptions, 'idempotencyKey' | 'assertCurrent'> = {}) =>
  api.post(url('/deals/{dealId}/contract', { dealId }), { templateCode, fields }, { idempotencyKey, assertCurrent })

/** Одноразовая ссылка-приглашение конкретному гостю. */
export const guestInviteLink = (weddingId: string, guestId: string, options?: { assertCurrent?: () => void }) =>
  api.post(url('/weddings/{weddingId}/guests/{guestId}/invite-link', { weddingId, guestId }), {}, options) as Promise<{ url?: string; expiresAt?: string } | undefined>

/**
 * Напомнить тем, кто не ответил на приглашение.
 *
 * Одно СМС каждому молчащему с телефоном — раньше пара обходила список руками.
 * Гостю, чья личная ссылка уже открыта, отсюда не пишут: новая ссылка гасит
 * его токен и уводит за собой всё, что он выбрал (§9). Сервер называет такие
 * случаи отдельным числом, а не прячет их в «отправлено».
 */
export const remindGuests = (weddingId: string) =>
  api.post(url('/weddings/{weddingId}/guests/remind', { weddingId }), {})

/**
 * Ответ на «+15 мин» и план Б (контракт v0.29.0, фича 005).
 *
 * `guestsAffected` — скольких ответивших «да» гостей касается сдвиг: им
 * сообщает команда, канала до гостей нет. Прежнее `notifiedGuests` — всегда
 * ноль (D4-18), экран его не читает.
 */
export type DayXBroadcast = components['schemas']['DayXBroadcast']

/**
 * Preview captures the selected scope and exact version. Confirmation/retry
 * reuses that preview token, ETag and one idempotency key for the same command.
 */
export type TimelineShiftScope = components['schemas']['TimelineShiftScope']
export type TimelineShiftPreview = components['schemas']['TimelineShiftPreview']
export const previewTimelineShift = (weddingId: string, scope: TimelineShiftScope, minutes: number) =>
  api.postSnapshot(url('/weddings/{weddingId}/timeline/shift/preview', { weddingId }), { scope, minutes })
export const shiftTimeline = (weddingId: string, previewToken: string, version: string, idempotencyKey: string) =>
  api.postSnapshot(url('/weddings/{weddingId}/timeline/shift', { weddingId }), { previewToken }, { ifMatch: version, idempotencyKey })

/**
 * Включить запасной сценарий: сценарий фиксируется, команда получает
 * уведомление. Тоже было тумблером в браузере. Ответ — `DayXBroadcast`
 * (v0.29.0): кого касается, чтобы команда сообщила гостям сама.
 */
export type PlanBScenario = components['schemas']['PlanBScenario']
export type PlanBPreview = components['schemas']['PlanBPreview']
const PLAN_B_SETTINGS = '/weddings/{weddingId}/planb/scenarios/{scenario}'
export type PlanBSettings = components['schemas']['PlanBScenarioResult']['plan']
export type PlanBSettingsInput = paths[typeof PLAN_B_SETTINGS]['put']['requestBody']['content']['application/json']
export const getPlanBSettings = (weddingId: string, scenario: PlanBScenario, assertCurrent: () => void) =>
  api.get(url(PLAN_B_SETTINGS, { weddingId, scenario }), { assertCurrent })
export const savePlanBSettings = (weddingId: string, scenario: PlanBScenario, plan: PlanBSettingsInput, assertCurrent: () => void) =>
  api.put(url(PLAN_B_SETTINGS, { weddingId, scenario }), plan, { assertCurrent })
export const previewPlanB = (weddingId: string, scenario: PlanBScenario, assertCurrent: () => void) =>
  api.post(url('/weddings/{weddingId}/planb/preview', { weddingId }), { scenario }, { assertCurrent })
export const setPlanBGuestAddress = (weddingId: string, activationId: string, visible: boolean, assertCurrent: () => void) =>
  api.post(url('/weddings/{weddingId}/planb/guest-address', { weddingId }), { activationId, visible }, { assertCurrent })
export const activatePlanB = (weddingId: string, scenario: PlanBScenario, previewToken: string,
  idempotencyKey: string, assertCurrent: () => void, inAppRecipientIds?: string[], urgentEventId?: string) =>
  api.post(url('/weddings/{weddingId}/planb/activate', { weddingId }),
    { scenario, previewToken, ...(inAppRecipientIds === undefined ? {} : { inAppRecipientIds }),
      ...(urgentEventId === undefined ? {} : { urgentEventId }) }, { idempotencyKey, assertCurrent })

const DAYX_COORDINATION = '/weddings/{weddingId}/dayx/coordination'
const DAYX_PERFORMER = '/weddings/{weddingId}/dayx/coordination/{dealId}'
export type DayXPerformer = components['schemas']['DayXPerformer']
export type DayXPerformerUpdate = components['schemas']['DayXPerformerUpdate']
export const getDayXCoordination = (weddingId: string, assertCurrent: () => void) =>
  api.get(url(DAYX_COORDINATION, { weddingId }), { assertCurrent })
export const updateDayXPerformer = (weddingId: string, dealId: string, body: DayXPerformerUpdate, assertCurrent: () => void) =>
  api.patch(url(DAYX_PERFORMER, { weddingId, dealId }), body, { assertCurrent })

export const setBudgetReserve = (weddingId: string, reserveBps: number, version: number) =>
  api.patch(url('/weddings/{weddingId}/budget/settings', { weddingId }), { reserveBps, version })
export const setBudgetCategoryLimit = (weddingId: string, categoryId: string, amount: { amount: number; currency: 'RUB' }, version: number) =>
  api.put(url('/weddings/{weddingId}/budget/categories/{categoryId}/limit', { weddingId, categoryId }), { amount, version })
export const resetBudgetCategoryLimit = (weddingId: string, categoryId: string, version: number) =>
  api.patch(url('/weddings/{weddingId}/budget/categories/{categoryId}/limit', { weddingId, categoryId }), { reset: true, version })
