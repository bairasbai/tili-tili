exports.up = pgm => pgm.sql(`
  alter table offer_requests
    drop constraint offer_requests_close_reason_known,
    add constraint offer_requests_close_reason_known
      check (close_reason is null or close_reason in ('removed','booked_other','booked','wedding_cancelled',
        'date_changed','vendor_erased','resource_agreement'));
`)

exports.down = pgm => pgm.sql(`
  alter table offer_requests
    drop constraint offer_requests_close_reason_known,
    add constraint offer_requests_close_reason_known
      check (close_reason is null or close_reason in ('removed','booked_other','booked','wedding_cancelled',
        'date_changed','vendor_erased'));
`)
