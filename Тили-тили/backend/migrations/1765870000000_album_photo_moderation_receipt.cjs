exports.up = pgm => pgm.sql(`
  alter table album_photos
    add column moderated_by uuid references users(id) on delete set null,
    add column moderated_at timestamptz,
    add constraint album_photo_moderation_has_time check(moderated_by is null or moderated_at is not null);
  create index album_photo_moderation_actor on album_photos(moderated_by) where moderated_by is not null;
`)

exports.down = pgm => pgm.sql(`
  lock table album_photos in access exclusive mode;
  do $$
  begin
    if exists (select from album_photos where moderated_by is not null or moderated_at is not null) then
      raise exception 'Album photo moderation metadata exists';
    end if;
  end $$;
  alter table album_photos drop column moderated_by, drop column moderated_at;
`)
