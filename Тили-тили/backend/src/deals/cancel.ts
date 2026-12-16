import { prepareLegacyCalendarScope } from '../resources/legacy-calendar-scope.js'
import { conflict, notFound } from '../errors.js'
import { uuidv7 } from '../ids.js'
import type { Queryable } from '../plugins/db.js'
import { detachBusRoutes } from './repo.js'
import { finishDayTransition, prepareDayTransition } from './day-scope-write.js'
import { assertTransition, type DealState } from './state.js'
import { releaseLead } from '../vendor/leads.js'
import { setTimelineActor } from '../timeline/version.js'
import { lockBookingActor } from './book.js'
import { assertProgramEventContext, lockSlotProgramContext, type ProgramEventPrecondition } from './program-event-context.js'
import { prepareDealResourceRelease, releasePreparedDealResources } from '../resources/commitments.js'
import { finishResourceOfferRequests } from '../offers/close.js'

/**
 * Единственная дверь, переводящая сделку в `cancelled` (F1, F-RL-2-02/SA-06).
 *
 * До этой функции сделку отменяли три независимые реализации — слот
 * (`slots.ts`), `PATCH /deals` и отмена свадьбы (`weddingLifecycle.ts`) —
 * и они расходились: дверь свадьбы не звала `releaseLead`/`detachBusRoutes`,
 * не гасила `external_invites`, снимала занятость голым `delete` мимо
 * `releaseVendorDate` (и забирала день у `done`-сделки того же подрядчика,
 * RF-BE-02); дверь слота не сбрасывала `negotiating_until`; дверь
 * `PATCH /deals` отвечала `bad_transition`, а не `already_cancelled`, на
 * повторную отмену (ARB-1 = A). Теперь все четыре HTTP-двери зовут только
 * эту функцию, внутри транзакции вызывающего — порядок замков прежний
 * («свадьба → сделка»).
 */
