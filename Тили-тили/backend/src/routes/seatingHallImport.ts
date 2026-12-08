import type { FastifyInstance } from 'fastify'
import type { components } from '../contract/api.generated.js'
import { ref } from '../contract/schemas.generated.js'
import { withIdempotency } from '../deals/idempotency.js'
import { AppError, conflict } from '../errors.js'
import { UUID_ID, uuidv7 } from '../ids.js'
import { readPublishedVenueHalls } from '../vendor/hall-plans.js'
import { assertSeatingToken, lockSeatingAccess, weddingAccessHook } from '../wedding/access.js'

type ImportBody = components['schemas']['SeatingHallImport']

export async function seatingHallImportRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preValidation', weddingAccessHook(app))
  const params = { type: 'object', required: ['weddingId'], properties: { weddingId: UUID_ID } }

  app.post<{ Body: ImportBody }>('/weddings/:weddingId/tables/import-hall-plan', {
    schema: { params, body: ref('SeatingHallImport'), response: { 201: ref('SeatingHallImportReceipt') } },
  }, async (request, reply) => {
    const db = app.db
    if (!db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    const weddingId = request.member!.weddingId
    const { vendorId, hallId, version } = request.body

    return withIdempotency(db, request, reply, 'seating.import-hall', tx => tx(async client => {
      // The same parent lock protects manual table creation, deletion and guest seating.
      await lockSeatingAccess(client, request)
      const existing = await client.query('select 1 from tables where wedding_id=$1 limit 1', [weddingId])
      if (existing.rowCount) throw conflict('seating_not_empty', 'Импорт доступен только в рассадку без столов')

      const plans = await readPublishedVenueHalls(client, vendorId)
      const plan = plans?.find(candidate => candidate.id === hallId.toLowerCase())
      if (!plan) throw conflict('hall_plan_unavailable', 'Схема зала недоступна')
      if (plan.version !== version) throw conflict('stale_hall_plan', 'Схема зала изменилась. Обновите список схем.')

      let guestNumber = 0
      const tables = plan.tables.map(({ x, y, shape, rotation, head, seats }, sort) => ({
        id: uuidv7(),
        name: head ? 'Стол пары' : `Стол ${++guestNumber}`,
        capacity: seats,
        sort,
        placement: { x, y, shape, rotation },
      }))
      await client.query(`
        insert into tables (id,wedding_id,name,capacity,sort,floor_placement)
        select t.id,$1,t.name,t.capacity,t.sort,t.placement
        from jsonb_to_recordset($2::jsonb) as t(id uuid,name text,capacity integer,sort integer,placement jsonb)`,
      [weddingId, JSON.stringify(tables)])

      return { status: 201, body: { tableCount: tables.length } }
    }, { afterReceipt: () => assertSeatingToken(request) }), true, async client => {
      await lockSeatingAccess(client, request)
      await assertSeatingToken(request)
    })
  })
}
