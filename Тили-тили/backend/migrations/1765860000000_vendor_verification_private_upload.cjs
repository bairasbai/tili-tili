const identity = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const photos = "content_type in ('image/jpeg','image/png','image/webp')"
const existingScope = `
  (delivery_deal_id is null and delivery_revision is null and delivery_author_id is null and (
    (document_id is null and document_author_id is null and document_author_side is null and (
      (vendor_id is not null and album_wedding_id is null and album_party_id is null
        and album_guest_id is null and album_consent_at is null)
      or (vendor_id is null and album_wedding_id is not null and album_consent_at is not null and album_consent_at <= created_at
        and ((album_party_id is not null and album_guest_id is not null)
          or (album_party_id is null and album_guest_id is null and state in ('ready','deleted','expired'))))))
    or (document_id is not null and vendor_id is null and album_wedding_id is null and album_party_id is null
      and album_guest_id is null and album_consent_at is null and document_author_side is not null
      and document_author_side in ('couple','vendor')
      and (document_author_id is not null or state in ('ready','deleted','expired')))))
  or (delivery_deal_id is not null and delivery_revision is not null and delivery_revision > 0
    and (delivery_author_id is not null or state in ('ready','deleted','expired'))
    and vendor_id is null and document_id is null and document_author_id is null and document_author_side is null
    and album_wedding_id is null and album_party_id is null and album_guest_id is null and album_consent_at is null)
`

function scopedChecks(verification) {
  const privateUpload = verification ? '(delivery_deal_id is not null or verification_vendor_id is not null)' : 'delivery_deal_id is not null'
  const pdf = verification ? `document_id is not null or (${privateUpload} and content_type='application/pdf')`
    : "document_id is not null or (delivery_deal_id is not null and content_type='application/pdf')"
  const suffix = `(case when ${pdf} then '.pdf' else '.webp' end)`
  const scope = verification ? `
    (verification_vendor_id is null and verification_author_id is null and (${existingScope}))
    or (verification_vendor_id is not null and verification_author_id is not null
      and file_url='verification:'||id::text
      and vendor_id is null and album_wedding_id is null and album_party_id is null
      and album_guest_id is null and album_consent_at is null
      and document_id is null and document_author_id is null and document_author_side is null
      and delivery_deal_id is null and delivery_revision is null and delivery_author_id is null)
  ` : existingScope
  return `
    alter table media_uploads
      drop constraint media_album_owner, drop constraint media_uploads_content_type_check,
      drop constraint media_upload_key_identity, drop constraint media_upload_candidate_identity, drop constraint media_upload_ready,
      add constraint media_album_owner check(${scope}),
      add constraint media_uploads_content_type_check check(
        case when document_id is not null then content_type='application/pdf'
          when ${privateUpload} then (${photos} or content_type='application/pdf') else ${photos} end),
      add constraint media_upload_key_identity check(quarantine_key='quarantine/'||id::text||'/original'
        and (clean_key is null or clean_key ~ ('^clean/'||id::text||'/${identity}\\'||${suffix}||'$'))),
      add constraint media_upload_candidate_identity check(state<>'processing' or
        (clean_key is not null and clean_key='clean/'||id::text||'/'||nonce::text||${suffix})),
      add constraint media_upload_ready check(state<>'ready' or (clean_key is not null and ready_at is not null
        and output_bytes is not null and ((not (${pdf}) and width is not null and height is not null)
          or ((${pdf}) and width is null and height is null and output_bytes=size_bytes)) and sha256 is not null));
  `
}

exports.up = pgm => pgm.sql(`
  alter table vendors add constraint vendor_verification_media_owner unique(id,user_id);
  alter table media_uploads
    add column verification_vendor_id uuid,
    add column verification_author_id uuid,
    add constraint media_verification_owner foreign key(verification_vendor_id,verification_author_id)
      references vendors(id,user_id) on delete cascade,
    add constraint media_verification_identity unique(id,verification_vendor_id);
  ${scopedChecks(true)}
  create unique index media_verification_idempotency
    on media_uploads(verification_vendor_id,verification_author_id,idempotency_key)
    where verification_vendor_id is not null;
  alter table vendor_verifications
    add column verification_upload_id uuid,
    add constraint vendor_verifications_upload_single_use unique(verification_upload_id),
    add constraint vendor_verifications_upload_owner foreign key(verification_upload_id,vendor_id)
      references media_uploads(id,verification_vendor_id) on delete set null (verification_upload_id),
    add constraint vendor_verifications_upload_only check(verification_upload_id is null or file_url is null);
`)

exports.down = pgm => pgm.sql(`
  lock table vendors,media_uploads,vendor_verifications in access exclusive mode;
  do $$
  begin
    if exists (select from media_uploads where verification_vendor_id is not null) then
      raise exception 'Managed verification documents exist. Preserve the rows and storage before rollback.';
    end if;
  end $$;
  alter table vendor_verifications drop column verification_upload_id;
  ${scopedChecks(false)}
  alter table media_uploads drop column verification_vendor_id, drop column verification_author_id;
  alter table vendors drop constraint vendor_verification_media_owner;
`)
