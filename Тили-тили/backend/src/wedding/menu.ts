import { createHash } from 'node:crypto'
import type { Queryable } from '../plugins/db.js'

const DEFAULT_QUESTION = 'Что будете на горячее?'

type Dish = { id: string; name: string; icon: string | null; votes: number }
type MenuSnapshot = { question: string; sent_at: Date | null; expectedPortions: number; options: Dish[] }

export async function readMenuPoll(db: Queryable, weddingId: string) {
  const { rows: [poll] } = await db.query<MenuSnapshot>(
    `select coalesce(p.question,$2) as question, p.sent_at,
            (select count(*)::int from guests where wedding_id=w.id and rsvp='yes') as "expectedPortions",
            (select coalesce(jsonb_agg(jsonb_build_object(
                 'id',o.id,'name',o.name,'icon',o.icon,
                 'votes',(select count(*)::int from menu_votes v where v.option_id=o.id)
               ) order by o.sort,o.name,o.id),'[]'::jsonb)
               from menu_options o where o.wedding_id=w.id) as options
       from (values ($1::uuid)) as w(id)
       left join menu_polls p on p.wedding_id=w.id`,
    [weddingId, DEFAULT_QUESTION],
  )
  const { question, sent_at, expectedPortions, options } = poll!
  // Голоса, RSVP и напоминания могут меняться во время редактирования блюд.
  const revision = createHash('sha256')
    .update(JSON.stringify([weddingId.toLowerCase(), question, options.map(({ id, name, icon }) => [id, name, icon])]))
    .digest('hex')
  return { revision, question, sentAt: sent_at?.toISOString() ?? null, expectedPortions, options }
}
