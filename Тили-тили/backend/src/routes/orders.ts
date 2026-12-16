import { prepareCalendarFinancialDraft, prepareLegacyCalendarScope } from '../resources/legacy-calendar-scope.js'
import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { AppError, conflict, forbidden, notFound, validationFailed } from '../errors.js'
import { UUID_ID } from '../ids.js'
import { ref } from '../contract/schemas.generated.js'
import { readKeyHeader } from '../deals/idempotency.js'
import type { Queryable } from '../plugins/db.js'
import { lockOrderContext, lockOrderPrincipal, lockOrderReadContext, lockOrderWedding, type OrderActor, type OrderContext } from '../orders/context.js'
import { assertDeliveryActor, notifyDelivery, readDelivery, writeDelivery, type DeliveryWrite } from '../orders/delivery.js'
import type { DeliveryMediaScope, DeliveryUploadInput } from '../media/service.js'
import { sendManagedFile } from '../media/routes.js'
import { mediaStorageIdentity } from '../media/config.js'
import { loadOrder, readOrder, patchOrderBrief, createOrderPart, patchOrderPart, cancelOrderPart,
  type CreateOrderPartInput, type PatchOrderPartInput, type OrderInput } from '../orders/model.js'
import { createAdditionalSlot, createOrderAssignment, cancelOrderAssignment, type AdditionalSlotDto, type AdditionalSlotInput, type CreateOrderAssignmentInput } from '../orders/assignments.js'
import { EXECUTION_KINDS, getCategoryBrief } from '../orders/catalog.js'
import { publishOrderTerms, loadOrderTerms, acceptOrderTerms, publishOrderPriceAmendment, readVendorOrderNextAction } from '../orders/terms.js'
import { assertTermsProofAvailable } from '../orders/terms-token.js'
import { loadOrderResourcePlan, saveOrderResourcePlan, type ResourcePlanLineInput } from '../orders/resource-plan.js'
import { prepareCatalogResourceOrder, type ResourceOrderPreparationInput, type ResourceOrderPreparationResult } from '../orders/resource-order.js'
import { cancelPendingVendorReplacement, confirmVendorReplacement, loadVendorReplacement } from '../orders/resource-vendor-replacement.js'
import { commitAgreedOrderResources, replaceAgreedOrderResources, loadOrderResourceCommitments, adoptLegacyOrderResources,
  type CommitResourceInput, type AdoptLegacyResourceInput } from '../resources/commitments.js'
import { lockLegacyBookingCompanies } from '../resources/booking-boundary.js'
import { lockExternalContact, patchExternalContact, validateExternalContact } from '../orders/external-contact.js'
import { assertSeatingToken } from '../wedding/access.js'
import { previewOfferPriceChange } from '../offers/price-breakdown.js'
import { loadOrderPriceBreakdown, quoteOrderPriceAmendment } from '../orders/price-amendment.js'
import { applyVenueMenuAction, listVenueBanquetBookings, previewVenueBanquetMenu, readVenueMenuAgreement,
  readVenueMenuScope, type BanquetMenuAction } from '../orders/banquet-menu.js'
import type { components } from '../contract/api.generated.js'
import { applySafeDealDelivery, safeDealDeliveryControls } from '../safe-deal/model.js'
import { createSafeDealProcessor } from '../safe-deal/operations.js'
import type { SafeDealConnection } from '../safe-deal/activation.js'
import { registerSafeDealRoutes } from './safeDeal.js'

