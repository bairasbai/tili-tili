import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export const VENDOR_VERIFICATION_DECLARATIONS_MIGRATION = '1765840000000_vendor_verification_declarations'
export const VENDOR_VERIFICATION_DECLARATIONS_LATEST = 1765840000000

export async function runVendorVerificationDeclarationsCycle({ db, migrate, snapshot, expectAtomicRefusal }, vendor) {
  const request = randomUUID()
  await db.query(`insert into vendor_verifications(id,vendor_id,kind,file_url,status,checked_at)
    values($1,$2,'ip','https://documents.example.test/evidence.pdf','rejected',now())`, [request, vendor])
  const before = await snapshot()
  await migrate('up', VENDOR_VERIFICATION_DECLARATIONS_LATEST)
  const installed = await snapshot()
  assert.deepEqual({
    ...installed.data,
    pgmigrations: installed.data.pgmigrations.filter(row => row.name !== VENDOR_VERIFICATION_DECLARATIONS_MIGRATION),
    vendor_verifications: installed.data.vendor_verifications.map(({ declared_entity_type, declared_legal_name, ...previous }) => {
      assert.equal(declared_entity_type, null)
      assert.equal(declared_legal_name, null)
      return previous
    }),
  }, before.data)
  await migrate('up', VENDOR_VERIFICATION_DECLARATIONS_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', VENDOR_VERIFICATION_DECLARATIONS_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', VENDOR_VERIFICATION_DECLARATIONS_LATEST)

  const guards = [[
    'declared_entity_type', 'ip', 'unknown', 'vendor_verifications_declared_entity_type_valid',
  ], [
    'declared_legal_name', 'Synthetic vendor', '', 'vendor_verifications_declared_legal_name_valid',
  ]]
  for (const [column, value, invalid, constraint] of guards) {
    const update = `update vendor_verifications set ${column}=$2 where id=$1`
    await assert.rejects(() => db.query(update, [request, invalid]), { code: '23514', constraint })
    await db.query(update, [request, value])
    await expectAtomicRefusal('vendor verification declarations exist; use a preserving forward migration',
      VENDOR_VERIFICATION_DECLARATIONS_MIGRATION, true)
    await db.query(update, [request, null])
  }
  await db.query('delete from vendor_verifications where id=$1', [request])
}
