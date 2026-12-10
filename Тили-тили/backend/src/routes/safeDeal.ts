import type { FastifyInstance, FastifyRequest } from 'fastify'
import { ref } from '../contract/schemas.generated.js'
import { forbidden, notFound } from '../errors.js'
import { UUID_ID } from '../ids.js'
import { lockOrderContext, lockOrderPrincipal, lockOrderReadContext, type OrderActor } from '../orders/context.js'
import type { OrderInput } from '../orders/model.js'
import type { Db, Queryable } from '../plugins/db.js'
import { consentToSafeDealRefund, openSafeDealDispute, resolveSafeDeal, safeDealView } from '../safe-deal/model.js'
import { safeDealDisabled, type SafeDealProcessor } from '../safe-deal/operations.js'
import { assertSeatingToken } from '../wedding/access.js'
import type { components } from '../contract/api.generated.js'

type Schemas = components['schemas']
interface Services {
  db: () => Db
  actor: (request: FastifyRequest) => OrderActor
  input: (client: Queryable, request: FastifyRequest) => Promise<OrderInput>
  processor: SafeDealProcessor | undefined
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

  async function read(request: FastifyRequest) {
    processor()
    return services.db().tx(async client => {
      const scope = await services.input(client, request)
      const order = await lockOrderReadContext(client, scope.weddingId, scope.dealId, scope.actor)
      const result = await safeDealView(client, order, scope.actor.userId)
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
      await openSafeDealDispute(client, order, userId, reason)
    })
    return read(request)
  })
  app.post(path + '/partial-consent', options('VendorSafeDealPartialConsent'), async request => {
    processor()
    const { refundMinor } = request.body as Schemas['VendorSafeDealPartialConsent']
    await services.db().tx(async client => {
      const { order, userId } = await locked(request)(client)
      await consentToSafeDealRefund(client, order, userId, refundMinor)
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

  app.get(admin, { preHandler, schema: { response: { 200: ref('VendorSafeDealAdminQueue') } } }, async (request, reply) => {
    processor()
    reply.header('Cache-Control', 'no-store')
    return services.db().tx(async client => {
      await staff(request)(client)
      const { rows } = await client.query(`select s.deal_id as "dealId",s.wedding_id as "weddingId",
        case when phase='review' and review_due_at<=clock_timestamp() then 'manual_review' else phase end as phase,
        s.amount_minor::text as "amountMinor",s.provider_expires_at as "processorExpiresAt",
        s.review_due_at as "reviewDeadline",s.dispute_reason as "disputeReason",s.resolution_reason as "resolutionReason",
        s.customer_statement as "customerStatement",s.vendor_statement as "vendorStatement",
        s.customer_refund_minor::text as "customerRefundMinor",s.vendor_refund_minor::text as "vendorRefundMinor",
        s.delivery_revision as "deliveryRevision",s.checkout_cancel_requested_at as "checkoutCancellationRequestedAt",
        review.required as "requiresProcessorReview"
        from vendor_safe_deals s
        cross join lateral (select exists(select 1 from vendor_safe_deal_operations o where o.deal_id=s.deal_id and
          (o.result='canceled' and o.kind in ('payout','refund') or
          o.result='unconfirmed' and o.first_attempt_at<=clock_timestamp()-interval '23 hours')) as required) review
        where review.required
          or (phase in ('unpaid','payment_pending') and checkout_cancel_requested_at is not null)
          or (phase='review' and review_due_at<=clock_timestamp())
          or phase in ('disputed','refund_ready','refund_processing','payout_processing')
          or (phase in ('unpaid','payment_pending','held','review','release_ready') and provider_expires_at<=clock_timestamp()+interval '3 days')
        order by provider_expires_at nulls last,review_due_at nulls last,deal_id limit 100`)
      return { items: rows }
    })
  })
  app.post(admin + '/:dealId/resolve', { preHandler, schema: { params, body: ref('VendorSafeDealResolution') } }, async (request, reply) => {
    processor()
    reply.header('Cache-Control', 'no-store')
    const { dealId } = request.params as { dealId: string }
    const input = request.body as Schemas['VendorSafeDealResolution']
    await services.db().tx(async client => {
      const actorId = await staff(request)(client)
      const exists = await client.query('select id from deals where id=$1 for update', [dealId])
      if (!exists.rows[0]) throw notFound('Безопасная сделка не найдена')
      await resolveSafeDeal(client, dealId, actorId, input)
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
      await processor().reconcilePayment(dealId, providerPaymentId, async client => { await staff(request)(client) })
      return { ok: true }
    })
  app.post(admin + '/:dealId/refund', { preHandler, schema: { params } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { dealId } = request.params as { dealId: string }
    await processor().refund(dealId, async client => { await staff(request)(client) })
    return { ok: true }
  })
}
