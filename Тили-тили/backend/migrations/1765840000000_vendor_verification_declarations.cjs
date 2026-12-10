'use strict'

exports.up = pgm => pgm.sql(`
  alter table vendor_verifications add column declared_entity_type text,
    add column declared_legal_name text;
  alter table vendor_verifications
    add constraint vendor_verifications_declared_entity_type_valid
      check (declared_entity_type in ('self_employed', 'ip', 'ooo')),
    add constraint vendor_verifications_declared_legal_name_valid
      check (char_length(declared_legal_name) between 1 and 200
        and declared_legal_name = btrim(declared_legal_name));
`)

exports.down = pgm => pgm.sql(`
  lock table vendor_verifications in access exclusive mode;
  do $$
  begin
    if exists (select from vendor_verifications
               where declared_entity_type is not null or declared_legal_name is not null) then
      raise exception 'vendor verification declarations exist; use a preserving forward migration';
    end if;
  end $$;
  alter table vendor_verifications drop column declared_entity_type, drop column declared_legal_name;
`)
