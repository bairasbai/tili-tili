exports.up = pgm => pgm.sql(`
  create table guest_arrivals (
    id uuid primary key,
    wedding_id uuid not null,
    party_id uuid not null,
    arrives_at timestamptz not null,
    transport varchar(80),
    greeter varchar(120),
    foreign key (wedding_id, party_id) references guest_parties (wedding_id, id) on delete cascade,
    check (transport is null or length(btrim(transport)) > 0),
    check (greeter is null or length(btrim(greeter)) > 0)
  );
  create index guest_arrivals_wedding_time on guest_arrivals (wedding_id, arrives_at, id);
  create index guest_arrivals_party on guest_arrivals (wedding_id, party_id);
`)

exports.down = pgm => pgm.sql(`
  lock table guest_arrivals in access exclusive mode;
  do $$ begin
    if exists (select 1 from guest_arrivals) then
      raise exception using errcode = '23514', constraint = 'guest_arrivals_preserve',
        message = 'Guest arrival records must be preserved';
    end if;
  end $$;
  drop table guest_arrivals;
`)
