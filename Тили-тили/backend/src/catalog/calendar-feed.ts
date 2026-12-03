import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { consentState } from '../auth/consent.js'
import { conflict, forbidden, notFound } from '../errors.js'
import { lockOrderPrincipal, type OrderActor } from '../orders/context.js'
import type { Queryable } from '../plugins/db.js'
import { exportVendorCalendarFeed } from './calendar-export.js'

const digestOf = (token: string) => createHash('sha256').update(token).digest('hex')
const missing = () => notFound('Календарная подписка не найдена')

async function ownVendor(client: Queryable, actor: OrderActor, write = false): Promise<string> {
  await lockOrderPrincipal(client, actor)
  const { rows } = await client.query<{ id: string }>(
    `select id from vendors where user_id=$1 and blocked_at is null for ${write ? 'update' : 'share'}`, [actor.userId],
  )
  if (!rows[0]) throw forbidden('Календарь доступен только действующему владельцу компании')
  return rows[0].id
}

async function statusFor(client: Queryable, vendorId: string): Promise<{ revision: string | null; enabled: boolean }> {
  const { rows } = await client.query<{ revision: string; enabled: boolean }>(
    'select revision,token_digest is not null enabled from vendor_calendar_feeds where vendor_id=$1', [vendorId],
  )
  return rows[0] ?? { revision: null, enabled: false }
}

function assertRevision(actual: string | null, expected: string | null) {
  if (actual !== expected) throw conflict('calendar_feed_changed', 'Ссылка изменилась. Обновите информацию о подписке')
}

export async function vendorCalendarFeedStatus(client: Queryable, actor: OrderActor) {
  return statusFor(client, await ownVendor(client, actor))
}

export async function issueVendorCalendarFeed(client: Queryable, actor: OrderActor, expectedRevision: string | null) {
  const vendorId = await ownVendor(client, actor, true)
  assertRevision((await statusFor(client, vendorId)).revision, expectedRevision)
  const token = randomBytes(32).toString('base64url')
  const revision = randomUUID()
  await client.query(`insert into vendor_calendar_feeds(vendor_id,revision,token_digest) values ($1,$2,$3)
    on conflict (vendor_id) do update set revision=excluded.revision,token_digest=excluded.token_digest`,
  [vendorId, revision, digestOf(token)])
  return { token, revision }
}

export async function revokeVendorCalendarFeed(client: Queryable, actor: OrderActor, expectedRevision: string) {
  const vendorId = await ownVendor(client, actor, true)
  const status = await statusFor(client, vendorId)
  assertRevision(status.revision, expectedRevision)
  if (status.enabled) {
    await client.query('update vendor_calendar_feeds set revision=$2,token_digest=null where vendor_id=$1', [vendorId, randomUUID()])
  }
}

export async function readVendorCalendarFeed(client: Queryable, token: string, policyVersion: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw missing()
  const digest = digestOf(token)
  const { rows: matches } = await client.query<{ vendor_id: string; user_id: string }>(`select f.vendor_id,v.user_id
    from vendor_calendar_feeds f join vendors v on v.id=f.vendor_id where f.token_digest=$1`, [digest])
  const match = matches[0]
  if (!match) throw missing()

  // Lock in the same order as owner actions and recheck the secret after waiting for a writer.
  const user = await client.query('select id from users where id=$1 and deleted_at is null for share', [match.user_id])
  if (!user.rows[0] || await consentState(client, match.user_id, policyVersion, { lock: true }) !== 'current') throw missing()
  const vendor = await client.query('select id from vendors where id=$1 and user_id=$2 and blocked_at is null for share',
    [match.vendor_id, match.user_id])
  if (!vendor.rows[0]) throw missing()
  const { rows } = await client.query<{ revision: string }>(
    'select revision from vendor_calendar_feeds where vendor_id=$1 and token_digest=$2', [match.vendor_id, digest],
  )
  if (!rows[0]) throw missing()
  return exportVendorCalendarFeed(client, match.vendor_id, rows[0].revision)
}
