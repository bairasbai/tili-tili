import type { FastifyInstance } from 'fastify'
import { VENDOR_LIVE_JOIN } from '../catalog/vendors.js'
import type { components } from '../contract/api.generated.js'
import { ref } from '../contract/schemas.generated.js'
import { AppError, conflict, notFound, validationFailed } from '../errors.js'
import { UUID_ID } from '../ids.js'
import { venueHallTables } from '../vendor/hall-plans.js'
import { lockVendorProfileWrite } from '../vendor/profile-locks.js'
import { assertSeatingToken } from '../wedding/access.js'

type HallPlan = components['schemas']['VenueHallPlan']
type PublicHallPlan = components['schemas']['PublicVenueHallPlan']
type HallWrite = components['schemas']['VenueHallPlanWrite']

const ownerPath = '/vendor/profile/hall-plans'
const hallPlanLimit = 20
const ownerColumns = 'id,name,preset,tables,published,version'
const paramsFor = (key: string) => ({ type: 'object', required: [key], properties: { [key]: UUID_ID } })

export async function vendorHallPlanRoutes(app: FastifyInstance): Promise<void> {
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }
  const preHandler = app.requireConsent

  app.get(ownerPath, {
    preHandler, schema: { response: { 200: ref('VenueHallPlanWorkspace') } },
  }, async request => {
    const { rows: [owner] } = await db().query<{ plans: HallPlan[] }>(
      `select coalesce((
        select jsonb_agg(h order by h.name,h.id)
        from (select ${ownerColumns} from vendor_hall_plans where vendor_id=v.id) h
      ),'[]'::jsonb) as plans
      from vendors v ${VENDOR_LIVE_JOIN} where v.user_id=$1 and v.category_id='venue'`,
      [request.caller!.userId],
    )
    if (!owner) throw notFound('Площадка недоступна')
    return { plans: owner.plans, presets: Object.entries(venueHallTables).map(([id, tables]) => ({ id, tables })) }
  })

  app.put<{ Params: { hallId: string }; Body: HallWrite }>(`${ownerPath}/:hallId`, {
    preHandler, schema: {
      params: paramsFor('hallId'), body: ref('VenueHallPlanWrite'), response: { 200: ref('VenueHallPlan') },
    },
  }, async request => {
    const { hallId } = request.params
    const { preset, published, version } = request.body
    const name = request.body.name.trim()
    if (!name || /[\p{Cc}\p{Cf}]/u.test(name)) throw validationFailed({ name: 'Проверьте название зала' })

    return db().tx(async client => {
      const vendorId = await lockVendorProfileWrite(client, {
        ...request.caller!, policyVersion: app.appConfig.policyVersion,
      }, undefined)
      if (!vendorId) throw notFound('Площадка недоступна')
      const { rows: [venue] } = await client.query<{ published: boolean }>(
        `select published_at is not null as published from vendors
         where id=$1 and category_id='venue' and blocked_at is null`, [vendorId],
      )
      if (!venue) throw notFound('Площадка недоступна')
      if (published && !venue.published) {
        throw conflict('hall_profile_unpublished', 'Сначала опубликуйте анкету площадки')
      }

      const { rows: [current] } = await client.query<HallPlan>(
        `select ${ownerColumns} from vendor_hall_plans where vendor_id=$1 and id=$2`, [vendorId, hallId],
      )
      if ((current?.version ?? 0) !== version) {
        throw conflict('stale_hall_plan', 'Схема зала изменилась. Обновите список схем.')
      }
      if (!current) {
        const { rows: [count] } = await client.query<{ count: number }>(
          'select count(*)::integer as count from vendor_hall_plans where vendor_id=$1', [vendorId],
        )
        if (count!.count >= hallPlanLimit) {
          throw conflict('hall_plan_limit', 'Площадка может сохранить до 20 схем залов')
        }
      }
      const tables = current?.preset === preset ? current.tables : venueHallTables[preset]
      const values = [vendorId, hallId, name, preset, JSON.stringify(tables), published]
      const { rows: [saved] } = current
        ? await client.query<HallPlan>(`update vendor_hall_plans set name=$3,preset=$4,tables=$5,published=$6,version=version+1
          where vendor_id=$1 and id=$2 returning ${ownerColumns}`, values)
        : await client.query<HallPlan>(`insert into vendor_hall_plans(vendor_id,id,name,preset,tables,published,version)
          values($1,$2,$3,$4,$5,$6,1) returning ${ownerColumns}`, values)
      await assertSeatingToken(request)
      return saved!
    })
  })

  app.get<{ Params: { vendorId: string } }>('/catalog/vendors/:vendorId/hall-plans', {
    preHandler, schema: { params: paramsFor('vendorId'), response: { 200: { type: 'array', items: ref('PublicVenueHallPlan') } } },
  }, async request => {
    const { rows: [venue] } = await db().query<{ plans: PublicHallPlan[] }>(
      `select coalesce((
        select jsonb_agg(jsonb_build_object('id',h.id,'name',h.name,'preset',h.preset,'tables',h.tables) order by h.name,h.id)
        from vendor_hall_plans h where h.vendor_id=v.id and h.published
      ),'[]'::jsonb) as plans
      from vendors v ${VENDOR_LIVE_JOIN}
      where v.id=$1 and v.category_id='venue' and v.published_at is not null`,
      [request.params.vendorId],
    )
    if (!venue) throw notFound('Площадка недоступна')
    return venue.plans
  })
}
