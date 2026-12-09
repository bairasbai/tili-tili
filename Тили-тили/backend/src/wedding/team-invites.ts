import type { Queryable } from '../plugins/db.js'

export async function revokePendingTeamInvites(client: Queryable, userId: string, weddingId?: string): Promise<void> {
  await client.query(
    `update invites set revoked_at = now()
      where created_by = $1 and accepted_at is null and revoked_at is null and expires_at > now()
        and ($2::uuid is null or wedding_id = $2)`,
    [userId, weddingId ?? null],
  )
}
