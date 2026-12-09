import { createHash } from 'node:crypto'
import type { Queryable } from '../plugins/db.js'

const DEFAULT_QUESTION = 'Что будете на горячее?'

type Dish = { id: string; name: string; icon: string | null; votes: number; confirmedVotes: number }
type MenuSnapshot = { question: string; sent_at: Date | null; expectedPortions: number; options: Dish[] }

export async function readMenuPoll(db: Queryable, weddingId: string) {
  const { rows: [poll] } = await db.query<MenuSnapshot>(
    `select coalesce(p.question,$2) as question, p.sent_at,
            (select count(*)::int from guests where wedding_id=w.id and rsvp='yes') as "expectedPortions",
            (select coalesce(jsonb_agg(jsonb_build_object(
                 'id',o.id,'name',o.name,'icon',o.icon,'votes',tally.votes,'confirmedVotes',tally.confirmed
               ) order by o.sort,o.name,o.id),'[]'::jsonb)
               from menu_options o
               cross join lateral (
                 select count(*)::int as votes,
                        count(*) filter (where g.wedding_id=w.id and g.rsvp='yes')::int as confirmed
                   from menu_votes v join guests g on g.id=v.guest_id where v.option_id=o.id
               ) tally
               where o.wedding_id=w.id) as options
       from (values ($1::uuid)) as w(id)
       left join menu_polls p on p.wedding_id=w.id`,
    [weddingId, DEFAULT_QUESTION],
  )
  const { question, sent_at, expectedPortions, options } = poll!
  const unselectedGuests = expectedPortions - options.reduce((sum, dish) => sum + dish.confirmedVotes, 0)
  // Голоса, RSVP и напоминания могут меняться во время редактирования блюд.
  const revision = createHash('sha256')
    .update(JSON.stringify([weddingId.toLowerCase(), question, options.map(({ id, name, icon }) => [id, name, icon])]))
    .digest('hex')
  return { revision, question, sentAt: sent_at?.toISOString() ?? null, expectedPortions, unselectedGuests, options }
}
