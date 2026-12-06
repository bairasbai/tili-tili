import type { Queryable } from '../plugins/db.js'

// Valid for queries using the alias i. The audit boundary covers legacy
// restorations that cleared deleted_at without retiring existing invitations.
export const LIVE_INVITER_SQL = `exists (select 1 from wedding_members m
  join users u on u.id=m.user_id and u.deleted_at is null
  where m.wedding_id=i.wedding_id and m.user_id=i.created_by and m.role='couple'
    and m.joined_at<=i.created_at
    and not exists (select 1 from audit_log a
      where a.entity='user' and a.entity_id=u.id and a.action='user.restored' and a.at>=i.created_at))`

/** Run inside the same transaction as the loss of the issuer's authority. */
export async function revokeUnacceptedInvites(client: Queryable, issuerId: string, weddingId: string | null): Promise<void> {
  await client.query(`update invites set revoked_at=statement_timestamp()
    where created_by=$1 and ($2::uuid is null or wedding_id=$2)
      and accepted_at is null and revoked_at is null`, [issuerId, weddingId])
}
