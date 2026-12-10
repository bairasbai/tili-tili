const newRevision = "encode(sha256(gen_random_uuid()::text::bytea), 'hex')"

exports.up = (pgm) => {
  pgm.sql(`alter table vendors add column profile_revision text not null default ${newRevision}`)

  // A rolled-back API still updates the profile row when only packages change.
  // Invalidate the current revision in that same transaction.
  pgm.sql(`
    create function bump_legacy_vendor_profile_revision() returns trigger
    language plpgsql as $$
    begin
      new.profile_revision := ${newRevision};
      return new;
    end;
    $$;
    create trigger vendors_profile_revision_legacy_write
      before update of category_id, city_id, name, about, price_from, phone,
        artist_genre, artist_set_duration, artist_rider on vendors
      for each row when (new.profile_revision is not distinct from old.profile_revision)
      execute function bump_legacy_vendor_profile_revision();
  `)
}

exports.down = (pgm) => {
  pgm.sql('drop trigger vendors_profile_revision_legacy_write on vendors')
  pgm.sql('drop function bump_legacy_vendor_profile_revision()')
  pgm.dropColumn('vendors', 'profile_revision')
}
