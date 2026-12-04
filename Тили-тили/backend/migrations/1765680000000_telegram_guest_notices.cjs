exports.up = pgm => {
  pgm.sql(`
    create table telegram_guest_link_attempts (
      party_id uuid primary key references guest_parties(id) on delete cascade,
      invite_hash text not null check (invite_hash ~ '^[0-9a-f]{64}$'),
      start_hash text not null unique check (start_hash ~ '^[0-9a-f]{64}$'),
      challenge_hash text check (challenge_hash ~ '^[0-9a-f]{64}$'),
      chat_id bigint check (chat_id between 1 and 4503599627370495),
      issued_at timestamptz not null default clock_timestamp(),
      expires_at timestamptz not null,
      failed_attempts smallint not null default 0 check (failed_attempts between 0 and 5),
      check ((challenge_hash is null) = (chat_id is null))
    );
    create index telegram_guest_attempt_chat_idx on telegram_guest_link_attempts(chat_id) where chat_id is not null;
    create index telegram_guest_attempt_expiry_idx on telegram_guest_link_attempts(expires_at);

    create table telegram_guest_subscriptions (
      id uuid primary key,
      party_id uuid not null unique references guest_parties(id) on delete cascade,
      invite_hash text not null check (invite_hash ~ '^[0-9a-f]{64}$'),
      chat_id bigint not null check (chat_id between 1 and 4503599627370495),
      connected_at timestamptz not null default clock_timestamp()
    );
    create index telegram_guest_subscription_chat_idx on telegram_guest_subscriptions(chat_id);

    create table telegram_guest_notifications (
      id uuid primary key default gen_random_uuid(),
      subscription_id uuid not null references telegram_guest_subscriptions(id) on delete cascade,
      kind text not null check (kind in ('planb','shuttle')),
      source_id uuid not null,
      created_at timestamptz not null default clock_timestamp(),
      available_at timestamptz not null default clock_timestamp(),
      attempted_at timestamptz,
      completed_at timestamptz,
      outcome text check (outcome in ('accepted','rejected','unknown','stale')),
      unique (subscription_id,kind,source_id),
      check ((outcome is null) = (completed_at is null))
    );
    create index telegram_guest_notification_due_idx on telegram_guest_notifications(available_at,id)
      where attempted_at is null and completed_at is null;
    create table telegram_guest_hook_receipts (
      update_id bigint primary key check (update_id>=0),
      created_at timestamptz not null default clock_timestamp()
    );
    create index telegram_guest_hook_receipt_expiry_idx on telegram_guest_hook_receipts(created_at);

    create function detach_telegram_on_invitation_change() returns trigger language plpgsql as $$
    begin
      delete from telegram_guest_link_attempts where party_id=new.id;
      delete from telegram_guest_subscriptions where party_id=new.id;
      return null;
    end;
    $$;
    create trigger telegram_guest_invitation_changed after update of invite_token on guest_parties
      for each row when (old.invite_token is distinct from new.invite_token)
      execute function detach_telegram_on_invitation_change();
  `)
}

exports.down = pgm => {
  pgm.sql(`
    lock table telegram_guest_link_attempts, telegram_guest_subscriptions, telegram_guest_notifications, telegram_guest_hook_receipts in access exclusive mode;
    do $$
    begin
      if exists(select 1 from telegram_guest_subscriptions)
        or exists(select 1 from telegram_guest_link_attempts)
        or exists(select 1 from telegram_guest_notifications)
        or exists(select 1 from telegram_guest_hook_receipts) then
        raise exception 'telegram guest state exists; use a preserving forward migration';
      end if;
    end;
    $$;
    drop trigger telegram_guest_invitation_changed on guest_parties;
    drop function detach_telegram_on_invitation_change();
    drop table telegram_guest_notifications, telegram_guest_link_attempts, telegram_guest_subscriptions, telegram_guest_hook_receipts;
  `)
}
