import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export const RESOURCE_VENDOR_REPLACEMENT_LATEST = 1765890000000
export const RESOURCE_VENDOR_REPLACEMENT_MIGRATION = '1765890000000_resource_vendor_replacement'

export async function runResourceVendorReplacementCycle({ write, migrate, snapshot, expectAtomicRefusal }, fixture) {
  const before = await snapshot()
  const moveBefore = await write('select event_move_source_snapshot($1,$2) snapshot', [fixture.wedding, fixture.secondEvent])
  await migrate('up', RESOURCE_VENDOR_REPLACEMENT_LATEST)
  const installed = await snapshot()
  const { resource_order_replacements: replacements, pgmigrations, ...data } = installed.data
  assert.deepEqual(replacements, [])
  assert.deepEqual({ ...data, pgmigrations: pgmigrations.filter(row => row.name !== RESOURCE_VENDOR_REPLACEMENT_MIGRATION) }, before.data)
  assert.deepEqual((await write('select event_move_source_snapshot($1,$2) snapshot', [fixture.wedding, fixture.secondEvent])).rows, moveBefore.rows)

  await migrate('up', RESOURCE_VENDOR_REPLACEMENT_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', RESOURCE_VENDOR_REPLACEMENT_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)

  await migrate('up', RESOURCE_VENDOR_REPLACEMENT_LATEST)
  const reinstalled = await snapshot()
  const draft = randomUUID()
  await write("insert into deals(id,wedding_id,slot_id,vendor_id,state,currency) values($1,$2,$3,$4,'candidate','RUB')",
    [draft, fixture.wedding, fixture.slot, fixture.vendor])
  await write(`insert into resource_order_replacements(new_deal_id,old_deal_id,wedding_id,slot_id,
    old_order_version,old_commitment_revision,old_day_revision,old_delivery_steps,old_currency,event_anchor)
    values($1,$2,$3,$4,1,0,0,0,'RUB','{}'::jsonb)`, [draft, fixture.deal, fixture.wedding, fixture.slot])
  await expectAtomicRefusal('Resource replacement history exists; use a preserving forward migration',
    RESOURCE_VENDOR_REPLACEMENT_MIGRATION, true)
  await write('delete from resource_order_replacements where new_deal_id=$1', [draft])
  await write('delete from deals where id=$1', [draft])
  assert.deepEqual(await snapshot(), reinstalled)
}
