const knownPeople = "legacy_calendar_bounds_ids(legacy_calendar_bounds_known_person_scope(p_vendor)->'identities')"
const associatedVendors = `
  select legacy_day_uuid_set(array_agg(id)) into other_vendors from (
    select id from vendors where user_id=any(people) and id<>p_vendor
    union select vendor_id from vendor_resources where kind='person' and conflict_identity=any(people) and vendor_id is not null and vendor_id<>p_vendor
    union select vendor_id from vendor_staff_members where user_id=any(people) and accepted_at is not null and vendor_id<>p_vendor
    union select vendor_identity from legacy_calendar_person_links where person_identity=any(people) and vendor_identity<>p_vendor
    union select c.vendor_identity from resource_occupancy o join resource_occupancy_origin_certificates c on c.id=o.certificate_id
      where o.released_at is null and o.conflict_identity=any(people) and c.vendor_identity<>p_vendor
  ) vendors`
const retainedPromises = `exists(select 1 from resource_occupancy o where o.released_at is null and
    (o.vendor_identity=p_vendor or (o.conflict_identity=any(people) and o.vendor_identity<>p_vendor)))
  or exists(select 1 from legacy_calendar_sources s where s.vendor_id=any(other_vendors) and legacy_calendar_present(s)
    and (legacy_calendar_bounds_current_effect(s.id)->>'state'='unresolved' or legacy_calendar_bounds_current_effect(s.id)->>'freshness'<>'current'))`

const guardHeader = `
  create or replace function legacy_calendar_bounds_assert_date_booking(p_vendor uuid,p_deal uuid default null)
  returns void language plpgsql volatile as $$`
const requireScope = `
  people:=${knownPeople};
  select legacy_day_uuid_set(array_agg(wedding_id)) into weddings from deals where id=p_deal;
  perform legacy_calendar_bounds_require_scope(jsonb_build_object('vendorIds',to_jsonb(array[p_vendor]),
    'weddingIds',to_jsonb(weddings),'personIds',to_jsonb(people)));`
const refusal = `perform legacy_calendar_bounds_fail('DATE cannot represent retained common promises; use an explicit resource plan','resource_booking_required');`

exports.up = pgm => pgm.sql(`
  create function legacy_calendar_bounds_date_booking_blocked(p_vendor uuid)
  returns boolean language plpgsql stable as $$
  declare people uuid[]; other_vendors uuid[];
  begin
    people:=${knownPeople};
    ${associatedVendors};
    return ${retainedPromises};
  end $$;

  ${guardHeader}
  declare people uuid[]; weddings uuid[];
  begin
    ${requireScope}
    if legacy_calendar_bounds_date_booking_blocked(p_vendor) then
      ${refusal}
    end if;
  end $$;
`)

exports.down = pgm => pgm.sql(`
  ${guardHeader}
  declare people uuid[]; other_vendors uuid[]; weddings uuid[];
  begin
    ${requireScope}
    ${associatedVendors};
    if ${retainedPromises} then
      ${refusal}
    end if;
  end $$;
  drop function legacy_calendar_bounds_date_booking_blocked(uuid);
`)
