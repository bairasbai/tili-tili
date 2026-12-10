'use strict'

exports.up = pgm => pgm.sql(`
  alter table complaints add column reason_detail text;
  alter table complaints add constraint complaints_reason_detail_matches_target check (
    reason_detail is null
    or (reason_detail = 'fake_profile' and category = 'content' and target_kind = 'vendor')
    or (reason_detail = 'fake_review' and category = 'content' and target_kind = 'review')
    or (reason_detail = 'inappropriate_content' and category = 'content' and target_kind in ('vendor', 'review'))
    or (reason_detail = 'scam_prepayment' and category = 'fraud' and target_kind in ('vendor', 'review'))
  );
`)

exports.down = pgm => pgm.sql(`
  lock table complaints in access exclusive mode;
  do $$
  begin
    if exists (select from complaints where reason_detail is not null) then
      raise exception 'complaint reason details exist; use a preserving forward migration';
    end if;
  end $$;
  alter table complaints drop column reason_detail;
`)
