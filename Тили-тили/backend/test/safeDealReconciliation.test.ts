import { expect, it, vi } from 'vitest'
import type { Db, Queryable } from '../src/plugins/db.js'
import { createSafeDealProcessor } from '../src/safe-deal/operations.js'
import type { SafeDealProvider } from '../src/safe-deal/provider.js'

const firstAttempt = new Date('2026-05-01T00:00:00Z')
const boundary = +firstAttempt + 23 * 3600000

function setup(kind: 'payout' | 'refund') {
  const row = {
    deal_id: 'local', provider_scope: 'sandbox', created_at: new Date(+firstAttempt - 86400000),
    provider_deal_id: 'provider', provider_payment_id: 'payment', provider_expires_at: new Date(boundary + 86400000),
    phase: kind + '_processing', now: new Date(boundary), amount_minor: '20000',
    planned_refund_minor: '5000', refunded_minor: kind === 'payout' ? '5000' : '0', vendor_id: 'vendor',
  }
  const op = {
    kind, operation_id: 'original', provider_id: null as string | null, result: 'unconfirmed',
    first_attempt_at: firstAttempt, lease_until: null as Date | null, destination_digest: kind === 'payout' ? 'digest' : null,
    amount_minor: kind === 'payout' ? '15000' : '5000',
  }
  const writes: { sql: string; values: unknown[] }[] = []
  const db = {
    async tx<T>(action: (client: Queryable) => Promise<T>) { return action(db) },
    async query(sql: string, values: unknown[]) {
      if (sql.startsWith('select') && sql.includes('from vendor_safe_deals')) return { rows: [{ ...row }] }
      if (sql.startsWith('select') && sql.includes('from vendor_safe_deal_operations')) return { rows: [{ ...op }] }
      if (sql.startsWith('select id from vendors')) return { rows: [{ id: 'vendor' }] }
      if (!sql.startsWith('update') && !sql.startsWith('insert')) throw new Error(sql)
      writes.push({ sql, values })
      return { rows: [{ operation_id: op.operation_id }] }
    },
  } as unknown as Db
  const findTransfer = vi.fn<SafeDealProvider['findTransfer']>().mockResolvedValue({ id: 'checked', status: 'succeeded' })
  const create = vi.fn()
  const provider = { findTransfer, createPayout: create, createRefund: create } as unknown as SafeDealProvider
  const service = createSafeDealProcessor(db, { provider, mode: 'sandbox', scope: 'sandbox', accountId: '11111', returnOrigin: 'https://example.invalid' })
  const permit = vi.fn(async () => 'operator')
  const reconcile = () => service.reconcileTransfer(row.deal_id, kind, permit)
  return { row, op, writes, findTransfer, create, service, permit, reconcile }
}

it.each(['payout', 'refund'] as const)('only reads the lost %s at the retry boundary and rechecks permission before saving', async kind => {
  const f = setup(kind)
  if (kind === 'refund') {
    await expect(f.service.refund('local', async () => {})).rejects.toMatchObject({ code: 'safe_deal_needs_reconciliation' })
  } else {
    const permit = async () => ({ order: { actorRole: 'vendor', dealId: 'local', vendorId: 'vendor' }, userId: 'owner' })
    await expect(f.service.payout(permit as Parameters<typeof f.service.payout>[0], 'opaque_token'))
      .rejects.toMatchObject({ code: 'safe_deal_needs_reconciliation' })
  }
  await f.reconcile()
  expect(f.permit).toHaveBeenCalledTimes(2)
  expect(f.findTransfer).toHaveBeenCalledWith(expect.objectContaining({
    kind, firstAttemptAt: firstAttempt, reference: 'tili-safe-deal:local', amountMinor: Number(f.op.amount_minor),
    paymentId: 'payment', dealId: 'provider', paymentAmountMinor: 20000,
  }))
  expect(f.create).not.toHaveBeenCalled()
  expect(f.writes.find(w => w.sql.includes('set provider_id'))?.values).toEqual(['original', expect.any(String), 'checked', 'succeeded'])
  const update = f.writes.find(w => w.sql.startsWith('update vendor_safe_deals'))
  if (kind === 'payout') expect(update?.sql).toContain("phase='paid_out'")
  else expect(update?.values).toEqual(['local', 'release_ready', '5000'])
})

it('records the exact full refund and never advances the phase for a pending transfer', async () => {
  const full = setup('refund')
  full.row.planned_refund_minor = full.op.amount_minor = full.row.amount_minor
  await full.reconcile()
  expect(full.writes.some(w => w.values.includes('refunded'))).toBe(true)
  const pending = setup('payout')
  pending.findTransfer.mockResolvedValue({ id: 'known', status: 'pending' })
  await pending.reconcile()
  expect(pending.writes.some(w => w.values.includes('pending'))).toBe(true)
  expect(pending.writes.some(w => w.sql.startsWith('update vendor_safe_deals'))).toBe(false)
})

it('refuses early, leased, already linked, changed-shop or inconsistent attempts before lookup', async () => {
  for (const change of [
    (f: ReturnType<typeof setup>) => { f.row.now = new Date(boundary - 1) },
    (f: ReturnType<typeof setup>) => { f.op.lease_until = new Date(boundary + 1) },
    (f: ReturnType<typeof setup>) => { f.op.provider_id = 'known'; f.op.result = 'pending' },
    (f: ReturnType<typeof setup>) => { f.row.provider_scope = 'other' },
    (f: ReturnType<typeof setup>) => { f.op.amount_minor = '14999' },
  ]) {
    const f = setup('payout')
    change(f)
    await expect(f.reconcile()).rejects.toMatchObject({ statusCode: 409 })
    expect(f.findTransfer).not.toHaveBeenCalled()
    expect(f.writes).toEqual([])
  }
})

it('leaves the operation untouched when proof is absent, the payment changed or access was revoked', async () => {
  for (const scenario of ['absent', 'changed', 'revoked']) {
    const f = setup('refund')
    f.findTransfer.mockImplementation(async () => {
      if (scenario === 'absent') return null
      if (scenario === 'changed') f.row.provider_payment_id = 'another'
      if (scenario === 'revoked') f.permit.mockRejectedValue(new Error('revoked'))
      return { id: 'checked', status: 'succeeded' }
    })
    await expect(f.reconcile()).rejects.toThrow()
    expect(f.writes).toEqual([])
    expect(f.create).not.toHaveBeenCalled()
  }
})
