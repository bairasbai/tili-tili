exports.up = pgm => {
  pgm.sql(`
    alter table account_recovery_settings
      add column binding_xid xid8 not null default pg_current_xact_id();

    create table account_recovery_requests (
      id uuid primary key,
      sealed_email bytea not null check (octet_length(sealed_email) between 31 and 1044),
      binding_snapshot pg_snapshot not null default pg_current_snapshot(),
      created_at timestamptz not null default statement_timestamp(),
      available_at timestamptz not null default statement_timestamp(),
      expires_at timestamptz not null default (statement_timestamp() + interval '15 minutes'),
      check (created_at <= available_at and available_at < expires_at)
    );
    create index account_recovery_requests_due_idx on account_recovery_requests (available_at, id);
    create index account_recovery_requests_expiry_idx on account_recovery_requests (expires_at);
  `)
}

exports.down = pgm => {
  pgm.sql(`
    lock table account_recovery_requests in access exclusive mode;
    do $$ begin
      if exists (select 1 from account_recovery_requests) then
        raise exception 'account recovery request queue is not empty';
      end if;
    end $$;
    drop table account_recovery_requests;
    alter table account_recovery_settings drop column binding_xid;
  `)
}
