import type { FastifyInstance, FastifyRequest } from 'fastify'
import { withIdempotency } from '../deals/idempotency.js'
import { AppError, conflict, notFound, validationFailed } from '../errors.js'
import { UUID_ID, uuidv7 } from '../ids.js'
import { knownTimeZone } from '../notify/quiet.js'
import type { Queryable } from '../plugins/db.js'
import { assertSeatingToken, lockGuestReadAccess, lockSeatingAccess } from '../wedding/access.js'

const path = '/weddings/:weddingId/dayx/guest-arrivals'
const params = {
  type: 'object', required: ['weddingId'], additionalProperties: false,
  properties: { weddingId: UUID_ID },
}
const permittedRead = async (client: Queryable, request: FastifyRequest) => {
  await lockGuestReadAccess(client, request)
  const weddingId = request.member!.weddingId
  const wedding = (await client.query<{ tz: string | null }>(
    'select tz from weddings where id=$1 and cancelled_at is null', [weddingId],
  )).rows[0]
  if (!wedding) throw notFound('Свадьба недоступна')
  const timeZone = wedding.tz && knownTimeZone(wedding.tz) === wedding.tz ? wedding.tz : null
  return { weddingId, timeZone }
}

type ArrivalInput = { partyId: string; arrivesAt: string; timeZone: string; transport?: string; greeter?: string }
type ArrivalRow = { id: string; partyId: string; arrivesAt: Date; transport: string | null; greeter: string | null }

export async function guestArrivalsRoutes(app: FastifyInstance): Promise<void> {
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }

  app.get(path, { schema: { params } }, async request => db().tx(async client => {
    const { weddingId, timeZone } = await permittedRead(client, request)
    const parties = (await client.query<{ id: string; label: string }>(`
      select p.id, coalesce(p.label, first_guest.name) as label
      from guest_parties p
      join lateral (
        select name from guests g where g.wedding_id=p.wedding_id and g.party_id=p.id
        order by g.created_at,g.id limit 1
      ) first_guest on true
      where p.wedding_id=$1 order by label,p.id`, [weddingId])).rows
    const { rows } = await client.query<ArrivalRow>(`
      select id, party_id as "partyId", arrives_at as "arrivesAt", transport, greeter
      from guest_arrivals where wedding_id=$1 order by arrives_at,id`, [weddingId])
    await assertSeatingToken(request)
    return { parties, timeZone, items: rows.map(row => ({ ...row, arrivesAt: row.arrivesAt.toISOString() })) }
  }))

  app.post<{ Body: ArrivalInput }>(path, { schema: {
    params,
    body: {
      type: 'object', required: ['partyId', 'arrivesAt', 'timeZone'], additionalProperties: false,
      properties: { partyId: UUID_ID, arrivesAt: { type: 'string', format: 'date-time', maxLength: 35 },
        timeZone: { type: 'string', minLength: 1, maxLength: 100 },
        transport: { type: 'string', maxLength: 80 }, greeter: { type: 'string', maxLength: 120 } },
    },
  } }, async (request, reply) => {
    const { partyId, arrivesAt, timeZone, transport, greeter } = request.body
    const instant = new Date(arrivesAt)
    if (!Number.isFinite(instant.getTime())) throw validationFailed({ arrivesAt: 'укажите дату и время прибытия' })
    if (/\p{Cc}/u.test(transport ?? '') || /\p{Cc}/u.test(greeter ?? '')) {
      throw validationFailed({ transport: 'проверьте номер рейса и имя встречающего' })
    }
    const weddingId = request.member!.weddingId
    return withIdempotency(db(), request, reply, 'dayx.guest-arrival.add', tx => tx(async client => {
      await lockSeatingAccess(client, request)
      const wedding = (await client.query<{ tz: string | null }>('select tz from weddings where id=$1', [weddingId])).rows[0]
      if (knownTimeZone(timeZone) !== timeZone || wedding?.tz !== timeZone) {
        throw conflict('wedding_time_zone_changed', 'Проверьте часовой пояс свадьбы и время встречи')
      }
      const party = await client.query(`
        select p.id from guest_parties p
        where p.wedding_id=$1 and p.id=$2 and exists (
          select 1 from guests g where g.wedding_id=p.wedding_id and g.party_id=p.id
        ) for share`, [weddingId, partyId])
      if (!party.rowCount) throw notFound('Гость или семья недоступны')
      const id = uuidv7()
      await client.query(`insert into guest_arrivals (id,wedding_id,party_id,arrives_at,transport,greeter)
        values ($1,$2,$3,$4,$5,$6)`, [id, weddingId, partyId, instant, transport?.trim() || null, greeter?.trim() || null])
      await assertSeatingToken(request)
      return { status: 201, body: { id } }
    }, { afterReceipt: () => assertSeatingToken(request) }), true, async client => {
      await lockSeatingAccess(client, request)
      await assertSeatingToken(request)
    })
  })

  app.delete<{ Params: { arrivalId: string } }>(path + '/:arrivalId', { schema: { params: {
    type: 'object', required: [...params.required, 'arrivalId'], additionalProperties: false,
    properties: { ...params.properties, arrivalId: UUID_ID },
  } } }, async (request, reply) => {
    await db().tx(async client => {
      await lockSeatingAccess(client, request)
      await client.query('delete from guest_arrivals where wedding_id=$1 and id=$2', [request.member!.weddingId, request.params.arrivalId])
      await assertSeatingToken(request)
    })
    return reply.code(204).send()
  })
}
