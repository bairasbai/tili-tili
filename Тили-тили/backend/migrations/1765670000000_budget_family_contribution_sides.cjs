exports.up = pgm => {
  pgm.sql(`
    alter table budget_family_contribution_versions add column side text
      check (side in ('couple', 'bride_family', 'groom_family', 'other'));
    -- Old API binaries omit the column. An explicit NULL from a newer API still clears it.
    alter table budget_family_contribution_versions alter column side set default '__inherit';
    create function inherit_family_contribution_side() returns trigger language plpgsql as $$
    begin
      select side into new.side
        from budget_family_contribution_versions
        where wedding_id=new.wedding_id and id=new.id and version<new.version
        order by version desc limit 1;
      return new;
    end;
    $$;
    create trigger budget_family_contribution_inherit_side
      before insert on budget_family_contribution_versions
      for each row when (new.side='__inherit') execute function inherit_family_contribution_side();
  `)
}

exports.down = pgm => {
  pgm.sql(`
    lock table budget_family_contribution_versions in access exclusive mode;
    do $$
    begin
      if exists(select 1 from budget_family_contribution_versions where side is not null) then
        raise exception 'family contribution sides exist; use a preserving forward migration';
      end if;
    end;
    $$;
    drop trigger budget_family_contribution_inherit_side on budget_family_contribution_versions;
    drop function inherit_family_contribution_side();
    alter table budget_family_contribution_versions drop column side;
  `)
}
