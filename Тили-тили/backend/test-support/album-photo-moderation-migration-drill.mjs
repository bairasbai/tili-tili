import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'

export const ALBUM_PHOTO_MODERATION_LATEST = 1765870000000
export const ALBUM_PHOTO_MODERATION_MIGRATION = '1765870000000_album_photo_moderation_receipt'

export async function runAlbumPhotoModerationCycle({ db, migrate, snapshot, expectAtomicRefusal }, { wedding }) {
  const legacyPhoto = randomUUID(), photoModerator = randomUUID()
  await db.query("insert into album_photos(id,wedding_id,url,approved) values($1,$2,'https://album.example.test/old',true)", [legacyPhoto, wedding])
  const before = await snapshot()
  await migrate('up', ALBUM_PHOTO_MODERATION_LATEST)
  const applied = await snapshot()
  const priorRows = ({ album_photos, pgmigrations, ...data }) => ({
    ...data,
    album_photos: album_photos.map(({ moderated_by, moderated_at, ...row }) => {
      assert.equal(moderated_by, null)
      assert.equal(moderated_at, null)
      return row
    }),
    pgmigrations: pgmigrations.filter(row => row.name !== ALBUM_PHOTO_MODERATION_MIGRATION),
  })
  assert.deepEqual(priorRows(applied.data), before.data)
  await migrate('up', ALBUM_PHOTO_MODERATION_LATEST)
  assert.deepEqual(await snapshot(), applied)
  await migrate('down', ALBUM_PHOTO_MODERATION_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', ALBUM_PHOTO_MODERATION_LATEST)
  const reinstalled = await snapshot()
  assert.deepEqual(priorRows(reinstalled.data), before.data)

  const phone = '+7998' + String(randomInt(10_000_000)).padStart(7, '0')
  await db.query("insert into users(id,phone,name) values($1,$2,'Synthetic album moderator')", [photoModerator, phone])
  await assert.rejects(db.query('update album_photos set moderated_by=$1 where id=$2', [photoModerator, legacyPhoto]), { code: '23514' })
  const saved = (await db.query('update album_photos set moderated_by=$1,moderated_at=now() where id=$2 returning moderated_by,moderated_at',
    [photoModerator, legacyPhoto])).rows[0]
  assert.equal(saved.moderated_by, photoModerator)
  assert(saved.moderated_at instanceof Date)
  await expectAtomicRefusal('Album photo moderation metadata exists', ALBUM_PHOTO_MODERATION_MIGRATION, true)
  await db.query('delete from users where id=$1', [photoModerator])
  const anonymised = (await db.query('select moderated_by,moderated_at from album_photos where id=$1', [legacyPhoto])).rows[0]
  assert.deepEqual(anonymised, { moderated_by: null, moderated_at: saved.moderated_at })
  await expectAtomicRefusal('Album photo moderation metadata exists', ALBUM_PHOTO_MODERATION_MIGRATION, true)

  await db.query('delete from album_photos where id=$1', [legacyPhoto])
  const current = await snapshot()
  const belongsToModerationFixture = row => row.kind === 'person' && row.identity === photoModerator
  assert.deepEqual(current.data.resource_identity_tombstones.filter(belongsToModerationFixture), [
    { kind: 'person', identity: photoModerator },
  ])
  const remainingTombstones = current.data.resource_identity_tombstones.filter(row => !belongsToModerationFixture(row))
  const expected = { ...reinstalled, data: {
    ...reinstalled.data, album_photos: reinstalled.data.album_photos.filter(row => row.id !== legacyPhoto),
  } }
  assert.deepEqual({ ...current, data: { ...current.data, resource_identity_tombstones: remainingTombstones } }, expected)
}
