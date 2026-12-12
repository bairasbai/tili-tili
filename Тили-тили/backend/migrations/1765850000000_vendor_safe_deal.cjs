'use strict'

exports.up = pgm => pgm.sql(`
  create table vendor_safe_deal_intake (
    singleton boolean primary key default true check (singleton),
    scope text check (scope ~ '^[0-9a-f]{64}$'),
    connection_status text not null default 'configured' check (connection_status in ('configured','verified','unreachable')),
    accepting_new boolean not null default false,
    revision integer not null default 0 check (revision >= 0),
    changed_by uuid references users(id) on delete set null,
    changed_at timestamptz,
    check (not accepting_new or (scope is not null and connection_status='verified'))
  );
  insert into vendor_safe_deal_intake default values;

  create table vendor_safe_deals (
    deal_id uuid primary key references deals(id) on delete cascade,
    wedding_id uuid not null,
    terms_id uuid not null,
    provider_scope text not null check (provider_scope ~ '^[0-9a-f]{64}$'),
    vendor_id uuid references vendors(id) on delete set null,
    buyer_id uuid references users(id) on delete set null,
    reviewer_id uuid references users(id) on delete set null,
    amount_minor bigint not null check (amount_minor between 1 and 9007199254740991),
    planned_delivery_at timestamptz not null,
    phase text not null default 'unpaid' check (phase in
      ('unpaid', 'payment_pending', 'payment_canceled', 'held', 'review', 'disputed',
       'release_ready', 'refund_ready', 'payout_processing', 'refund_processing', 'paid_out', 'refunded')),
    provider_deal_id text unique,
    provider_payment_id text unique,
    provider_expiry_refund_id text unique,
    provider_expires_at timestamptz,
    checkout_url text,
    checkout_cancel_requested_at timestamptz,
    delivery_revision integer check (delivery_revision > 0),
    review_due_at timestamptz,
    disputed_by uuid references users(id) on delete set null,
    dispute_reason text,
    customer_statement text,
    vendor_statement text,
    customer_refund_minor bigint check (customer_refund_minor > 0 and customer_refund_minor < amount_minor),
    vendor_refund_minor bigint check (vendor_refund_minor > 0 and vendor_refund_minor < amount_minor),
    planned_refund_minor bigint check (planned_refund_minor > 0 and planned_refund_minor <= amount_minor),
    refunded_minor bigint not null default 0 check (refunded_minor between 0 and amount_minor),
    resolution_reason text,
    resolved_by uuid references users(id) on delete set null,
    created_at timestamptz not null default clock_timestamp(),
    foreign key (wedding_id, deal_id, terms_id)
      references deal_terms_versions(wedding_id, deal_id, id) on delete cascade,
    check ((provider_deal_id is null) = (provider_expires_at is null)),
    check (provider_payment_id is null or provider_deal_id is not null),
    check (provider_expiry_refund_id is null or (provider_payment_id is not null and phase='refunded')),
    check (checkout_url is null or (phase = 'payment_pending' and checkout_cancel_requested_at is null)),
    check (phase <> 'review' or (delivery_revision is not null and review_due_at is not null)),
    check (phase not in ('refund_ready', 'refund_processing') or planned_refund_minor is not null)
  );
  create index vendor_safe_deals_review_queue
    on vendor_safe_deals (phase, review_due_at, deal_id) where phase in ('review', 'disputed');

  create table vendor_safe_deal_operations (
    deal_id uuid not null references vendor_safe_deals(deal_id) on delete cascade,
    kind text not null check (kind in ('deal', 'payment', 'payout', 'refund')),
    operation_id uuid not null unique,
    amount_minor bigint check (amount_minor between 1 and 9007199254740991),
    destination_digest text check (destination_digest ~ '^[0-9a-f]{64}$'),
    result text not null default 'unconfirmed'
      check (result in ('unconfirmed', 'pending', 'succeeded', 'canceled', 'not_created')),
    provider_id text,
    first_attempt_at timestamptz not null default clock_timestamp(),
    lease_id uuid,
    lease_until timestamptz,
    primary key (deal_id, kind),
    unique (kind, provider_id),
    check ((kind = 'deal') = (amount_minor is null)),
    check ((kind = 'payout') = (destination_digest is not null)),
    check ((lease_id is null) = (lease_until is null)),
    check (result not in ('pending', 'succeeded', 'canceled') or provider_id is not null),
    check (result <> 'not_created' or (kind='payment' and provider_id is null))
  );

  -- All legacy entry points share these rows. The deal lock serializes ordinary
  -- payment writes with sandbox enrollment, including requests arriving together.
  create function guard_vendor_safe_deal_legacy_write() returns trigger
  language plpgsql as $guard$
  declare
    target uuid;
    protected boolean;
    allow_completed boolean := false;
  begin
    if tg_table_name = 'payments' then
      if new.status = 'cancelled' then return new; end if;
      target := new.deal_id;
      perform id from deals where id=target for update;
    elsif tg_table_name = 'deal_orders' then
      if new.agreed_terms_id is not distinct from old.agreed_terms_id then return new; end if;
      target := new.deal_id;
    else
      if new.price is not distinct from old.price
        and new.currency is not distinct from old.currency
        and new.vendor_id is not distinct from old.vendor_id
        and (new.state = old.state or new.state not in ('cancelled','paid_deposit','done')) then
        return new;
      end if;
      target := new.id;
      allow_completed := new.state='done' and new.price is not distinct from old.price
        and new.currency is not distinct from old.currency and new.vendor_id is not distinct from old.vendor_id;
    end if;
    select true into protected from vendor_safe_deals s
    where s.deal_id=target and phase not in ('payment_canceled','refunded')
      and (phase<>'paid_out' or not allow_completed)
    for share;
    if protected then
      raise exception using errcode='23514',constraint='vendor_safe_deal_legacy_write',
        message='legacy deal mutation conflicts with an existing safe deal';
    end if;
    return new;
  end
  $guard$;
  create trigger vendor_safe_deal_payment_write before insert or update of deal_id,status on payments
    for each row execute function guard_vendor_safe_deal_legacy_write();
  create trigger vendor_safe_deal_deal_write before update of price,currency,vendor_id,state on deals
    for each row execute function guard_vendor_safe_deal_legacy_write();
  create trigger vendor_safe_deal_terms_write before update of agreed_terms_id on deal_orders
    for each row execute function guard_vendor_safe_deal_legacy_write();
`)

exports.down = pgm => pgm.sql(`
  lock table vendor_safe_deal_intake, vendor_safe_deals, vendor_safe_deal_operations in access exclusive mode;
  do $$
  begin
    if exists (select from vendor_safe_deals) or exists (select from vendor_safe_deal_intake where revision>0) then
      raise exception 'vendor safe deals exist; use a preserving forward migration';
    end if;
  end $$;
  drop trigger vendor_safe_deal_terms_write on deal_orders;
  drop trigger vendor_safe_deal_deal_write on deals;
  drop trigger vendor_safe_deal_payment_write on payments;
  drop function guard_vendor_safe_deal_legacy_write();
  drop table vendor_safe_deal_operations, vendor_safe_deals, vendor_safe_deal_intake;
`)
