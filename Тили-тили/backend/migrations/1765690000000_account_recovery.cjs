exports.up = pgm => {
  pgm.sql(`
    create table account_recovery_settings (
      user_id uuid primary key references users(id) on delete cascade,
      revision bigint not null default 0 check (revision >= 0),
      verified_email citext unique,
      verified_at timestamptz,
      recovery_key_hash text check (recovery_key_hash ~ '^[0-9a-f]{64}$'),
      check ((verified_email is null) = (verified_at is null)),
      check (verified_email is not null or recovery_key_hash is null),
      check (char_length(verified_email) between 3 and 254 and verified_email::text = btrim(verified_email::text))
    );

    alter table sessions add constraint sessions_id_user_id_unique unique (id, user_id);
    create table account_recovery_challenges (
      id uuid primary key,
      user_id uuid not null references account_recovery_settings(user_id) on delete cascade,
      revision bigint not null check (revision >= 0),
      purpose text not null check (purpose in ('configure', 'disable', 'recover')),
      origin_session_id uuid,
      email citext check (char_length(email) between 3 and 254 and email::text = btrim(email::text)),
      phone text check (phone ~ '^[+][1-9][0-9]{7,14}$'),
      issued_at timestamptz not null default statement_timestamp(),
      expires_at timestamptz not null check (expires_at > issued_at),
      closed_at timestamptz check (closed_at >= issued_at),
      email_token_hash text unique check (email_token_hash ~ '^[0-9a-f]{64}$'),
      email_verified_at timestamptz,
      sms_code_hash text check (sms_code_hash ~ '^[0-9a-f]{64}$'),
      sms_expires_at timestamptz check (sms_expires_at between issued_at and expires_at),
      phone_verified_at timestamptz,
      key_verified_at timestamptz,
      key_issue_id uuid,
      draft_key_hash text check (draft_key_hash ~ '^[0-9a-f]{64}$'),
      unique (id, user_id, revision, email),
      foreign key (origin_session_id, user_id) references sessions(id, user_id) on delete cascade,
      check ((purpose = 'recover') = (origin_session_id is null)),
      check ((purpose = 'disable') = (email is null)),
      check (purpose = 'recover' or phone is not null),
      check (purpose <> 'disable' or (email_token_hash is null and email_verified_at is null)),
      check ((sms_code_hash is null) = (sms_expires_at is null)),
      check (phone is not null or (sms_code_hash is null and phone_verified_at is null)),
      check (purpose = 'recover' or key_verified_at is null),
      check ((key_issue_id is null) = (draft_key_hash is null)),
      check (key_issue_id is null or (purpose = 'configure' and phone_verified_at is not null and email_verified_at is not null))
    );
    create index account_recovery_challenges_user_idx on account_recovery_challenges(user_id);
    create index account_recovery_challenges_session_idx on account_recovery_challenges(origin_session_id)
      where origin_session_id is not null;
    create index account_recovery_challenges_expiry_idx on account_recovery_challenges(expires_at);

    create table account_recovery_limits (
      bucket text not null check (char_length(bucket) between 1 and 40),
      subject_hash text not null check (subject_hash ~ '^[0-9a-f]{64}$'),
      user_id uuid references users(id) on delete cascade,
      window_start timestamptz not null,
      expires_at timestamptz not null check (expires_at > window_start),
      attempts integer not null check (attempts > 0),
      primary key (bucket, subject_hash, window_start)
    );
    create index account_recovery_limits_expiry_idx on account_recovery_limits(expires_at);
    create index account_recovery_limits_user_idx on account_recovery_limits(user_id) where user_id is not null;

    -- The worker derives the link proof from the challenge and its server key.
    -- The retry queue only retains an address and a reference to that challenge.
    create table account_recovery_mail (
      id uuid primary key,
      user_id uuid not null references account_recovery_settings(user_id) on delete cascade,
      revision bigint not null check (revision >= 0),
      kind text not null check (kind in ('challenge_link', 'address_changed', 'recovery_disabled', 'phone_changed')),
      recipient citext not null check (char_length(recipient) between 3 and 254),
      challenge_id uuid unique,
      available_at timestamptz not null default statement_timestamp(),
      expires_at timestamptz not null check (expires_at > available_at),
      delivery_attempts integer not null default 0 check (delivery_attempts >= 0),
      lease_id uuid,
      leased_until timestamptz,
      sent_at timestamptz,
      foreign key (challenge_id, user_id, revision, recipient)
        references account_recovery_challenges(id, user_id, revision, email) on delete cascade,
      check ((kind = 'challenge_link') = (challenge_id is not null)),
      check ((lease_id is null) = (leased_until is null)),
      check (sent_at is null or lease_id is null)
    );
    create index account_recovery_mail_user_idx on account_recovery_mail(user_id);
    create index account_recovery_mail_due_idx on account_recovery_mail(available_at, id) where sent_at is null;
    create index account_recovery_mail_expiry_idx on account_recovery_mail(expires_at);
    create unique index account_recovery_mail_event_idx on account_recovery_mail(user_id, revision, kind)
      where challenge_id is null;
  `)
}

exports.down = pgm => {
  pgm.sql(`
    lock table sessions, account_recovery_settings, account_recovery_challenges, account_recovery_limits,
      account_recovery_mail in access exclusive mode;
    do $$
    begin
      if exists(select 1 from account_recovery_settings)
        or exists(select 1 from account_recovery_challenges)
        or exists(select 1 from account_recovery_limits)
        or exists(select 1 from account_recovery_mail) then
        raise exception 'account recovery state exists; use a preserving forward migration';
      end if;
    end;
    $$;
    drop table account_recovery_mail, account_recovery_limits, account_recovery_challenges, account_recovery_settings;
    alter table sessions drop constraint sessions_id_user_id_unique;
  `)
}
