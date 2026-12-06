import { createHash } from 'node:crypto'
import type { Queryable } from '../plugins/db.js'

export const DEFAULT_MENU_QUESTION = 'Что будете на горячее?'

type Dish = { id: string; name: string; icon: string | null; votes: number }
type MenuRow = {
  question: string
  sent_at: Date | null
  confirmedGuests: number
  guestsWithDietaryNotes: number
  guestsNeedingTransfer: number
  unselectedGuests: number
  options: Dish[]
}

/** One snapshot for team planning, the poll and catering reminders. Each guest
 * row is one person. Only choices for a current dish count as answered. */
export async function readWeddingMenu(db: Queryable, weddingId: string): Promise<MenuRow> {
  const { rows: [row] } = await db.query<MenuRow>(
    `with options as (
       select id, name, icon, sort from menu_options where wedding_id=$1
     ), attending as (
       select o.id as option_id, g.diet is not null or coalesce(g.diet_note ~ '[^[:space:]]', false) as special,
         g.transfer='need' as needs_transfer
       from guests g
       left join menu_votes v on v.guest_id=g.id
       left join options o on o.id=v.option_id
       where g.wedding_id=$1 and g.rsvp='yes'
     ), votes as (
       select option_id, count(*)::int as votes from attending
       where option_id is not null group by option_id
     )
     select coalesce(p.question,$2) as question, p.sent_at,
       (select count(*)::int from attending) as "confirmedGuests",
       (select count(*)::int from attending where special) as "guestsWithDietaryNotes",
       (select count(*)::int from attending where needs_transfer) as "guestsNeedingTransfer",
       (select count(*)::int from attending where option_id is null) as "unselectedGuests",
       (select coalesce(jsonb_agg(jsonb_build_object(
           'id',o.id,'name',o.name,'icon',o.icon,'votes',coalesce(v.votes,0))
           order by o.sort,o.name,o.id),'[]'::jsonb)
        from options o left join votes v on v.option_id=o.id) as options
     from (values ($1::uuid)) as wedding(id) left join menu_polls p on p.wedding_id=wedding.id`,
    [weddingId, DEFAULT_MENU_QUESTION],
  )
  return row!
}

export function projectMenuPoll(weddingId: string, menu: MenuRow) {
  const { question, sent_at, confirmedGuests, unselectedGuests, options } = menu
  const revision = createHash('sha256')
    .update(JSON.stringify([weddingId, question, options.map(({ id, name, icon }) => [id, name, icon])]))
    .digest('hex')
  return { revision, question, sentAt: sent_at?.toISOString() ?? null,
    expectedPortions: confirmedGuests, unselectedGuests, options }
}
