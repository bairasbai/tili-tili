exports.up = pgm => pgm.sql(`
  alter table tables add column floor_placement jsonb;
  alter table tables add constraint tables_floor_placement_check check (
    floor_placement is null or (
      jsonb_typeof(floor_placement) = 'object'
      and floor_placement ?& array['x','y','shape','rotation']
      and floor_placement - array['x','y','shape','rotation'] = '{}'::jsonb
      and jsonb_typeof(floor_placement->'x') = 'number'
      and jsonb_typeof(floor_placement->'y') = 'number'
      and floor_placement->>'x' ~ '^[0-9]+$'
      and floor_placement->>'y' ~ '^[0-9]+$'
      and floor_placement->'x' between '80'::jsonb and '640'::jsonb
      and floor_placement->'y' between '100'::jsonb and '360'::jsonb
      and floor_placement->'shape' in ('"round"'::jsonb, '"rect"'::jsonb, '"long"'::jsonb)
      and floor_placement->'rotation' in ('0'::jsonb, '90'::jsonb)
    )
  );
`)

exports.down = pgm => pgm.sql(`
  lock table tables in access exclusive mode;
  do $$ begin
    if exists (select 1 from tables where floor_placement is not null) then
      raise exception using errcode = '23514', constraint = 'seating_hall_placement_preserve',
        message = 'Imported seating placements must be preserved';
    end if;
  end $$;
  alter table tables drop column floor_placement;
`)
