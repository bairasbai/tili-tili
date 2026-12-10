import { randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { ref } from '../contract/schemas.generated.js'
import { AppError, conflict, notFound, validationFailed } from '../errors.js'
import { uuidv7 } from '../ids.js'
import type { Queryable } from '../plugins/db.js'
import { assertSeatingToken, lockGuestReadAccess, lockSeatingAccess, requireRole } from '../wedding/access.js'
import { assertRealDate } from '../wedding/dates.js'
import { weddingMicrositeHtml, type MicrositeFields } from '../wedding/micrositeHtml.js'

const settingsPath = '/weddings/:weddingId/microsite'
const initialRevision = 'none'
const pageTokenPattern = /^[A-Za-z0-9_-]{43}$/

interface StoredPage {
  revision: string
  page_token: string | null
  author_current: boolean
  title: string | null
  date: string | null
  city: string | null
  story: string | null
}

async function readPublication(client: Queryable, weddingId: string): Promise<StoredPage | undefined> {
  const { rows } = await client.query<StoredPage>(`select p.revision,p.page_token,p.title,p.event_date::text as date,p.city,p.story,
    exists(select 1 from wedding_members m join users u on u.id=m.user_id and u.deleted_at is null
      where m.wedding_id=p.wedding_id and m.user_id=p.published_by and m.role='couple') as author_current
    from wedding_microsites p where p.wedding_id=$1`, [weddingId])
  return rows[0]
}

function pageUrl(origin: string, pageToken: string): string {
  return new URL(`/w/${pageToken}`, origin).href
}

function currentState(reply: FastifyReply, origin: string, row: StoredPage | undefined) {
  const revision = row?.revision ?? initialRevision
  const publication = row?.page_token && row.title && row.author_current ? {
    url: pageUrl(origin, row.page_token), title: row.title, date: row.date, city: row.city, story: row.story,
  } : null
  return reply.header('ETag', `"${revision}"`).header('Cache-Control', 'no-store').send({ revision, publication })
}

function checkRevision(request: FastifyRequest, row: StoredPage | undefined) {
  const supplied = request.headers['if-match']
  if (!supplied) throw new AppError(428, 'microsite_revision_required', 'Сначала обновите состояние публикации')
  if (supplied !== `"${row?.revision ?? initialRevision}"`) {
    throw conflict('microsite_revision_changed', 'Состояние публикации изменилось. Загрузите текущую версию.')
  }
}

function normalizePublication(body: MicrositeFields): MicrositeFields {
  const title = body.title.trim()
  const city = body.city?.trim() || null
  const story = body.story?.replaceAll('\r\n', '\n').trim() || null
  const date = body.date
  if (!title || [title, city, story].some(value => value?.includes('\0'))) {
    throw new AppError(422, 'microsite_text_invalid', 'Проверьте заголовок и текст страницы')
  }
  if (date) assertRealDate(date)
  return { title, date, city, story }
}

async function readActiveWedding(client: Queryable, request: FastifyRequest, write: boolean): Promise<string> {
  requireRole(request, 'couple')
  const weddingId = request.member!.weddingId
  if (write) await lockSeatingAccess(client, request)
  else {
    await lockGuestReadAccess(client, request)
    const active = await client.query('select id from weddings where id=$1 and cancelled_at is null', [weddingId])
    if (!active.rowCount) throw notFound('Свадьба не найдена')
  }
  return weddingId
}

export async function weddingMicrositeRoutes(app: FastifyInstance): Promise<void> {
  const origin = app.appConfig.publicWebOrigin
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'Хранилище временно недоступно')
    return app.db
  }

  app.get(settingsPath, async (request, reply) => {
    const row = await db().tx(async client => {
      const weddingId = await readActiveWedding(client, request, false)
      const publication = await readPublication(client, weddingId)
      await assertSeatingToken(request)
      return publication
    })
    return currentState(reply, origin, row)
  })

  app.put<{ Body: MicrositeFields & { confirmPublic: true } }>(settingsPath, {
    schema: { body: ref('WeddingMicrositeWrite') },
    preValidation: async request => {
      const input = request.body as { confirmPublic?: unknown } | null
      if (input?.confirmPublic !== true) throw validationFailed({ confirmPublic: 'Нужно подтвердить публикацию' })
    },
  }, async (request, reply) => {
    const fields = normalizePublication(request.body)
    const next = await db().tx(async client => {
      const weddingId = await readActiveWedding(client, request, true)
      const current = await readPublication(client, weddingId)
      checkRevision(request, current)
      const token = current?.author_current && current.page_token ? current.page_token : randomBytes(32).toString('base64url')
      await client.query(`insert into wedding_microsites(wedding_id,revision,page_token,published_by,title,event_date,city,story)
        values($1,$2,$3,$4,$5,$6,$7,$8)
        on conflict(wedding_id) do update set revision=excluded.revision,page_token=excluded.page_token,
          published_by=excluded.published_by,title=excluded.title,event_date=excluded.event_date,city=excluded.city,story=excluded.story`,
      [weddingId, uuidv7(), token, request.caller!.userId, fields.title, fields.date, fields.city, fields.story])
      await assertSeatingToken(request)
      return readPublication(client, weddingId)
    })
    return currentState(reply, origin, next)
  })

  app.delete(settingsPath, async (request, reply) => {
    const next = await db().tx(async client => {
      const weddingId = await readActiveWedding(client, request, true)
      const current = await readPublication(client, weddingId)
      checkRevision(request, current)
      if (current?.page_token) await client.query('select revoke_wedding_microsites($1, null)', [weddingId])
      await assertSeatingToken(request)
      return readPublication(client, weddingId)
    })
    return currentState(reply, origin, next)
  })

  app.get<{ Params: { pageToken: string } }>('/w/:pageToken', async (request, reply) => {
    reply.type('text/html; charset=utf-8')
      .header('X-Robots-Tag', 'noindex, nofollow')
    const { pageToken } = request.params
    if (!app.db) return reply.code(503).send(weddingMicrositeHtml(origin))
    if (!pageTokenPattern.test(pageToken)) return reply.code(404).send(weddingMicrositeHtml(origin))
    const { rows } = await app.db.query<MicrositeFields>(`select p.title,p.event_date::text as date,p.city,p.story
      from wedding_microsites p
      join weddings w on w.id=p.wedding_id and w.cancelled_at is null and w.archived_at is null
      join wedding_members m on m.wedding_id=p.wedding_id and m.user_id=p.published_by and m.role='couple'
      join users u on u.id=m.user_id and u.deleted_at is null
      where p.page_token=$1`, [pageToken])
    const fields = rows[0]
    if (!fields) return reply.code(404).send(weddingMicrositeHtml(origin))
    return reply.send(weddingMicrositeHtml(origin, { fields, url: pageUrl(origin, pageToken) }))
  })
}
