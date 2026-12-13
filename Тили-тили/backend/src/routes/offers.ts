import type { OfferComparisonTerms } from '../offers/comparison-terms.js'
import { runEnrolledFanout, finishEnrolledFanoutAfterReceipt, type EnrolledEmission } from '../notify/enrolled.js'
import type { FastifyInstance } from 'fastify'
import { assertLegacyBookingSlotReady, bookVendor, lockBookingActor, lockBookingContext, lockBookingReplay, lockResourceOfferContext } from '../deals/book.js'
import { loadSlot } from '../deals/repo.js'
import { withIdempotency } from '../deals/idempotency.js'
import { AppError, conflict, notFound, quotaExceeded, validationFailed } from '../errors.js'
import { isUuid, UUID_ID, uuidv7 } from '../ids.js'
import { notifyVendorOfferEvent } from '../offers/notify.js'
import type { Queryable } from '../plugins/db.js'
import { assertSeatingToken } from '../wedding/access.js'
import { assertProgramEventContext, lockSlotProgramContext, readProgramEventContext, type SlotProgramContext } from '../deals/program-event-context.js'
import { assertOfferEventContext, offerEventContext } from '../offers/event-context.js'
import { lockOrderWedding } from '../orders/context.js'
import { prepareOfferedResourceOrder } from '../orders/resource-order.js'

interface OfferRequestBody {
  entryIds: string[]
  wishes?: string
  budgetHint?: { amount: number; currency: 'RUB' }
}

type RequestFailure =
  | 'not_shortlisted'
  | 'busy'
  | 'already_open'
  | 'unavailable'
  | 'category_changed'

type RequestResult =
  | { entryId: string; status: 'sent'; requestId: string }
  | { entryId: string; status: RequestFailure }

interface WeddingSnapshot {
  date: string | null
  guests_planned: number | null
  city: string | null
  tz: string | null
  archived_at: Date | null
  cancelled_at: Date | null
}

interface RequestedCandidate {
  entry_id: string
  vendor_id: string | null
}

interface LockedVendor {
  id: string
  user_id: string
  category_id: string
  deleted_at: Date | null
  published_at: Date | null
  blocked_at: Date | null
}

async function lockWedding(client: Queryable, weddingId: string): Promise<WeddingSnapshot> {
  const { rows } = await client.query<WeddingSnapshot>(
    `select w.date::text as date, w.guests_planned, c.name as city, w.tz,
            w.archived_at, w.cancelled_at
       from weddings w left join cities c on c.id = w.city_id
      where w.id = $1
      for update of w`,
    [weddingId],
  )
  const wedding = rows[0]
  if (!wedding || wedding.archived_at) throw notFound('Свадьба не найдена')
  if (wedding.cancelled_at) {
    throw conflict('wedding_cancelled', 'Свадьба отменена — запросы предложений отправлять нельзя')
  }
  return wedding
}

async function lockSlot(
  client: Queryable,
  weddingId: string,
  slotId: string,
): Promise<{ id: string; category_id: string }> {
  if (!isUuid(slotId)) throw notFound('Слот не найден')
  const { rows } = await client.query<{ id: string; category_id: string }>(
    'select id, category_id from slots where id = $1 and wedding_id = $2 for update',
    [slotId, weddingId],
  )
  if (!rows[0]) throw notFound('Слот не найден')
  return rows[0]
}

async function recentRequestCount(client: Queryable, weddingId: string): Promise<number> {
  const { rows } = await client.query<{ n: number }>(
    `select count(*)::int as n
       from offer_requests r join slots s on s.id = r.slot_id
      where s.wedding_id = $1 and r.created_at >= now() - interval '24 hours'`,
    [weddingId],
  )
  return rows[0]?.n ?? 0
}

function requestLimit(): AppError {
  return quotaExceeded(
    'offer_requests_limit',
    'За 24 часа для одной свадьбы можно отправить не больше десяти запросов предложений',
  )
}

