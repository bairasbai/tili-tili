exports.up = pgm => pgm.sql(`
  create table vendor_hall_plans (
    vendor_id uuid not null references vendors(id) on delete cascade,
    id uuid not null,
    name varchar(80) not null check (length(name) > 0 and name = btrim(name)),
    preset text not null check (preset in ('round','u_shape','l_shape','lines','tent')),
    tables jsonb not null check (case when jsonb_typeof(tables) = 'array'
      then jsonb_array_length(tables) between 1 and 20 else false end),
    published boolean not null default false,
    version integer not null check (version > 0),
    primary key (vendor_id, id)
  );
`)

exports.down = pgm => pgm.sql(`
  lock table vendor_hall_plans in access exclusive mode;
  do $$ begin
    if exists (select 1 from vendor_hall_plans) then
      raise exception using errcode = '23514', constraint = 'vendor_hall_plans_preserve',
        message = 'Venue hall plans must be preserved';
    end if;
  end $$;
  drop table vendor_hall_plans;
`)
