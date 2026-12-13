import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export const OFFER_RESOURCE_AGREEMENT_LATEST = 1765880000000
export const OFFER_RESOURCE_AGREEMENT_MIGRATION = '1765880000000_offer_resource_agreement'

export async function runOfferResourceAgreementCycle({ write, migrate, snapshot, expectAtomicRefusal }, { slot, vendor, owner }) {
  const request = randomUUID()
  await write("insert into offer_requests(id,slot_id,vendor_id,status,close_reason,closed_at,created_by) values($1,$2,$3,'closed','removed',now(),$4)",
    [request, slot, vendor, owner])
  const setReason = reason => write('update offer_requests set close_reason=$2 where id=$1 returning close_reason', [request, reason])
  const before = await snapshot()
  await assert.rejects(() => setReason('resource_agreement'), { code: '23514', constraint: 'offer_requests_close_reason_known' })

  await migrate('up', OFFER_RESOURCE_AGREEMENT_LATEST)
  const installed = await snapshot()
  const { pgmigrations, ...rows } = installed.data
  assert.deepEqual({ ...rows, pgmigrations: pgmigrations.filter(row => row.name !== OFFER_RESOURCE_AGREEMENT_MIGRATION) }, before.data)
  await migrate('up', OFFER_RESOURCE_AGREEMENT_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', OFFER_RESOURCE_AGREEMENT_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)

  await migrate('up', OFFER_RESOURCE_AGREEMENT_LATEST)
  assert.equal((await setReason('resource_agreement')).rows[0].close_reason, 'resource_agreement')
  await expectAtomicRefusal('check constraint "offer_requests_close_reason_known" of relation "offer_requests" is violated',
    OFFER_RESOURCE_AGREEMENT_MIGRATION, true)
  await write('delete from offer_requests where id=$1', [request])
}
