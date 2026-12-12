import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export const VENDOR_SAFE_DEAL_LATEST = 1765850000000
export const VENDOR_SAFE_DEAL_MIGRATION = '1765850000000_vendor_safe_deal'

export async function runVendorSafeDealCycle({ db, migrate, snapshot, expectAtomicRefusal }, fixture) {
  const before = await snapshot()
  await migrate('up', VENDOR_SAFE_DEAL_LATEST)
  const installed = await snapshot()
  const { vendor_safe_deal_intake, vendor_safe_deals, vendor_safe_deal_operations, pgmigrations, ...retained } = installed.data
  assert.deepEqual(vendor_safe_deal_intake, [{ singleton: true, scope: null, connection_status: 'configured',
    accepting_new: false, revision: 0, changed_by: null, changed_at: null }])
  assert.deepEqual(vendor_safe_deals, [])
  assert.deepEqual(vendor_safe_deal_operations, [])
  assert.deepEqual({ ...retained, pgmigrations: pgmigrations.filter(row => row.name !== VENDOR_SAFE_DEAL_MIGRATION) }, before.data)
  await migrate('up', VENDOR_SAFE_DEAL_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', VENDOR_SAFE_DEAL_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', VENDOR_SAFE_DEAL_LATEST)
  const reinstalled = await snapshot()
  const withoutNewReceipt = frame => ({ ...frame, data: { ...frame.data,
    pgmigrations: frame.data.pgmigrations.filter(row => row.name !== VENDOR_SAFE_DEAL_MIGRATION),
  } })
  assert.deepEqual(withoutNewReceipt(reinstalled), withoutNewReceipt(installed))

  const term = (await db.query(`select id from deal_terms_versions
    where wedding_id=$1 and deal_id=$2 order by id limit 1`, [fixture.wedding, fixture.deal])).rows[0]
  assert(term, 'The retained synthetic order needs a terms version for the payout state fixture')
  await db.query(`insert into vendor_safe_deals(deal_id,wedding_id,terms_id,vendor_id,buyer_id,reviewer_id,amount_minor,planned_delivery_at,provider_scope)
    values($1,$2,$3,$4,$5,$5,420001,clock_timestamp()+interval '2 days',repeat('a',64))`,
  [fixture.deal, fixture.wedding, term.id, fixture.vendor, fixture.owner])
  await db.query("insert into vendor_safe_deal_operations(deal_id,kind,operation_id) values($1,'deal',$2)",
    [fixture.deal, randomUUID()])
  await expectAtomicRefusal('vendor safe deals exist; use a preserving forward migration', VENDOR_SAFE_DEAL_MIGRATION, true)
  await db.query('delete from vendor_safe_deals where deal_id=$1', [fixture.deal])
  assert.deepEqual(await snapshot(), reinstalled)
}
