exports.up = (pgm) => {
  pgm.sql(`
    create table wedding_microsites (
      wedding_id uuid primary key references weddings(id) on delete cascade,
      revision uuid not null unique,
      page_token text unique check (page_token ~ '^[A-Za-z0-9_-]{43}$'),
      published_by uuid references users(id) on delete cascade,
      title text check (char_length(title) between 1 and 100),
      event_date date,
      city text check (char_length(city) between 1 and 100),
      story text check (char_length(story) between 1 and 1200),
      check ((page_token is not null and published_by is not null and title is not null) or
             (page_token is null and published_by is null and title is null and
              event_date is null and city is null and story is null))
    );
    create index wedding_microsites_author_idx on wedding_microsites(published_by) where page_token is not null;

    create function revoke_wedding_microsites(target_wedding uuid, target_author uuid)
      returns void language sql as $$
      update wedding_microsites
      set revision=gen_random_uuid(), page_token=null, published_by=null,
          title=null, event_date=null, city=null, story=null
      where page_token is not null and (target_wedding is not null or target_author is not null)
        and (target_wedding is null or wedding_id=target_wedding)
        and (target_author is null or published_by=target_author);
    $$;

    create function revoke_closed_wedding_microsite() returns trigger language plpgsql as $$
    begin
      perform revoke_wedding_microsites(new.id, null);
      return new;
    end;
    $$;
    create trigger wedding_microsite_on_wedding_close after update of archived_at,cancelled_at on weddings
      for each row when (new.archived_at is not null or new.cancelled_at is not null)
      execute function revoke_closed_wedding_microsite();

    create function revoke_author_microsites() returns trigger language plpgsql as $$
    begin
      perform revoke_wedding_microsites(null, new.id);
      return new;
    end;
    $$;
    create trigger wedding_microsite_on_author_delete after update of deleted_at on users
      for each row when (new.deleted_at is not null) execute function revoke_author_microsites();

    create function revoke_removed_publisher_microsite() returns trigger language plpgsql as $$
    begin
      perform revoke_wedding_microsites(old.wedding_id, old.user_id);
      return old;
    end;
    $$;
    create trigger wedding_microsite_on_role_loss after update of role on wedding_members
      for each row when (old.role = 'couple' and new.role <> 'couple') execute function revoke_removed_publisher_microsite();
    create trigger wedding_microsite_on_member_delete after delete on wedding_members
      for each row when (old.role = 'couple') execute function revoke_removed_publisher_microsite();
  `)
}

exports.down = (pgm) => {
  pgm.sql(`
    lock table weddings,users,wedding_members in share row exclusive mode;
    lock table wedding_microsites in access exclusive mode;
    do $$ begin
      if exists (select 1 from wedding_microsites where page_token is not null) then
        raise exception 'Published wedding sites exist; roll back the application with this migration in place';
      end if;
    end; $$;
    drop trigger wedding_microsite_on_member_delete on wedding_members;
    drop trigger wedding_microsite_on_role_loss on wedding_members;
    drop trigger wedding_microsite_on_author_delete on users;
    drop trigger wedding_microsite_on_wedding_close on weddings;
    drop function revoke_removed_publisher_microsite();
    drop function revoke_author_microsites();
    drop function revoke_closed_wedding_microsite();
    drop function revoke_wedding_microsites(uuid, uuid);
    drop table wedding_microsites;
  `)
}
