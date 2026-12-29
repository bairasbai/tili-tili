import type { FastifyInstance, FastifyRequest } from 'fastify'
import { ref } from '../contract/schemas.generated.js'
import { forbidden, notFound } from '../errors.js'
import { UUID_ID } from '../ids.js'
import { lockOrderContext, lockOrderPrincipal, lockOrderReadContext, type OrderActor } from '../orders/context.js'
import type { OrderInput } from '../orders/model.js'
import type { Db, Queryable } from '../plugins/db.js'
import { consentToSafeDealRefund, openSafeDealDispute, resolveSafeDeal, safeDealView } from '../safe-deal/model.js'
import { safeDealDisabled, type SafeDealProcessor } from '../safe-deal/operations.js'
import { createSafeDealActivation, type SafeDealConnection } from '../safe-deal/activation.js'
import { assertSeatingToken } from '../wedding/access.js'
import type { components } from '../contract/api.generated.js'

type Schemas = components['schemas']
interface Services {
  db: () => Db
  actor: (request: FastifyRequest) => OrderActor
  input: (client: Queryable, request: FastifyRequest) => Promise<OrderInput>
  processor: SafeDealProcessor | undefined
  connection: SafeDealConnection | undefined
}

export function registerSafeDealRoutes(app: FastifyInstance, services: Services) {
  const path = '/deals/:dealId/order/safe-deal'
  const admin = '/admin/safe-deals'
  const params = { type: 'object', required: ['dealId'], properties: { dealId: UUID_ID } }
  const preHandler = app.requireConsent
  const schema = { params, response: { 200: ref('VendorSafeDealView') } }
  const options = (body: Parameters<typeof ref>[0]) => ({ preHandler, schema: { ...schema, body: ref(body) } })
  const locked = (request: FastifyRequest) => async (client: Queryable) => {
    const scope = await services.input(client, request)
    const order = await lockOrderContext(client, scope.weddingId, scope.dealId, scope.actor)
    await assertSeatingToken(request)
    return { order, userId: scope.actor.userId }
  }

  const processor = () => services.processor ?? safeDealDisabled()
  const connection = () => services.connection ?? safeDealDisabled()

  async function read(request: FastifyRequest) {
    processor()
    return services.db().tx(async client => {
      const scope = await services.input(client, request)
      const order = await lockOrderReadContext(client, scope.weddingId, scope.dealId, scope.actor)
      const result = await safeDealView(client, order, scope.actor.userId, connection())
      await assertSeatingToken(request)
      return result
    })
  }

  app.get(path, { preHandler, schema }, read)
  app.post(path + '/checkout', options('VendorSafeDealCheckout'), async request => {
    const { reviewerId } = request.body as Schemas['VendorSafeDealCheckout']
    await processor().checkout(locked(request), reviewerId)
    return read(request)
  })
  app.post(path + '/cancel-checkout', { preHandler, schema }, async request => {
    await processor().cancelCheckout(locked(request))
    return read(request)
  })
  app.post(path + '/sync', { preHandler, schema }, async request => {
    await processor().sync(locked(request))
    return read(request)
  })
  app.post(path + '/dispute', options('VendorSafeDealDispute'), async request => {
    processor()
    const { reason } = request.body as Schemas['VendorSafeDealDispute']
    await services.db().tx(async client => {
      const { order, userId } = await locked(request)(client)
      await openSafeDealDispute(client, order, userId, connection().scope, reason)
    })
    return read(request)
  })
  app.post(path + '/partial-consent', options('VendorSafeDealPartialConsent'), async request => {
    processor()
    const { refundMinor } = request.body as Schemas['VendorSafeDealPartialConsent']
    await services.db().tx(async client => {
      const { order, userId } = await locked(request)(client)
      await consentToSafeDealRefund(client, order, userId, connection().scope, refundMinor)
    })
    return read(request)
  })
  app.post(path + '/payout', options('VendorSafeDealPayout'), async request => {
    const { payoutToken } = request.body as Schemas['VendorSafeDealPayout']
    await processor().payout(locked(request), payoutToken)
    return read(request)
  })

  const staff = (request: FastifyRequest) => async (client: Queryable) => {
    const actor = services.actor(request)
    await lockOrderPrincipal(client, actor)
    const member = await client.query('select id from users where id=$1 and is_staff for share', [actor.userId])
    if (!member.rows[0]) throw forbidden('Раздел для сотрудников платформы')
    await assertSeatingToken(request)
    return actor.userId
  }

  const activation = () => createSafeDealActivation(services.db(), services.connection, app.appConfig.safeDealActivationOperatorIds)
  const activationSchema = { response: { 200: ref('VendorSafeDealActivation') } }
  app.get(admin + '/activation', { preHandler, schema: activationSchema }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return activation().read(staff(request))
  })
  app.post(admin + '/activation/verify', { preHandler, schema: activationSchema }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return activation().verify(staff(request))
  })
  app.post(admin + '/activation', { preHandler, schema: { ...activationSchema, body: ref('VendorSafeDealActivationChange') } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const { enabled, expectedRevision } = request.body as Schemas['VendorSafeDealActivationChange']
      return activation().change(staff(request), enabled, expectedRevision)
    })

  const settlementStaff = (request: FastifyRequest) => async (client: Queryable) => {
    const id = await staff(request)(client)
    if (connection().mode === 'live' && !app.appConfig.safeDealActivationOperatorIds.includes(id)) {
      throw forbidden('Боевые сделки доступны назначенному оператору расчётов')
    }
    return id
  }

  app.get(admin, { preHandler, schema: { response: { 200: ref('VendorSafeDealAdminQueue') } } }, async (request, reply) => {
    processor()
    reply.header('Cache-Control', 'no-store')
    return services.db().tx(async client => {
      await settlementStaff(request)(client)
      const { rows } = await client.query(`select s.deal_id as "dealId",s.wedding_id as "weddingId",
        case when phase='review' and review_due_at<=clock_timestamp() then 'manual_review' else phase end as phase,
        s.amount_minor::text as "amountMinor",s.provider_expires_at as "processorExpiresAt",
        s.review_due_at as "reviewDeadline",s.dispute_reason as "disputeReason",s.resolution_reason as "resolutionReason",
        s.customer_statement as "customerStatement",s.vendor_statement as "vendorStatement",
        s.customer_refund_minor::text as "customerRefundMinor",s.vendor_refund_minor::text as "vendorRefundMinor",
        s.delivery_revision as "deliveryRevision",s.checkout_cancel_requested_at as "checkoutCancellationRequestedAt",
        s.planned_refund_minor::text as "plannedRefundMinor",
        review.required as "requiresProcessorReview",review.can_reconcile as "canReconcileTransfer"
        from vendor_safe_deals s
        cross join lateral (select count(*)>0 as required,
          count(*) filter (where o.result='unconfirmed' and o.provider_id is null and o.kind in ('payout','refund')
            and s.phase=o.kind||'_processing' and (o.lease_until is null or o.lease_until<=clock_timestamp()))>0 as can_reconcile
          from vendor_safe_deal_operations o where o.deal_id=s.deal_id and
          (o.result='canceled' and o.kind in ('payout','refund') or
          o.result='unconfirmed' and o.first_attempt_at<=clock_timestamp()-interval '23 hours')) review
        where s.provider_scope=$1 and (review.required
          or (phase in ('unpaid','payment_pending') and checkout_cancel_requested_at is not null)
          or (phase='review' and review_due_at<=clock_timestamp())
          or phase in ('disputed','refund_ready','refund_processing','payout_processing')
          or (phase in ('unpaid','payment_pending','held','review','release_ready') and provider_expires_at<=clock_timestamp()+interval '3 days'))
        order by provider_expires_at nulls last,review_due_at nulls last,deal_id limit 100`, [connection().scope])
      return { mode: connection().mode, items: rows }
    })
  })
  app.post(admin + '/:dealId/resolve', { preHandler, schema: { params, body: ref('VendorSafeDealResolution') } }, async (request, reply) => {
    processor()
    reply.header('Cache-Control', 'no-store')
    const { dealId } = request.params as { dealId: string }
    const input = request.body as Schemas['VendorSafeDealResolution']
    await services.db().tx(async client => {
      const actorId = await settlementStaff(request)(client)
      const exists = await client.query('select id from deals where id=$1 for update', [dealId])
      if (!exists.rows[0]) throw notFound('Безопасная сделка не найдена')
      await resolveSafeDeal(client, dealId, actorId, connection().scope, input)
      await client.query(`insert into audit_log(actor_id,action,entity,entity_id,diff)
        values($1,'safe_deal_resolution','deal',$2,$3::jsonb)`,
      [actorId, dealId, JSON.stringify({ decision: input.decision, refundMinor: input.refundMinor })])
    })
    return { ok: true }
  })
  app.post(admin + '/:dealId/reconcile-payment', { preHandler, schema: { params, body: ref('VendorSafeDealReconciliation') } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const { dealId } = request.params as { dealId: string }
      const { providerPaymentId } = request.body as Schemas['VendorSafeDealReconciliation']
      await processor().reconcilePayment(dealId, providerPaymentId, async client => { await settlementStaff(request)(client) })
      return { ok: true }
    })
  app.post(admin + '/:dealId/reconcile-transfer', { preHandler, schema: { params, body: ref('VendorSafeDealTransferReconciliation') } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const { dealId } = request.params as { dealId: string }
      const { kind } = request.body as Schemas['VendorSafeDealTransferReconciliation']
      await processor().reconcileTransfer(dealId, kind, settlementStaff(request))
      return { ok: true }
    })
  app.post(admin + '/:dealId/refund', { preHandler, schema: { params, body: ref('VendorSafeDealRefundCommand') } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { dealId } = request.params as { dealId: string }
    const body = request.body as Schemas['VendorSafeDealRefundCommand']
    await processor().refund(dealId, async client => {
      await settlementStaff(request)(client)
      if (connection().mode === 'live' && body.confirmLive !== true) {
        throw forbidden('Подтвердите боевой возврат отдельным действием')
      }
    })
    return { ok: true }
  })
}