export async function offerRoutes(app: FastifyInstance): Promise<void> {
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }

  app.post(
    '/weddings/:weddingId/slots/:slotId/offer-requests',
    {
      schema: {
        body: {
          type: 'object',
          required: ['entryIds'],
          additionalProperties: false,
          properties: {
            entryIds: {
              type: 'array',
              minItems: 1,
              maxItems: 3,
              uniqueItems: true,
              items: UUID_ID,
            },
            wishes: { type: 'string', maxLength: 2000 },
            budgetHint: {
              type: 'object',
              required: ['amount', 'currency'],
              additionalProperties: false,
              properties: {
                amount: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
                currency: { type: 'string', enum: ['RUB'] },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const weddingId = request.member!.weddingId
      const actorId = request.caller!.userId
      const { slotId } = request.params as { slotId: string }
      const body = request.body as OfferRequestBody
      const eventContext = readProgramEventContext(request)
      const normalizedEntryIds = body.entryIds.map((entryId) => entryId.toLowerCase())
      // PostgreSQL UUID регистронезависим, а JSON Schema uniqueItems — нет:
      // A… и a… иначе прошли бы как два элемента одной и той же записи.
      if (new Set(normalizedEntryIds).size !== normalizedEntryIds.length) {
        throw validationFailed({ entryIds: 'идентификаторы кандидатов не должны повторяться' })
      }

      return withIdempotency(db(), request, reply, 'offer-requests.create', (tx) =>
        tx<unknown>(async (client) => runEnrolledFanout(client, { owner: 'offer-requests.create', weddingId: weddingId, actorId: request.caller!.userId, request, afterReceipt: true }, async (emissions) => {
          /* Квота принадлежит свадьбе, поэтому эксклюзивный замок свадьбы —
           * первый. Два запроса после девяти увидят 9 и 10 последовательно,
           * а не оба создадут «десятую» строку. */
          const wedding = await lockWedding(client, weddingId)
          await lockBookingActor(client, { weddingId, actorId, sessionId: request.caller!.sessionId,
            policyVersion: app.appConfig.policyVersion })
          const slot = await lockSlot(client, weddingId, slotId)
          const event = await assertLegacyBookingSlotReady(client, { weddingId, slotId, eventContext })

          const recent = await recentRequestCount(client, weddingId)
          // Replay уже вернулся из withIdempotency; новый ключ при полном
          // окне получает 429 даже если один из адресатов уже открыт.
          if (recent >= 10) throw requestLimit()

          const { rows: candidates } = await client.query<RequestedCandidate>(
            `select ss.id as entry_id, ss.vendor_id
               from slot_shortlist ss
              where ss.slot_id = $1 and ss.id = any($2::uuid[])`,
            [slotId, normalizedEntryIds],
          )
          const byEntry = new Map(candidates.map((row) => [row.entry_id, row]))
          const vendorIds = [...new Set(candidates.flatMap((row) => (row.vendor_id ? [row.vendor_id] : [])))].sort()

          /* Общий порядок R-317: запросы до подрядчиков. Сортировка делает
           * порядок одинаковым у batch с entryIds в любом порядке. */
          const { rows: openRequests } = await client.query<{ id: string; vendor_id: string }>(
            `select id, vendor_id from offer_requests
              where slot_id = $1 and vendor_id = any($2::uuid[]) and status = 'open'
              order by id for update`,
            [slotId, vendorIds],
          )
          const openByVendor = new Map(openRequests.map((row) => [row.vendor_id, row.id]))

          const { rows: vendors } = await client.query<LockedVendor>(
            `select v.id, v.user_id, v.category_id, u.deleted_at, v.published_at, v.blocked_at
               from vendors v join users u on u.id = v.user_id
              where v.id = any($1::uuid[])
              order by v.id
              for share of u, v`,
            [vendorIds],
          )
          const byVendor = new Map(vendors.map((row) => [row.id, row]))

          const busyVendors = new Set<string>()
          if (event.date && vendorIds.length > 0) {
            const { rows: busy } = await client.query<{ vendor_id: string }>(
              `select b.vendor_id
                 from vendor_busy_dates b
                where b.vendor_id = any($1::uuid[]) and b.date = $2::date
                  and not exists (
                    select 1 from deals mine
                     where mine.id = b.deal_id and mine.wedding_id = $3
                  )
                order by b.vendor_id`,
              [vendorIds, event.date, weddingId],
            )
            for (const row of busy) busyVendors.add(row.vendor_id)
          }

          const failures = new Map<string, RequestFailure>()
          const eligible: { entryId: string; vendor: LockedVendor }[] = []
          for (const entryId of body.entryIds) {
            const candidate = byEntry.get(entryId.toLowerCase())
            if (!candidate) {
              failures.set(entryId, 'not_shortlisted')
              continue
            }
            const vendor = candidate.vendor_id ? byVendor.get(candidate.vendor_id) : undefined
            if (!vendor || vendor.deleted_at || !vendor.published_at || vendor.blocked_at) {
              failures.set(entryId, 'unavailable')
              continue
            }
            if (vendor.category_id !== slot.category_id) {
              failures.set(entryId, 'category_changed')
              continue
            }
            if (openByVendor.has(vendor.id)) {
              failures.set(entryId, 'already_open')
              continue
            }
            if (busyVendors.has(vendor.id)) {
              failures.set(entryId, 'busy')
              continue
            }
            eligible.push({ entryId, vendor })
          }

          // Batch неделим относительно квоты: не выбираем «первых, кому
          // хватило», иначе перестановка entryIds меняла бы адресатов.
          if (recent + eligible.length > 10) throw requestLimit()

          const requestByEntry = new Map<string, string>()
          for (const item of [...eligible].sort((a, b) => a.vendor.id.localeCompare(b.vendor.id))) {
            const requestId = uuidv7()
            await client.query(
              `insert into offer_requests (
                 id, slot_id, vendor_id, wedding_date, guests, city, wishes,
                 budget_hint, currency, created_by, program_event_context
               ) values ($1, $2, $3, $4::date, $5, $6, $7, $8, 'RUB', $9, $10::jsonb)`,
              [
                requestId,
                slotId,
                item.vendor.id,
                event.date,
                wedding.guests_planned,
                wedding.city,
                body.wishes ?? null,
                body.budgetHint?.amount ?? null,
                actorId,
                JSON.stringify(offerEventContext(event)),
              ],
            )
            await notifyVendorOfferEvent(client, item.vendor.user_id, event.timeZone, 'created', emissions)
            requestByEntry.set(item.entryId, requestId)
          }

          const results: RequestResult[] = body.entryIds.map((entryId) => {
            const requestId = requestByEntry.get(entryId)
            if (requestId) return { entryId, status: 'sent', requestId }
            return { entryId, status: failures.get(entryId)! }
          })

          if (eligible.length === 0) {
            return {
              status: 409,
              body: {
                error: {
                  code: 'no_request_sent',
                  message: 'Ни одному из выбранных кандидатов запрос не отправлен',
                  details: { results },
                },
              },
            }
          }
          return { status: 201, body: { results } }
        }), { afterReceipt: finishEnrolledFanoutAfterReceipt }),
        true, async client => {
          await lockBookingReplay(client, { weddingId, slotId, actorId,
            sessionId: request.caller!.sessionId, policyVersion: app.appConfig.policyVersion, eventContext })
          await assertSeatingToken(request)
        },
      )
    },
  )

  const registerAcceptance = (operation: 'accept' | 'resource-order') => app.post(
    `/weddings/:weddingId/offers/:offerId/${operation}`,
    {
      schema: {
        params: {
          type: 'object', required: ['weddingId', 'offerId'], additionalProperties: false,
          properties: { weddingId: UUID_ID, offerId: UUID_ID },
        },
      },
    },
    async (request, reply) => {
      const { offerId } = request.params as { offerId: string }
      const weddingId = request.member!.weddingId
      const eventContext = readProgramEventContext(request)
      const resourceOrder = operation === 'resource-order'
      const actor = { userId: request.caller!.userId, sessionId: request.caller!.sessionId,
        policyVersion: app.appConfig.policyVersion }
      const bookingActor = { weddingId, actorId: actor.userId, sessionId: actor.sessionId, policyVersion: actor.policyVersion }
      const accept = async (client: Queryable, afterLastWrite: EnrolledEmission['afterLastWrite'], emissions?: EnrolledEmission) => {
        // Resolve only inside the caller's wedding; no lock before the wedding/actor/slot.
        const { rows: located } = await client.query<{ request_id: string; slot_id: string; vendor_id: string | null }>(
          `select o.request_id, r.slot_id, r.vendor_id from offers o
             join offer_requests r on r.id = o.request_id
             join slots s on s.id = r.slot_id
            where o.id = $1 and s.wedding_id = $2`, [offerId, weddingId],
        )
        const location = located[0]
        if (!location) throw notFound('Предложение не найдено')
        const slotScope = { weddingId, slotId: location.slot_id, eventContext }
        const context = resourceOrder && location.vendor_id
          ? await lockResourceOfferContext(client, { ...slotScope, vendorId: location.vendor_id, actor })
          : await lockBookingContext(client, { ...bookingActor, ...slotScope })
        const { rows: requests } = await client.query<{
          vendor_id: string | null; status: string; close_reason: string | null; wedding_date: string | null
          program_event_context: SlotProgramContext | null
        }>(
          `select vendor_id, status, close_reason, wedding_date::text as wedding_date, program_event_context
             from offer_requests where id = $1 and slot_id = $2 for update`,
          [location.request_id, context.slotId],
        )
        const incoming = requests[0]
        if (!incoming) throw notFound('Предложение не найдено')
        await assertOfferEventContext(client, weddingId, context.slotId, incoming.program_event_context, incoming.wedding_date)
        if (incoming.wedding_date !== context.date || incoming.close_reason === 'date_changed') {
          throw conflict('offer_stale_date', 'Предложение на прежнюю дату — запросите заново')
        }
        if (incoming.status !== 'open') throw conflict('request_closed', 'Запрос уже закрыт')
        // Request is the version mutex shared with vendor replies. A package deletion
        // can update offers through SET NULL; locking the offer here would deadlock.
        const { rows: offers } = await client.query<{
          kind: string; package_id: string | null; title: string; includes: string[]; price: string;
          superseded_at: Date | null; accepted_at: Date | null; expired: boolean; comparison_terms: OfferComparisonTerms | null
        }>(
          `select kind, package_id, title, includes, price::text as price, superseded_at, accepted_at, comparison_terms,
                  valid_until < (clock_timestamp() at time zone coalesce($3, 'Europe/Moscow'))::date as expired
             from offers where id = $1 and request_id = $2`,
          [offerId, location.request_id, context.weddingTz],
        )
        const offer = offers[0]
        if (!offer) throw notFound('Предложение не найдено')
        if (offer.superseded_at) throw conflict('offer_superseded', 'Подрядчик изменил предложение — проверьте новые условия')
        if (offer.accepted_at) throw conflict('request_closed', 'Предложение уже принято')
        if (offer.kind === 'decline') throw conflict('offer_declined', 'Подрядчик отказался от запроса')
        if (offer.expired) throw conflict('offer_expired', 'Срок предложения истёк — запросите новое')
        if (!incoming.vendor_id) throw conflict('vendor_unavailable', 'Анкета подрядчика недоступна')
        let dealId: string
        if (resourceOrder) {
          if (incoming.vendor_id !== location.vendor_id) throw conflict('vendor_unavailable', 'Анкета подрядчика изменилась — обновите предложения')
          const draft = await prepareOfferedResourceOrder(client,
            { ...slotScope, actor, vendorId: incoming.vendor_id, packageId: offer.package_id },
            { name: offer.title, items: offer.includes, price: offer.price, comparisonTerms: offer.comparison_terms })
          dealId = draft.dealId
          // A resource agreement is still pending. Other vendors' offers remain open.
          await client.query(`update offer_requests set status='closed',close_reason='resource_agreement',closed_at=now()
            where id=$1`, [location.request_id])
        } else {
          dealId = await bookVendor(client, context, {
            price: Number(offer.price),
            performer: { kind: 'offer', vendorId: incoming.vendor_id, packageId: offer.package_id,
              packageTitle: offer.title, packageIncludes: offer.includes, comparisonTerms: offer.comparison_terms ?? null },
          }, emissions)
        }
        // The accepted breakdown survives deletion of the historical offer.
        await client.query(`insert into offer_price_breakdowns(deal_id,base_amount,components)
          select $2,base_amount,components from offer_price_breakdowns where offer_id=$1`, [offerId, dealId])
        // Snapshot is already in the deal; the offer link is not its source of truth.
        await client.query('update offers set accepted_at = now(), deal_id = $2 where id = $1', [offerId, dealId])
        afterLastWrite(async () => {
          const current = (await client.query<{ expired: boolean; deal_id: string | null; accepted_at: Date | null }>(
            `select valid_until < (clock_timestamp() at time zone coalesce($2, 'Europe/Moscow'))::date as expired,
              deal_id,accepted_at from offers where id=$1`, [offerId, context.weddingTz])).rows[0]
          if (!current || !current.accepted_at || current.deal_id !== dealId) throw conflict('request_closed', 'Предложение уже принято')
          if (current.expired) throw conflict('offer_expired', 'Срок предложения истёк — запросите новое')
        })
        return { status: 200, body: (await loadSlot(client, context.slotId, true))! }
      }
      return withIdempotency(db(), request, reply, `offers.${operation}`, tx => {
        if (!resourceOrder) {
          return tx(client => runEnrolledFanout(client, { owner: 'offers.accept', weddingId, actorId: actor.userId, request, afterReceipt: true },
            emissions => accept(client, emissions.afterLastWrite, emissions)), { afterReceipt: finishEnrolledFanoutAfterReceipt })
        }
        let checkOffer: (() => Promise<void>) | undefined
        return tx(client => accept(client, check => { checkOffer = check }), { afterReceipt: async () => {
          await checkOffer?.()
          await assertSeatingToken(request)
        } })
      }, true, async client => {
        if (resourceOrder) {
          await lockOrderWedding(client, weddingId, false)
          await lockBookingActor(client, bookingActor)
        } else {
          await lockBookingReplay(client, bookingActor)
        }
        const scoped = (await client.query<{ slot_id: string; selected: boolean;
          program_event_context: SlotProgramContext | null; wedding_date: string | null }>(
          `select r.slot_id,coalesce(o.deal_id=s.deal_id,false) selected,
              r.program_event_context,r.wedding_date::text
             from offers o join offer_requests r on r.id=o.request_id
             join slots s on s.id=r.slot_id where o.id=$1 and s.wedding_id=$2`, [offerId, weddingId])
        ).rows[0]
        if (!scoped) throw notFound('Предложение не найдено')
        if (resourceOrder && !scoped.selected) {
          throw conflict('resource_order_slot_changed', 'Выбор исполнителя изменился — обновите позицию')
        }
        const event = resourceOrder
          ? await assertOfferEventContext(client, weddingId, scoped.slot_id, scoped.program_event_context, scoped.wedding_date)
          : await lockSlotProgramContext(client, weddingId, scoped.slot_id)
        assertProgramEventContext(event, eventContext)
        await assertSeatingToken(request)
      })
    },
  )
  registerAcceptance('accept')
  registerAcceptance('resource-order')
}
