import { recoveryEmailProof } from '../auth/recovery-proofs.js'
import { readRecoveryRequest } from '../auth/recovery-request-queue.js'
import { hashRefreshToken } from '../auth/tokens.js'
import { uuidv7 } from '../ids.js'
import type { Db, Queryable } from '../plugins/db.js'

const MAX_PER_TICK = 100
const REMOVE = 'delete from account_recovery_requests where id = $1'

async function issueRecoveryLink(db: Queryable, secret: string, id: string, email: string) {
  const { rows: [account] } = await db.query<{ user_id: string }>(
    `select s.user_id from account_recovery_settings s
       join account_recovery_requests r on r.id = $1
       join users u on u.id = s.user_id
      where s.verified_email = $2 and s.recovery_key_hash is not null and u.deleted_at is null
        and pg_visible_in_snapshot(s.binding_xid, r.binding_snapshot)`,
    [id, email],
  )
  if (!account) return 'discarded'

  const locked = await db.query('select id from users where id = $1 for update skip locked', [account.user_id])
  if (!locked.rowCount) return 'deferred'
  // Recheck the binding with the same account lock used by changes to recovery.
  const result = await db.query(
    `with inserted as (
       insert into account_recovery_challenges (id, user_id, revision, purpose, email, expires_at, email_token_hash)
       select $4, s.user_id, s.revision, 'recover', s.verified_email,
              statement_timestamp() + interval '15 minutes', $5
         from account_recovery_settings s
         join account_recovery_requests r on r.id = $1
         join users u on u.id = s.user_id
        where s.user_id = $2 and s.verified_email = $3 and s.recovery_key_hash is not null
          and u.deleted_at is null and pg_visible_in_snapshot(s.binding_xid, r.binding_snapshot)
          and r.expires_at > statement_timestamp()
       returning id, user_id, revision, email, expires_at
     )
     insert into account_recovery_mail (id, user_id, revision, kind, recipient, challenge_id, expires_at)
     select $6, user_id, revision, 'challenge_link', email, id, expires_at from inserted`,
    [id, account.user_id, email, id, hashRefreshToken(recoveryEmailProof(secret, id)), uuidv7()],
  )
  return result.rowCount ? 'issued' : 'discarded'
}

export async function processRecoveryRequests(db: Db, secret: string) {
  const stats = { issued: 0, deferred: 0, discarded: 0 }
  // Hourly cleanup is the fallback if this worker stops running.
  await db.query(`with expired as (
    select id from account_recovery_requests where expires_at <= statement_timestamp() for update skip locked
  ) delete from account_recovery_requests r using expired where r.id = expired.id`)
  for (let count = 0; count < MAX_PER_TICK; count += 1) {
    const outcome = await db.tx(async (client) => {
      const { rows: [request] } = await client.query<{ id: string; sealed_email: Buffer }>(
        `select id, sealed_email from account_recovery_requests
          where available_at <= statement_timestamp() and expires_at > statement_timestamp()
          order by available_at, id limit 1 for update skip locked`,
      )
      if (!request) return null
      const email = readRecoveryRequest(secret, request.id, request.sealed_email)
      const result = email === null ? 'discarded' : await issueRecoveryLink(client, secret, request.id, email)
      if (result === 'deferred') {
        const retried = await client.query(
          `update account_recovery_requests set available_at = statement_timestamp() + interval '15 seconds'
            where id = $1 and expires_at > statement_timestamp() + interval '15 seconds'`,
          [request.id],
        )
        if (retried.rowCount) return 'deferred'
      }
      await client.query(REMOVE, [request.id])
      return result === 'deferred' ? 'discarded' : result
    })
    if (!outcome) break
    stats[outcome] += 1
  }
  return stats
}
