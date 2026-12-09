import { conflict, notFound, validationFailed } from '../errors.js'
import { uuidv7 } from '../ids.js'
import type { Queryable } from '../plugins/db.js'
import { lockGuestEventMenu } from './rsvp-events.js'

interface EventScope {
  weddingId: string
  eventId: string
}

interface GuestEventScope extends EventScope {
  partyId: string
  token: string
}

interface Dish {
  id: string
  name: string
}

interface EventMenu {
  revision: string | null
  options: Dish[]
}

interface Choice {
  optionId: string | null
  revision: string | null
}

interface EventMenuSummary {
  confirmedGuests: number
  guestsWithDietaryNotes: number
  dishes: (Dish & { portions: number })[]
}

const emptyChoice: Choice = { optionId: null, revision: null }

async function lockEventBanquet(client: Queryable, { weddingId, eventId }: EventScope): Promise<void> {
  const event = await client.query(
    'select id from wedding_events where wedding_id=$1 and id=$2 and not is_main for share',
    [weddingId, eventId],
  )
  if (!event.rows[0]) throw notFound('Мероприятие не найдено')
}

async function loadEventMenu(client: Queryable, { weddingId, eventId }: EventScope): Promise<EventMenu> {
  const { rows } = await client.query<{ revision: string; options: Dish[] }>(
    `select m.revision,
            coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name)
              order by o.position, o.id) filter (where o.id is not null), '[]'::jsonb) as options
         from event_banquet_menus m
         left join event_banquet_options o on o.wedding_id=m.wedding_id and o.event_id=m.event_id
        where m.wedding_id=$1 and m.event_id=$2
        group by m.revision`,
    [weddingId, eventId],
  )
  return rows[0] ?? { revision: null, options: [] }
}

export async function loadCoupleEventMenu(client: Queryable, scope: EventScope) {
  await lockEventBanquet(client, scope)
  const menu = await loadEventMenu(client, scope)
  return { ...menu, summary: await loadBanquetMenuSummary(client, scope.weddingId, scope.eventId) }
}

export async function saveEventMenu(
  client: Queryable, scope: EventScope, expectedRevision: string | null, options: string[],
): Promise<EventMenu> {
  const { weddingId, eventId } = scope
  const names = options.map(name => name.trim())
  if (names.some(name => !name) || new Set(names).size !== names.length) {
    throw validationFailed({ options: 'Названия блюд должны быть непустыми и различаться' })
  }
  await lockEventBanquet(client, scope)
  const current = await loadEventMenu(client, scope)
  if (current.options.length === names.length && current.options.every((dish, index) => dish.name === names[index])) {
    return current
  }
  if (current.revision !== (expectedRevision?.toLowerCase() ?? null)) {
    throw conflict('version_conflict', 'Меню изменилось — обновите страницу')
  }

  const revision = uuidv7()
  await client.query(
    `insert into event_banquet_menus(wedding_id,event_id,revision) values($1,$2,$3)
     on conflict(event_id) do update set revision=excluded.revision`,
    [weddingId, eventId, revision],
  )
  await client.query('delete from event_banquet_options where wedding_id=$1 and event_id=$2 and not (name=any($3::text[]))',
    [weddingId, eventId, names])
  await client.query(
    `insert into event_banquet_options(id,wedding_id,event_id,name,position)
     select dish.id,$1,$2,dish.name,(dish.ordinality-1)::smallint
       from unnest($3::uuid[], $4::text[]) with ordinality as dish(id,name,ordinality)
     on conflict(event_id,name) do update set position=excluded.position
       where event_banquet_options.position is distinct from excluded.position`,
    [weddingId, eventId, names.map(() => uuidv7()), names],
  )
  return loadEventMenu(client, scope)
}

async function loadChoices(client: Queryable, { weddingId, eventId }: EventScope, guestIds: string[]) {
  const { rows } = await client.query<Choice & { guestId: string }>(
    `select guest_id as "guestId", option_id as "optionId", revision from event_banquet_choices
      where wedding_id=$1 and event_id=$2 and guest_id=any($3::uuid[])`,
    [weddingId, eventId, guestIds],
  )
  return new Map(rows.map(({ guestId, optionId, revision }) => [guestId, { optionId, revision }]))
}

