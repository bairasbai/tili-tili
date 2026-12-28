import { taskRoutes } from './tasks.js'
import { familyHasLodging, guestLodging, hotelInventoryFull, isHotelInventoryFull, lodgingRoutes } from './lodging.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { AppError, conflict, gone, notFound, unauthorized, validationFailed } from '../errors.js'
import { isCheckViolation, type Queryable } from '../plugins/db.js'
import { UUID_ID, uuidv7, isUuid } from '../ids.js'
import { buildPage, encodeCursor, parsePageQuery } from '../pagination.js'
import { withIdempotency } from '../deals/idempotency.js'
import { guestByToken, lockGuestInvitation, lockGuestInvitationForPartyWrite, readGuestToken, type GuestCaller } from '../guests/access.js'
import { albumCardScope, albumPhotoDto } from '../media/service.js'
import { assertServicePlanAccess, requiresWeddingPlan } from '../service-plans/access.js'
import { lockScope as lockServicePlanScope } from '../service-plans/orders.js'
import { messagePage, notifyOthers, toMessage } from './chats.js'
import { editChatMessage, editMessageSchema, messageEditFields, parseMessageIds, type EditMessageInput } from '../chats/edit.js'
import { lockWeddingNotificationAudience, notifyWedding } from '../notify/notify.js'
import { noteVendorUpdate } from '../vendor/updates.js'
import { plural } from '../text/plural.js'
import { assertRealDate, isRealDate } from '../wedding/dates.js'
import { bookTrip, declineTrip, normalizeTrip, shuttleMembers, teamTripPassengers, tripDeadline, tripProperties, type TripDirection, type TripWrite } from '../wedding/shuttle.js'
import type { VenueArrival } from '../wedding/arrival.js'
import { guestPickupNotices, recordPickupNotices } from '../wedding/shuttle-notices.js'
import { guestTripChanges, requestTripChange, resolveTripChange, teamTripChanges, type ChangeDecision, type TripChange } from '../wedding/shuttle-changes.js'
import { COMMITTED, type DealState } from '../deals/state.js'
import { expectedTimelineVersion, lockTimeline, lockTimelineForRequest, sendTimelineVersion, setTimelineActor, timelineETag } from '../timeline/version.js'
import { assertSeatingToken, lockGuestReadAccess, lockSeatingAccess } from '../wedding/access.js'
import { readMenuPoll } from '../wedding/menu.js'
import { ref } from '../contract/schemas.generated.js'
import type { components } from '../contract/api.generated.js'
import { readWeddingCompletion } from '../wedding/completion.js'
import { loadBanquetMenuSummary } from '../wedding/banquet-menu.js'
import { listVenueBanquetBookings } from '../orders/banquet-menu.js'
import { guestReviewTeam } from '../reviews/guest-team.js'
import { planningProperties, prepareTimelinePlanning, readTimelinePlanning, replaceTimelineRelations, type TimelinePlanning } from '../timeline/planning.js'

/** Повтор рассылки в это окно считается тем же нажатием. */
const DEBOUNCE_SECONDS = 30

/* Замок на пару «свадьба + действие» для дебаунса рассылки (класс R-271):
 * строки, которую можно запереть, ещё нет — именно её отсутствие и проверяется. */
const BROADCAST_LOCK = 4_210_004

const MONEY_MAX = Number.MAX_SAFE_INTEGER

/** Дата-время тайминга: `2027-06-14T09:00:00.000Z` или со смещением `+03:00`. */
const ISO_MOMENT = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/

/**
 * Момент тайминга с проверкой до базы.
 *
 * Схема тела знала только `type: string`, и «вчера» или 30 февраля доходили
 * до `$5::timestamptz` — PostgreSQL роняет такой запрос, человек получает
 * 500, в журнал летит ложная авария (D2-12, класс R-103/ERR-0088).
 * Календарность даты проверяет общий помощник (`isRealDate`), остальное —
 * `Date.parse`: одного его мало, V8 читает 30 февраля как 2 марта.
 *
 * Пустая строка — «время ещё не назначено»: так экран возвращает `null`,
 * полученный из GET (`startsAt: e.startsAt ?? ''`), и до этой проверки такой
 * блок тоже падал в 500 при любом сохранении тайминга без даты свадьбы.
 */
function momentOrNull(value: string | null | undefined, field: string): string | null {
  if (value === null || value === undefined || value === '') return null
  const m = ISO_MOMENT.exec(value)
  if (!m || !isRealDate(m[1]!) || Number.isNaN(Date.parse(value))) {
    throw validationFailed({ [field]: 'ожидается дата-время вида 2027-06-14T09:00:00Z' })
  }
  return value
}

/**
 * Сделка перевозчика, к которой пара привязывает маршрут (фича 006).
 *
 * Перевозчик в системе — подрядчик: сделка в слоте «Транспорт». Маршрут может
 * ссылаться только на сделку ЭТОЙ свадьбы (чужой `dealId` — 422, как любое
 * негодное поле: 404 здесь выдал бы перебором, какие сделки существуют), в
 * слоте категории `transport` (свой перевозчик, заведённый в «Прочее», не
 * годится — 422 `not_transport` с подсказкой, куда его завести) и живую:
 * отменённая — 409 `deal_cancelled`, а кандидат или переговоры — 409
 * `deal_not_booked` (фича 014, A3): маршрут «везёт перевозчик X» — обещание
 * гостям, и давать его за подрядчика, который ещё ничего не подтвердил,
 * нельзя (R-174). Категория и принадлежность — кросс-табличные, CHECK их
 * не выразить.
 *
 * Общая для `POST` и `PATCH …/logistics/buses`; живёт на уровне модуля, а не
 * внутри обработчика: правило одно, а дверей две.
 */
async function carrierDeal(db: Queryable, weddingId: string, dealId: string): Promise<void> {
  /* Строка сделки под замком: параллельная отмена (`PATCH /deals` →
   * `detachBusRoutes`) иначе проходила между проверкой и записью маршрута,
   * и маршрут оставался с отменённой сделкой (ревью 015). */
  const { rows } = await db.query<{ category_id: string; state: string }>(
    `select s.category_id, d.state from deals d join slots s on s.id = d.slot_id
      where d.id = $1 and d.wedding_id = $2 for update of d`,
    [dealId, weddingId],
  )
  if (rows.length === 0) throw validationFailed({ dealId: 'сделка не найдена в этой свадьбе' })
  if (rows[0]!.category_id !== 'transport') {
    throw new AppError(
      422,
      'not_transport',
      'Перевозчик заводится в слоте «Транспорт» — свяжите маршрут с транспортной сделкой',
      { dealId: 'сделка не в слоте «Транспорт»' },
    )
  }
  if (rows[0]!.state === 'cancelled') {
    throw conflict('deal_cancelled', 'Сделка с перевозчиком отменена — выберите другую или оставьте маршрут без перевозчика')
  }
  if (!COMMITTED.includes(rows[0]!.state as DealState)) {
    throw conflict('deal_not_booked', 'Перевозчик ещё не забронирован — сначала подтвердите сделку, потом привяжите маршрут')
  }
}

/**
 * Гость дня X — по той же ссылке, что и остальные `/join/{t}/…` (фича 009).
 *
 * Мёртвая ссылка здесь — 410, а не 401 (контракт v0.32.0, как у
 * `/guest-vendor/{token}`): ссылка была и отозвана или истекла, и экрану
 * гостя нужно «попросите пару прислать новую», а не приглашение войти.
 * Ответ на «нет такого токена» и «свадьба отменена» один и тот же — по коду
 * не должно быть видно, существовал ли токен (как в `guestByToken`).
 */
const guestDayLinkGone = () => gone('Ссылка недействительна: отозвана или истекла — попросите пару прислать новую')

async function guestOfDay(db: Queryable, token: string, pin = false): Promise<GuestCaller> {
  try {
    return await (pin ? lockGuestInvitation(db, token) : guestByToken(db, token))
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 401) {
      throw guestDayLinkGone()
    }
    throw error
  }
}

