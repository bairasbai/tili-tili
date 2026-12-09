exports.up = pgm => pgm.sql(`
  create table venue_banquet_schedule_revisions (
    wedding_id uuid not null,
    event_id uuid not null,
    revision bigint not null check (revision > 1),
    primary key (wedding_id, event_id),
    foreign key (wedding_id, event_id) references wedding_events(wedding_id, id) on delete cascade
  );

  create function advance_banquet_schedule_revision() returns trigger language plpgsql as $$
  begin
    insert into venue_banquet_schedule_revisions(wedding_id,event_id,revision)
      values(new.wedding_id,new.id,2)
      on conflict(wedding_id,event_id) do update set revision=venue_banquet_schedule_revisions.revision+1;
    return null;
  end $$;
  create trigger venue_banquet_schedule_revision after update of date, time_zone on wedding_events
    for each row when ((old.date, old.time_zone) is distinct from (new.date, new.time_zone))
    execute function advance_banquet_schedule_revision();

  create table venue_banquet_menu_versions (
    id uuid primary key,
    wedding_id uuid not null,
    deal_id uuid not null,
    event_id uuid not null,
    binding text not null check (binding ~ '^[0-9a-f]{64}$'),
    preview_revision text not null check (preview_revision ~ '^[0-9a-f]{64}$'),
    event_name text not null,
    event_date date not null,
    event_time_zone text not null,
    schedule_revision bigint not null check (schedule_revision > 0),
    recipient_id uuid not null,
    recipient_name text not null,
    summary jsonb not null check (jsonb_typeof(summary) = 'object'),
    approved_at timestamptz not null default clock_timestamp(),
    sent_at timestamptz,
    late boolean not null default false,
    confirmed_at timestamptz,
    check (sent_at is not null or (not late and confirmed_at is null)),
    unique (wedding_id, deal_id, event_id, id),
    foreign key (wedding_id, deal_id) references deals(wedding_id, id) on delete cascade,
    foreign key (wedding_id, event_id) references wedding_events(wedding_id, id) on delete cascade
  );

  create table venue_banquet_menu_agreements (
    wedding_id uuid not null,
    deal_id uuid not null,
    event_id uuid not null,
    approved_id uuid,
    pending_id uuid,
    confirmed_id uuid,
    primary key (wedding_id, deal_id, event_id),
    check (approved_id is null or (approved_id is distinct from pending_id and approved_id is distinct from confirmed_id)),
    check (pending_id is null or pending_id is distinct from confirmed_id),
    foreign key (wedding_id, deal_id) references deals(wedding_id, id) on delete cascade,
    foreign key (wedding_id, event_id) references wedding_events(wedding_id, id) on delete cascade,
    foreign key (wedding_id, deal_id, event_id, approved_id)
      references venue_banquet_menu_versions(wedding_id, deal_id, event_id, id) deferrable initially deferred,
    foreign key (wedding_id, deal_id, event_id, pending_id)
      references venue_banquet_menu_versions(wedding_id, deal_id, event_id, id) deferrable initially deferred,
    foreign key (wedding_id, deal_id, event_id, confirmed_id)
      references venue_banquet_menu_versions(wedding_id, deal_id, event_id, id) deferrable initially deferred
  );

  create table venue_banquet_menu_receipts (
    wedding_id uuid not null,
    deal_id uuid not null,
    event_id uuid not null,
    key_digest text not null check (key_digest ~ '^[0-9a-f]{64}$'),
    action_digest text not null check (action_digest ~ '^[0-9a-f]{64}$'),
    primary key (wedding_id, deal_id, event_id, key_digest),
    foreign key (wedding_id, deal_id, event_id)
      references venue_banquet_menu_agreements(wedding_id, deal_id, event_id) on delete cascade
  );
`)

exports.down = pgm => pgm.sql(`
  lock table wedding_events, venue_banquet_schedule_revisions,
    venue_banquet_menu_agreements, venue_banquet_menu_versions in access exclusive mode;
  do $$ begin
    if exists (select 1 from venue_banquet_menu_versions) then
      raise exception using errcode = '23514', constraint = 'venue_banquet_menu_versions_preserve',
        message = 'Approved banquet menu versions must be preserved';
    end if;
    if exists (select 1 from venue_banquet_schedule_revisions) then
      raise exception using errcode = '23514', constraint = 'venue_banquet_schedule_revisions_preserve',
        message = 'Banquet schedule revisions must be preserved';
    end if;
  end $$;
  drop table venue_banquet_menu_receipts, venue_banquet_menu_agreements, venue_banquet_menu_versions;
  drop trigger venue_banquet_schedule_revision on wedding_events;
  drop function advance_banquet_schedule_revision();
  drop table venue_banquet_schedule_revisions;
`)
