exports.up = (pgm) => {
  pgm.sql(`
    create table vendor_calendar_feeds (
      vendor_id uuid primary key references vendors(id) on delete cascade,
      revision uuid not null unique,
      token_digest text unique check (token_digest ~ '^[0-9a-f]{64}$')
    );
    create function revoke_blocked_vendor_calendar_feed() returns trigger language plpgsql as $$
    begin
      update vendor_calendar_feeds set revision=gen_random_uuid(),token_digest=null
        where vendor_id = new.id and token_digest is not null;
      return new;
    end;
    $$;
    create trigger vendor_calendar_feed_on_block after update of blocked_at on vendors
      for each row when (new.blocked_at is not null) execute function revoke_blocked_vendor_calendar_feed();

    create function revoke_deleted_user_calendar_feed() returns trigger language plpgsql as $$
    begin
      update vendor_calendar_feeds set revision=gen_random_uuid(),token_digest=null
        where vendor_id in (select id from vendors where user_id = new.id) and token_digest is not null;
      return new;
    end;
    $$;
    create trigger vendor_calendar_feed_on_delete_account after update of deleted_at on users
      for each row when (new.deleted_at is not null) execute function revoke_deleted_user_calendar_feed();
  `)
}

exports.down = (pgm) => {
  pgm.sql(`
    lock table users, vendors in share row exclusive mode;
    lock table vendor_calendar_feeds in access exclusive mode;
    do $$ begin
      if exists (select 1 from vendor_calendar_feeds) then
        raise exception 'Calendar subscription settings exist; roll back the application with this migration in place';
      end if;
    end; $$;
    drop trigger vendor_calendar_feed_on_delete_account on users;
    drop trigger vendor_calendar_feed_on_block on vendors;
    drop function revoke_deleted_user_calendar_feed();
    drop function revoke_blocked_vendor_calendar_feed();
    drop table vendor_calendar_feeds;
  `)
}
