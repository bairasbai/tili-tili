exports.up = (pgm) => {
  pgm.sql(`
    -- Keep complete event rows unchanged for existing event-move agreement
    -- baselines. An untouched event still uses its original modified_at.
    create table wedding_event_coordination_scopes (
      event_id uuid primary key references wedding_events(id) on delete cascade,
      scope_at timestamptz
    );

    create function record_event_coordination_scope() returns trigger language plpgsql as $$
    begin
      if row(new.date,new.time_zone,new.location) is distinct from row(old.date,old.time_zone,old.location) then
        insert into wedding_event_coordination_scopes(event_id,scope_at)
          values(new.id,greatest(clock_timestamp(),old.modified_at+interval '1 microsecond'))
        on conflict(event_id) do update set scope_at=greatest(excluded.scope_at,
          wedding_event_coordination_scopes.scope_at+interval '1 microsecond');
      else
        -- The legacy modified_at can be null on original backfilled events.
        -- A stored null preserves that exact scope through editorial edits.
        insert into wedding_event_coordination_scopes(event_id,scope_at) values(new.id,old.modified_at)
        on conflict(event_id) do nothing;
      end if;
      return null;
    end $$;

    create trigger wedding_event_coordination_scope after update on wedding_events
      for each row execute function record_event_coordination_scope();
  `)
}

exports.down = (pgm) => {
  pgm.sql(`
    lock table wedding_events, wedding_event_coordination_scopes in access exclusive mode;
    do $$ begin
      if exists (select 1 from wedding_event_coordination_scopes) then
        raise exception 'event_coordination_scope_preserving_down';
      end if;
    end $$;
    drop trigger wedding_event_coordination_scope on wedding_events;
    drop function record_event_coordination_scope();
    drop table wedding_event_coordination_scopes;
  `)
}
