import { randomInt, randomUUID } from 'node:crypto'
import type { FastifyInstance, InjectOptions } from 'fastify'
import type { QueryResultRow } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { signAccessToken } from '../src/auth/tokens.js'
import type { Queryable } from '../src/plugins/db.js'

const DATABASE = process.env.TEST_DATABASE_URL
const SECRET = 'audit-remediation-access-only'.repeat(3)
const POLICY = '2026-09-02'
const EXPORT = '/users/me/export'
const CONSENT = '/users/me/consent'

interface Actor { id: string; sessionId: string; headers: { authorization: string } }
type QueryHook = (sql: string, values?: readonly unknown[]) => Promise<void> | void

describe.skipIf(!DATABASE)('invitation issuance, consent and export on PostgreSQL', () => {
  let app: FastifyInstance
  let beforeQuery: QueryHook | undefined
  let afterQuery: QueryHook | undefined
  const users: string[] = []
  const weddings: string[] = []

  beforeAll(async () => {
    app = await buildApp({
      env: 'test', databaseUrl: DATABASE!, redisUrl: null, sentryDsn: null, corsOrigins: [],
      jwtAccessSecret: SECRET, jwtRefreshSecret: 'audit-remediation-refresh-only'.repeat(3), policyVersion: POLICY,
    })
    await app.ready()
    const db = app.db!
    const { query, tx } = db
    const observe = (run: Queryable['query']): Queryable['query'] =>
      async <T extends QueryResultRow>(sql: string, values?: readonly unknown[]) => {
        await beforeQuery?.(sql, values)
        const result = await run<T>(sql, values)
        await afterQuery?.(sql, values)
        return result
      }
    db.query = observe(query)
    db.tx = action => tx(client => action({ query: observe(client.query) }))
  })

  afterEach(() => {
    beforeQuery = undefined
    afterQuery = undefined
  })

  afterAll(async () => {
    if (!app) return
    try {
      const db = app.db!
      await db.query('delete from weddings where id=any($1::uuid[])', [weddings])
      // The audit is append-only, including synthetic test actors.
      await db.query('delete from users where id=any($1::uuid[])', [users])
    } finally {
      await app.close()
    }
  })

  async function user(consented = true): Promise<Actor> {
    const id = randomUUID(), sessionId = randomUUID()
    users.push(id)
    await app.db!.query('insert into users(id,phone,name) values($1,$2,$3)',
      [id, '+79' + randomInt(100_000_000, 1_000_000_000), 'Synthetic export actor'])
    await app.db!.query('insert into sessions(id,user_id,refresh_hash) values($1,$2,$3)', [sessionId, id, randomUUID()])
    if (consented) await app.db!.query('insert into consents(id,user_id,policy_version,adult) values($1,$2,$3,true)', [randomUUID(), id, POLICY])
    return { id, sessionId, headers: { authorization: 'Bearer ' + await signAccessToken(SECRET, { sub: id, sid: sessionId }) } }
  }

  async function team() {
    const owner = await user(), partner = await user(), weddingId = randomUUID()
    weddings.push(weddingId)
    const db = app.db!
    await db.query('insert into weddings(id,owner_id,title,invite_code) values($1,$2,$3,$4)',
      [weddingId, owner.id, 'Synthetic export wedding', randomUUID()])
    await db.query("insert into wedding_members(wedding_id,user_id,role) values($1,$2,'couple'),($1,$3,'couple')",
      [weddingId, owner.id, partner.id])
    return { owner, partner, weddingId, teamPath: '/weddings/' + weddingId }
  }

  const call = (actor: Actor, method: InjectOptions['method'], url: string, payload?: Record<string, unknown>) =>
    app.inject({ method, url, headers: actor.headers, ...(payload ? { payload } : {}) })
  const consent = (actor: Actor) => call(actor, 'POST', CONSENT, { policyVersion: POLICY, adult: true })
  const invitePath = (code: string) => '/invites/' + encodeURIComponent(code)
  async function invite(actor: Actor, teamPath: string, role: 'helper' | 'couple', label: string) {
    const response = await call(actor, 'POST', teamPath + '/invites', { role, label })
    expect(response.statusCode, response.body).toBe(201)
    return response.json<{ code: string }>().code
  }
  function pauseAfter(match: (sql: string, values?: readonly unknown[]) => boolean) {
    const reached = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    afterQuery = async (sql, values) => {
      if (!match(sql, values)) return
      afterQuery = undefined
      reached.resolve()
      await resume.promise
    }
    return { reached: reached.promise, resume: resume.resolve }
  }

  it.each(['demotion', 'removal'] as const)('revokes an issuer’s unused invites in the membership %s', async change => {
    const { owner, partner, weddingId, teamPath } = await team()
    const label = 'Synthetic previous authority'
    const issued = await invite(partner, teamPath, 'couple', label)
    const otherPartnerInvite = await invite(owner, teamPath, 'helper', 'Other issuer')
    const membership = teamPath + '/members/' + partner.id
    const changed = change === 'demotion'
      ? await call(owner, 'PATCH', membership, { role: 'helper' })
      : await call(owner, 'DELETE', membership)
    expect(changed.statusCode, changed.body).toBe(change === 'demotion' ? 200 : 204)
    const stored = (await app.db!.query('select accepted_at,revoked_at from invites where code=$1 and wedding_id=$2', [issued, weddingId])).rows[0]
    expect(stored).toMatchObject({ accepted_at: null, revoked_at: expect.any(Date) })
    expect((await app.inject({ method: 'GET', url: invitePath(issued) })).statusCode).toBe(410)
    expect((await app.inject({ method: 'GET', url: invitePath(otherPartnerInvite) })).statusCode).toBe(200)

    const exported = await call(partner, 'GET', EXPORT)
    expect(exported.statusCode, exported.body).toBe(200)
    expect(exported.json().invites).toContainEqual(expect.objectContaining({ role: 'couple', label }))
    expect(exported.json().invites.find((row: { label: string }) => row.label === label)).not.toHaveProperty('code')

    const current = await invite(owner, teamPath, 'couple', 'Synthetic current authority')
    const accepted = await call(partner, 'POST', invitePath(current) + '/accept')
    expect(accepted.statusCode, accepted.body).toBe(200)
    expect(accepted.json()).toMatchObject({ weddingId, role: 'couple' })
    expect((await app.inject({ method: 'GET', url: invitePath(issued) })).statusCode).toBe(410)
  })

  it('does not redeem an invitation after its issuer loses authority during the request', async () => {
    const { owner, partner, weddingId, teamPath } = await team()
    const recipient = await user()
    const issued = await invite(partner, teamPath, 'couple', 'Synthetic pending acceptance')
    const pause = pauseAfter((sql, values) => sql.includes('select wedding_id from invites') && values?.[0] === issued)
    const acceptance = call(recipient, 'POST', invitePath(issued) + '/accept')
    try {
      await Promise.race([pause.reached, acceptance.then(() => { throw new Error('Invitation acceptance did not reach its initial read') })])
      const changed = await call(owner, 'PATCH', teamPath + '/members/' + partner.id, { role: 'helper' })
      expect(changed.statusCode, changed.body).toBe(200)
    } finally {
      pause.resume()
    }
    expect((await acceptance).statusCode).toBe(410)
    expect((await app.db!.query('select role from wedding_members where wedding_id=$1 and user_id=$2', [weddingId, recipient.id])).rows).toEqual([])
  })

  it('rejects creation that passed the route check before its issuer lost authority', async () => {
    const { owner, partner, weddingId, teamPath } = await team()
    const pause = pauseAfter((sql, values) => sql.includes('select m.role from wedding_members m') && values?.[1] === partner.id)
    const issuance = call(partner, 'POST', teamPath + '/invites', { role: 'couple' })
    try {
      await Promise.race([pause.reached, issuance.then(() => { throw new Error('Issuance did not reach its initial role read') })])
      const changed = await call(owner, 'PATCH', teamPath + '/members/' + partner.id, { role: 'helper' })
      expect(changed.statusCode, changed.body).toBe(200)
    } finally {
      pause.resume()
    }
    expect((await issuance).statusCode).toBe(403)
    expect((await app.db!.query('select code from invites where wedding_id=$1 and created_by=$2', [weddingId, partner.id])).rows).toEqual([])
  })

  it('retires a legacy invite when a previous issuer regains the couple role', async () => {
    const { owner, partner, teamPath } = await team()
    const membership = teamPath + '/members/' + partner.id
    const previous = await invite(partner, teamPath, 'couple', 'Synthetic legacy authority')
    expect((await call(owner, 'PATCH', membership, { role: 'helper' })).statusCode).toBe(200)
    // A retained row from before the transactional revocation rule.
    await app.db!.query('update invites set revoked_at=null where code=$1', [previous])
    expect((await app.inject({ method: 'GET', url: invitePath(previous) })).statusCode).toBe(410)
    const current = await invite(owner, teamPath, 'couple', 'Synthetic replacement authority')
    expect((await call(partner, 'POST', invitePath(current) + '/accept')).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: invitePath(previous) })).statusCode).toBe(410)
  })

  it('does not persist the consent when writing its audit fails', async () => {
    const actor = await user(false)
    beforeQuery = (sql, values) => {
      if (sql.includes("'consent.given'") && values?.[0] === actor.id) throw new Error('Synthetic audit write failure')
    }
    const rejected = await consent(actor)
    expect(rejected.statusCode).toBe(500)
    expect((await app.db!.query('select id from consents where user_id=$1', [actor.id])).rows).toEqual([])
    beforeQuery = undefined
    expect((await consent(actor)).statusCode).toBe(201)
    expect((await app.db!.query('select id from consents where user_id=$1', [actor.id])).rowCount).toBe(1)
    expect((await app.db!.query("select id from audit_log where actor_id=$1 and action='consent.given'", [actor.id])).rowCount).toBe(1)
  })

  it('does not sign consent after an in-flight caller withdraws it', async () => {
    const actor = await user()
    const pause = pauseAfter((sql, values) => sql.includes('from sessions s join users') && values?.[0] === actor.sessionId)
    const signing = consent(actor)
    try {
      await Promise.race([pause.reached, signing.then(() => { throw new Error('Consent did not reach its session read') })])
      const withdrawn = await call(actor, 'DELETE', CONSENT)
      expect(withdrawn.statusCode, withdrawn.body).toBe(204)
    } finally {
      pause.resume()
    }
    expect((await signing).statusCode).toBe(401)
    expect((await app.db!.query('select id from consents where user_id=$1 and withdrawn_at is null', [actor.id])).rows).toEqual([])
    expect((await app.db!.query("select id from audit_log where actor_id=$1 and action='consent.given'", [actor.id])).rows).toEqual([])
  })

  it('uses a single export snapshot when the team and finances change concurrently', async () => {
    const { owner, partner, weddingId, teamPath } = await team()
    const writeBudget = (title: string) => app.db!.query(
      "insert into budget_items(id,wedding_id,title,category_id,amount) values($1,$2,$3,'venue',1000)",
      [randomUUID(), weddingId, title],
    )
    await writeBudget('Before snapshot')
    const pause = pauseAfter((sql, values) => sql.includes('w.budget_total::text as budget_total') && values?.[0] === partner.id)
    const exporting = call(partner, 'GET', EXPORT)
    let demoting: ReturnType<typeof call> | undefined
    try {
      await Promise.race([pause.reached, exporting.then(() => { throw new Error('Export did not reach its wedding read') })])
      // Simulate a data source outside the membership transaction updating the budget.
      await writeBudget('After snapshot')
      const mutationStarted = Promise.withResolvers<void>()
      beforeQuery = sql => { if (sql.includes('legacy_calendar_bounds_prepare_scope')) mutationStarted.resolve() }
      demoting = call(owner, 'PATCH', teamPath + '/members/' + partner.id, { role: 'helper' })
      await Promise.race([mutationStarted.promise, demoting.then(() => { throw new Error('Demotion did not reach its wedding lock') })])
    } finally {
      pause.resume()
    }
    const exported = await exporting
    expect(exported.statusCode, exported.body).toBe(200)
    expect(exported.headers['cache-control']).toBe('no-store')
    expect(exported.json().budget.map((row: { title: string }) => row.title)).toEqual(['Before snapshot'])
    const changed = (await demoting)!
    expect(changed.statusCode, changed.body).toBe(200)
    const later = await call(partner, 'GET', EXPORT)
    expect(later.statusCode, later.body).toBe(200)
    expect(later.json().weddings[0]).toMatchObject({ id: weddingId, role: 'helper' })
    expect(later.json().budget).toEqual([])
  })

  it('requires a new export if a role change commits while the snapshot waits for its wedding lock', async () => {
    const { owner, partner, teamPath } = await team()
    const pause = pauseAfter((sql, values) => sql.includes('update wedding_members m set role') && values?.[1] === partner.id)
    const demotion = call(owner, 'PATCH', teamPath + '/members/' + partner.id, { role: 'helper' })
    let exporting: ReturnType<typeof call> | undefined
    try {
      await Promise.race([pause.reached, demotion.then(() => { throw new Error('Demotion did not reach its membership write') })])
      exporting = call(partner, 'GET', EXPORT)
      await expect.poll(async () => (await app.db!.query(`select 1 from pg_stat_activity
        where datname=current_database() and wait_event_type='Lock'
          and query like 'select w.id from weddings w where w.id in (%'`)).rowCount).toBe(1)
    } finally {
      pause.resume()
    }
    expect((await demotion).statusCode).toBe(200)
    const rejected = (await exporting)!
    expect(rejected.statusCode, rejected.body).toBe(409)
    expect(rejected.json().error.code).toBe('export_scope_changed')
    const retried = await call(partner, 'GET', EXPORT)
    expect(retried.statusCode, retried.body).toBe(200)
    expect(retried.json().weddings[0].role).toBe('helper')
    expect(retried.json().budget).toEqual([])
  })
})
