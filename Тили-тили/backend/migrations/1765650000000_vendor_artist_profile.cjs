exports.up = pgm => {
  pgm.sql(`
    alter table vendors
      add column artist_genre text,
      add column artist_set_duration text,
      add column artist_rider text,
      add constraint vendors_artist_profile_category_check check (
        category_id = 'show' or (artist_genre is null and artist_set_duration is null and artist_rider is null)
      ),
      add constraint vendors_artist_profile_genre_check check (
        artist_genre in ('vocal', 'cover_band', 'instrumental', 'dance_show', 'illusion', 'folk')
      ),
      add constraint vendors_artist_profile_duration_check check (
        char_length(artist_set_duration) between 1 and 80 and artist_set_duration = btrim(artist_set_duration)
      ),
      add constraint vendors_artist_profile_rider_check check (
        char_length(artist_rider) between 1 and 1200 and artist_rider = btrim(artist_rider)
      );
    create index vendors_artist_genre_idx on vendors (artist_genre, city_id)
      where category_id = 'show' and published_at is not null and blocked_at is null and artist_genre is not null;
  `)
}

exports.down = pgm => {
  pgm.sql(`
    lock table vendors in access exclusive mode;
    do $$
    begin
      if exists (select 1 from vendors where artist_genre is not null
          or artist_set_duration is not null or artist_rider is not null) then
        raise exception 'artist profile data exists; use a preserving forward migration';
      end if;
    end;
    $$;
    drop index vendors_artist_genre_idx;
    alter table vendors drop column artist_genre, drop column artist_set_duration, drop column artist_rider;
  `)
}
