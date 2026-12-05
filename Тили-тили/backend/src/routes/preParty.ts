import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { components } from '../contract/api.generated.js'
import { ref } from '../contract/schemas.generated.js'
import { AppError, conflict, notFound, validationFailed } from '../errors.js'
import { UUID_ID, uuidv7 } from '../ids.js'
import type { Queryable } from '../plugins/db.js'
import { assertSeatingToken, lockGuestReadAccess, lockSeatingAccess, weddingAccessHook } from '../wedding/access.js'
import { assertRealDate } from '../wedding/dates.js'

type PlanWrite = components['schemas']['PrePartyPlanWrite']
type Fields = components['schemas']['PrePartyPlanFields']
type PlanRow = Omit<Fields, 'budgetAmount' | 'kind'> & {
  membership: string; planRevision: string | null; budgetAmount: string | null; kind: Fields['kind'] | null
}

async function readPlan(client: Queryable, weddingId: string, userId: string, sessionId: string) {
  const { rows: [row] } = await client.query<PlanRow>(`
    select extract(epoch from m.joined_at)::text as membership, p.revision as "planRevision",
      p.kind,p.party_on::text as date,p.venue,p.budget_amount::text as "budgetAmount",p.participants
    from wedding_members m
    left join wedding_pre_party_plans p using (wedding_id,user_id)
    where m.wedding_id=$1 and m.user_id=$2 and m.role='couple'`, [weddingId, userId])
  if (!row) throw notFound('Свадьба недоступна')
  const membershipRevision = createHash('sha256').update(JSON.stringify([weddingId, userId, sessionId, row.membership])).digest('hex')
  const revision = createHash('sha256').update(JSON.stringify([membershipRevision, row.planRevision])).digest('hex')
  const plan: Fields | null = row.kind === null ? null : {
    kind: row.kind, date: row.date, venue: row.venue,
    budgetAmount: row.budgetAmount === null ? null : Number(row.budgetAmount), participants: row.participants,
  }
  return { revision, membershipRevision, plan, planRevision: row.planRevision }
}

export async function prePartyRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preValidation', weddingAccessHook(app))
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }
  const path = '/weddings/:weddingId/pre-party'
  const params = { type: 'object', required: ['weddingId'], properties: { weddingId: UUID_ID } }
  const response = { 200: ref('PrePartyPlanView') }

  app.get(path, { schema: { params, response } }, request => db().tx(async client => {
    await lockGuestReadAccess(client, request)
    const weddingId = request.member!.weddingId, { userId, sessionId } = request.caller!
    const wedding = await client.query('select id from weddings where id=$1 and cancelled_at is null', [weddingId])
    if (!wedding.rowCount) throw notFound('Свадьба недоступна')
    const { plan, revision, membershipRevision } = await readPlan(client, weddingId, userId, sessionId)
    await assertSeatingToken(request)
    return { plan, revision, membershipRevision }
  }))

  app.put<{ Body: PlanWrite }>(path, { schema: { params, body: ref('PrePartyPlanWrite'), response } }, request => db().tx(async client => {
    await lockSeatingAccess(client, request)
    const { revision, plan: { kind, date, venue, budgetAmount, participants } } = request.body
    const weddingId = request.member!.weddingId, { userId, sessionId } = request.caller!
    if (date !== null) assertRealDate(date)
    if (/\p{Cc}/u.test(venue ?? '')) throw validationFailed({ venue: 'Проверьте название места' })
    const current = await readPlan(client, weddingId, userId, sessionId)
    if (current.revision !== revision) throw conflict('stale_pre_party_plan', 'План изменился. Загрузите актуальную версию.')
    const values = [weddingId, userId, uuidv7(), kind, date, venue?.trim() || null, budgetAmount, participants]
    const saved = current.planRevision === null
      ? await client.query(`insert into wedding_pre_party_plans
          (wedding_id,user_id,revision,kind,party_on,venue,budget_amount,participants)
          values($1,$2,$3,$4,$5,$6,$7,$8)
          on conflict(wedding_id,user_id) do nothing`, values)
      : await client.query(`update wedding_pre_party_plans
          set revision=$3,kind=$4,party_on=$5,venue=$6,budget_amount=$7,participants=$8
          where wedding_id=$1 and user_id=$2 and revision=$9`, [...values, current.planRevision])
    if (saved.rowCount !== 1) throw conflict('stale_pre_party_plan', 'План изменился. Загрузите актуальную версию.')
    const updated = await readPlan(client, weddingId, userId, sessionId)
    await assertSeatingToken(request)
    return { revision: updated.revision, membershipRevision: updated.membershipRevision, plan: updated.plan }
  }))
}
