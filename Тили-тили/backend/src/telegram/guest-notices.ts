import type { Db, Queryable } from '../plugins/db.js'
import { type SendTelegramMessage, type TelegramDelivery } from './bot.js'
import { telegramInvitationHash } from './guest-links.js'

type SourceKind = 'planb' | 'shuttle'
type Notice = { id: string; subscription_id: string; party_id: string; wedding_id: string; kind: SourceKind; source_id: string }
const message: Record<SourceKind, string> = {
  planb: 'На свадьбе активирован План Б. Откройте своё приглашение Тили-тили и проверьте программу.',
  shuttle: 'Изменилась точка сбора трансфера. Проверьте её в своём приглашении Тили-тили.',
}

export async function queueTelegramGuestNotice(client: Queryable, weddingId: string, guestIds: readonly string[], kind: SourceKind, sourceId: string) {
  if (!guestIds.length) return 0
  const result = await client.query(`insert into telegram_guest_notifications(subscription_id,kind,source_id)
    select distinct s.id,$3::text,$4::uuid from guests g
      join guest_parties p on p.id=g.party_id and p.wedding_id=g.wedding_id
      join telegram_guest_subscriptions s on s.party_id=p.id and s.invite_hash=${telegramInvitationHash}
     where g.wedding_id=$1 and g.id=any($2::uuid[])
    on conflict(subscription_id,kind,source_id) do nothing`, [weddingId, guestIds, kind, sourceId])
  return result.rowCount ?? 0
}

async function sourceIsCurrent(client: Queryable, notice: Notice) {
  const values = [notice.wedding_id, notice.party_id, notice.source_id]
  if (notice.kind === 'planb') {
    const result = await client.query(`select 1 from broadcasts b
      left join planb_scenarios ps on ps.wedding_id=b.wedding_id and b.action='planb:' || ps.scenario
      where b.wedding_id=$1 and b.id=$3 and b.planb_current and b.planb_revision is not distinct from ps.revision
        and exists(select 1 from guests g where g.wedding_id=b.wedding_id and g.party_id=$2 and g.rsvp='yes')`, values)
    return !!result.rowCount
  }
  const result = await client.query(`select 1 from shuttle_pickup_notices n
    join guests g on g.id=n.guest_id and g.wedding_id=n.wedding_id
    join bus_routes r on r.id=n.bus_id and r.wedding_id=n.wedding_id
    join bus_bookings b on b.bus_id=n.bus_id and b.guest_id=n.guest_id
    where n.wedding_id=$1 and g.party_id=$2 and n.change_id=$3 and b.created_at<=n.created_at
      and r.pickup is not distinct from n.pickup
      and (n.program_event_id is null or exists(select 1 from guest_event_invitations i
        where i.wedding_id=n.wedding_id and i.event_id=n.program_event_id and i.guest_id=g.id))
      and not exists(select 1 from shuttle_pickup_notices later
        where later.wedding_id=n.wedding_id and later.guest_id=g.id and later.bus_id=n.bus_id
          and (later.created_at,later.change_id)>(n.created_at,n.change_id)) limit 1 for share of b`, values)
  return !!result.rowCount
}

async function deliverWhileCurrent(client: Queryable, notice: Notice, send: SendTelegramMessage): Promise<TelegramDelivery | { outcome: 'stale' }> {
  const wedding = await client.query(`select id from weddings where id=$1
    and archived_at is null and cancelled_at is null for share`, [notice.wedding_id])
  if (!wedding.rowCount) return { outcome: 'stale' }
  const party = await client.query(`select id from guest_parties where id=$1 and wedding_id=$2 for share`, [notice.party_id, notice.wedding_id])
  if (!party.rowCount) return { outcome: 'stale' }
  const { rows: [target] } = await client.query<{ chat_id: string }>(`
    select s.chat_id::text from telegram_guest_subscriptions s
    join guest_parties p on p.id=s.party_id and s.invite_hash=${telegramInvitationHash}
    where s.id=$1 and p.id=$2 for update of s`, [notice.subscription_id, notice.party_id])
  if (!target) return { outcome: 'stale' }
  const current = await client.query(`select id from telegram_guest_notifications where id=$1
    and completed_at is null and created_at>clock_timestamp()-interval '1 day' for update`, [notice.id])
  if (!current.rowCount || !(await sourceIsCurrent(client, notice))) return { outcome: 'stale' }
  return send(target.chat_id, message[notice.kind])
}

export async function sendDueTelegramGuestNotices(db: Db, send: SendTelegramMessage) {
  const { rows } = await db.query<Notice>(`select n.id,n.subscription_id,n.kind,n.source_id,s.party_id,p.wedding_id
    from telegram_guest_notifications n join telegram_guest_subscriptions s on s.id=n.subscription_id
    join guest_parties p on p.id=s.party_id
    where n.completed_at is null and n.attempted_at is null and n.available_at<=clock_timestamp()
      and n.created_at>clock_timestamp()-interval '1 day'
    order by n.available_at,n.id limit 25`)
  const totals = { accepted: 0, rejected: 0, unknown: 0, stale: 0, rate_limited: 0 }
  for (const notice of rows) {
    // Record the attempt before network I/O. A lost provider response never starts a second send.
    const claimed = await db.query(`update telegram_guest_notifications set attempted_at=clock_timestamp()
      where id=$1 and attempted_at is null and completed_at is null and available_at<=clock_timestamp()`, [notice.id])
    if (!claimed.rowCount) continue
    const result = await db.tx(client => deliverWhileCurrent(client, notice, send))
    totals[result.outcome]++
    if (result.outcome === 'rate_limited') {
      await db.query(`update telegram_guest_notifications set attempted_at=null,available_at=clock_timestamp()+make_interval(secs=>$2)
        where id=$1 and completed_at is null`, [notice.id, result.retryAfterSeconds])
    } else {
      await db.query(`update telegram_guest_notifications set outcome=$2,completed_at=clock_timestamp()
        where id=$1 and completed_at is null`, [notice.id, result.outcome])
    }
  }
  return totals
}

export async function cleanupTelegramGuestNotices(db: Db) {
  await db.query("delete from telegram_guest_notifications where created_at<clock_timestamp()-interval '1 day'")
  await db.query("delete from telegram_guest_hook_receipts where created_at<clock_timestamp()-interval '2 days'")
  await db.query("delete from telegram_guest_link_attempts where expires_at<=clock_timestamp()")
  await db.query(`delete from telegram_guest_subscriptions s using guest_parties p,weddings w
    where p.id=s.party_id and w.id=p.wedding_id and (w.archived_at is not null or w.cancelled_at is not null
      or s.invite_hash is distinct from ${telegramInvitationHash})`)
}
