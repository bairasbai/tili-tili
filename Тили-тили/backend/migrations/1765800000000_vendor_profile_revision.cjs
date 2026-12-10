exports.up = (pgm) => {
  pgm.sql(`alter table vendors add column profile_revision text not null
    default encode(sha256(gen_random_uuid()::text::bytea), 'hex')`)
}

exports.down = (pgm) => pgm.dropColumn('vendors', 'profile_revision')
