import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { runner as runMigrations } from 'node-pg-migrate'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { hashCode } from '../src/auth/otp.js'
import { signAccessToken } from '../src/auth/tokens.js'
import { eraseDeletedUsers, eraseUser, purgeArchivedWeddings } from '../src/jobs/index.js'
import type { Queryable } from '../src/plugins/db.js'
import { disposablePgPort } from './disposablePgPort.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const access = 'test-safe-deal-erasure-access-'.repeat(2)
const refresh = 'test-safe-deal-erasure-refresh-'.repeat(2)
const policyVersion = '2026-09-02'

describe.skipIf(!databaseUrl)('Safe deal retention during account and archive erasure', () => {
  let app: FastifyInstance
  let admin: pg.Client | undefined
  let ownedDatabase: { name: string; oid: string } | undefined
  let verifiedDb: Queryable | undefined
  let setup: Promise<void> | undefined
  const setupAbort = new AbortController()
  const users: string[] = [], weddings: string[] = [], codes: string[] = []

  async function checkDatabase(db: Queryable, name: string) {
    const { rows: [live] } = await db.query<{ address: string; port: number; name: string; role: string; owner: string; oid: string; started: string }>(`
      select host(inet_server_addr()) address, inet_server_port() port, d.datname name,
             current_user as role, pg_get_userbyid(d.datdba) as owner, d.oid::text as oid,
             extract(epoch from pg_postmaster_start_time())::text as started
        from pg_database d where d.datname=current_database()`)
    assert(live)
    assert(['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(live.address))
    assert.equal(live.port, Number(disposablePgPort()))
    assert.equal(live.name, name)
    assert.equal(live.role, 'codex_test')
    assert.equal(live.owner, 'codex_test')
    return live
  }

  const readCatalog = async (client: pg.Client, name: string) => (await client.query<{ oid: string; owner: string }>(
    'select oid::text as oid, pg_get_userbyid(datdba) as owner from pg_database where datname=$1', [name],
  )).rows[0]

  function testClient(connectionString: string) {
    const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000, statement_timeout: 15000 })
    client.on('error', error => console.error('Safe deal erasure test database connection error', error.message))
    return client
  }

  async function prepareSuite() {
    assert(databaseUrl && process.env.DATABASE_URL === databaseUrl)
    const target = new URL(databaseUrl)
    assert(['postgres:', 'postgresql:'].includes(target.protocol))
    assert(['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname))
    assert.equal(target.port, disposablePgPort())
    assert.equal(target.username, 'codex_test')
    assert(['/tili_ecosystem_full_20260930_test', '/tili_safe_deal_pilot_test'].includes(target.pathname))
    assert.equal(target.search, ''); assert.equal(target.hash, '')

    // The sweeps operate globally. Run them in an empty database so they cannot
    // consume aged rows left by other suites that use the same test cluster.
    admin = testClient(databaseUrl)
    await admin.connect()
    const parent = await checkDatabase(admin, target.pathname.slice(1))
    const name = `tili_safe_deal_erasure_${randomUUID().replaceAll('-', '')}_test`
    assert.equal(await readCatalog(admin, name), undefined)
    setupAbort.signal.throwIfAborted()
    process.stdout.write(`SAFE_DEAL_ERASURE_DATABASE_PLANNED ${JSON.stringify({ name, port: parent.port, pid: process.pid })}\n`)
    await admin.query(`create database "${name}" template template0 owner codex_test`)
    const entry = await readCatalog(admin, name)
    assert(entry)
    assert.equal(entry.owner, 'codex_test')
    ownedDatabase = { name, oid: entry.oid }
    process.stdout.write(`SAFE_DEAL_ERASURE_DATABASE_CREATED ${JSON.stringify(ownedDatabase)}\n`)
    setupAbort.signal.throwIfAborted()

    target.pathname = `/${name}`
    const databaseUrlForSuite = target.href
    const migrationClient = testClient(databaseUrlForSuite)
    let migrationClose: Promise<void> | undefined
    const closeMigration = () => migrationClose ??= migrationClient.end()
    const cancelMigration = () => { void closeMigration().catch(error => console.error('Failed to close test migration connection', error)) }
    try {
      await migrationClient.connect()
      setupAbort.signal.throwIfAborted()
      setupAbort.signal.addEventListener('abort', cancelMigration, { once: true })
      const child = await checkDatabase(migrationClient, name)
      assert.equal(child.oid, entry.oid)
      assert.equal(child.started, parent.started)
      setupAbort.signal.throwIfAborted()
      await runMigrations({ dbClient: migrationClient, dir: 'migrations', migrationsTable: 'pgmigrations',
        schema: 'public', direction: 'up', checkOrder: true, singleTransaction: true, verbose: false })
    } finally {
      setupAbort.signal.removeEventListener('abort', cancelMigration)
      await closeMigration()
    }

    setupAbort.signal.throwIfAborted()
    app = await buildApp({ env: 'test', databaseUrl: databaseUrlForSuite, redisUrl: null, corsOrigins: [], policyVersion,
      jwtAccessSecret: access, jwtRefreshSecret: refresh, weddingArchiveDays: 30 }, [], { tillyModel: null })
    setupAbort.signal.throwIfAborted()
    await app.ready()
    const db = app.db!
    const live = await checkDatabase(db, name)
    assert.equal(live.oid, entry.oid)
    assert.equal(live.started, parent.started)
    setupAbort.signal.throwIfAborted()
    verifiedDb = db
  }

  beforeAll(() => {
    setup = prepareSuite()
    return setup
  })
  afterEach(async () => {
    if (!verifiedDb) return
    await verifiedDb.query('delete from otp_codes where id=any($1::uuid[])', [codes])
    await verifiedDb.query('delete from weddings where id=any($1::uuid[])', [weddings])
    await verifiedDb.query('delete from users where id=any($1::uuid[])', [users])
    users.length = weddings.length = codes.length = 0
  })
  afterAll(async () => {
    // Vitest can fail a timed-out hook while its callback is still running.
    setupAbort.abort()
    await setup?.catch(() => undefined)
    try {
      await app?.close()
      if (!admin || !ownedDatabase) return
      const client = admin
      const { name, oid } = ownedDatabase
      await vi.waitFor(async () => {
        assert.equal((await client.query('select 1 from pg_stat_activity where datid=$1::oid limit 1', [oid])).rowCount, 0)
      }, { interval: 100, timeout: 15000 })
      assert.deepEqual(await readCatalog(client, name), { oid, owner: 'codex_test' })
      await client.query(`drop database "${name}"`)
      assert.equal(await readCatalog(client, name), undefined)
      process.stdout.write(`SAFE_DEAL_ERASURE_DATABASE_REMOVED ${JSON.stringify(ownedDatabase)}\n`)
    } finally {
      await admin?.end()
    }
  })

  async function runSweep(job: typeof eraseDeletedUsers | typeof purgeArchivedWeddings) {
    const errors = vi.spyOn(app.log, 'error')
    try {
      const count = await job(app)
      const failure = errors.mock.calls[0]?.[0] as { err: unknown } | undefined
      if (failure) throw failure.err
      return count
    } finally {
      errors.mockRestore()
    }
  }

  // Synthetic persisted state only. No provider, credentials, transfer or SMS.
  async function seed(count = 1, withSettlement = true) {
    const prefix = '+79' + randomInt(100000, 1000000)
    const people = Array.from({ length: count }, (_, i) => ({
      id: randomUUID(), phone: prefix + String(i).padStart(3, '0'), wedding: randomUUID(),
    }))
    const ids = people.map(p => p.id), owned = people.map(p => p.wedding)
    await app.db!.tx(async c => {
      await c.query('insert into users(id,phone) select * from unnest($1::uuid[],$2::text[])', [ids, people.map(p => p.phone)])
      await c.query(`insert into weddings(id,owner_id,title,date,tz,invite_code)
        select w,u,'Synthetic retention','2027-08-12','Europe/Moscow',w::text from unnest($1::uuid[],$2::uuid[]) a(w,u)`, [owned, ids])
      await c.query(`insert into wedding_members(wedding_id,user_id,role)
        select id,owner_id,'couple' from weddings where id=any($1::uuid[])`, [owned])
      await c.query(`insert into slots(id,wedding_id,category_id,label)
        select gen_random_uuid(),id,'photo','Photo' from weddings where id=any($1::uuid[])`, [owned])
      await c.query(`insert into deals(id,wedding_id,slot_id,external_name,state,price)
        select gen_random_uuid(),wedding_id,id,'Synthetic','booked',100 from slots where wedding_id=any($1::uuid[])`, [owned])
      await c.query(`insert into deal_terms_versions(id,wedding_id,deal_id,version,source_order_version,source_fingerprint,
          canonical_payload,snapshot,digest,published_side)
        select gen_random_uuid(),wedding_id,id,1,1,repeat('a',64),'{}','{}',encode(sha256(convert_to('{}','UTF8')),'hex'),'customer'
        from deals where wedding_id=any($1::uuid[])`, [owned])
      if (!withSettlement) return
      await c.query(`insert into vendor_safe_deals(deal_id,wedding_id,terms_id,provider_scope,amount_minor,planned_delivery_at,
          phase,provider_deal_id,provider_expires_at,provider_payment_id,buyer_id,reviewer_id)
        select t.deal_id,w.id,t.id,repeat('b',64),100,now(),'payment_pending',t.id::text,now()-interval '1 hour',
          t.deal_id::text,w.owner_id,w.owner_id from deal_terms_versions t join weddings w on w.id=t.wedding_id
        where w.id=any($1::uuid[])`, [owned])
      await c.query(`insert into vendor_safe_deal_operations(deal_id,kind,operation_id,amount_minor,result,provider_id)
        select deal_id,'payment',gen_random_uuid(),100,'pending',provider_payment_id
        from vendor_safe_deals where wedding_id=any($1::uuid[])`, [owned])
    })
    users.push(...ids); weddings.push(...owned)
    return people
  }

  async function guardSweeps() {
    const foreign = await app.db!.query(`select 1 from users where deleted_at<=now()-interval '30 days' and not (id=any($1::uuid[]))
      union all select 1 from weddings where cancelled_at is not null and archived_at<now()-interval '30 days' and not (id=any($2::uuid[]))
      union all select 1 from idempotency_keys where created_at<now()-interval '1 day' limit 1`, [users,weddings])
    expect(foreign.rows).toEqual([])
  }
  const evidence = async (wedding: string) => (await app.db!.query(`select s.phase,s.provider_deal_id,s.provider_payment_id,
    o.operation_id,o.provider_id,o.result from vendor_safe_deals s join vendor_safe_deal_operations o using(deal_id)
    where s.wedding_id=$1`, [wedding])).rows

  it('withdraws consent immediately, refuses stale login and later erases a settled owner', async () => {
    const f = (await seed())[0]!, sid = randomUUID(), code = '1234', otp = randomUUID()
    await app.db!.query('insert into sessions(id,user_id,refresh_hash) values($1,$2,$3)', [sid,f.id,randomUUID()])
    await app.db!.query('insert into consents(id,user_id,policy_version,adult) values($1,$2,$3,true)', [randomUUID(),f.id,policyVersion])
    const before = await evidence(f.wedding)
    expect(before).toHaveLength(1)
    const headers = { authorization: 'Bearer ' + await signAccessToken(access, { sub: f.id, sid }) }
    expect((await app.inject({ method: 'DELETE', url: '/users/me/consent', headers })).statusCode).toBe(204)
    expect((await app.db!.query(`select 1 from consents c join sessions s using(user_id) join users u on u.id=c.user_id
      where u.id=$1 and withdrawn_at is not null and s.revoked_at is not null and deleted_at is not null`, [f.id])).rowCount).toBe(1)
    await app.db!.query("update users set deleted_at=now()-interval '31 days' where id=$1", [f.id])
    await guardSweeps()
    expect(await runSweep(eraseDeletedUsers)).toBe(0)
    await app.db!.query(`insert into otp_codes(id,phone,code_hash,expires_at,ip)
      values($1,$2,$3,now()+interval '5 minutes','127.0.0.1')`, [otp,f.phone,hashCode(refresh,f.phone,code)])
    codes.push(otp)
    const response = await app.inject({ method: 'POST', url: '/auth/otp/verify', payload: { phone: f.phone, code } })
    expect(response.statusCode).toBe(401)
    expect(response.json().error.message).toContain('поддержку')
    expect((await app.db!.query('select id from users where phone=$1 and deleted_at is not null', [f.phone])).rows).toEqual([{ id: f.id }])
    expect(await evidence(f.wedding)).toEqual(before)
    await app.db!.query("update vendor_safe_deal_operations set result='canceled' where operation_id=$1", [before[0]!.operation_id])
    await app.db!.query("update vendor_safe_deals set phase='payment_canceled' where wedding_id=$1", [f.wedding])
    expect(await runSweep(eraseDeletedUsers)).toBe(1)
    expect((await app.db!.query('select id from users where id=$1', [f.id])).rowCount).toBe(0)
    expect(await evidence(f.wedding)).toEqual([])
  })

  it.each([false, true])('preserves settlement through an eligible partner, soft deleted = %s', async deleted => {
    const f = (await seed())[0]!, partner = randomUUID()
    await app.db!.query(`insert into users(id,phone,deleted_at) values($1,$2,case when $3 then now()-interval '29 days' end)`,
      [partner, '+79' + randomInt(100000000,1000000000), deleted])
    users.push(partner)
    await app.db!.query("insert into wedding_members(wedding_id,user_id,role) values($1,$2,'couple')", [f.wedding, partner])
    const before = await evidence(f.wedding)
    await guardSweeps()
    expect(await app.db!.tx(c => eraseUser(c,f.id))).toBe(true)
    expect((await app.db!.query('select owner_id from weddings where id=$1', [f.wedding])).rows).toEqual([{ owner_id: partner }])
    expect(await evidence(f.wedding)).toEqual(before)
  })

  it('does not retain an unpaid checkout when only the provider deal was created', async () => {
    const batch = await seed(2, false), owner = batch[0]!, archive = batch[1]!
    await app.db!.query(`insert into vendor_safe_deals(deal_id,wedding_id,terms_id,provider_scope,amount_minor,
        planned_delivery_at,phase,provider_deal_id,provider_expires_at,buyer_id)
      select t.deal_id,t.wedding_id,t.id,repeat('b',64),100,now(),'unpaid',t.id::text,now()+interval '1 day',w.owner_id
      from deal_terms_versions t join weddings w on w.id=t.wedding_id where w.id=any($1::uuid[])`, [weddings])
    await app.db!.query(`insert into vendor_safe_deal_operations(deal_id,kind,operation_id,result,provider_id)
      select deal_id,'deal',gen_random_uuid(),'succeeded',provider_deal_id
      from vendor_safe_deals where wedding_id=any($1::uuid[])`, [weddings])
    await app.db!.query("update users set deleted_at=now()-interval '31 days' where id=$1", [owner.id])
    await app.db!.query("update weddings set archived_at=now()-interval '31 days',cancelled_at=now()-interval '32 days' where id=$1", [archive.wedding])
    await guardSweeps()
    expect(await runSweep(eraseDeletedUsers)).toBe(1)
    expect(await runSweep(purgeArchivedWeddings)).toBe(1)
    expect((await app.db!.query('select id from weddings where id=any($1::uuid[])', [weddings])).rowCount).toBe(0)
  })

  it.each(['account', 'archive'])('rechecks %s erasure after waiting for a checkout to commit', async kind => {
    const f = (await seed(1, false))[0]!
    if (kind === 'account') await app.db!.query("update users set deleted_at=now()-interval '31 days' where id=$1", [f.id])
    else await app.db!.query("update weddings set archived_at=now()-interval '31 days',cancelled_at=now()-interval '32 days' where id=$1", [f.wedding])
    await guardSweeps()
    const errors = vi.spyOn(app.log, 'error')
    let sweep: Promise<number> | undefined
    try {
      await app.db!.tx(async c => {
        await c.query('select id from weddings where id=$1 for update', [f.wedding])
        await c.query(`insert into vendor_safe_deals(deal_id,wedding_id,terms_id,provider_scope,amount_minor,planned_delivery_at,
            phase,provider_deal_id,provider_expires_at)
          select deal_id,wedding_id,id,repeat('b',64),100,now(),'unpaid',id::text,now()+interval '1 day'
          from deal_terms_versions where wedding_id=$1`, [f.wedding])
        await c.query(`insert into vendor_safe_deal_operations(deal_id,kind,operation_id,amount_minor)
          select deal_id,'payment',gen_random_uuid(),100 from vendor_safe_deals where wedding_id=$1`, [f.wedding])
        sweep = kind === 'account' ? eraseDeletedUsers(app) : purgeArchivedWeddings(app)
        const deadline = Date.now() + 5000
        while (!(await c.query(`select 1 from pg_stat_activity where datname=current_database()
          and pg_backend_pid()=any(pg_blocking_pids(pid))`)).rowCount) {
          if (Date.now() >= deadline) throw new Error('Expected erasure to wait for the wedding lock')
          await c.query('select pg_stat_clear_snapshot()')
          await new Promise(resolve => setTimeout(resolve, 15))
        }
      })
      expect(await sweep).toBe(0)
      expect(errors).not.toHaveBeenCalled()
      expect(await evidence(f.wedding)).toMatchObject([{ phase: 'unpaid', result: 'unconfirmed' }])
    } finally {
      errors.mockRestore()
      await sweep
    }
  }, 15000)

  it('skips a full page of held accounts and archives and reclaims the next eligible item', async () => {
    const batch = await seed(102), account = batch[100]!, archive = batch[101]!
    await app.db!.query(`update users set deleted_at=now()-interval '45 days' where id=any($1::uuid[])`, [batch.slice(0,100).map(p => p.id)])
    await app.db!.query(`update users set deleted_at=now()-interval '31 days' where id=$1`, [account.id])
    await app.db!.query(`update weddings set cancelled_at=now()-interval '50 days',
      archived_at=now()-case when id=$2 then interval '31 days' else interval '45 days' end where id=any($1::uuid[]) and id<>$3`,
    [batch.map(p => p.wedding),archive.wedding,account.wedding])
    await app.db!.query(`update vendor_safe_deal_operations set result='succeeded'
      where deal_id in(select deal_id from vendor_safe_deals where wedding_id in ($1,$2))`, [account.wedding,archive.wedding])
    await app.db!.query(`update vendor_safe_deals set phase=case when wedding_id=$1 then 'paid_out' else 'refunded' end
      where wedding_id in ($1,$2)`, [account.wedding,archive.wedding])
    await guardSweeps()
    expect(await runSweep(eraseDeletedUsers)).toBe(1)
    expect(await runSweep(purgeArchivedWeddings)).toBe(1)
    expect((await app.db!.query('select id from weddings where id=any($1::uuid[]) order by id', [batch.map(p => p.wedding)])).rows)
      .toEqual(batch.slice(0,100).map(p => p.wedding).sort().map(id => ({ id })))
  }, 30000)
})
