import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export const VENDOR_VERIFICATION_UPLOAD_LATEST = 1765860000000
export const VENDOR_VERIFICATION_UPLOAD_MIGRATION = '1765860000000_vendor_verification_private_upload'

export async function runVendorVerificationUploadCycle({ db, migrate, snapshot, expectAtomicRefusal }, { vendor }) {
  const before = await snapshot()
  await migrate('up', VENDOR_VERIFICATION_UPLOAD_LATEST)
  const applied = await snapshot()
  const priorRows = ({ media_uploads, vendor_verifications, pgmigrations, ...data }) => ({
    ...data,
    media_uploads: media_uploads.map(({ verification_vendor_id, verification_author_id, ...row }) => {
      assert.equal(verification_vendor_id, null)
      assert.equal(verification_author_id, null)
      return row
    }),
    vendor_verifications: vendor_verifications.map(({ verification_upload_id, ...row }) => {
      assert.equal(verification_upload_id, null)
      return row
    }),
    pgmigrations: pgmigrations.filter(row => row.name !== VENDOR_VERIFICATION_UPLOAD_MIGRATION),
  })
  assert.deepEqual(priorRows(applied.data), before.data)
  await migrate('up', VENDOR_VERIFICATION_UPLOAD_LATEST)
  assert.deepEqual(await snapshot(), applied)
  await migrate('down', VENDOR_VERIFICATION_UPLOAD_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', VENDOR_VERIFICATION_UPLOAD_LATEST)
  const reinstalled = await snapshot()
  assert.deepEqual(priorRows(reinstalled.data), before.data)

  const owner = (await db.query('select user_id from vendors where id=$1', [vendor])).rows[0]
  assert(owner, 'The retained drill fixture needs its own vendor')
  const upload = randomUUID(), request = randomUUID()
  const original = `quarantine/${upload}/original`
  const clean = `clean/${upload}/${randomUUID()}.pdf`
  const storage = 'a'.repeat(64)
  await db.query(`insert into media_objects(key,storage_id,not_before,write_phase,external_until)
    values($1,$2,now()+interval '6 minutes','external',now()+interval '6 minutes')`, [original, storage])
  await db.query('insert into media_objects(key,storage_id,not_before) values($1,$2,now())', [clean, storage])
  await db.query(`insert into media_uploads(id,verification_vendor_id,verification_author_id,storage_id,idempotency_key,
    content_type,size_bytes,quarantine_key,clean_key,file_url,state,ready_at,output_bytes,sha256)
    values($1,$2,$3,$4,$5,'application/pdf',250,$6,$7,$8,'ready',now(),250,repeat('b',64))`,
  [upload, vendor, owner.user_id, storage, randomUUID(), original, clean, `verification:${upload}`])
  await db.query(`insert into vendor_verifications(id,vendor_id,kind,status,verification_upload_id)
    values($1,$2,'passport','rejected',$3)`, [request, vendor, upload])
  await expectAtomicRefusal('Managed verification documents exist', VENDOR_VERIFICATION_UPLOAD_MIGRATION, true)

  await db.query('delete from vendor_verifications where id=$1', [request])
  await db.query('delete from media_uploads where id=$1', [upload])
  await db.query('delete from media_objects where key=any($1::text[])', [[original, clean]])
  assert.deepEqual(await snapshot(), reinstalled)
}
