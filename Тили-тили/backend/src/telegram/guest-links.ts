import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { conflict, TooManyRequests } from '../errors.js'
import { lockGuestInvitation, lockGuestInvitationForPartyWrite, type GuestCaller } from '../guests/access.js'
import { uuidv7 } from '../ids.js'
import { lockOrderWedding } from '../orders/context.js'
import type { Queryable } from '../plugins/db.js'
import { secretHash } from './bot.js'

export const telegramInvitationHash = "encode(sha256(convert_to(p.invite_token,'UTF8')),'hex')"
const challengeHash = (secret: string, startHash: string, code: string) =>
  createHmac('sha256', secret).update(startHash).update(':').update(code).digest('hex')

export async function telegramLinkStatus(client: Queryable, guest: GuestCaller, token: string, available: boolean) {
  const { rows: [binding] } = await client.query<{ linked: boolean; expires_at: Date | null; claimed: boolean }>(`
    select s.id is not null as linked,a.expires_at,a.chat_id is not null as claimed
    from guest_parties p
    left join telegram_guest_subscriptions s on s.party_id=p.id and s.invite_hash=$2
    left join telegram_guest_link_attempts a on a.party_id=p.id and a.invite_hash=$2
      and a.expires_at>clock_timestamp() and a.failed_attempts<5
    where p.id=$1`, [guest.partyId, secretHash(token)])
  return { available, connected: !!binding?.linked, pendingUntil: binding?.expires_at?.toISOString() ?? null,
    canConfirm: !!binding?.claimed }
}

export async function issueTelegramGuestLink(client: Queryable, token: string, username: string) {
  const guest = await lockGuestInvitationForPartyWrite(client, token)
  if ((await telegramLinkStatus(client, guest, token, true)).connected) {
    throw conflict('telegram_already_connected', 'Telegram уже подключён к этому приглашению')
  }
  const start = 'tt_' + randomBytes(30).toString('base64url')
  const { rows: [issued] } = await client.query<{ expires_at: Date }>(`
    insert into telegram_guest_link_attempts(party_id,invite_hash,start_hash,expires_at)
    values($1,$2,$3,clock_timestamp()+interval '10 minutes')
    on conflict(party_id) do update set invite_hash=excluded.invite_hash,start_hash=excluded.start_hash,
      expires_at=excluded.expires_at,issued_at=excluded.issued_at,challenge_hash=null,chat_id=null,failed_attempts=0
    where telegram_guest_link_attempts.issued_at<=clock_timestamp()-interval '5 seconds'
    returning expires_at`, [guest.partyId, secretHash(token), secretHash(start)])
  if (!issued) throw new TooManyRequests(5, 'Новая ссылка будет доступна через несколько секунд', 'rate_limited')
  return { url: `https://t.me/${username}?start=${start}`, expiresAt: issued.expires_at.toISOString() }
}

export async function claimTelegramGuestLink(client: Queryable, start: string, chatId: string, secret: string) {
  const hash = secretHash(start)
  const { rows: [before] } = await client.query<{ wedding_id: string; party_id: string }>(`
    select p.wedding_id,p.id as party_id from telegram_guest_link_attempts a
    join guest_parties p on p.id=a.party_id join weddings w on w.id=p.wedding_id
    where a.start_hash=$1 and a.chat_id is null and a.expires_at>clock_timestamp()
      and w.cancelled_at is null and w.archived_at is null`, [hash])
  if (!before) return null
  await lockOrderWedding(client, before.wedding_id, false)
  const { rows: [party] } = await client.query<{ hash: string }>(`
    select ${telegramInvitationHash} as hash from guest_parties p
    where p.id=$1 and p.wedding_id=$2 for update`, [before.party_id, before.wedding_id])
  if (!party) return null
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const claimed = await client.query(`update telegram_guest_link_attempts set chat_id=$1,challenge_hash=$2
    where party_id=$3 and start_hash=$4 and invite_hash=$5
      and chat_id is null and expires_at>clock_timestamp()`,
  [chatId, challengeHash(secret, hash, code), before.party_id, hash, party.hash])
  return claimed.rowCount ? code : null
}

export async function confirmTelegramGuestLink(client: Queryable, token: string, code: string, secret: string): Promise<boolean> {
  const guest = await lockGuestInvitationForPartyWrite(client, token)
  const invite = secretHash(token)
  const { rows: [attempt] } = await client.query<{ start_hash: string; chat_id: string; challenge_hash: string }>(`
    select start_hash,chat_id::text,challenge_hash from telegram_guest_link_attempts
     where party_id=$1 and invite_hash=$2 and challenge_hash is not null
       and expires_at>clock_timestamp() and failed_attempts<5 for update`, [guest.partyId, invite])
  if (!attempt) return false
  const supplied = challengeHash(secret, attempt.start_hash, code)
  if (!timingSafeEqual(Buffer.from(attempt.challenge_hash, 'hex'), Buffer.from(supplied, 'hex'))) {
    await client.query('update telegram_guest_link_attempts set failed_attempts=failed_attempts+1 where party_id=$1', [guest.partyId])
    return false
  }
  await client.query(`insert into telegram_guest_subscriptions(id,party_id,invite_hash,chat_id) values($1,$2,$3,$4)`,
    [uuidv7(), guest.partyId, invite, attempt.chat_id])
  await client.query('delete from telegram_guest_link_attempts where party_id=$1', [guest.partyId])
  return true
}

export async function detachTelegramGuest(client: Queryable, token: string) {
  const guest = await lockGuestInvitationForPartyWrite(client, token)
  await client.query('delete from telegram_guest_link_attempts where party_id=$1', [guest.partyId])
  await client.query('delete from telegram_guest_subscriptions where party_id=$1', [guest.partyId])
}

export async function detachTelegramChat(client: Queryable, chatId: string) {
  const attempts = await client.query('delete from telegram_guest_link_attempts where chat_id=$1', [chatId])
  const subscriptions = await client.query('delete from telegram_guest_subscriptions where chat_id=$1', [chatId])
  return !!(attempts.rowCount || subscriptions.rowCount)
}

export async function claimTelegramWebhookUpdate(client: Queryable, updateId: number) {
  const result = await client.query('insert into telegram_guest_hook_receipts(update_id) values($1) on conflict do nothing', [updateId])
  return !!result.rowCount
}

/** A failed provider reply may leave a redeemed link that the guest cannot finish. */
export async function abandonTelegramGuestLink(client: Queryable, start: string, chatId: string) {
  await client.query('delete from telegram_guest_link_attempts where start_hash=$1 and chat_id=$2', [secretHash(start), chatId])
}

export async function telegramLinkForInvitation(client: Queryable, token: string, available: boolean) {
  return telegramLinkStatus(client, await lockGuestInvitation(client, token), token, available)
}