export async function dayRoutes(app: FastifyInstance): Promise<void> {
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }

  await taskRoutes(app)
  await lodgingRoutes(app)

  /* ── тайминг ──────────────────────────────────────────────────────── */
  interface EventRow {
    id: string
    name: string
    location: string | null
    starts_at: Date | null
    ends_at: Date | null
    who: string | null
    icon: string | null
    outdoor: boolean
    for_guests: boolean
  }
  /* Одни колонки на все чтения тайминга: список, ответ `PUT`, автоплан. Пока
   * их перечисляли в каждом запросе, новая колонка (`for_guests`, фича 009)
   * означала бы четыре правки — и одна забытая отдавала бы блок без признака. */
  const EVENT_COLUMNS = 'id, name, location, starts_at, ends_at, who, icon, outdoor, for_guests'
  const toEvent = (r: EventRow) => ({
    id: r.id,
    name: r.name,
    location: r.location,
    startsAt: r.starts_at?.toISOString() ?? null,
    endsAt: r.ends_at?.toISOString() ?? null,
    who: r.who,
    icon: r.icon,
    outdoor: r.outdoor,
    /* Видят ли блок гости в день X (`GET /join/{t}/day`, фича 009). Признак
     * хранит база и по умолчанию ставит «да»: программа праздника — норма,
     * «сборы невесты» пара снимает галочкой. */
    forGuests: r.for_guests,
  })

  app.get('/weddings/:weddingId/timeline', async (request, reply) => {
    return db().tx(async client => {
      await lockGuestReadAccess(client, request)
      const weddingId = request.member!.weddingId
      const snapshot = await lockTimelineForRequest(client, request, false)
      const { rows } = await client.query<EventRow>(
        `select ${EVENT_COLUMNS} from timeline_events where wedding_id = $1 order by sort, starts_at`,
        [weddingId],
      )
      sendTimelineVersion(reply, snapshot)
      const planning = await readTimelinePlanning(client, weddingId)
      await assertSeatingToken(request)
      return rows.map(r => ({ ...toEvent(r), ...planning.get(r.id)! }))
    })
  })

  app.put(
    '/weddings/:weddingId/timeline',
    {
      schema: {
        body: {
          type: 'array',
          maxItems: 60,
          items: {
            type: 'object',
            required: ['name'],
            additionalProperties: false,
            properties: {
              id: UUID_ID,
              name: { type: 'string', minLength: 1, maxLength: 200 },
              location: { type: 'string', nullable: true, maxLength: 300 },
              startsAt: { type: 'string', nullable: true },
              endsAt: { type: 'string', nullable: true },
              who: { type: 'string', nullable: true, maxLength: 300 },
              icon: { type: 'string', nullable: true, maxLength: 16 },
              outdoor: { type: 'boolean', default: false },
              // Пропущено — виден: как у колонки в базе и у блока без галочки.
              forGuests: { type: 'boolean', default: true },
              ...planningProperties,
            },
          },
        },
      },
    },
    async (request, reply) => {
      const weddingId = request.member!.weddingId
      const events = request.body as ({
        id?: string
        name: string
        location?: string | null
        startsAt?: string | null
        endsAt?: string | null
        who?: string | null
        icon?: string | null
        outdoor?: boolean
        forGuests?: boolean
      } & Partial<TimelinePlanning>)[]

      // Время проверяется ДО базы: иначе «вчера» и 30 февраля доходят до
      // `::timestamptz`, и человек получает 500 вместо отказа (D2-12).
      const moments = events.map((e, i) => ({
        startsAt: momentOrNull(e.startsAt, `${i}.startsAt`),
        endsAt: momentOrNull(e.endsAt, `${i}.endsAt`),
      }))

      const suppliedIds = events.flatMap(e => e.id ? [e.id.toLowerCase()] : [])
      if (new Set(suppliedIds).size !== suppliedIds.length) {
        throw validationFailed({ id: 'идентификаторы блоков не должны повторяться' })
      }
      const expected = expectedTimelineVersion(request.headers['if-match'])

      return db().tx(async (client) => {
        const snapshot = await lockTimelineForRequest(client, request, true)
        if (snapshot.version !== expected) {
          throw conflict('timeline_conflict', 'Программа уже изменена — обновите её и проверьте свои правки')
        }
        await setTimelineActor(client, request.caller!.userId)
        const { rows: current } = await client.query<{ id: string }>(
          'select id from timeline_events where wedding_id = $1 for update', [weddingId],
        )
        const existing = new Set(current.map(e => e.id))
        if (suppliedIds.some(id => !existing.has(id))) {
          throw validationFailed({ id: 'блок отсутствует в текущей программе свадьбы' })
        }
        const ids = events.map(e => e.id?.toLowerCase() ?? uuidv7())
        const plans = await prepareTimelinePlanning(client, weddingId, events, ids, moments)
        await client.query('delete from timeline_events where wedding_id = $1 and not (id = any($2::uuid[]))', [weddingId, ids])
        let sort = 0
        for (const [i, e] of events.entries()) {
          await client.query(
            `insert into timeline_events (id, wedding_id, name, location, starts_at, ends_at, who, icon, outdoor, for_guests, sort,
               duration_minutes,fixed,travel_minutes,buffer_minutes,program_event_id)
             values ($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
             on conflict (id) do update set name = excluded.name, location = excluded.location,
               starts_at = excluded.starts_at, ends_at = excluded.ends_at, who = excluded.who,
               icon = excluded.icon, outdoor = excluded.outdoor, for_guests = excluded.for_guests,
               sort = excluded.sort, duration_minutes=excluded.duration_minutes, fixed=excluded.fixed,
               travel_minutes=excluded.travel_minutes, buffer_minutes=excluded.buffer_minutes,program_event_id=excluded.program_event_id
             where timeline_events.wedding_id = excluded.wedding_id`,
            [
              ids[i]!,
              weddingId,
              e.name,
              e.location ?? null,
              moments[i]!.startsAt,
              moments[i]!.endsAt,
              e.who ?? null,
              e.icon ?? null,
              e.outdoor ?? false,
              e.forGuests ?? true,
              sort++,
              plans[i]!.durationMinutes,
              plans[i]!.fixed,
              plans[i]!.travelMinutes,
              plans[i]!.bufferMinutes,
              plans[i]!.eventId,
            ],
          )
        }
        await replaceTimelineRelations(client, weddingId, ids, plans)
        // Тайминг переписали целиком — подрядчику приезжать к другому часу.
        await noteVendorUpdate(client, weddingId, 'timeline', 'Тайминг дня обновлён')
        const { rows } = await client.query<EventRow>(
          `select ${EVENT_COLUMNS} from timeline_events where wedding_id = $1 order by sort`,
          [weddingId],
        )
        sendTimelineVersion(reply, await lockTimeline(client, weddingId, true))
        const planning = await readTimelinePlanning(client, weddingId)
        return rows.map(r => ({ ...toEvent(r), ...planning.get(r.id)! }))
      })
    },
  )

  app.post('/weddings/:weddingId/timeline/autogen', async (request, reply) => db().tx(async client => {
    const weddingId = request.member!.weddingId
    const snapshot = await lockTimelineForRequest(client, request, false)
    const { rows: current } = await client.query<EventRow>(
      `select ${EVENT_COLUMNS} from timeline_events where wedding_id = $1 order by sort`,
      [weddingId],
    )
    const { rows: team } = await client.query<{ label: string; performer: string | null }>(
      `select s.label, coalesce(ven.name, d.external_name) as performer
         from deals d join slots s on s.id = d.slot_id
         left join vendors ven on ven.id = d.vendor_id
        where d.wedding_id = $1 and d.state = any($2)`,
      [weddingId, COMMITTED],
    )

    // Кто за что отвечает — из забронированной команды. Черновик, а не
    // применение: контракт обещает предпросмотр, и переписывать тайминг
    // без спроса нельзя.
    const planning = await readTimelinePlanning(client, weddingId)
    const events = current.map((e) => ({
      ...toEvent(e),
      ...planning.get(e.id)!,
      who: e.who ?? (team.map((t) => `${t.label}: ${t.performer ?? ''}`).join(' · ') || null),
    }))

    const conflicts: string[] = []
    for (let i = 1; i < events.length; i++) {
      const prev = events[i - 1]!
      const cur = events[i]!
      if (prev.endsAt && cur.startsAt && new Date(cur.startsAt) < new Date(prev.endsAt)) {
        conflicts.push(`«${cur.name}» начинается раньше, чем заканчивается «${prev.name}»`)
      }
    }
    if (team.length === 0) conflicts.push('Команда ещё не забронирована — план собран без исполнителей')
    sendTimelineVersion(reply, snapshot)
    return { events, conflicts }
  }))

  /* ── логистика: автобусы ──────────────────────────────────────────── */
  interface BusRow {
    id: string
    name: string
    pickup: string | null
    departs: string | null
    seats: number
    taken: number
    deal_id: string | null
    carrier: string | null
    carrier_vendor_id: string | null
    carrier_state: string | null
    program_event_id: string | null
    event_name: string | null
    direction: TripDirection
    departure_date: string | null
    destination: string | null
    stops: string[]
    public_contact: string | null
    deadline_on: string | null
    trip_zone: string | null
    captured_at: Date
    replacement_contact: string | null
    replacement_instructions: string | null
  }
  const toBus = (r: BusRow) => ({
    id: r.id,
    name: r.name,
    from: r.pickup,
    time: r.departs?.slice(0, 5) ?? null,
    seats: r.seats,
    taken: r.taken,
    dealId: r.deal_id,
    carrier: r.carrier,
    eventId: r.program_event_id,
    eventName: r.event_name,
    direction: r.direction,
    departureDate: r.departure_date,
    destination: r.destination,
    stops: r.stops,
    publicContact: r.public_contact,
    deadlineOn: r.deadline_on,
    deadline: tripDeadline(r.deadline_on, r.trip_zone, r.captured_at),
    replacement: r.replacement_contact && r.replacement_instructions
      ? { contact: r.replacement_contact, instructions: r.replacement_instructions } : null,
  })

  /* Имя перевозчика маршрута берётся из
   * его сделки (фича 006): анкета из каталога или свой подрядчик. Отмена
   * сделки её строку не удаляет (`state = 'cancelled'`), поэтому `SET NULL`
   * у FK не срабатывает — «перевозчик убран» решается здесь: отменённая
   * сделка не считается сделкой маршрута, `dealId` и `carrier` — null, а
   * маршрут и записи гостей остаются. Цена и телефон из сделки сюда не идут: то же
   * читает гость. */
  const BUS_SELECT = `
    select r.id, r.name, r.pickup, r.departs::text as departs, r.seats, r.taken,
           d.id as deal_id, coalesce(v.name, d.external_name) as carrier,
           d.vendor_id as carrier_vendor_id, d.state as carrier_state,
           r.program_event_id,e.name as event_name,r.direction,r.departure_date::text,r.destination,r.stops,r.public_contact,
           r.deadline_on::text,coalesce(e.time_zone,w.tz) as trip_zone,clock_timestamp() as captured_at,
           r.replacement_contact,r.replacement_instructions
      from bus_routes r join weddings w on w.id=r.wedding_id
      left join deals d on d.id = r.deal_id and d.state <> 'cancelled'
      left join vendors v on v.id = d.vendor_id
      left join wedding_events e on e.wedding_id=r.wedding_id and e.id=r.program_event_id`

  const busesOf = async (client: Queryable, weddingId: string, busIds?: string[]) => {
    const { rows } = await client.query<BusRow>(
      `${BUS_SELECT} where r.wedding_id=$1 and ($2::uuid[] is null or r.id=any($2))
        order by r.departure_date nulls last,r.departs nulls last,r.name,r.id`,
      [weddingId, busIds ?? null],
    )
    return rows.map(toBus)
  }

  /**
   * Заметка перевозчику из каталога: «пара добавила/изменила маршрут».
   *
   * Тот же механизм, что у рассадки (`vendor_updates`, §13.2), но адресат
   * один — подрядчик по сделке маршрута, а не все забронированные: декоратору
   * автобус пары не нужен. Общий `noteVendorUpdate` рассылает всем, поэтому
   * строка пишется здесь тем же оператором (одна неподтверждённая на вид и
   * свадьбу — правки сливаются, как у рассадки). Вид — `transport` (фича
   * 014, миграция 1760400000000): до неё писалось под видом `timeline`, и
   * карточка не могла назвать событие своим словом.
   * Своему подрядчику (без анкеты) писать некуда; кандидату, который ещё
   * ничего не обещал, — незачем, как и в `noteVendorUpdate`.
   */
  const noteCarrier = async (client: Queryable, weddingId: string, row: BusRow, verb: 'добавила' | 'изменила') => {
    if (!row.carrier_vendor_id || !COMMITTED.includes(row.carrier_state as DealState)) return
    const seats = `${row.seats} ${plural(row.seats, 'место', 'места', 'мест')}`
    const time = row.departs ? `, сбор ${row.departs.slice(0, 5)}` : ''
    await client.query(
      `insert into vendor_updates (id, vendor_id, wedding_id, kind, text) values ($1,$2,$3,'transport',$4)
       on conflict (vendor_id, wedding_id, kind) where ack_at is null
       do update set text = excluded.text, created_at = now()`,
      [uuidv7(), row.carrier_vendor_id, weddingId, `Пара ${verb} маршрут «${row.name}» — ${seats}${time}`],
    )
  }

  /* Чтения не было вовсе: маршрут заводился и удалялся, но не показывался.
     `taken` считает сервер атомарно при записи гостя — клиенту его взять
     больше неоткуда. */
  app.get('/weddings/:weddingId/logistics/buses', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return db().tx(async client => {
      await lockGuestReadAccess(client, request)
      const weddingId = request.member!.weddingId
      const buses = await busesOf(client, weddingId)
      const passengers = await teamTripPassengers(client, weddingId)
      await assertSeatingToken(request)
      return buses.map(bus => ({ ...bus, passengers: passengers.get(bus.id) ?? [] }))
    })
  })

  app.post(
    '/weddings/:weddingId/logistics/buses',
    {
      schema: {
        body: {
          type: 'object',
          required: ['name', 'seats'],
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            name: { type: 'string', minLength: 1, maxLength: 120 },
            from: { type: 'string', maxLength: 300 },
            time: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
            seats: { type: 'integer', minimum: 1, maximum: 500 },
            taken: { type: 'integer' },
            // Сделка перевозчика уходит в колонку uuid; `null` — маршрут без перевозчика.
            dealId: { ...UUID_ID, nullable: true },
            ...tripProperties,
          },
        },
      },
    },
    async (request, reply) => {
      const weddingId = request.member!.weddingId
      const body = request.body as TripWrite & { name: string; from?: string; time?: string; seats: number; dealId?: string | null }
      const id = uuidv7()
      const created = await db().tx(async (client) => {
        await lockSeatingAccess(client, request)
        const trip = await normalizeTrip(client, weddingId, body)
        if (body.dealId) await carrierDeal(client, weddingId, body.dealId)
        await client.query(
          `insert into bus_routes (id,wedding_id,name,pickup,departs,seats,deal_id,
            program_event_id,direction,departure_date,destination,stops,public_contact,deadline_on,replacement_contact,replacement_instructions)
           values ($1,$2,$3,$4,$5::time,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [id,weddingId,body.name,trip.pickup ?? null,body.time ?? null,body.seats,body.dealId ?? null,
            trip.eventId ?? null,trip.direction ?? 'outbound',trip.departureDate ?? null,
            trip.destination ?? null,trip.stops ?? [],trip.publicContact ?? null,trip.deadlineOn ?? null,
            trip.replacement?.contact ?? null,trip.replacement?.instructions ?? null],
        )
        const { rows } = await client.query<BusRow>(`${BUS_SELECT} where r.id=$1`, [id])
        await noteCarrier(client, weddingId, rows[0]!, 'добавила')
        await assertSeatingToken(request)
        return rows[0]!
      })
      return reply.code(201).send(toBus(created))
    },
  )

  /* До фичи 006 маршрут можно было только завести и удалить: опечатка во
   * времени сбора стоила записей гостей — они уходили вместе с маршрутом. */
  app.patch(
    '/weddings/:weddingId/logistics/buses/:busId',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 120 },
            // Точку сбора и время можно снять (`null`) — «ещё не назначено», как у нового маршрута.
            from: { type: 'string', maxLength: 300, nullable: true },
            time: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$', nullable: true },
            seats: { type: 'integer', minimum: 1, maximum: 500 },
            // `null` снимает перевозчика (R-17): пропуск и очистка — разные намерения.
            dealId: { ...UUID_ID, nullable: true },
            ...tripProperties,
          },
        },
      },
    },
    async (request) => {
      const weddingId = request.member!.weddingId
      const { busId } = request.params as { busId: string }
      if (!isUuid(busId)) throw notFound('Маршрут не найден')
      const body = request.body as TripWrite & { name?: string; from?: string | null; time?: string | null; seats?: number; dealId?: string | null }
      const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k)

      return db().tx(async (client) => {
        await lockSeatingAccess(client, request)
        const { rows: [route] } = await client.query<{ taken: number; program_event_id: string | null; direction: TripDirection; pickup: string | null }>(
          'select taken,program_event_id,direction,pickup from bus_routes where id=$1 and wedding_id=$2',
          [busId,weddingId],
        )
        if (!route) throw notFound('Маршрут не найден')
        const trip = await normalizeTrip(client, weddingId, body)
        if (body.dealId) await carrierDeal(client, weddingId, body.dealId)
        const busFull = () => conflict('bus_full', `Занято ${route.taken} ${plural(route.taken, 'персона', 'персоны', 'персон')} — меньше мест не поставить`)
        if (body.seats !== undefined && body.seats < route.taken) throw busFull()
        const changedScope = (trip.eventId !== undefined && trip.eventId !== route.program_event_id) ||
          (trip.direction !== undefined && trip.direction !== route.direction)
        if (route.taken && changedScope) {
          throw conflict('bus_scope_in_use', 'У рейса уже есть пассажиры. Сначала перенесите их на другой рейс.')
        }
        try {
          await client.query(
            `update bus_routes set
               name = coalesce($3, name),
               pickup = case when $4 then $5 else pickup end,
               departs = case when $6 then $7::time else departs end,
               seats = coalesce($8, seats),
               deal_id = case when $9 then $10::uuid else deal_id end,
               program_event_id = case when $11 then $12::uuid else program_event_id end,
               direction = coalesce($13,direction),
               departure_date = case when $14 then $15::date else departure_date end,
               destination = case when $16 then $17 else destination end,
               stops = coalesce($18::text[],stops),
               public_contact = case when $19 then $20 else public_contact end,
               deadline_on = case when $21 then $22::date else deadline_on end,
               replacement_contact = case when $23 then $24 else replacement_contact end,
               replacement_instructions = case when $23 then $25 else replacement_instructions end
             where id = $1 and wedding_id = $2`,
            [
              busId,
              weddingId,
              body.name ?? null,
              has('from'),
              trip.pickup ?? null,
              has('time'),
              body.time ?? null,
              body.seats ?? null,
              has('dealId'),
              body.dealId ?? null,
              trip.eventId !== undefined, trip.eventId ?? null, trip.direction ?? null,
              trip.departureDate !== undefined, trip.departureDate ?? null,
              trip.destination !== undefined, trip.destination ?? null, trip.stops ?? null,
              trip.publicContact !== undefined, trip.publicContact ?? null,
              trip.deadlineOn !== undefined, trip.deadlineOn ?? null,
              trip.replacement !== undefined, trip.replacement?.contact ?? null, trip.replacement?.instructions ?? null,
            ],
          )
        } catch (error) {
          // Страховка: правило держит база, и её отказ — тот же 409, а не 500.
          if (isCheckViolation(error, 'bus_taken_bounded')) throw busFull()
          throw error
        }
        const { rows } = await client.query<BusRow>(`${BUS_SELECT} where r.id = $1`, [busId])
        if (changedScope) await client.query(
          "update shuttle_change_requests set status='withdrawn',resolved_at=clock_timestamp() where wedding_id=$1 and to_bus_id=$2 and status='pending'",
          [weddingId,busId],
        )
        const pickupNotified = route.pickup === rows[0]!.pickup
          ? undefined : await recordPickupNotices(client, weddingId, busId, route.pickup, !!app.appConfig.telegramGuest)
        await noteCarrier(client, weddingId, rows[0]!, 'изменила')
        await assertSeatingToken(request)
        return { ...toBus(rows[0]!), ...(pickupNotified !== undefined ? { pickupNotified } : {}) }
      })
    },
  )

  app.delete('/weddings/:weddingId/logistics/buses/:busId', async (request, reply) => {
    const { busId } = request.params as { busId: string }
    if (!isUuid(busId)) throw notFound('Маршрут не найден')
    await db().tx(async client => {
      await lockSeatingAccess(client, request)
      const removed = await client.query('delete from bus_routes where id=$1 and wedding_id=$2', [busId, request.member!.weddingId])
      if (!removed.rowCount) throw notFound('Маршрут не найден')
      await assertSeatingToken(request)
    })
    return reply.code(204).send()
  })

  /* ── логистика: отели ─────────────────────────────────────────────── */
  const toHotel = (r: {
    id: string
    name: string
    rooms: number
    booked: number
    price: string | null
    currency: string
    deadline: string | null
    promo: string | null
  }) => ({
    id: r.id,
    name: r.name,
    rooms: r.rooms,
    booked: r.booked,
    price: r.price === null ? null : { amount: Number(r.price), currency: r.currency },
    deadline: r.deadline,
    promo: r.promo,
  })

  /* Симметрично автобусам. Гость видит те же блоки по своему токену
     (`/join/:guestToken/hotels`), пара — здесь. */
  app.get('/weddings/:weddingId/logistics/hotels', async (request) => {
    const { rows } = await db().query(
      `select id, name, rooms, lodging_inventory_used(id) as booked, price::text as price, currency, deadline::text as deadline, promo
         from hotel_blocks where wedding_id = $1 order by deadline nulls last, name`,
      [request.member!.weddingId],
    )
    return rows.map((r) => toHotel(r as never))
  })

  app.post(
    '/weddings/:weddingId/logistics/hotels',
    {
      schema: {
        body: {
          type: 'object',
          required: ['name', 'rooms'],
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            name: { type: 'string', minLength: 1, maxLength: 120 },
            rooms: { type: 'integer', minimum: 1, maximum: 500 },
            booked: { type: 'integer' },
            price: {
              type: 'object',
              required: ['amount', 'currency'],
              additionalProperties: false,
              properties: {
                amount: { type: 'integer', minimum: 0, maximum: MONEY_MAX },
                currency: { type: 'string', enum: ['RUB'] },
              },
            },
            deadline: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            promo: { type: 'string', maxLength: 60 },
          },
        },
      },
    },
    async (request, reply) => {
      const body = request.body as {
        name: string
        rooms: number
        price?: { amount: number }
        deadline?: string
        promo?: string
      }
      // Бронь до 30 февраля не наступает никогда — а PostgreSQL на такой
      // дате роняет запрос, и человек видит 500 вместо отказа.
      if (body.deadline) assertRealDate(body.deadline, 'deadline')
      const id = uuidv7()
      await db().query(
        `insert into hotel_blocks (id, wedding_id, name, rooms, price, currency, deadline, promo)
         values ($1,$2,$3,$4,$5,'RUB',$6::date,$7)`,
        [
          id,
          request.member!.weddingId,
          body.name,
          body.rooms,
          body.price?.amount ?? null,
          body.deadline ?? null,
          body.promo ?? null,
        ],
      )
      const { rows } = await db().query(
        'select id, name, rooms, booked, price::text as price, currency, deadline::text as deadline, promo from hotel_blocks where id = $1',
        [id],
      )
      return reply.code(201).send(toHotel(rows[0] as never))
    },
  )

  app.delete('/weddings/:weddingId/logistics/hotels/:hotelId', async (request, reply) => {
    const { hotelId } = request.params as { hotelId: string }
    if (!isUuid(hotelId)) throw notFound('Блок не найден')
    await db().tx(async client => {
      await lockSeatingAccess(client, request)
      await assertSeatingToken(request)
      const weddingId = request.member!.weddingId
      const { rowCount } = await client.query('select 1 from lodging_rooms where hotel_id=$1 and wedding_id=$2 limit 1',
        [hotelId, weddingId])
      if (rowCount) throw conflict('lodging_hotel_in_use', 'Сначала уберите номера из плана размещения')
      const res = await client.query('delete from hotel_blocks where id=$1 and wedding_id=$2', [hotelId, weddingId])
      if (!res.rowCount) throw notFound('Блок не найден')
    })
    return reply.code(204).send()
  })

  /**
   * Массовая рассылка: факт, дебаунс и собственно оповещение.
   *
   * Идемпотентности мало: второе нажатие приходит со СВОИМ ключом, и по ключу
   * оно новое. Защищает окно в 30 секунд.
   *
   * Кому доходит на самом деле. Команде свадьбы — уведомлением в приложении,
   * прямо сейчас. Гостям — нечем: аккаунта у них нет, нужны SMS или почта,
   * и это записано в «Хвостах». Поэтому в ответе два числа, а не одно:
   * `recipients` — сколько человек касается рассылка, `notified` — скольким
   * она ушла. Одно число здесь было бы обещанием, которого сервер не держит.
   */
  async function broadcast(
    client: Queryable,
    weddingId: string,
    action: string,
    recipients: number,
    message: string,
    actorId: string | null = null,
  ) {
    await client.query('select pg_advisory_xact_lock($1::int, hashtext($2))', [
      BROADCAST_LOCK, `${weddingId}:${action}`,
    ])
    const { rows: [recent] } = await client.query<{ id: string }>(
      `select id from broadcasts
        where wedding_id = $1 and action = $2 and created_at > statement_timestamp() - ($3 || ' seconds')::interval
        order by created_at desc limit 1`,
      [weddingId, action, String(DEBOUNCE_SECONDS)],
    )
    if (recent) return { broadcastId: recent.id, recipients, notified: 0, debounced: true }
    const id = uuidv7()
    await client.query(
      'insert into broadcasts (id,wedding_id,action,recipients,created_at) values ($1,$2,$3,$4,statement_timestamp())',
      [id, weddingId, action, recipients],
    )
    /* Команда узнаёт сразу: это её работа — встретить гостей на точке
     * сбора и добрать голоса за меню. Автор нажатия себе не пишет. */
    const notified = await notifyWedding(client, weddingId, actorId, {
      kind: 'guest',
      title: 'Рассылка гостям',
      body: message,
      link: '/guests',
    })
    return { broadcastId: id, recipients, notified, debounced: false }
  }

  function withManualReminder(request: FastifyRequest, reply: FastifyReply, route: string,
    write: (client: Queryable) => ReturnType<typeof broadcast>) {
    const weddingId = request.member!.weddingId
    const actorId = request.caller!.userId
    async function authorize(client: Queryable, pinAudience = false) {
      const pin = pinAudience ? () => lockWeddingNotificationAudience(client, weddingId, actorId) : undefined
      await lockSeatingAccess(client, request, pin)
      if (app.appConfig.servicePlanAccessEnforced && requiresWeddingPlan(request.method, request.routeOptions.url ?? '')) {
        await lockServicePlanScope(client, { code: 'wedding', targetId: weddingId })
        await assertServicePlanAccess(client, 'wedding', weddingId)
        await assertSeatingToken(request)
      }
    }
    return withIdempotency(db(), request, reply, route, async tx => {
      // Обслуживание истории не держит блокировки чужих свадеб в транзакции напоминания.
      await db().query("delete from broadcasts where planb_current is not true and created_at < now() - interval '90 days'")
      return tx(async client => {
        await authorize(client, true)
        return { status: 202, body: await write(client) }
      }, { afterReceipt: () => assertSeatingToken(request) })
    }, true, authorize)
  }

  app.post('/weddings/:weddingId/logistics/notify-pickup', async (request, reply) => {
    const weddingId = request.member!.weddingId
    return withManualReminder(request, reply, 'logistics.notify', async client => {
      const { rows } = await client.query<{ n: string }>(
        `select count(distinct b.guest_id)::text as n from bus_bookings b
           join guests g on g.id = b.guest_id
          where g.wedding_id = $1`,
        [weddingId],
      )
      const n = Number(rows[0]!.n)
      /* Текст — правда (R-172/R-174): канала до гостей нет, «разосланы»
       * было обещанием, которого сервер не держит. Число — со склонением,
       * «1 гостей» читалось как поломка данных (ERR-0145). */
      return broadcast(client, weddingId, 'notify-pickup', n,
        `Команда уведомлена о точках сбора: в автобусах ${n} ${plural(n, 'гость', 'гостя', 'гостей')}; ` +
          'гостям доставки пока нет — передайте точки сбора сами',
        request.caller!.userId)
    })
  })

  /* ── меню ─────────────────────────────────────────────────────────── */
  app.get('/weddings/:weddingId/banquet-menu-bookings', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return db().tx(async client => {
      await lockGuestReadAccess(client, request)
      const bookings = await listVenueBanquetBookings(client, request.member!.weddingId)
      await assertSeatingToken(request)
      return bookings
    })
  })
  app.get('/weddings/:weddingId/banquet-menu-summary', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return db().tx(async client => {
      await lockGuestReadAccess(client, request)
      const summary = await loadBanquetMenuSummary(client, request.member!.weddingId)
      await assertSeatingToken(request)
      return summary
    })
  })

  app.get('/weddings/:weddingId/menu-poll', { schema: { response: { 200: ref('MenuPoll') } } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return db().tx(async (client) => {
      await lockGuestReadAccess(client, request)
      const poll = await readMenuPoll(client, request.member!.weddingId)
      await assertSeatingToken(request)
      return poll
    })
  })

  app.put(
    '/weddings/:weddingId/menu-poll',
    { schema: { body: ref('MenuPollWrite'), response: { 200: ref('MenuPoll') } } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const weddingId = request.member!.weddingId
      const body = request.body as components['schemas']['MenuPollWrite']

      return db().tx(async (client) => {
        await lockSeatingAccess(client, request)
        const current = await readMenuPoll(client, weddingId)
        if (body.revision === undefined ? current.options.length > 0 : body.revision !== current.revision) {
          throw conflict('stale_menu_poll', 'Опрос меню уже изменён. Перечитайте его перед сохранением.')
        }

        const options = body.options.map(({ id, name, icon }) => ({ id: id?.toLowerCase(), name, icon: icon ?? null }))
        const keep = options.flatMap(option => option.id ? [option.id] : [])
        if (new Set(keep).size !== keep.length) throw validationFailed({ options: 'Блюдо указано несколько раз' })
        const existing = new Set(current.options.map(option => option.id))
        if (keep.some(id => !existing.has(id))) throw notFound('Блюдо не найдено')

        const question = body.question ?? current.question
        const unchanged = question === current.question && options.length === current.options.length &&
          options.every((option, index) => {
            const before = current.options[index]!
            return option.id === before.id && option.name === before.name && option.icon === before.icon
          })
        if (unchanged) {
          await assertSeatingToken(request)
          return current
        }

        await client.query(
          `insert into menu_polls (wedding_id, question) values ($1,$2)
           on conflict (wedding_id) do update set question=excluded.question`,
          [weddingId, question],
        )
        await client.query(
          'delete from menu_options where wedding_id=$1 and not (id=any($2::uuid[]))',
          [weddingId, keep],
        )
        for (const [sort, option] of options.entries()) {
          if (option.id) {
            await client.query(
              'update menu_options set name = $3, icon = $4, sort = $5 where id = $1 and wedding_id = $2',
              [option.id, weddingId, option.name, option.icon, sort],
            )
          } else {
            await client.query('insert into menu_options (id, wedding_id, name, icon, sort) values ($1,$2,$3,$4,$5)',
              [uuidv7(), weddingId, option.name, option.icon, sort])
          }
        }
        const saved = await readMenuPoll(client, weddingId)
        await noteVendorUpdate(
          client,
          weddingId,
          'menu',
          'Опрос меню изменён',
        )
        await assertSeatingToken(request)
        return saved
      })
    },
  )

  app.post('/weddings/:weddingId/menu-poll/remind', async (request, reply) => {
    const weddingId = request.member!.weddingId
    return withManualReminder(request, reply, 'menu.remind', async client => {
      const { unselectedGuests: guestCount } = await readMenuPoll(client, weddingId)
      await client.query(
        `insert into menu_polls (wedding_id, sent_at) values ($1, statement_timestamp())
         on conflict (wedding_id) do update set sent_at = excluded.sent_at`,
        [weddingId],
      )
      return broadcast(client, weddingId, 'menu-remind', guestCount,
        `Напоминание о меню: ${guestCount} ${plural(guestCount, 'гость', 'гостя', 'гостей')} ещё не ` +
          `${plural(guestCount, 'выбрал', 'выбрали', 'выбрали')} блюдо; ` +
          'гостям доставки пока нет — напомните им сами',
        request.caller!.userId)
    })
  })

  /* ── гостевые пути ────────────────────────────────────────────────── */
  app.post(
    '/join/:guestToken/shuttle',
    {
      schema: {
        body: {
          type: 'object',
          required: ['busId'],
          additionalProperties: false,
          properties: { busId: UUID_ID, guestId: UUID_ID },
        },
      },
    },
    async (request, reply) => {
      const { guestToken } = request.params as { guestToken: string }
      const { busId, guestId } = request.body as { busId: string; guestId?: string }
      reply.header('Cache-Control', 'no-store')
      return db().tx(async client => {
        const guest = await lockGuestInvitation(client, guestToken, true)
        return bookTrip(client, guest, busId, guestId)
      })
    },
  )

  app.post(
    '/join/:guestToken/hotels',
    {
      schema: {
        body: {
          type: 'object',
          required: ['hotelId'],
          additionalProperties: false,
          properties: { hotelId: UUID_ID, expectedHotelId: { ...UUID_ID, nullable: true } },
        },
      },
    },
    async (request) => {
      const { guestToken } = request.params as { guestToken: string }
      const { hotelId, expectedHotelId } = request.body as { hotelId: string; expectedHotelId?: string | null }
      return db().tx(async (client) => {
        const guest = await lockGuestInvitationForPartyWrite(client, guestToken)
        // После свадьбы и семьи блокируем целевой и прежний отели в одном порядке.
        const { rows: hotels } = await client.query<{ id: string; mine: boolean }>(
          `select h.id, b.party_id is not null as mine from hotel_blocks h
             left join hotel_bookings b on b.hotel_id = h.id and b.party_id = $3
            where h.wedding_id = $2
              and (h.id = $1 or b.party_id is not null)
            order by h.id for update of h`,
          [hotelId, guest.weddingId, guest.partyId],
        )
        /* Дедлайн блока — до какого дня отель держит номера по брони пары
         * (Бизнес-логика §12.1). День дедлайна ещё открыт, следующий — нет;
         * «сегодня» считается по поясу свадьбы, как дата свадьбы у отзывов
         * (`reviews.ts`), а не по часам сервера (D3-15). */
        const { rows: block } = await client.query<{ deadline: string | null; closed: boolean }>(
          `select h.deadline::text as deadline,
                  (h.deadline is not null
                   and h.deadline < (now() at time zone coalesce(w.tz, 'Europe/Moscow'))::date) as closed
             from hotel_blocks h join weddings w on w.id = h.wedding_id
            where h.id = $1 and h.wedding_id = $2`,
          [hotelId, guest.weddingId],
        )
        if (block.length === 0) throw notFound('Блок не найден')
        if (block[0]!.closed) {
          throw conflict('deadline_passed', `Бронь в этом блоке закрылась ${block[0]!.deadline} — спросите у пары, как быть`)
        }

        if (await familyHasLodging(client, guest, true)) {
          const { rows } = await client.query<{ booked: number; rooms: number }>(`
            select lodging_inventory_used(h.id) as booked,h.rooms from hotel_blocks h
            where h.id=$1 and exists(select from hotel_bookings b where b.hotel_id=h.id and b.party_id=$2)`,
          [hotelId, guest.partyId])
          if (!rows[0]) throw conflict('lodging_managed', 'Размещение уже внесено в план. Для переноса свяжитесь с организатором')
          return { partyId: guest.partyId, hotelId, alreadyBooked: true, ...rows[0] }
        }
        if (expectedHotelId !== undefined) {
          const currentBookings = hotels.filter(hotel => hotel.mine)
          const currentHotelId = currentBookings[0]?.id ?? null
          const expected = expectedHotelId?.toLowerCase() ?? null
          if (currentBookings.length > 1 || (currentHotelId !== expected && currentHotelId !== hotelId.toLowerCase())) {
            throw conflict('hotel_booking_changed', 'Бронь номера изменилась. Проверьте её и повторите.')
          }
        }
        // Смена семейной заявки освобождает прежний номер.
        await client.query(
          `delete from hotel_bookings b using hotel_blocks h
            where b.hotel_id = h.id and b.party_id = $1 and h.wedding_id = $2 and b.hotel_id <> $3`,
          [guest.partyId, guest.weddingId, hotelId],
        )

        let booked
        try {
          booked = await client.query(
            'insert into hotel_bookings (hotel_id, guest_id, party_id) values ($1,$2,$3) on conflict do nothing',
            [hotelId, guest.guestId, guest.partyId],
          )
        } catch (error) {
          if (isHotelInventoryFull(error)) throw hotelInventoryFull()
          throw error
        }
        const { rows } = await client.query<{ booked: number; rooms: number }>(
          'select lodging_inventory_used(id) as booked, rooms from hotel_blocks where id = $1',
          [hotelId],
        )
        return { partyId: guest.partyId, hotelId, alreadyBooked: booked.rowCount === 0, ...rows[0]! }
      })
    },
  )

  /* Гость видит маршруты и то, куда он уже записан. Раньше путь был только на
     запись, и `busId` гостю брать было неоткуда. */
  app.get('/join/:guestToken/shuttle', { schema: {
    querystring: { type: 'object', properties: { includeTrips: { type: 'boolean' } } },
  } }, async (request, reply) => {
    const { guestToken } = request.params as { guestToken: string }
    const { includeTrips = false } = request.query as { includeTrips?: boolean }
    reply.header('Cache-Control', 'no-store')
    return db().tx(async client => {
      const guest = await lockGuestInvitation(client, guestToken)
      const members = await shuttleMembers(client, guest, includeTrips)
      const booked = new Set(members.flatMap(member => member.booked))
      const visibleRoutes = new Set(members.flatMap(member => member.eligible))
      for (const id of booked) visibleRoutes.add(id)
      const routes = await busesOf(client, guest.weddingId, [...visibleRoutes])
      return {
        myBusId: members.find(member => member.id === guest.guestId)?.legacy ?? null,
        members: members.map(member => ({ guestId: member.id, name: member.name, myBusId: member.legacy,
          ...(includeTrips ? { busIds: member.booked, eligibleBusIds: member.eligible } : {}) })),
        routes: routes.map(route => booked.has(route.id) ? route : { ...route, replacement: null }),
        ...(includeTrips ? {
          requests: await guestTripChanges(client, guest),
          pickupNotices: await guestPickupNotices(client, guest),
        } : {}),
      }
    })
  })

  app.delete('/join/:guestToken/shuttle/seats/:busId/:guestId', { schema: {
    params: { type: 'object', required: ['guestToken','busId','guestId'],
      properties: { guestToken: { type: 'string', maxLength: 200 }, busId: UUID_ID, guestId: UUID_ID } },
  } }, async (request, reply) => {
    const { guestToken, busId, guestId } = request.params as { guestToken: string; busId: string; guestId: string }
    reply.header('Cache-Control', 'no-store')
    await db().tx(async client => {
      const guest = await lockGuestInvitation(client, guestToken, true)
      await declineTrip(client, guest, busId, guestId)
    })
    return reply.code(204).send()
  })

  app.put('/join/:guestToken/shuttle/requests/:requestId', { schema: {
    params: { type: 'object', required: ['guestToken','requestId'],
      properties: { guestToken: { type: 'string', maxLength: 200 }, requestId: UUID_ID } },
    body: { type: 'object', required: ['guestId','fromBusId','toBusId'], additionalProperties: false,
      properties: { guestId: UUID_ID, fromBusId: UUID_ID, toBusId: UUID_ID } },
  } }, async (request, reply) => {
    const { guestToken, requestId } = request.params as { guestToken: string; requestId: string }
    reply.header('Cache-Control', 'no-store')
    return db().tx(async client => {
      const guest = await lockGuestInvitation(client, guestToken, true)
      return requestTripChange(client, guest, requestId, request.body as TripChange)
    })
  })

  app.get('/weddings/:weddingId/logistics/shuttle-requests', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return db().tx(async client => {
      await lockGuestReadAccess(client, request)
      const requests = await teamTripChanges(client, request.member!.weddingId)
      await assertSeatingToken(request)
      return { requests }
    })
  })

  app.put('/weddings/:weddingId/logistics/shuttle-requests/:requestId', { schema: {
    params: { type: 'object', required: ['weddingId','requestId'], properties: { weddingId: UUID_ID, requestId: UUID_ID } },
    body: { type: 'object', required: ['decision'], additionalProperties: false,
      properties: { decision: { type: 'string', enum: ['approved','declined'] } } },
  } }, async (request, reply) => {
    const { requestId } = request.params as { requestId: string }
    const { decision } = request.body as { decision: ChangeDecision }
    reply.header('Cache-Control', 'no-store')
    return db().tx(async client => {
      await lockSeatingAccess(client, request)
      const result = await resolveTripChange(client, request.member!.weddingId, requestId, decision, request.caller!.userId)
      await assertSeatingToken(request)
      return result
    })
  })

  /* Варианты блюд задаёт пара — гостю их надо показать, иначе он голосует
     вслепую. `chosenOptionId` возвращает его собственный выбор. */
  app.get('/join/:guestToken/menu-vote', async (request) => {
    const { guestToken } = request.params as { guestToken: string }
    const guest = await guestByToken(db(), guestToken)
    const { rows: poll } = await db().query<{ question: string }>(
      'select question from menu_polls where wedding_id = $1',
      [guest.weddingId],
    )
    /* Варианты привязаны к свадьбе, а не к опросу: отдельной таблицы опросов
       с идентификатором нет — `menu_polls` хранит один вопрос на свадьбу. */
    const { rows: options } = await db().query<{ id: string; name: string }>(
      'select id, name from menu_options where wedding_id = $1 order by sort, name',
      [guest.weddingId],
    )
    const { rows: members } = await db().query<{ guest_id: string; name: string; option_id: string | null }>(
      `select g.id as guest_id, g.name,
              (select v.option_id from menu_votes v where v.guest_id = g.id limit 1) as option_id
         from guests g where g.party_id = $1 order by g.party_position, g.created_at, g.id`,
      [guest.partyId],
    )
    return {
      question: poll[0]?.question ?? '',
      options,
      chosenOptionId: members.find((m) => m.guest_id === guest.guestId)?.option_id ?? null,
      members: members.map((m) => ({ guestId: m.guest_id, name: m.name, chosenOptionId: m.option_id })),
    }
  })

  /* Команда свадьбы глазами гостя: только имя и категория тех, кто
     забронирован. Нужна для отзыва — `vendorId` гостю взять больше неоткуда.
     Денег и телефонов здесь нет: гость их не видел и видеть не должен. */
  app.get('/join/:guestToken/team', async request => db().tx(async client => {
    const { guestToken } = request.params as { guestToken: string }
    const guest = await lockGuestInvitation(client, guestToken)
    const vendors = await guestReviewTeam(client, guest.weddingId)
    const completion = await readWeddingCompletion(client, guest.weddingId)
    // Keep the original main date and zone for older clients.
    const { rows: wedding } = await client.query<{ date: string | null; tz: string }>(
      `select to_char(date, 'YYYY-MM-DD') as date, coalesce(tz, 'Europe/Moscow') as tz
         from weddings where id = $1`,
      [guest.weddingId],
    )
    return {
      weddingId: guest.weddingId,
      weddingDate: wedding[0]?.date ?? null,
      tz: wedding[0]?.tz ?? 'Europe/Moscow',
      reviewsOpen: completion?.state === 'ready',
      vendors,
    }
  }))

  /* `mine` — где у гостя номер (фича 005): без признака он не видел своей
     брони, и тап по другому блоку переносил её молча (D3-15). Считается по
     `hotel_bookings` — той же таблице, из которой список пары берёт `hotelId`
     гостя, расходиться нечему. Только здесь: паре в её списке этого поля
     нет, оно про гостя, а не про блок. */
  app.get('/join/:guestToken/hotels', async (request) => {
    const { guestToken } = request.params as { guestToken: string }
    return db().tx(async client => {
      const guest = await lockGuestInvitation(client, guestToken)
      const stays = await guestLodging(client, guest)
      const placementsByHotel = new Map<string, typeof stays>()
      for (const stay of stays) {
        const placements = placementsByHotel.get(stay.hotelId)
        if (placements) placements.push(stay)
        else placementsByHotel.set(stay.hotelId, [stay])
      }
      const { rows } = await client.query<{ id: string; mine: boolean }>(
        `select h.id, h.name, h.rooms, lodging_inventory_used(h.id) as booked, h.price::text as price, h.currency,
                h.deadline::text as deadline, h.promo,
                exists(select 1 from hotel_bookings b where b.hotel_id = h.id and b.party_id = $2) as mine
           from hotel_blocks h where h.wedding_id = $1 order by h.name`,
        [guest.weddingId, guest.partyId],
      )
      return rows.map(r => {
        const placements = placementsByHotel.get(r.id)
        return { ...toHotel(r as never), mine: r.mine, ...(placements ? { placements } : {}) }
      })
    })
  })

  app.post(
    '/join/:guestToken/menu-vote',
    {
      schema: {
        body: {
          type: 'object',
          required: ['optionId'],
          additionalProperties: false,
          properties: { optionId: UUID_ID, guestId: UUID_ID },
        },
      },
    },
    async (request) => {
      const { guestToken } = request.params as { guestToken: string }
      const { optionId, guestId } = request.body as { optionId: string; guestId?: string }

      return db().tx(async (client) => {
        const guest = await lockGuestInvitationForPartyWrite(client, guestToken)
        const { rows: option } = await client.query(
          'select 1 from menu_options where id = $1 and wedding_id = $2',
          [optionId, guest.weddingId],
        )
        if (option.length === 0) throw notFound('Такого блюда нет в опросе')

        /* New client: one named person. Legacy client: apply the old single
         * household choice to every person materialized from the invitation.
         * This keeps pre-020 UI behaviour while storing one vote per person. */
        const { rows: selected } = await client.query<{ id: string }>(
          guestId
            ? 'select id from guests where id = $1 and party_id = $2 order by id for update'
            : 'select id from guests where party_id = $1 order by id for update',
          guestId ? [guestId, guest.partyId] : [guest.partyId],
        )
        if (selected.length === 0) throw notFound('Человек не входит в это приглашение')
        const ids = selected.map((row) => row.id)
        await client.query(
          `insert into menu_votes (guest_id, option_id)
           select x.id, $2 from unnest($1::uuid[]) as x(id)
           on conflict (guest_id) do update set option_id = excluded.option_id, at = now()`,
          [ids, optionId],
        )
        await client.query(
          'update guests set menu_option_id = $2 where id = any($1::uuid[])',
          [ids, optionId],
        )
        return { guestId: guestId ?? guest.guestId, guestIds: ids, optionId }
      })
    },
  )

  /* ── день X глазами гостя (фича 009) ──────────────────────────────── */
  interface GuestDayRow {
    captured_at: Date
    date: string | null
    tz: string
    venue: string | null
    dress_code: string | null
    dress_note: string | null
    /** Чат дня X свадьбы: заводит база при создании свадьбы. */
    chat_id: string | null
    opens_at: Date | null
    closes_at: Date | null
    /** Канун наступил по поясу места: с этого дня гостю уходит телефон координатора. */
    eve_reached: boolean
  }

  /**
   * Свадьба и окно её чата дня для гостя.
   *
   * Начало окна — `chats.opens_at`, 09:00 кануна по поясу места: его считает
   * база (`day_chat_opens_at`) и пересчитывает при переносе даты — второй
   * формулы здесь нет. Конец — 23:59:59 дня ПОСЛЕ свадьбы по тому же поясу
   * (спека, FR-004): назавтра гости ещё пишут «спасибо» и ищут забытое.
   * Пояс — как у остальных гостевых путей: пустой значит Москву.
   */
  const guestDayOf = async (weddingId: string, client: Queryable = db(), liveClock = false): Promise<GuestDayRow> => {
    const { rows } = await client.query<GuestDayRow>(
      `with read_clock as materialized (
         select case when $2::boolean then clock_timestamp() else now() end as captured_at
       )
       select to_char(w.date, 'YYYY-MM-DD') as date, coalesce(w.tz, 'Europe/Moscow') as tz,
               w.venue, w.dress_code, w.dress_note, c.id as chat_id, c.opens_at,
               read_clock.captured_at,
              case when w.date is null then null
                   else ((w.date + 1) + time '23:59:59') at time zone coalesce(w.tz, 'Europe/Moscow') end as closes_at,
               coalesce((read_clock.captured_at at time zone coalesce(w.tz, 'Europe/Moscow'))::date >= w.date - 1, false) as eve_reached
          from weddings w
          cross join read_clock
         left join chats c on c.wedding_id = w.id and c.kind = 'day'
        where w.id = $1`,
      [weddingId, liveClock],
    )
    return rows[0]!
  }

  /* Открыт ли чат гостям сейчас. Даты нет — окна нет: «накануне свадьбы»
   * без свадьбы не наступает (как в `assertOpen`). */
  const guestChatWindow = (day: GuestDayRow, now = Date.now()) => ({
    open:
      day.opens_at !== null && day.closes_at !== null &&
      day.opens_at.getTime() <= now && now <= day.closes_at.getTime(),
    opensAt: day.opens_at?.toISOString() ?? null,
    closesAt: day.closes_at?.toISOString() ?? null,
  })

  /**
   * Вне окна — 423 `chat_closed_for_guests` с `details.opensAt`: доступ не
   * запрещён, он ещё не наступил (или уже прошёл), и экрану гостя нужна
   * дата — «откроется 13 июня», а не «нет доступа». Тело — руками, как 409
   * `wedding_exists` в `weddings.ts`: единый формат ошибки (`errors.ts`)
   * поля `details` не знает.
   */
  const chatClosedForGuests = (reply: FastifyReply, window: ReturnType<typeof guestChatWindow>, tz: string) => {
    /* Срок — словами в поясе места («13 июня в 09:00»): текст уходит гостю на
     * экран как есть, а сырой ISO там читать некому. Неизвестный пояс не
     * роняет ответ — тогда без пояса. */
    const when = (iso: string) => {
      const opts = { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' } as const
      try {
        return new Intl.DateTimeFormat('ru-RU', { ...opts, timeZone: tz }).format(new Date(iso))
      } catch {
        return new Intl.DateTimeFormat('ru-RU', opts).format(new Date(iso))
      }
    }
    const message = !window.opensAt
      ? 'Чат дня откроется накануне свадьбы — пара ещё не назначила дату'
      : Date.now() < Date.parse(window.opensAt)
        ? `Чат дня откроется ${when(window.opensAt)} — накануне свадьбы`
        : 'Чат дня закрыт — свадьба прошла'
    return reply.code(423).send({
      error: {
        code: 'chat_closed_for_guests',
        message,
        details: { opensAt: window.opensAt, closesAt: window.closesAt },
      },
    })
  }

  /* Всё, что нужно гостю в день X, одним запросом (План §8.8): программа —
   * только блоки «для гостей»; свой стол; свой автобус с перевозчиком;
   * координатор с телефоном — он для того и назначен, «не жениха» (решение
   * владельца В2: всегда, но с кануна — до него телефон участника команды
   * гостю не уходит, и ворота эти держит сервер, а не только экран, который
   * до кануна раздела не показывает); окно чата. Телефона пары здесь нет. */
  app.get('/join/:guestToken/day', async (request, reply) => {
    const { guestToken } = request.params as { guestToken: string }
    const query = request.query as { eventId?: unknown; guestId?: unknown }
    return db().tx(async client => {
    const initial = await guestOfDay(client, guestToken)
    // Same wedding -> party -> person order as RSVP/seating writers. A guest
    // link has no account principal, and cancelled team history is not a guest
    // permission: recheck the active wedding and link after the SHARE waits.
    const snapshot = await lockTimeline(client, initial.weddingId, false).catch(error => {
      if (error instanceof AppError && error.statusCode === 404) throw guestDayLinkGone()
      throw error
    })
    const wedding = await client.query<{ cancelled_at: Date | null; archived_at: Date | null }>(
      'select cancelled_at,archived_at from weddings where id=$1', [initial.weddingId],
    )
    if (!wedding.rows[0] || wedding.rows[0].cancelled_at || wedding.rows[0].archived_at) throw guestDayLinkGone()
    const party = await client.query(
      'select id from guest_parties where id=$1 and wedding_id=$2 and invite_token=$3 for share',
      [initial.partyId, initial.weddingId, guestToken],
    )
    if (!party.rows[0]) throw guestDayLinkGone()
    const guest = await guestOfDay(client, guestToken)
    if (guest.weddingId !== initial.weddingId || guest.partyId !== initial.partyId) throw guestDayLinkGone()
    // Resolve the live link first: dead links keep the existing 410 boundary.
    let selected: { eventId: string; guestId: string } | null = null
    if (query.eventId !== undefined || query.guestId !== undefined) {
      const fields: Record<string, string> = {}
      if (!isUuid(query.eventId)) fields.eventId = 'нужен идентификатор мероприятия'
      if (!isUuid(query.guestId)) fields.guestId = 'нужен идентификатор приглашённого'
      if (!isUuid(query.eventId) || !isUuid(query.guestId)) throw validationFailed(fields)
      selected = { eventId: query.eventId.toLowerCase(), guestId: query.guestId.toLowerCase() }
    }
    const { rows: members } = await client.query<{ id: string; rsvp: string }>(
      `select id,rsvp from guests where party_id=$1 and wedding_id=$2 and ($3::uuid is null or id=$3)
       order by party_position, created_at, id for share`,
      [guest.partyId, guest.weddingId, selected?.guestId ?? null],
    )
    const person = members.find(member => member.id === (selected?.guestId ?? guest.guestId))
    if (!person) throw selected ? notFound('Программа недоступна') : guestDayLinkGone()
    const pinned = await guestOfDay(client, guestToken)
    if (pinned.weddingId !== guest.weddingId || pinned.partyId !== guest.partyId || pinned.guestId !== guest.guestId) throw guestDayLinkGone()
    if (selected) {
      const event = await client.query<{ date: string | null; time_zone: string | null; location: string | null; arrival: VenueArrival | null; arrival_needs_review: boolean }>(
        `select e.date::text,e.time_zone,e.location,e.arrival,
           exists(select 1 from wedding_event_arrival_pending pending where pending.event_id=e.id) as arrival_needs_review
         from wedding_events e where e.id=$1 and e.wedding_id=$2 and not e.is_main for share`,
        [selected.eventId, guest.weddingId],
      )
      if (!event.rows[0]) throw notFound('Программа недоступна')
      const invitation = await client.query(
        'select guest_id from guest_event_invitations where wedding_id=$1 and event_id=$2 and guest_id=$3 for share',
        [guest.weddingId, selected.eventId, selected.guestId],
      )
      if (!invitation.rows[0]) throw notFound('Программа недоступна')
      const { rows: timeline } = await client.query<EventRow>(
        `select ${EVENT_COLUMNS} from timeline_events where wedding_id=$1 and program_event_id=$2 and for_guests order by sort, starts_at`,
        [guest.weddingId, selected.eventId],
      )
      const clock = await client.query<{ captured_at: Date }>('select clock_timestamp() as captured_at')
      reply.header('ETag', timelineETag(snapshot.version))
      return {
        programme: { kind: 'additional', eventId: selected.eventId, guestId: selected.guestId },
        sourceVersion: snapshot.version,
        capturedAt: clock.rows[0]!.captured_at.toISOString(),
        date: event.rows[0].date,
        tz: event.rows[0].time_zone,
        venue: event.rows[0].location,
        ...(event.rows[0].arrival_needs_review ? { arrivalNeedsReview: true }
          : event.rows[0].arrival ? { arrival: event.rows[0].arrival } : {}),
        dressCode: null,
        dressNote: null,
        timeline: timeline.map(toEvent),
        table: null,
        bus: null,
        coordinator: null,
        chat: { open: false, opensAt: null, closesAt: null },
      }
    }
    // Читаем время после блокировок свадьбы, семейной ссылки и её участников.
    const day = await guestDayOf(guest.weddingId, client, true)
    const receipt = { sourceVersion: snapshot.version, capturedAt: day.captured_at.toISOString() }
    reply.header('ETag', timelineETag(snapshot.version))
    if (members.every(member => member.rsvp === 'no')) {
      return {
        ...receipt, date: null, tz: day.tz, venue: null, dressCode: null, dressNote: null,
        timeline: [], table: null, bus: null, coordinator: null,
        chat: { open: false, opensAt: null, closesAt: null },
      }
    }
    const { rows: timeline } = await client.query<EventRow>(
      `select ${EVENT_COLUMNS} from timeline_events where wedding_id = $1 and for_guests
         and program_event_id=(select id from wedding_events where wedding_id=$1 and is_main) order by sort, starts_at`,
      [guest.weddingId],
    )
    const attending = members.filter(member => member.rsvp === 'yes')
    // Сохраняем старое место основного гостя, если он ещё не отказался.
    // После его отказа одно поле «Ваш стол» можно показать только для одного подтверждённого участника.
    const personalGuestId = person.rsvp !== 'no' ? person.id : attending.length === 1 ? attending[0]!.id : null
    const { rows: table } = await client.query<{ name: string }>(
      'select t.name from guests g join tables t on t.id = g.table_id where g.id = $1',
      [personalGuestId],
    )
    // Рейс туда основной программы, без данных сделки кроме имени перевозчика.
    const { rows: bus } = await client.query<BusRow>(
      `${BUS_SELECT} join bus_bookings b on b.bus_id = r.id where b.guest_id=$1 and r.wedding_id=$2 and r.program_event_id is null and r.direction='outbound' order by r.id limit 1`,
      [personalGuestId, guest.weddingId],
    )
    // Мягко удалённый аккаунт в команде не считается (R-224).
    const { rows: coordinator } = await client.query<{ name: string | null; phone: string }>(
      `select u.name, u.phone from wedding_members m join users u on u.id = m.user_id
        where m.wedding_id = $1 and m.role = 'coordinator' and u.deleted_at is null
        order by m.joined_at limit 1`,
      [guest.weddingId],
    )
    const { rows: [mainEvent] } = await client.query<{ arrival: VenueArrival | null }>(
      'select arrival from wedding_events where wedding_id=$1 and is_main', [guest.weddingId],
    )
    // Публикуем резервную точку только действующей семье с подтверждением основного дня.
    const planB = day.eve_reached && day.closes_at && day.captured_at <= day.closes_at && attending.length > 0
      ? (await client.query<{ reserveAddress: string | null }>(
        'select planb_guest_address as "reserveAddress" from broadcasts where wedding_id=$1 and planb_current',
        [guest.weddingId],
      )).rows[0]
      : undefined
    return {
      ...receipt,
      date: day.date,
      tz: day.tz,
      venue: day.venue,
      ...(mainEvent?.arrival ? { arrival: mainEvent.arrival } : {}),
      ...(planB ? { planB } : {}),
      dressCode: day.dress_code,
      dressNote: day.dress_note,
      timeline: timeline.map(toEvent),
      table: table[0] ? { name: table[0].name } : null,
      bus: bus[0] ? toBus(bus[0]) : null,
      coordinator: day.eve_reached && coordinator[0] ? { name: coordinator[0].name, phone: coordinator[0].phone } : null,
      chat: guestChatWindow(day, day.captured_at.getTime()),
    }
    })
  })

  /* Та же лента, что у пары и команды (`GET /chats/{id}/messages`), только по
   * токену гостя и в окне дня. Отметки «прочитано» нет — она на пользователя,
   * а у гостя его нет. */
  app.get('/join/:guestToken/day-chat/messages', async (request, reply) => {
    const { guestToken } = request.params as { guestToken: string }
    const query = request.query as { limit?: unknown; cursor?: unknown; ids?: unknown }
    const ids = parseMessageIds(query.ids)
    const page = ids ? { limit: ids.length, cursor: null } : parsePageQuery(query)
    const result = await db().tx(async client => {
      const guest = await guestOfDay(client, guestToken, true)
      const day = await guestDayOf(guest.weddingId, client, true)
      const window = guestChatWindow(day, day.captured_at.getTime())
      if (!window.open || !day.chat_id) return { closed: { window, tz: day.tz } } as const

      const rows = await messagePage(client, day.chat_id, page, undefined, ids)
      // Курсор — по микросекундам строки, как в `GET /chats/{id}/messages` (D4-23).
      const paged = buildPage(rows, page.limit, (r) => encodeCursor(r.created_at_us, r.id))
      return { page: { items: paged.items.map(row => toMessage(row, 'day', { guestId: guest.guestId })), nextCursor: paged.nextCursor } }
    })
    return result.closed ? chatClosedForGuests(reply, result.closed.window, result.closed.tz) : result.page
  })

  app.post(
    '/join/:guestToken/day-chat/messages',
    {
      schema: {
        body: {
          type: 'object',
          required: ['text'],
          additionalProperties: false,
          properties: { text: { type: 'string', minLength: 1, maxLength: 2000 } },
        },
      },
    },
    async (request, reply) => {
      const { guestToken } = request.params as { guestToken: string }
      const { text } = request.body as { text: string }
      const result = await db().tx(async client => {
        const guest = await guestOfDay(client, guestToken, true)
        await client.query("select id from chats where wedding_id=$1 and kind='day' for share", [guest.weddingId])
        const day = await guestDayOf(guest.weddingId, client, true)
        const window = guestChatWindow(day, day.captured_at.getTime())
        if (!window.open || !day.chat_id) return { closed: { window, tz: day.tz } } as const
        const chatId = day.chat_id

        // Реплика гостя записывается в общий чат дня с удержанием допуска.
        const id = uuidv7()
        const { rows } = await client.query<{ created_at: Date }>(
          'insert into messages (id, chat_id, sender_id, guest_id, text) values ($1,$2,null,$3,$4) returning created_at',
          [id, chatId, guest.guestId, text],
        )
        return { guest, chatId, id, createdAt: rows[0]!.created_at }
      })
      if (result.closed) return chatClosedForGuests(reply, result.closed.window, result.closed.tz)
      const { guest, chatId, id, createdAt } = result
      const message = {
        id,
        chatId,
        senderId: null,
        text,
        attachmentUrl: null,
        sentAt: createdAt.toISOString(),
        ...messageEditFields({ created_at: createdAt, edit_version: 0, edited_at: null }, true),
        system: false,
        guestName: guest.name,
        mine: true,
      }
      // Сначала живому каналу, потом уведомление — как у реплики участника.
      await app.realtime.publish({ chatId, type: 'message', actorId: `guest:${guest.guestId}`, payload: { messageId: id } })
      // Команде — тем же путём и тем же получателям, что от участника; автора-пользователя нет.
      await notifyOthers(db(), chatId, guest.weddingId, 'day', null, text)
      return reply.code(201).send(message)
    },
  )

  app.patch('/join/:guestToken/day-chat/messages/:messageId', {
    schema: { body: editMessageSchema(2000) },
  }, async (request, reply) => {
    const { guestToken, messageId } = request.params as { guestToken: string; messageId: string }
    const result = await db().tx(async client => {
      const guest = await guestOfDay(client, guestToken, true)
      const day = await guestDayOf(guest.weddingId, client, true)
      const window = guestChatWindow(day, day.captured_at.getTime())
      if (!window.open || !day.chat_id) return { closed: { window, tz: day.tz } } as const

      const chatId = day.chat_id
      const changed = await editChatMessage(client, chatId, messageId, { guestId: guest.guestId },
        request.body as EditMessageInput, async () => {
          const current = await guestDayOf(guest.weddingId, client, true)
          if (!guestChatWindow(current, current.captured_at.getTime()).open) {
            throw new AppError(423, 'chat_closed_for_guests', 'Чат дня X закрыт для гостей')
          }
        })
      return { chatId, guestId: guest.guestId, ...changed }
    })
    if (result.closed) return chatClosedForGuests(reply, result.closed.window, result.closed.tz)
    const { chatId, guestId, message, previousText } = result
    if (previousText !== null) await app.realtime.publish({ chatId, type: 'message', actorId: `guest:${guestId}`, payload: { editedMessageId: message.id } })
    return { id: message.id, text: message.text, ...messageEditFields(message, true) }
  })

  /* ── альбом ───────────────────────────────────────────────────────── */
  app.get('/weddings/:weddingId/album/card', async request => {
    if (!request.member || request.guest) throw unauthorized('Нужен доступ пары')
    return db().tx(async client => {
      await lockSeatingAccess(client, request)
      return { card: albumCardScope(request.member!.weddingId) }
    })
  })

  app.get('/weddings/:weddingId/album', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (request.guest) {
      const token = readGuestToken(request)
      if (!token) throw unauthorized('Нужна ссылка-приглашение')
      return app.managedMedia!.listGuestAlbum(token, request.guest.weddingId)
    }
    return db().tx(async client => {
      const role = await lockGuestReadAccess(client, request)
      const { rows } = await client.query<Parameters<typeof albumPhotoDto>[0]>(
        `select id,url,approved,created_at,media_upload_id from album_photos
         where wedding_id=$1 and ($2 or approved or media_upload_id is null) order by created_at desc,id desc`,
        [request.member!.weddingId, role === 'couple'],
      )
      await assertSeatingToken(request)
      return rows.map(albumPhotoDto)
    })
  })

  app.post(
    '/weddings/:weddingId/album',
    {
      schema: {
        body: {
          type: 'object',
          required: ['fileUrl', 'consent'],
          additionalProperties: false,
          properties: {
            fileUrl: { type: 'string', maxLength: 500, pattern: '^https?://[^ ]+$' },
            consent: { type: 'boolean' },
          },
        },
      },
    },
    async request => {
      if (!request.guest) throw unauthorized('Нужна ссылка-приглашение')
      throw gone('Откройте альбом по приглашению и загрузите файл с устройства')
    },
  )

  /* «Одобрить все» одним запросом (план миграции §2.3): по кадру — сотня
   * запросов на альбом из сотни фото, и обрыв посередине оставлял альбом
   * наполовину одобренным. Считаем только те, что сменили состояние: повтор
   * отвечает нулём, а не «сто одобрено» заново. */
  app.patch(
    '/weddings/:weddingId/album',
    {
      schema: {
        body: {
          type: 'object',
          required: ['approved'],
          additionalProperties: false,
          properties: { approved: { type: 'boolean' } },
        },
      },
    },
    async (request) => {
      const { approved } = request.body as { approved: boolean }
      return db().tx(async client => {
        const role = await lockSeatingAccess(client, request)
        if (approved && app.appConfig.servicePlanAccessEnforced) {
          await assertServicePlanAccess(client, 'wedding', request.member!.weddingId)
        }
        const res = await client.query(`update album_photos
          set approved=$2, moderated_by=$4, moderated_at=statement_timestamp()
          where wedding_id=$1 and approved<>$2 and ($3 or media_upload_id is null)`,
          [request.member!.weddingId, approved, role === 'couple', request.caller!.userId])
        await assertSeatingToken(request)
        return { updated: res.rowCount ?? 0 }
      })
    },
  )

  app.patch(
    '/weddings/:weddingId/album/:photoId',
    {
      schema: {
        body: {
          type: 'object',
          required: ['approved'],
          additionalProperties: false,
          properties: { approved: { type: 'boolean' } },
        },
      },
    },
    async (request) => {
      const { photoId } = request.params as { photoId: string }
      const { approved } = request.body as { approved: boolean }
      if (!isUuid(photoId)) throw notFound('Кадр не найден')
      return db().tx(async client => {
        const role = await lockSeatingAccess(client, request)
        const weddingId = request.member!.weddingId
        if (approved && app.appConfig.servicePlanAccessEnforced) {
          const allowed = await client.query(`select id from album_photos
            where id=$1 and wedding_id=$2 and ($3 or media_upload_id is null) for update`,
            [photoId, weddingId, role === 'couple'])
          if (!allowed.rowCount) throw notFound('Кадр не найден')
          await assertServicePlanAccess(client, 'wedding', weddingId)
        }
        const { rows } = await client.query<Parameters<typeof albumPhotoDto>[0]>(
          `update album_photos set approved=$3, moderated_by=$5, moderated_at=statement_timestamp()
           where id=$1 and wedding_id=$2 and approved<>$3 and ($4 or media_upload_id is null)
           returning id,url,approved,created_at,media_upload_id`,
          [photoId, weddingId, approved, role === 'couple', request.caller!.userId],
        )
        // A replay still returns the visible photo, with its original moderation receipt.
        const photo = rows[0] ?? (await client.query<Parameters<typeof albumPhotoDto>[0]>(
          `select id,url,approved,created_at,media_upload_id from album_photos
           where id=$1 and wedding_id=$2 and ($3 or media_upload_id is null)`,
          [photoId, weddingId, role === 'couple'],
        )).rows[0]
        if (!photo) throw notFound('Кадр не найден')
        await assertSeatingToken(request)
        return albumPhotoDto(photo)
      })
    },
  )

  app.delete('/weddings/:weddingId/album/:photoId', async (request, reply) => {
    const { photoId } = request.params as { photoId: string }
    if (!isUuid(photoId)) throw notFound('Кадр не найден')
    await db().tx(async (client) => {
      await lockSeatingAccess(client, request)
      const result = await client.query('delete from album_photos where id = $1 and wedding_id = $2', [
        photoId, request.member!.weddingId,
      ])
      if (result.rowCount === 0) throw notFound('Кадр не найден')
      await assertSeatingToken(request)
    })
    return reply.code(204).send()
  })
}
