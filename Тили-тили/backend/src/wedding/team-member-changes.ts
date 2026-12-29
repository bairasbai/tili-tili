import { AppError } from '../errors.js'
import { notify } from '../notify/notify.js'
import type { Queryable } from '../plugins/db.js'
import type { Role } from './access.js'

interface LockedMember {
  owner_id: string | null
  title: string
  tz: string | null
  role: Role | null
}

export async function lockTeamMember(client: Queryable, weddingId: string, userId: string) {
  const { rows: [member] } = await client.query<LockedMember>(
    `select w.owner_id, w.title, w.tz, m.role
       from weddings w
       left join wedding_members m on m.wedding_id = w.id and m.user_id = $2
      where w.id = $1 for update of w`, [weddingId, userId],
  )
  return member
}

export function protectWeddingOwner(member: LockedMember | undefined, actorId: string, userId: string) {
  if (member?.role && member.owner_id === userId && actorId !== userId) {
    throw new AppError(403, 'wedding_owner_protected', 'Доступ владельца свадьбы может изменить только он сам')
  }
}

interface TeamMemberChange {
  weddingId: string
  weddingTitle: string
  weddingTz: string | null
  actorId: string
  userId: string
  previousRole: Role
  nextRole: Role | null
}

export async function recordTeamMemberChange(client: Queryable, change: TeamMemberChange) {
  const { weddingId, weddingTitle, weddingTz, actorId, userId, previousRole, nextRole } = change
  await client.query(
    `insert into audit_log (actor_id, action, entity, entity_id, diff)
     values ($1, $2, 'wedding_member', $3, $4::jsonb)`,
    [actorId, nextRole === null ? 'wedding.team_member_removed' : 'wedding.team_role_changed',
      userId, JSON.stringify({ weddingId, previousRole, nextRole })],
  )
  if (actorId === userId || (nextRole !== null && previousRole !== 'couple')) return
  await notify(client, {
    userId,
    kind: 'system',
    title: nextRole === null ? 'Доступ к свадьбе закрыт' : 'Роль в команде изменена',
    body: nextRole === null
      ? `Ваше участие в свадьбе «${weddingTitle}» завершилось.`
      : `В свадьбе «${weddingTitle}» у вас больше нет роли «Пара».`,
  }, undefined, weddingTz)
}
