const discoveredMoveRoots = `          where p.id=c.plan_revision_id and line->>'programEventId'=$2::text)
      ) discovered;
      select coalesce(array_agg(id order by id),'{}'::uuid[]) into positions from (`
const operationalMoveRoots = discoveredMoveRoots.replace(') discovered;', `) discovered
      where not exists(
        select 1 from resource_order_replacements r
        join deals draft on draft.id=r.new_deal_id
        join slots s on (s.wedding_id,s.id)=(r.wedding_id,r.slot_id)
        where r.wedding_id=$1 and r.new_deal_id=discovered.id and s.deal_id is distinct from r.new_deal_id
          and ((r.phase='pending' and draft.state in ('candidate','contacted','negotiating'))
            or (r.phase='abandoned' and draft.state='cancelled'))
          and not exists(select 1 from deal_resource_commitments h where h.deal_id=draft.id and h.state='reserved')
          and not exists(select 1 from resource_allocations a where a.deal_id=draft.id and a.released_at is null)
          and not exists(select 1 from vendor_busy_dates b where b.deal_id=draft.id)
          and not exists(select 1 from payments p where p.deal_id=draft.id and p.status<>'cancelled')
          and not exists(select 1 from vendor_staff_duties duty where duty.deal_id=draft.id and duty.revoked_at is null)
          and not exists(select 1 from timeline_assignments a where a.deal_id=draft.id)
      );`)

// Preserve the canonical shape and behaviour of every root other than detached drafts.
const changeMoveRootDiscovery = (before, after) => `
  do $patch$
  declare
    definition text := pg_catalog.pg_get_functiondef('event_move_source_snapshot(uuid,uuid)'::regprocedure);
    expected text := $before$${before}$before$;
    replacement text := $after$${after}$after$;
  begin
    if length(definition)-length(replace(definition,expected,''))<>length(expected)
      or strpos(definition,replacement)<>0 then
      raise exception 'Additional event move root discovery differs from the expected definition';
    end if;
    execute replace(definition,expected,replacement);
  end $patch$;
`

