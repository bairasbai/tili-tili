import { conflict } from '../errors.js'
import type { Queryable } from '../plugins/db.js'

const MAX_COUPLE_MEMBERS = 2

/** Call with the wedding row locked for update in the same transaction. */
export async function assertCanAddCoupleMember(client: Queryable, weddingId: string): Promise<void> {
  // A softly deleted account keeps its membership and can restore it by signing in.
  const { rows: [members] } = await client.query<{ count: number }>(
    "select count(*)::int as count from wedding_members where wedding_id=$1 and role='couple'", [weddingId],
  )
  if (members!.count >= MAX_COUPLE_MEMBERS) {
    throw conflict('couple_limit_reached', 'В команде свадьбы уже заняты оба места для роли «пара»')
  }
}