/** Private draft editing never changes accepted prices, payments or date holds. */
export async function orderRoutes(app: FastifyInstance,
  safeDeal?: SafeDealConnection): Promise<void> {
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }
  const actor = (request: FastifyRequest): OrderActor => ({ ...request.caller!, policyVersion: app.appConfig.policyVersion })
  const termsProof = () => ({ secret: app.appConfig.jwtAccessSecret ?? '' })
  app.addHook('preHandler', async (request, reply) => {
    if (request.routeOptions.url?.startsWith('/deals/:dealId/order')) reply.header('Cache-Control', 'no-store')
  })
  const params = { type: 'object', required: ['dealId'], properties: { dealId: UUID_ID } }
  async function input(client: Queryable, request: FastifyRequest): Promise<OrderInput> {
    const { dealId } = request.params as { dealId: string }
    // Nonlocking base ACL precedes the foreign calendar prefix and any private receipt.
    const row = await client.query<{ wedding_id: string }>(`select d.wedding_id from deals d
      where d.id=$1 and (
        exists(select 1 from wedding_members m where m.wedding_id=d.wedding_id and m.user_id=$2 and m.role='couple')
        or exists(select 1 from vendors v join users u on u.id=v.user_id
          where v.id=d.vendor_id and v.user_id=$2 and u.deleted_at is null and v.blocked_at is null)
      )`, [dealId, request.caller!.userId])
    if (!row.rows[0]) throw notFound('Заказ не найден')
    return { weddingId: row.rows[0].wedding_id, dealId, actor: actor(request) }
  }
  registerSafeDealRoutes(app, { db, actor, input, connection: safeDeal,
    processor: safeDeal && app.db ? createSafeDealProcessor(app.db, safeDeal) : undefined })

  app.get('/deals/:dealId/order', { preHandler: app.requireConsent, schema: { params } }, async (request, reply) => {
    const result = await db().tx(async client => loadOrder(client, await input(client, request)))
    reply.header('ETag', `"${result.version}"`)
    return result
  })
  app.get('/deals/:dealId/order/catalog', { preHandler: app.requireConsent, schema: { params } }, request => db().tx(async client => {
    const scope = await input(client, request)
    const context = await lockOrderContext(client, scope.weddingId, scope.dealId, scope.actor, false)
    const category = getCategoryBrief(context.categoryId)
    if (!category) throw new AppError(422, 'unknown_category', 'Категория заказа не поддерживается')
    const wedding = (await client.query<{ tz: string | null }>('select tz from weddings where id=$1', [scope.weddingId])).rows[0]!
    const zones = await client.query<{ assignment_id: string; program_event_id: string; time_zone: string | null }>(
      `select a.id as assignment_id,a.program_event_id,e.time_zone from order_assignments a
       join wedding_events e on e.id=a.program_event_id and e.wedding_id=a.wedding_id
       where a.wedding_id=$1 and a.deal_id=$2 order by a.id for share of e`, [scope.weddingId, scope.dealId])
    const resourceReplacement = await loadVendorReplacement(client, context)
    const predecessor = ['candidate', 'contacted', 'negotiating'].includes(context.state)
      ? resourceReplacement?.replacesDealId ?? null : null
    const positions = context.actorRole === 'couple' && !resourceReplacement?.stale
      ? await client.query<{ id: string; program_event_id: string | null; label: string }>(
      `select s.id,case when $5::uuid is null then s.program_event_id else coalesce(s.program_event_id,
         (select e.id from wedding_events e where e.wedding_id=s.wedding_id and e.is_main)) end as program_event_id,s.label
       from slots s where s.wedding_id=$1 and s.category_id=$2 and ($5::uuid is null or s.id=$3)
       and ((s.id=$3 and (s.deal_id=$4 or s.deal_id=$5)) or (s.deal_id is null and s.program_event_id is not null))
       and not exists(select 1 from order_assignments a where a.wedding_id=s.wedding_id and a.slot_id=s.id
          and a.cancelled_at is null and a.source<>'replacement_draft' and a.deal_id<>$4
          and not(s.id=$3 and a.deal_id is not distinct from $5::uuid)) order by s.created_at,s.id for share of s`,
       [scope.weddingId, context.categoryId, context.slotId, scope.dealId, predecessor]) : { rows: [] }
    return { weddingId: scope.weddingId, primarySlotId: context.slotId, actorRole: context.actorRole, timeZone: wedding.tz,
      dealState: context.state, vendorId: context.vendorId,
      draftEditable: context.state !== 'cancelled' && !resourceReplacement?.stale,
      ...(resourceReplacement ? { resourceReplacement } : {}),
      assignmentTimeZones: zones.rows.map(row => ({ assignmentId: row.assignment_id, programEventId: row.program_event_id, timeZone: row.time_zone })),
      eligiblePositions: positions.rows.map(row => ({ slotId: row.id, programEventId: row.program_event_id, isPrimary: row.id === context.slotId, label: row.label })),
      category, executionKinds: EXECUTION_KINDS }
  }))
  async function mutate(request: FastifyRequest, action: (client: Queryable, scope: OrderInput, order: OrderContext) => Promise<unknown>,
    beforeReplay?: (client: Queryable, scope: OrderInput, order: OrderContext) => Promise<void>,
    replayResult?: (client: Queryable, scope: OrderInput) => Promise<unknown>,
    finalize?: () => Promise<void>) {
    const clientKey = readKeyHeader(request, true)!
    const route = request.routeOptions.url!
    const key = `${request.caller!.userId}:${route}:${clientKey}`
    const hash = createHash('sha256').update(`${request.url}\n${JSON.stringify(request.body ?? null)}`).digest('hex')
    return db().tx(async client => {
      const scope = await input(client, request)
      // Also precedes replay: a saved response must not bypass revoked membership/session/consent.
      const order = await lockOrderContext(client, scope.weddingId, scope.dealId, scope.actor)
      if (beforeReplay) await beforeReplay(client, scope, order)
      const claimed = await client.query(`insert into idempotency_keys(key,user_id,route,request_hash)
        values($1,$2,$3,$4) on conflict(key) do nothing returning key`, [key, scope.actor.userId, route, hash])
      if (!claimed.rows[0]) {
        const existing = (await client.query<{ request_hash: string; status: number | null; body: unknown }>(
          'select request_hash,status,body from idempotency_keys where key=$1 for update', [key])).rows[0]
        if (!existing || existing.status === null) throw new AppError(409, 'idempotency_in_progress', 'Запрос ещё выполняется')
        if (existing.request_hash !== hash) throw new AppError(409, 'idempotency_key_reused', 'Ключ уже использован для другого запроса')
        const result = replayResult ? await replayResult(client, scope) : existing.body
        if (finalize) await finalize()
        return result
      }
      const result = await action(client, scope, order)
      await client.query('update idempotency_keys set status=200,body=$2::jsonb where key=$1', [key, JSON.stringify(result)])
      if (finalize) await finalize()
      return result
    })
  }
  const options = (body: object, extraParams: Record<string, object> = {}) => ({ preHandler: app.requireConsent,
    schema: { params: { ...params, required: ['dealId', ...Object.keys(extraParams)], properties: { ...params.properties, ...extraParams } }, body } })
  const previewOptions = options(ref('OrderPriceChangeInput'))
  app.post('/deals/:dealId/order/price-preview', { ...previewOptions,
    schema: { ...previewOptions.schema, response: { 200: ref('OrderPriceChangePreview') } },
  }, request => db().tx(async client => {
    const scope = await input(client, request)
    const order = await lockOrderReadContext(client, scope.weddingId, scope.dealId, scope.actor)
    if (order.state === 'cancelled' || order.state === 'done') {
      throw conflict('price_preview_unavailable', 'Заказ закрыт для изменений')
    }
    const current = await loadOrderPriceBreakdown(client, scope.dealId)
    if (!current?.components.some(line => line.formula)) {
      throw conflict('price_preview_unavailable', 'В принятом предложении нет расчётных доплат')
    }
    const { changes } = request.body as components['schemas']['OrderPriceChangeInput']
    const result = previewOfferPriceChange(current, changes)
    const amendment = await quoteOrderPriceAmendment(client, order, result.difference)
    await assertSeatingToken(request)
    return amendment ? { ...result, amendment } : result
  }))
  app.get('/deals/:dealId/order/next-action', { preHandler: app.requireConsent, schema: { params,
    response: { 200: ref('VendorOrderNextAction') } } }, request => db().tx(async client => {
    const result = await readVendorOrderNextAction(client, await input(client, request))
    await assertSeatingToken(request)
    return result
  }))
  app.get('/deals/:dealId/order/delivery', { preHandler: app.requireConsent, schema: { params,
    response: { 200: ref('OrderDeliveryView') } } }, request => db().tx(async client => {
    const scope = await input(client, request)
    const order = await lockOrderReadContext(client, scope.weddingId, scope.dealId, scope.actor)
    const result = await readDelivery(client, order, scope.actor.userId, app.managedMedia?.canUploadDelivery(app.appConfig.env) ?? false)
    const controls = await safeDealDeliveryControls(client, order, scope.actor.userId, safeDeal?.scope)
    await assertSeatingToken(request)
    return { ...result, ...controls }
  }))
  app.get('/deals/:dealId/order/banquet-menu-bookings', { preHandler: app.requireConsent, schema: {
    params, response: { 200: ref('VenueBanquetMenuBookings') },
  } }, request => db().tx(async client => {
    const scope = await input(client, request)
    const order = await lockOrderReadContext(client, scope.weddingId, scope.dealId, scope.actor)
    const result = await listVenueBanquetBookings(client, order.weddingId, order.dealId)
    await assertSeatingToken(request)
    return result
  }))
  app.get('/deals/:dealId/order/events/:eventId/banquet-menu/preview', { preHandler: app.requireConsent, schema: {
    params: { ...params, required: ['dealId', 'eventId'], properties: { ...params.properties, eventId: UUID_ID } },
  } }, request => db().tx(async client => {
    const scope = await input(client, request)
    const { eventId } = request.params as { eventId: string }
    const order = await lockOrderReadContext(client, scope.weddingId, scope.dealId, scope.actor)
    const result = await previewVenueBanquetMenu(client, order, eventId)
    await assertSeatingToken(request)
    return result
  }))
  const menuAgreementPath = '/deals/:dealId/order/events/:eventId/banquet-menu/agreement'
  const menuParams = { ...params, required: ['dealId', 'eventId'], properties: { ...params.properties, eventId: UUID_ID } }
  app.get(menuAgreementPath, { preHandler: app.requireConsent, schema: { params: menuParams,
    response: { 200: ref('VenueBanquetMenuAgreement') } },
  }, request => db().tx(async client => {
    const scope = await input(client, request)
    const { eventId } = request.params as { eventId: string }
    const order = await lockOrderReadContext(client, scope.weddingId, scope.dealId, scope.actor)
    const result = await readVenueMenuAgreement(client, await readVenueMenuScope(client, order, eventId))
    await assertSeatingToken(request)
    return result
  }))
  app.post(menuAgreementPath, { preHandler: app.requireConsent, schema: { params: menuParams,
    body: ref('VenueBanquetMenuAction'), response: { 200: ref('VenueBanquetMenuAgreement') } },
  }, request => {
    const { eventId } = request.params as { eventId: string }
    const body = request.body as BanquetMenuAction
    const key = readKeyHeader(request, true)!
    return db().tx(async client => {
      const scope = await input(client, request)
      const order = await lockOrderContext(client, scope.weddingId, scope.dealId, scope.actor)
      const result = await applyVenueMenuAction(client, order, eventId, scope.actor.userId, key, body)
      await assertSeatingToken(request)
      return result
    })
  })
  const deliveryOptions = options(ref('OrderDeliveryWrite'))
  app.post('/deals/:dealId/order/delivery', { ...deliveryOptions,
    schema: { ...deliveryOptions.schema, response: { 200: ref('OrderDeliveryReceipt') } } }, request => {
    const body = request.body as DeliveryWrite
    const config = app.appConfig.mediaStorage
    const storageId = config && app.managedMedia ? mediaStorageIdentity(config) : null
    return mutate(request, async (client, scope, order) => {
      const actorId = scope.actor.userId
      const delivered = await writeDelivery(client, order, actorId, body, storageId)
      const safeDealApplied = await applySafeDealDelivery(client, order, actorId, safeDeal?.scope, delivered)
      if (!safeDealApplied) await notifyDelivery(client, order, actorId, delivered.kind)
      return delivered
    },
      async (_client, _scope, order) => assertDeliveryActor(order, body.kind), undefined, () => assertSeatingToken(request))
  })
  const deliveryFilePath = '/deals/:dealId/order/delivery/files'
  const deliveryFileParams = { ...params, required: ['dealId', 'uploadId'], properties: { ...params.properties, uploadId: UUID_ID } }
  const deliveryFileOptions = { preHandler: app.requireConsent, schema: { params: deliveryFileParams } }
  const media = () => {
    if (!app.managedMedia) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.managedMedia
  }
  const mediaScope = (request: FastifyRequest): DeliveryMediaScope => ({
    dealId: (request.params as { dealId: string }).dealId, actorId: request.caller!.userId,
    lockAccess: async (q, write) => {
      const scope = await input(q, request)
      const lock = write ? lockOrderContext : lockOrderReadContext
      return lock(q, scope.weddingId, scope.dealId, scope.actor)
    },
    assertCurrent: () => assertSeatingToken(request),
  })
  const deliveryFileId = (request: FastifyRequest) => (request.params as { uploadId: string }).uploadId
  app.post(deliveryFilePath, options(ref('OrderDeliveryUploadWrite')), async (request, reply) => {
    const result = await media().issueDelivery(mediaScope(request), request.body as DeliveryUploadInput,
      readKeyHeader(request, true)!, app.appConfig.env)
    return reply.code(201).send(result)
  })
  app.get(`${deliveryFilePath}/:uploadId`, deliveryFileOptions, request =>
    media().deliveryStatus(mediaScope(request), deliveryFileId(request)))
  app.post(`${deliveryFilePath}/:uploadId/complete`, deliveryFileOptions, async (request, reply) => {
    const result = await media().completeDelivery(mediaScope(request), deliveryFileId(request))
    return reply.code(result.state === 'processing' ? 202 : 200).send(result)
  })
  app.delete(`${deliveryFilePath}/:uploadId`, deliveryFileOptions, request =>
    media().removeDelivery(mediaScope(request), deliveryFileId(request)))
  app.get(`${deliveryFilePath}/:uploadId/content`, deliveryFileOptions, async (request, reply) => {
    const file = await media().deliverDelivery(mediaScope(request), deliveryFileId(request))
    return sendManagedFile(request, reply, file, file.contentType === 'application/pdf' ? 'material.pdf' : 'material.webp')
  })
  app.post('/weddings/:weddingId/slots/additional', { preHandler: app.requireConsent,
    schema: { params: { type: 'object', required: ['weddingId'], properties: { weddingId: UUID_ID } },
      body: ref('AdditionalSlotCreate'), response: { 201: ref('AdditionalSlotDto') } } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const clientKey = readKeyHeader(request, true)!, route = request.routeOptions.url!
    const currentActor = actor(request), key = `${currentActor.userId}:${route}:${clientKey}`
    const hash = createHash('sha256').update(`${request.url}\n${JSON.stringify(request.body ?? null)}`).digest('hex')
    const { weddingId } = request.params as { weddingId: string }
    const body = request.body as Omit<AdditionalSlotInput, 'weddingId' | 'actor'>
    const result = await db().tx(async client => {
      // Current authority is pinned before the receipt, including saved replies.
      await prepareLegacyCalendarScope(client, { weddingIds: [weddingId], actor: currentActor })
      await lockOrderWedding(client, weddingId)
      await lockOrderPrincipal(client, currentActor)
      const member = (await client.query<{ role: string }>(
        'select role from wedding_members where wedding_id=$1 and user_id=$2 for share', [weddingId, currentActor.userId])).rows[0]
      if (!member) throw notFound('Свадьба не найдена')
      if (member.role !== 'couple') throw forbidden('Позиции услуг создаёт пара')
      const event = await client.query('select id from wedding_events where wedding_id=$1 and id=$2 for share', [weddingId, body.programEventId])
      if (!event.rowCount) throw notFound('Мероприятие не найдено')
      const claimed = await client.query(`insert into idempotency_keys(key,user_id,route,request_hash)
        values($1,$2,$3,$4) on conflict(key) do nothing returning key`, [key, currentActor.userId, route, hash])
      if (!claimed.rowCount) {
        const cached = (await client.query<{ request_hash: string; status: number | null; body: AdditionalSlotDto }>(
          'select request_hash,status,body from idempotency_keys where key=$1 for update', [key])).rows[0]
        if (!cached || cached.status === null) throw conflict('idempotency_in_progress', 'Запрос ещё выполняется')
        if (cached.request_hash !== hash) throw conflict('idempotency_key_reused', 'Ключ уже использован для другого запроса')
        const slot = (await client.query<{ category_id: string; program_event_id: string | null; label: string }>(
          'select category_id,program_event_id,label from slots where wedding_id=$1 and id=$2 for share', [weddingId, cached.body.id])).rows[0]
        if (!slot || cached.status !== 201 || slot.category_id !== body.categoryId || slot.program_event_id !== body.programEventId.toLowerCase() || slot.label !== body.label) {
          throw conflict('additional_slot_changed', 'Позиция мероприятия изменилась — обновите список')
        }
        await assertSeatingToken(request)
        return { body: cached.body, replayed: true }
      }
      const created = await createAdditionalSlot(client, { ...body, weddingId, actor: currentActor })
      await client.query('update idempotency_keys set status=201,body=$2::jsonb where key=$1', [key, JSON.stringify(created)])
      // A later event/slot/audit/receipt wait can outlive an otherwise pinned JWT.
      // Throwing here rolls back the position, its audit and its receipt together.
      await assertSeatingToken(request)
      return { body: created, replayed: false }
    })
    if (result.replayed) reply.header('idempotent-replay', 'true')
    return reply.code(201).send(result.body)
  })
  app.get('/vendors/:vendorId/booking-policy', { preHandler: app.requireConsent,
    schema: { params: { type: 'object', required: ['vendorId'], properties: { vendorId: UUID_ID } } } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { vendorId } = request.params as { vendorId: string }
    return db().tx(async client => {
      await prepareLegacyCalendarScope(client, { vendorIds: [vendorId], actor: actor(request) })
      await lockOrderPrincipal(client, actor(request))
      await lockLegacyBookingCompanies(client, [vendorId])
      const company = await client.query(`select v.id from vendors v join users u on u.id=v.user_id
        where v.id=$1 and v.published_at is not null and v.blocked_at is null and u.deleted_at is null`, [vendorId])
      if (!company.rowCount) throw notFound('Подрядчик недоступен')
      const policy = (await client.query<{ mode: 'legacy_day' | 'resources'; revision: string }>(
        'select mode,revision::text from vendor_availability_policy where vendor_id=$1 for share', [vendorId])).rows[0]
      return { mode: policy?.mode ?? 'legacy_day', revision: policy?.revision ?? '0' }
    })
  })
  app.post('/weddings/:weddingId/slots/:slotId/resource-order', { preHandler: app.requireConsent,
    schema: { params: { type: 'object', required: ['weddingId', 'slotId'], properties: { weddingId: UUID_ID, slotId: UUID_ID } },
      body: ref('ResourceOrderPreparationWrite') } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const clientKey = readKeyHeader(request, true)!, route = request.routeOptions.url!
    const currentActor = actor(request), key = `${currentActor.userId}:${route}:${clientKey}`
    const hash = createHash('sha256').update(`${request.url}\n${JSON.stringify(request.body ?? null)}`).digest('hex')
    const scope = request.params as { weddingId: string; slotId: string }
    const body = request.body as Omit<ResourceOrderPreparationInput, 'weddingId' | 'slotId' | 'actor'>
    return db().tx(async client => {
      await prepareCalendarFinancialDraft(client, { weddingIds: [scope.weddingId], vendorIds: [body.vendorId], actor: currentActor })
      await lockOrderWedding(client, scope.weddingId)
      await lockOrderPrincipal(client, currentActor)
      const member = (await client.query<{ role: string }>(
        'select role from wedding_members where wedding_id=$1 and user_id=$2 for share', [scope.weddingId, currentActor.userId])).rows[0]
      if (!member) throw notFound('Свадьба не найдена')
      if (member.role !== 'couple') throw forbidden('Исполнителя и финансовый заказ выбирает участник пары')
      const slot = await client.query('select id from slots where wedding_id=$1 and id=$2 for update', [scope.weddingId, scope.slotId])
      if (!slot.rowCount) throw notFound('Позиция услуги не найдена')
      const claimed = await client.query(`insert into idempotency_keys(key,user_id,route,request_hash)
        values($1,$2,$3,$4) on conflict(key) do nothing returning key`, [key, currentActor.userId, route, hash])
      if (!claimed.rowCount) {
        const cached = (await client.query<{ request_hash: string; status: number | null; body: ResourceOrderPreparationResult }>(
          'select request_hash,status,body from idempotency_keys where key=$1 for update', [key])).rows[0]
        if (!cached || cached.status === null) throw conflict('idempotency_in_progress', 'Запрос ещё выполняется')
        if (cached.request_hash !== hash) throw conflict('idempotency_key_reused', 'Ключ уже использован для другого запроса')
        const fresh = await prepareCatalogResourceOrder(client, {
          ...scope, ...body, actor: currentActor,
          expectedSelectedDealId: body.replaceSelected ? body.expectedSelectedDealId : cached.body.dealId,
        }, body.replaceSelected ? cached.body.dealId : undefined)
        return { ...fresh, created: cached.body.created }
      }
      const result = await prepareCatalogResourceOrder(client, { ...scope, ...body, actor: currentActor })
      await client.query('update idempotency_keys set status=200,body=$2::jsonb where key=$1', [key, JSON.stringify(result)])
      return result
    })
  })
  const coupleBeforeReplay = async (client: Queryable, scope: OrderInput) => {
    const member = (await client.query<{ role: string }>(
      'select role from wedding_members where wedding_id=$1 and user_id=$2 for share', [scope.weddingId, scope.actor.userId])).rows[0]
    if (member?.role !== 'couple') throw forbidden('Бронь ресурсов подтверждает участник пары')
  }
  app.post('/deals/:dealId/order/resource-vendor-replacement/cancel',
    { preHandler: app.requireConsent, schema: { params } }, request => db().tx(async client => {
      return cancelPendingVendorReplacement(client, await input(client, request))
    }))
  app.get('/deals/:dealId/order/resource-commitments', { preHandler: app.requireConsent, schema: { params } }, request =>
    db().tx(async client => loadOrderResourceCommitments(client, await input(client, request))))
  for (const suffix of ['', '/replace'] as const) {
    app.post(`/deals/:dealId/order/resource-commitments${suffix}`, options(ref('OrderResourceCommitmentWrite')), request => {
      const { expectedReplacedDealId, ...proof } = request.body as components['schemas']['OrderResourceCommitmentWrite']
      if (suffix && expectedReplacedDealId) throw validationFailed({ expectedReplacedDealId: 'Замена подрядчика подтверждается в новом заказе' })
      const enforcePlan = app.appConfig.servicePlanAccessEnforced
      const confirm = (client: Queryable, scope: OrderInput, previousDealId: string) =>
        confirmVendorReplacement(client, { ...scope, ...proof }, previousDealId, enforcePlan)
      return mutate(request, (client, scope) => {
        if (expectedReplacedDealId) return confirm(client, scope, expectedReplacedDealId)
        const command: CommitResourceInput = { ...scope, ...proof }
        return suffix ? replaceAgreedOrderResources(client, command) : commitAgreedOrderResources(client, command, enforcePlan)
      }, coupleBeforeReplay, (client, scope) => expectedReplacedDealId
        ? confirm(client, scope, expectedReplacedDealId) : loadOrderResourceCommitments(client, scope))
    })
  }
  app.get('/deals/:dealId/order/resource-plan', { preHandler: app.requireConsent, schema: { params } }, request =>
    db().tx(async client => loadOrderResourcePlan(client, await input(client, request))))
  app.post('/deals/:dealId/order/resource-adoption', options(ref('OrderResourceAdoptionWrite')), request =>
    mutate(request, (client, scope) => adoptLegacyOrderResources(client, { ...scope,
      ...request.body as Omit<AdoptLegacyResourceInput, keyof OrderInput> }), undefined,
    (client, scope) => loadOrderResourceCommitments(client, scope), () => assertSeatingToken(request)))
  app.patch('/deals/:dealId/order/resource-plan', options(ref('OrderResourcePlanWrite')), request =>
    mutate(request, (client, scope) => saveOrderResourcePlan(client, { ...scope,
      ...request.body as { expectedVersion: string; expectedPlanRevision: string; lines: ResourcePlanLineInput[] } }), async (client, scope) => {
      // Pair access alone cannot replay a former company owner's editor payload.
      const owner = await client.query(`select v.id from vendors v join deals d on d.vendor_id=v.id
        where d.wedding_id=$1 and d.id=$2 and v.user_id=$3 and v.blocked_at is null for share of v`,
      [scope.weddingId, scope.dealId, scope.actor.userId])
      if (!owner.rowCount) throw forbidden('План ресурсов изменяет действующий владелец компании')
    }))
  app.patch('/deals/:dealId/order/external-contact', {
    ...options(ref('OrderExternalContactWrite')),
    preValidation: async request => { validateExternalContact(request.body) },
  }, async request => {
    const ownedDb = db()
    await mutate(request, (client, scope) => patchExternalContact(client, { ...scope,
      ...request.body as { expectedVersion: string; name: string; phone: string | null } }),
    async (client, scope) => { await lockExternalContact(client, scope) },
    (client, scope) => readOrder(client, scope), () => assertSeatingToken(request))
    // A committed command does not authorize its response after a concurrent revoke.
    return ownedDb.tx(async client => {
      const scope = await input(client, request)
      await lockExternalContact(client, scope, false)
      const current = await readOrder(client, scope)
      await assertSeatingToken(request)
      return current
    })
  })
  app.patch('/deals/:dealId/order/brief', options(ref('OrderBriefWrite')), request =>
    mutate(request, (client, scope) => patchOrderBrief(client, { ...scope, ...request.body as { expectedVersion: string; brief: { subtypeId?: string; values: Record<string, unknown> } | null } })))
  app.post('/deals/:dealId/order/parts', options(ref('OrderPartCreate')), request =>
    mutate(request, (client, scope) => createOrderPart(client, { ...scope, ...request.body as Omit<CreateOrderPartInput, keyof OrderInput> })))
  app.patch('/deals/:dealId/order/parts/:partId', options(ref('OrderPartPatch'), { partId: UUID_ID }), request => mutate(request, (client, scope) => patchOrderPart(client,
      { ...scope, partId: (request.params as { partId: string }).partId, ...request.body as Omit<PatchOrderPartInput, keyof OrderInput | 'partId'> })))
  app.post('/deals/:dealId/order/parts/:partId/cancel', options(ref('OrderPartCancel'), { partId: UUID_ID }), request =>
    mutate(request, (client, scope) => cancelOrderPart(client, { ...scope, partId: (request.params as { partId: string }).partId,
      ...request.body as { expectedVersion: string; expectedPartVersion: string } })))
  app.post('/deals/:dealId/order/assignments', options(ref('OrderAssignmentCreate')), request =>
    mutate(request, (client, scope) => createOrderAssignment(client, { ...scope, ...request.body as Omit<CreateOrderAssignmentInput, keyof OrderInput> })))
  app.post('/deals/:dealId/order/assignments/:assignmentId/cancel', options(ref('OrderAssignmentCancel'), { assignmentId: UUID_ID }), request =>
    mutate(request, (client, scope) => cancelOrderAssignment(client, { ...scope, assignmentId: (request.params as { assignmentId: string }).assignmentId,
      ...request.body as { expectedVersion: string; expectedAssignmentVersion: string } })))
  app.get('/deals/:dealId/order/terms', { preHandler: app.requireConsent, schema: { params,
    querystring: { type: 'object', additionalProperties: false, properties: { termsId: UUID_ID } } } }, request => db().tx(async client => {
    const scope = await input(client, request), query = request.query as { termsId?: string }
    const result = await loadOrderTerms(client, { ...scope, ...query }, termsProof())
    await assertSeatingToken(request)
    return result
  }))
  app.post('/deals/:dealId/order/terms/proposals', options(ref('OrderTermsPublish')), request =>
    mutate(request, (client, scope) => {
      assertTermsProofAvailable(termsProof())
      return publishOrderTerms(client, { ...scope, ...request.body as { expectedOrderVersion: string; expectedTermsRevision: string } })
    }, undefined, undefined, () => assertSeatingToken(request)))
  app.post('/deals/:dealId/order/terms/price-proposals', options(ref('OrderPriceAmendmentWrite')), request =>
    mutate(request, (client, scope) => {
      assertTermsProofAvailable(termsProof())
      return publishOrderPriceAmendment(client, { ...scope, ...request.body as components['schemas']['OrderPriceAmendmentWrite'] })
    }, undefined, undefined, () => assertSeatingToken(request)))
  app.post('/deals/:dealId/order/terms/:termsId/accept', options(ref('OrderTermsAccept'), { termsId: UUID_ID }), request =>
    mutate(request, (client, scope) => acceptOrderTerms(client, { ...scope, termsId: (request.params as { termsId: string }).termsId,
      ...request.body as { expectedTermsVersion: string; digest: string; readToken: string } }, termsProof()), undefined, undefined, () => assertSeatingToken(request)))
}