exports.up = pgm => pgm.sql(`
  alter table deals add constraint resource_replacement_deal_scope unique(wedding_id,slot_id,id);
  create table resource_order_replacements(
    new_deal_id uuid primary key,
    old_deal_id uuid not null,
    wedding_id uuid not null,
    slot_id uuid not null,
    phase text not null default 'pending' check(phase in ('pending','committed','abandoned')),
    old_order_version bigint not null check(old_order_version>0),
    old_commitment_revision bigint not null check(old_commitment_revision>=0),
    old_day_revision bigint not null check(old_day_revision>=0),
    old_delivery_steps bigint not null check(old_delivery_steps>=0),
    old_vendor_id uuid,
    old_agreed_terms_id uuid,
    old_proposed_terms_id uuid,
    old_price bigint,
    old_currency char(3) not null,
    event_anchor jsonb not null check(jsonb_typeof(event_anchor)='object'),
    target_package_id uuid,
    confirmation_hash text,
    check(new_deal_id<>old_deal_id),
    check((phase='committed' and confirmation_hash is not null and confirmation_hash ~ '^[a-f0-9]{64}$')
      or (phase<>'committed' and confirmation_hash is null)),
    foreign key(wedding_id,slot_id) references slots(wedding_id,id) on delete cascade,
    foreign key(wedding_id,slot_id,old_deal_id) references deals(wedding_id,slot_id,id) deferrable initially deferred,
    foreign key(wedding_id,slot_id,new_deal_id) references deals(wedding_id,slot_id,id) deferrable initially deferred
  );
  create unique index resource_order_replacements_pending on resource_order_replacements(old_deal_id) where phase='pending';
  create index resource_order_replacements_committed_slot on resource_order_replacements(wedding_id,slot_id) where phase='committed';
  alter table order_assignments drop constraint order_assignments_source_check;
  alter table order_assignments add constraint order_assignments_source_check
    check(source in ('legacy','structured','replacement_draft'));
  drop index order_assignment_live_slot;
  create unique index order_assignment_live_slot on order_assignments(slot_id)
    where cancelled_at is null and source<>'replacement_draft';
  create unique index order_assignment_replacement_draft_slot on order_assignments(deal_id,slot_id)
    where cancelled_at is null and source='replacement_draft';

  create function protect_resource_vendor_replacement() returns trigger language plpgsql as $$
  begin
    if (to_jsonb(new)-'phase'-'confirmation_hash')<>(to_jsonb(old)-'phase'-'confirmation_hash')
      or old.phase<>'pending' or new.phase not in ('committed','abandoned') then
      raise exception using errcode='23514',constraint='resource_vendor_replacement_history',
        message='Replacement identity is immutable and its outcome is final';
    end if;
    return new;
  end $$;
  create trigger immutable_resource_vendor_replacement before update on resource_order_replacements
    for each row execute function protect_resource_vendor_replacement();

  create function protect_resource_replacement_assignment() returns trigger language plpgsql as $$
  begin
    if tg_op='UPDATE' and old.source='replacement_draft' and new.source<>'replacement_draft' then
      if new.source='structured' and new.cancelled_at is null
        and (to_jsonb(new)-'source')=(to_jsonb(old)-'source')
        and exists(select 1 from resource_order_replacements r
          join slots s on (s.wedding_id,s.id)=(r.wedding_id,r.slot_id)
          join deals predecessor on predecessor.id=r.old_deal_id
          join deal_events e on e.deal_id=predecessor.id and e.from_state='booked' and e.to_state='cancelled'
          where (r.wedding_id,r.slot_id,r.new_deal_id)=(new.wedding_id,new.slot_id,new.deal_id) and r.phase='pending'
            and s.deal_id is null and s.prebooked_at is null and predecessor.state='cancelled'
            and legacy_day_transaction_owns(e.xmin)) then
        return new;
      end if;
      raise exception using errcode='23514',constraint='resource_replacement_assignment_scope',
        message='Replacement assignment promotion requires the exact predecessor cancellation in this transaction';
    end if;
    if new.cancelled_at is not null then return new; end if;
    if new.source='replacement_draft' then
      if (tg_op='UPDATE' and old.source<>'replacement_draft') or not exists(
        select 1 from resource_order_replacements r
        join slots s on (s.wedding_id,s.id)=(r.wedding_id,r.slot_id)
        join deals predecessor on predecessor.id=r.old_deal_id and predecessor.state='booked'
        join deals draft on draft.id=r.new_deal_id and draft.state in ('candidate','contacted','negotiating')
        join wedding_events e on e.wedding_id=s.wedding_id and
          (e.id=s.program_event_id or (s.program_event_id is null and e.is_main))
        where (r.wedding_id,r.slot_id,r.new_deal_id)=(new.wedding_id,new.slot_id,new.deal_id) and r.phase='pending'
          and s.deal_id=r.old_deal_id and s.prebooked_at is null and e.id=new.program_event_id
      ) then
        raise exception using errcode='23514',constraint='resource_replacement_assignment_scope',
          message='Replacement draft assignment must use its current primary event and predecessor';
      end if;
    elsif exists(select 1 from resource_order_replacements r where r.new_deal_id=new.deal_id and r.phase='pending') then
      raise exception using errcode='23514',constraint='resource_replacement_assignment_scope',
        message='A pending replacement cannot have an active operational assignment';
    end if;
    return new;
  end $$;
  create trigger protect_resource_replacement_assignment before insert or update on order_assignments
    for each row execute function protect_resource_replacement_assignment();

  create function assert_resource_replacement_assignment_promoted() returns trigger language plpgsql as $$
  begin
    if not exists(select 1 from resource_order_replacements r
      join slots s on (s.wedding_id,s.id,s.deal_id)=(r.wedding_id,r.slot_id,r.new_deal_id)
      join deals d on d.id=r.new_deal_id and d.state='booked'
      where (r.wedding_id,r.slot_id,r.new_deal_id)=(new.wedding_id,new.slot_id,new.deal_id) and r.phase='committed'
    ) then
      raise exception using errcode='23514',constraint='resource_replacement_assignment_scope',
        message='The promoted assignment must finish with its replacement booking';
    end if;
    return null;
  end $$;
  create constraint trigger complete_resource_replacement_assignment after update on order_assignments
    deferrable initially deferred for each row
    when (old.source='replacement_draft' and new.source='structured')
    execute function assert_resource_replacement_assignment_promoted();

  create function assert_resource_vendor_replacement_booking() returns trigger language plpgsql as $$
  declare swap resource_order_replacements%rowtype;
  begin
    select * into swap from resource_order_replacements where new_deal_id=new.id;
    if not found then return null; end if;
    if swap.phase<>'committed'
      or exists(select 1 from order_assignments a where a.deal_id=new.id and a.cancelled_at is null and a.source='replacement_draft')
      or not exists(
      select 1 from deals predecessor
      join slots s on s.wedding_id=swap.wedding_id and s.id=swap.slot_id and s.deal_id=new.id
      join legacy_calendar_initial_commit_witnesses w on w.wedding_id=swap.wedding_id and w.deal_id=new.id
      join deal_events e on e.deal_id=predecessor.id and e.to_state='cancelled'
      where predecessor.id=swap.old_deal_id and predecessor.state='cancelled'
        and legacy_day_transaction_owns(e.xmin) and w.transaction_id=txid_current() and w.backend_pid=pg_backend_pid()
    ) then
      raise exception using errcode='23514',constraint='resource_vendor_replacement_atomic',
        message='Replacement requires the predecessor cancellation and first resource booking in the same transaction';
    end if;
    return null;
  end $$;
  create constraint trigger complete_resource_vendor_replacement after update on deals
    deferrable initially deferred for each row
    when (old.state in ('candidate','contacted','negotiating') and new.state in ('booked','paid_deposit','done'))
    execute function assert_resource_vendor_replacement_booking();
  ${changeMoveRootDiscovery(discoveredMoveRoots, operationalMoveRoots)}
`)

exports.down = pgm => pgm.sql(`
  lock table deals, slots, order_assignments, resource_order_replacements in access exclusive mode;
  do $$ begin
    if exists(select 1 from resource_order_replacements) or exists(select 1 from order_assignments where source='replacement_draft') then
      raise exception 'Resource replacement history exists; use a preserving forward migration';
    end if;
  end $$;
  ${changeMoveRootDiscovery(operationalMoveRoots, discoveredMoveRoots)}
  drop trigger complete_resource_vendor_replacement on deals;
  drop function assert_resource_vendor_replacement_booking();
  drop trigger complete_resource_replacement_assignment on order_assignments;
  drop function assert_resource_replacement_assignment_promoted();
  drop trigger protect_resource_replacement_assignment on order_assignments;
  drop function protect_resource_replacement_assignment();
  drop index order_assignment_replacement_draft_slot;
  drop index order_assignment_live_slot;
  create unique index order_assignment_live_slot on order_assignments(slot_id) where cancelled_at is null;
  alter table order_assignments drop constraint order_assignments_source_check;
  alter table order_assignments add constraint order_assignments_source_check check(source in ('legacy','structured'));
  drop table resource_order_replacements;
  drop function protect_resource_vendor_replacement();
  alter table deals drop constraint resource_replacement_deal_scope;
`)
