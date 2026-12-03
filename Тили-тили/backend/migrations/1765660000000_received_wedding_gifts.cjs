exports.up = pgm => {
  pgm.sql(`
    create table received_wedding_gift_versions (
      wedding_id uuid not null references weddings(id) on delete cascade,
      id uuid not null,
      version integer not null check (version >= 1),
      operation_id uuid not null,
      recorded_by uuid references users(id) on delete set null,
      giver_name text not null check (char_length(giver_name) between 1 and 120),
      gift_name text check (char_length(gift_name) between 1 and 200),
      cash_amount bigint check (cash_amount between 1 and 9007199254740991),
      thanked boolean not null,
      archived boolean not null,
      recorded_at timestamptz not null default now(),
      primary key (wedding_id,id,version),
      unique (wedding_id,operation_id),
      check (gift_name is not null or cash_amount is not null)
    );
    create index received_wedding_gift_author_idx
      on received_wedding_gift_versions(recorded_by,wedding_id) where recorded_by is not null;
  `)
}

exports.down = pgm => {
  pgm.sql(`
    lock table received_wedding_gift_versions in access exclusive mode;
    do $$
    begin
      if exists(select 1 from received_wedding_gift_versions) then
        raise exception 'received wedding gift history exists; use a preserving forward migration';
      end if;
    end;
    $$;
    drop table received_wedding_gift_versions;
  `)
}
