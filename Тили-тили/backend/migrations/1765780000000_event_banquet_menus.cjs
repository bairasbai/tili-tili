exports.up = pgm => pgm.sql(`
  create table event_banquet_menus (
    wedding_id uuid not null,
    event_id uuid primary key,
    revision uuid not null,
    unique (wedding_id, event_id),
    foreign key (wedding_id, event_id) references wedding_events(wedding_id, id) on delete cascade
  );

  create table event_banquet_options (
    id uuid primary key,
    wedding_id uuid not null,
    event_id uuid not null,
    name text not null check (char_length(name) between 1 and 100 and name !~ '^[[:space:]]*$'),
    position smallint not null check (position between 0 and 19),
    unique (wedding_id, event_id, id),
    unique (event_id, name),
    foreign key (wedding_id, event_id) references event_banquet_menus(wedding_id, event_id) on delete cascade
  );

  create table event_banquet_choices (
    wedding_id uuid not null,
    event_id uuid not null,
    guest_id uuid not null,
    option_id uuid,
    revision uuid not null,
    primary key (event_id, guest_id),
    foreign key (wedding_id, event_id) references event_banquet_menus(wedding_id, event_id) on delete cascade,
    foreign key (event_id, guest_id) references guest_event_invitations(event_id, guest_id) on delete cascade,
    foreign key (wedding_id, event_id, option_id) references event_banquet_options(wedding_id, event_id, id) on delete cascade
  );
  create index event_banquet_choices_option on event_banquet_choices(wedding_id, event_id, option_id);
`)

exports.down = pgm => pgm.sql(`
  lock table event_banquet_menus, event_banquet_options, event_banquet_choices in access exclusive mode;
  do $$ begin
    if exists (select 1 from event_banquet_menus) then
      raise exception using errcode = '23514', constraint = 'event_banquet_menus_preserve',
        message = 'Additional banquet menus and choices must be preserved';
    end if;
  end $$;
  drop table event_banquet_choices, event_banquet_options, event_banquet_menus;
`)
