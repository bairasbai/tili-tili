exports.up = pgm => pgm.sql(`
  -- Keep the wedding_events row stable for existing signed move snapshots.
  create table wedding_event_arrival_pending (
    event_id uuid primary key references wedding_events(id) on delete cascade
  );

  -- Older moves lack a separate arrival confirmation. Flag the latest
  -- applied venue change only when its destination and previous text remain.
  insert into wedding_event_arrival_pending(event_id)
    select event.id
    from wedding_events event
    join (
      select distinct on (effect.event_id) effect.event_id, proposal.target->>'location' as location,
        proposal.baseline->'event'->'arrival' as directions
        from event_move_effects effect
        join event_move_proposals proposal on proposal.id=effect.proposal_id
        where effect.action='apply'
          and (proposal.baseline->'event'->>'location') is distinct from (proposal.target->>'location')
        order by effect.event_id,effect.created_at desc,effect.id desc
    ) moved on moved.event_id=event.id
    where not event.is_main and event.arrival is not null and event.arrival=moved.directions
      and event.location is not distinct from moved.location;

  create function track_event_arrival_pending() returns trigger language plpgsql as $$
  begin
    if NEW.arrival is null or NEW.arrival is distinct from OLD.arrival then
      delete from wedding_event_arrival_pending where event_id=NEW.id;
    elsif NEW.location is distinct from OLD.location then
      insert into wedding_event_arrival_pending(event_id) values(NEW.id) on conflict do nothing;
    end if;
    return null;
  end $$;

  create trigger wedding_event_arrival_pending after update of location,arrival on wedding_events
    for each row when (not NEW.is_main) execute function track_event_arrival_pending();
`)

exports.down = pgm => pgm.sql(`
  lock table wedding_events, wedding_event_arrival_pending in access exclusive mode;
  do $$ begin
    if exists(select 1 from wedding_event_arrival_pending) then
      raise exception using errcode='23514', message='refusing rollback with unconfirmed arrival directions';
    end if;
  end $$;
  drop trigger wedding_event_arrival_pending on wedding_events;
  drop function track_event_arrival_pending();
  drop table wedding_event_arrival_pending;
`)