export async function loadGuestEventMenu(client: Queryable, scope: GuestEventScope) {
  const { people, closed } = await lockGuestEventMenu(client, scope, false)
  const menu = await loadEventMenu(client, scope)
  const choices = await loadChoices(client, scope, people.filter(person => person.attending).map(person => person.guestId))
  return {
    ...menu,
    closed,
    people: people.map(person => ({ ...person, choice: choices.get(person.guestId) ?? emptyChoice })),
  }
}

export async function saveGuestEventChoice(
  client: Queryable, scope: GuestEventScope, input: {
    guestId: string
    optionId: string | null
    menuRevision: string
    expectedRevision: string | null
  },
): Promise<Choice> {
  const { people, closed } = await lockGuestEventMenu(client, scope, true)
  const guestId = input.guestId.toLowerCase()
  const person = people.find(person => person.guestId === guestId)
  if (!person) throw notFound('Персона не найдена')
  if (!person.attending) throw conflict('guest_not_attending', 'Сначала подтвердите участие в мероприятии')

  const menu = await loadEventMenu(client, scope)
  if (menu.revision !== input.menuRevision.toLowerCase()) {
    throw conflict('version_conflict', 'Меню изменилось — обновите страницу')
  }
  const optionId = input.optionId?.toLowerCase() ?? null
  if (optionId && !menu.options.some(option => option.id === optionId)) throw notFound('Блюдо не найдено')

  const choices = await loadChoices(client, scope, [guestId])
  const current = choices.get(guestId) ?? emptyChoice
  if (current.optionId === optionId) return current
  if (closed) throw conflict('rsvp_deadline_passed', 'Срок ответа на мероприятие уже прошёл')
  if (current.revision !== (input.expectedRevision?.toLowerCase() ?? null)) {
    throw conflict('version_conflict', 'Выбор изменился — обновите страницу')
  }

  const revision = uuidv7()
  await client.query(
    `insert into event_banquet_choices(wedding_id,event_id,guest_id,option_id,revision)
     values($1,$2,$3,$4,$5)
     on conflict(event_id,guest_id) do update set option_id=excluded.option_id,revision=excluded.revision`,
    [scope.weddingId, scope.eventId, guestId, optionId, revision],
  )
  return { optionId, revision }
}

const mainSources = `
  attending as (
    select id, diet is not null or coalesce(diet_note ~ '[^[:space:]]', false) as special
      from guests where wedding_id=$1 and rsvp='yes'
  ), options as (
    select id,name,sort as position from menu_options where wedding_id=$1
  ), choices as (
    select v.guest_id,v.option_id from menu_votes v join options o on o.id=v.option_id
  )`

const additionalSources = `
  attending as (
    select g.id, g.diet is not null or coalesce(g.diet_note ~ '[^[:space:]]', false) as special
      from guest_event_invitations i
      join guests g on g.wedding_id=i.wedding_id and g.id=i.guest_id
      join event_guest_participation p
        on p.wedding_id=i.wedding_id and p.program_event_id=i.event_id and p.guest_id=i.guest_id
     where i.wedding_id=$1 and i.event_id=$2 and p.status='attending'
  ), options as (
    select id,name,position from event_banquet_options where wedding_id=$1 and event_id=$2
  ), choices as (
    select guest_id,option_id from event_banquet_choices where wedding_id=$1 and event_id=$2
  )`

export async function loadBanquetMenuSummary(client: Queryable, weddingId: string, eventId?: string) {
  const { rows: [summary] } = await client.query<EventMenuSummary>(
    `with ${eventId ? additionalSources : mainSources}, dishes as (
       select o.id, o.name, o.position, count(a.id)::int as portions
         from options o
         left join choices c on c.option_id=o.id
         left join attending a on a.id=c.guest_id
        group by o.id, o.name, o.position
     )
     select (select count(*)::int from attending) as "confirmedGuests",
            (select count(*)::int from attending where special) as "guestsWithDietaryNotes",
            (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'portions', portions)
               order by position, name, id), '[]'::jsonb) from dishes) as dishes`,
    eventId ? [weddingId, eventId] : [weddingId],
  )
  const { confirmedGuests, guestsWithDietaryNotes, dishes } = summary!
  const selected = dishes.reduce((total, dish) => total + dish.portions, 0)
  return { confirmedGuests, guestsWithDietaryNotes, unselectedGuests: confirmedGuests - selected, dishes }
}