export async function cancelDeal(
  client: Queryable,
  dealId: string,
  opts: { actorId: string; sessionId: string; policyVersion: string; note?: string | null; reason?: string | null;
    replacementTargetId?: string } & ProgramEventPrecondition,
): Promise<{ from: DealState }> {
  const located = (await client.query<{ wedding_id: string }>('select wedding_id from deals where id=$1', [dealId])).rows[0]
  if (!located) throw notFound('Сделка не найдена')
  await prepareLegacyCalendarScope(client, { weddingIds: [located.wedding_id],
    actor: { userId: opts.actorId, sessionId: opts.sessionId, policyVersion: opts.policyVersion } })
  const wedding = (await client.query<{ id: string }>('select id from weddings where id=(select wedding_id from deals where id=$1) and archived_at is null and cancelled_at is null for update', [dealId])).rows[0]
  if (!wedding) throw notFound('Свадьба не найдена')
  await lockBookingActor(client, { weddingId: wedding.id, ...opts })
  await setTimelineActor(client, opts.actorId)
  const { rows } = await client.query<{ state: DealState; slot_id: string; selected: boolean }>(
    `select d.state,d.slot_id,exists(select 1 from slots s where s.id=d.slot_id and s.deal_id=d.id) selected
      from deals d where d.id=$1 for update of d`,
    [dealId],
  )
  if (!rows[0]) throw notFound('Сделка не найдена')
  if (opts.eventContext) assertProgramEventContext(await lockSlotProgramContext(client, wedding.id, rows[0].slot_id), opts.eventContext)
  const from = rows[0].state
  if (from === 'cancelled') throw conflict('already_cancelled', 'Сделка уже отменена')
  assertTransition(from, 'cancelled')
  const resourceRelease = await prepareDealResourceRelease(client, { weddingId: wedding.id, dealId })
  const dayTransition = await prepareDayTransition(client, wedding.id, dealId)
  await lockBookingActor(client, { weddingId: wedding.id, ...opts })

  await client.query(
    `update deals set state = 'cancelled', cancelled_at = now(), negotiating_until = null,
        cancel_reason = coalesce($2, cancel_reason)
      where id = $1`,
    [dealId, opts.reason ?? null],
  )
  await client.query(
    `insert into deal_events (id, deal_id, from_state, to_state, actor_id, note)
     values ($1, $2, $3, 'cancelled', $4, $5)`,
    [uuidv7(), dealId, from, opts.actorId, opts.note ?? null],
  )
  await releasePreparedDealResources(client, resourceRelease, 'deal_cancelled')
  await finishResourceOfferRequests(client, dealId, 'removed')
  await cancelDraftScope(client, dealId, opts.actorId)
  await client.query('update slots set deal_id = null where deal_id = $1', [dealId])
  await finishDayTransition(client, dayTransition, 'cancelled')
  const abandoned = await client.query(`update resource_order_replacements set phase='abandoned'
    where new_deal_id=$1 and phase='pending'`, [dealId])
  const detachedDraft = Boolean(abandoned.rowCount && !rows[0].selected)
  // Ссылка своего подрядчика гаснет любой дверью отмены (ERR-0242) — слот,
  // а не сделка: `external_invites.slot_id` живёт отдельно от `deal_id`.
  if (!detachedDraft) {
    await client.query('update external_invites set revoked_at = now() where slot_id = $1 and revoked_at is null', [rows[0].slot_id])
  }
  await detachBusRoutes(client, dealId)
  // Лид подрядчика из `won` — обратно в работу (ревью 015).
  if (!detachedDraft) await releaseLead(client, dealId)

  // An explicit cancellation of the predecessor closes its pending negotiation.
  // Atomic confirmation keeps its own target alive for the reservation kernel.
  if (from === 'booked' || from === 'paid_deposit') {
    const pending = (await client.query<{ new_deal_id: string }>(`select new_deal_id from resource_order_replacements
      where old_deal_id=$1 and phase='pending' and new_deal_id is distinct from $2::uuid for update`,
    [dealId, opts.replacementTargetId ?? null])).rows[0]
    if (pending) await cancelDeal(client, pending.new_deal_id, {
      actorId: opts.actorId, sessionId: opts.sessionId, policyVersion: opts.policyVersion, reason: 'Прежняя бронь отменена',
    })
  }

  return { from }
}

/** The whole contract was cancelled above. Release only its draft scope,
 * preserving the financial root and every historical child row. */
async function cancelDraftScope(client: Queryable, dealId: string, actorId: string): Promise<void> {
  const root = await client.query<{ version: string }>('select version::text from deal_orders where deal_id=$1 for update', [dealId])
  // The migration initializes all financial roots; do not silently lose history.
  if (!root.rows[0]) throw new Error('Order root missing during cancellation')
  await client.query('select id from order_assignments where deal_id=$1 order by id for update', [dealId])
  await client.query('select id from order_parts where deal_id=$1 order by id for update', [dealId])
  const parts = await client.query<{ id: string }>(`update order_parts set cancelled_at=now(),version=version+1,modified_at=now()
    where deal_id=$1 and cancelled_at is null returning id`, [dealId])
  const assignments = await client.query<{ id: string }>(`update order_assignments set cancelled_at=now(),version=version+1
    where deal_id=$1 and cancelled_at is null returning id`, [dealId])
  if (!parts.rowCount && !assignments.rowCount) return
  await client.query('update deal_orders set version=version+1,modified_at=now() where deal_id=$1', [dealId])
  await client.query(`insert into audit_log(actor_id,action,entity,entity_id,diff)
    values($1,'order.draft_scope_cancelled','order',$2,$3::jsonb)`, [actorId, dealId, JSON.stringify({
    draftOnly: true, reason: 'deal_cancelled', beforeVersion: root.rows[0].version,
    cancelledAssignmentIds: assignments.rows.map(r => r.id).sort(), cancelledPartIds: parts.rows.map(r => r.id).sort(),
  })])
}
