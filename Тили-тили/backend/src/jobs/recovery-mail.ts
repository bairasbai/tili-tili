import { uuidv7 } from '../ids.js'
import { recoveryEmailProof, setupEmailProof } from '../auth/recovery-proofs.js'
import { hashRefreshToken, safeEqual } from '../auth/tokens.js'
import type { Db, Queryable } from '../plugins/db.js'

const MAX_ATTEMPTS = 5
const MAX_PER_TICK = 20
const SEND_TIMEOUT_MS = 4_000
const TICK_BUDGET_MS = 12_000

export interface RecoveryMessage {
  deliveryId: string
  to: string
  subject: string
  text: string
}

export type SendRecoveryMail = (message: RecoveryMessage, signal: AbortSignal) => Promise<void>

const notices = {
  address_changed: 'Резервная почта или код доступа к вашему аккаунту изменились.',
  recovery_disabled: 'Резервный доступ к вашему аккаунту отключён.',
  phone_changed: 'Номер для входа в ваш аккаунт изменился.',
} as const

interface MailDetails {
  kind: keyof typeof notices | 'challenge_link'
  recipient: string
  challenge_id: string | null
  purpose: 'configure' | 'recover' | null
  email_token_hash: string | null
}

async function messageFor(db: Queryable, id: string, lease: string, secret: string, origin: string) {
  const { rows: [mail] } = await db.query<MailDetails>(
    `select m.kind, m.recipient, m.challenge_id, c.purpose, c.email_token_hash
       from account_recovery_mail m
       join users u on u.id = m.user_id and u.deleted_at is null
       join account_recovery_settings s on s.user_id = m.user_id
       left join account_recovery_challenges c on c.id = m.challenge_id
       left join sessions ss on ss.id = c.origin_session_id
      where m.id = $1 and m.lease_id = $2 and m.leased_until > statement_timestamp()
        and (m.challenge_id is null or (
          c.closed_at is null and c.revision = s.revision and c.expires_at > statement_timestamp()
          and (
            (c.purpose = 'configure' and c.phone = u.phone and c.phone_verified_at is not null
              and ss.revoked_at is null and ss.id is not null)
            or (c.purpose = 'recover' and c.email = s.verified_email and s.recovery_key_hash is not null)
          )
        ))`,
    [id, lease],
  )
  if (!mail) return null
  if (mail.kind !== 'challenge_link') {
    return { deliveryId: id, to: mail.recipient, subject: 'Изменение доступа к Тили-тили', text: notices[mail.kind] }
  }
  if (!mail.challenge_id || !mail.email_token_hash || !mail.purpose) return null
  const restoring = mail.purpose === 'recover'
  const proof = restoring ? recoveryEmailProof(secret, mail.challenge_id) : setupEmailProof(secret, mail.challenge_id)
  if (!safeEqual(hashRefreshToken(proof), mail.email_token_hash)) return null
  // A deep link through the static shell would copy its fragment to sessionStorage.
  const url = new URL('/', origin)
  url.hash = new URLSearchParams({ [restoring ? 'recovery' : 'recoverySetup']: mail.challenge_id, proof }).toString()
  const subject = restoring ? 'Восстановление доступа к Тили-тили' : 'Подтвердите резервную почту Тили-тили'
  const action = restoring ? 'восстановление аккаунта' : 'настройку резервного доступа'
  return { deliveryId: id, to: mail.recipient, subject, text: `Откройте ссылку, чтобы продолжить ${action}: ${url.href}` }
}

/** The adapter must honor the abort signal and deduplicate by deliveryId
 * through the retry window, including when the first response was lost. */
export async function sendDueRecoveryMail(
  db: Db,
  { secret, publicWebOrigin, send }: { secret: string; publicWebOrigin: string; send: SendRecoveryMail },
) {
  const stats = { sent: 0, retry: 0, discarded: 0 }
  const stopAt = performance.now() + TICK_BUDGET_MS
  for (let count = 0; count < MAX_PER_TICK && performance.now() < stopAt; count += 1) {
    const result = await db.tx((client) => deliverNext(client, secret, publicWebOrigin, send))
    if (!result) break
    stats[result.kind] += result.count
  }
  return stats
}

type DeliveryResult = { kind: 'sent' | 'retry' | 'discarded'; count: number }

async function deliverNext(
  db: Queryable, secret: string, publicWebOrigin: string, send: SendRecoveryMail,
): Promise<DeliveryResult | null> {
  // Keep dispatch ordered with changes to the binding and session. Other
  // accounts can continue while those rows are locked by another operation.
  const lease = uuidv7()
  const { rows: [claimed] } = await db.query<{ id: string }>(
    `with next as (
       select m.id from account_recovery_mail m
       join users u on u.id = m.user_id
        where m.sent_at is null and m.delivery_attempts < $2
          and m.available_at <= statement_timestamp() and m.expires_at > statement_timestamp()
          and (m.leased_until is null or m.leased_until <= statement_timestamp())
        order by m.available_at, m.id limit 1 for update of u, m skip locked
     )
     update account_recovery_mail m set lease_id = $1,
        leased_until = least(m.expires_at, statement_timestamp() + interval '30 seconds'),
        delivery_attempts = m.delivery_attempts + 1
       from next where m.id = next.id returning m.id`,
    [lease, MAX_ATTEMPTS],
  )
  if (!claimed) return null

  const keys = [claimed.id, lease]
  const mail = await messageFor(db, claimed.id, lease, secret, publicWebOrigin)
  if (!mail) {
    const result = await db.query('delete from account_recovery_mail where id = $1 and lease_id = $2', keys)
    return { kind: 'discarded', count: result.rowCount ?? 0 }
  }

  try {
    await send(mail, AbortSignal.timeout(SEND_TIMEOUT_MS))
  } catch {
    // Delivery errors can contain the message and recipient. Expose counters only.
    const retry = await db.query(
      `update account_recovery_mail set available_at = statement_timestamp() + interval '1 minute',
         lease_id = null, leased_until = null
        where id = $1 and lease_id = $2 and delivery_attempts < $3
          and expires_at > statement_timestamp() + interval '1 minute'`,
      [...keys, MAX_ATTEMPTS],
    )
    if (retry.rowCount) {
      return { kind: 'retry', count: retry.rowCount }
    }
    const result = await db.query('delete from account_recovery_mail where id = $1 and lease_id = $2', keys)
    return { kind: 'discarded', count: result.rowCount ?? 0 }
  }
  const sent = await db.query(
    `update account_recovery_mail set sent_at = statement_timestamp(), lease_id = null, leased_until = null
      where id = $1 and lease_id = $2`,
    keys,
  )
  return { kind: 'sent', count: sent.rowCount ?? 0 }
}
