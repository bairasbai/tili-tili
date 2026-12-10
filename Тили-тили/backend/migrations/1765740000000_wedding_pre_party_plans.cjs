exports.up = pgm => pgm.sql(`
  create table wedding_pre_party_plans (
    wedding_id uuid not null,
    user_id uuid not null,
    revision uuid not null,
    kind text not null check (kind in ('bachelorette', 'bachelor')),
    party_on date,
    venue varchar(240) check (venue is null or length(btrim(venue)) > 0),
    budget_amount bigint check (budget_amount between 0 and 9007199254740991),
    participants integer check (participants > 0),
    primary key (wedding_id, user_id),
    foreign key (wedding_id, user_id) references wedding_members(wedding_id, user_id) on delete cascade
  );
`)

exports.down = pgm => pgm.sql(`
  lock table wedding_pre_party_plans in access exclusive mode;
  do $$ begin
    if exists (select 1 from wedding_pre_party_plans) then
      raise exception using errcode = '23514', constraint = 'wedding_pre_party_plans_preserve',
        message = 'Private pre-party plans must be preserved';
    end if;
  end $$;
  drop table wedding_pre_party_plans;
`)
