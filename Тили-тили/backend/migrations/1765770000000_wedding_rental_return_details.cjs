exports.up = pgm => pgm.sql(`
  alter table wedding_purchase_versions
    add column rental_return_time time without time zone,
    add column rental_return_address varchar(240),
    add constraint wedding_purchase_rental_return_details check (
      (rental_return_time is null and rental_return_address is null)
      or (
        rental_pickup_on is not null
        and (rental_return_time is null or
          (rental_return_time < time '24:00' and extract(second from rental_return_time) = 0))
        and (rental_return_address is null or
          (length(rental_return_address) > 0 and rental_return_address = btrim(rental_return_address)
            and rental_return_address !~ '[[:cntrl:]]'))
      )
    );
`)

exports.down = pgm => pgm.sql(`
  lock table wedding_purchase_versions in access exclusive mode;
  do $$ begin
    if exists (select 1 from wedding_purchase_versions
      where rental_return_time is not null or rental_return_address is not null) then
      raise exception using errcode = '23514', message = 'wedding_rental_return_details_must_be_preserved';
    end if;
  end $$;
  alter table wedding_purchase_versions
    drop constraint wedding_purchase_rental_return_details,
    drop column rental_return_time,
    drop column rental_return_address;
`)
