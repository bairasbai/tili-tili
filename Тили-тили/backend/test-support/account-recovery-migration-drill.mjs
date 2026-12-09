import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'

export const ACCOUNT_RECOVERY_LATEST = 1765690000000
export const ACCOUNT_RECOVERY_MIGRATION = '1765690000000_account_recovery'
export const ACCOUNT_RECOVERY_QUEUE_LATEST = 1765720000000
export const ACCOUNT_RECOVERY_QUEUE_MIGRATION = '1765720000000_account_recovery_request_queue'

export async function runAccountRecoveryCycle({ snapshot, migrate, assertJournal, manifest, write, db }) {
  const before = await snapshot()
  await migrate('up', ACCOUNT_RECOVERY_LATEST)
  const installed = await snapshot()
  const tables = ['account_recovery_settings', 'account_recovery_challenges', 'account_recovery_limits', 'account_recovery_mail']
  for (const table of tables) assert.deepEqual(installed.data[table], [])
  for (const [table, rows] of Object.entries(before.data)) {
    const after = table === 'pgmigrations'
      ? installed.data.pgmigrations.filter(row => row.name !== ACCOUNT_RECOVERY_MIGRATION)
      : installed.data[table]
    assert.deepEqual(after, rows, 'Account recovery changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= ACCOUNT_RECOVERY_LATEST).map(row => row.name))
  await migrate('up', ACCOUNT_RECOVERY_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', ACCOUNT_RECOVERY_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', ACCOUNT_RECOVERY_LATEST)

  const owner = randomUUID(), other = randomUUID(), session = randomUUID(), otherSession = randomUUID()
  const challenge = randomUUID(), delivery = randomUUID()
  const address = 'recovery-fixture@example.invalid'
  const hash = value => createHash('sha256').update(value).digest('hex')
  await write(`insert into users(id,phone,email)
    values ($1,'+15550004591',null), ($2,'+15550004592',$3)`, [owner, other, address])
  await write('insert into sessions(id,user_id,refresh_hash) values ($1,$2,$3),($4,$5,$6)',
    [session, owner, hash(session), otherSession, other, hash(otherSession)])
  await write(`insert into account_recovery_settings(user_id,revision,verified_email,verified_at,recovery_key_hash)
    values ($1,1,$2,statement_timestamp(),$3),($4,0,null,null,null)`, [owner, address, hash(owner), other])
  await assert.rejects(() => write(`update account_recovery_settings set verified_email=$2, verified_at=statement_timestamp()
    where user_id=$1`, [other, address.toUpperCase()]), { code: '23505' })

  const attempt = `insert into account_recovery_challenges(id,user_id,revision,purpose,origin_session_id,email,phone,expires_at)
    values ($1,$2,1,'configure',$3,$4,'+15550004591',statement_timestamp()+interval '10 minutes')`
  await assert.rejects(() => write(attempt, [challenge, owner, otherSession, address]), { code: '23503' })
  await write(attempt, [challenge, owner, session, address])
  await assert.rejects(() => write('update account_recovery_challenges set expires_at=issued_at where id=$1', [challenge]),
    { code: '23514' })
  await assert.rejects(() => write(`update account_recovery_challenges
    set sms_code_hash=$2,sms_expires_at=expires_at+interval '1 second' where id=$1`, [challenge, hash(session)]),
  { code: '23514' })
  await write('update account_recovery_challenges set sms_code_hash=$2,sms_expires_at=expires_at where id=$1',
    [challenge, hash(session)])
  const mail = `insert into account_recovery_mail(id,user_id,revision,kind,recipient,challenge_id,expires_at)
    values ($1,$2,1,'challenge_link',$3,$4,statement_timestamp()+interval '10 minutes')`
  await assert.rejects(() => write(mail, [delivery, other, address, challenge]), { code: '23503' })
  await assert.rejects(() => write(mail, [delivery, owner, 'other@example.invalid', challenge]), { code: '23503' })
  await write(mail, [delivery, owner, address, challenge])
  await assert.rejects(() => write('update account_recovery_mail set revision=2 where id=$1', [delivery]), { code: '23503' })
  await assert.rejects(() => write('update account_recovery_mail set expires_at=available_at where id=$1', [delivery]),
    { code: '23514' })
  const limit = `insert into account_recovery_limits(bucket,subject_hash,user_id,window_start,expires_at,attempts)
    values ($1,$2,$3,statement_timestamp(),statement_timestamp()+interval '10 minutes',1)`
  await write(limit, ['mail_address', hash(address), null])
  await write(limit, ['account_verify', hash(owner), owner])
  await assert.rejects(() => write('update account_recovery_limits set expires_at=window_start where user_id=$1', [owner]),
    { code: '23514' })
  const populated = await snapshot()
  await migrate('down', ACCOUNT_RECOVERY_MIGRATION, 'account recovery state exists', true)
  assert.deepEqual(await snapshot(), populated)

  await write('delete from users where id=$1', [owner])
  for (const table of tables) {
    assert.equal((await db.query(`select 1 from ${table} where user_id=$1`, [owner])).rowCount, 0)
  }
  assert.equal((await db.query('select 1 from account_recovery_settings where user_id=$1', [other])).rowCount, 1)
  assert.equal((await db.query('select 1 from account_recovery_limits where subject_hash=$1 and user_id is null',
    [hash(address)])).rowCount, 1)
}

export async function runAccountRecoveryQueueCycle({ snapshot, migrate, assertJournal, manifest, write }) {
  const before = await snapshot()
  await migrate('up', ACCOUNT_RECOVERY_QUEUE_LATEST)
  const installed = await snapshot()
  assert.deepEqual(installed.data.account_recovery_requests, [])
  for (const [table, rows] of Object.entries(before.data)) {
    let after = installed.data[table]
    if (table === 'pgmigrations') after = after.filter(row => row.name !== ACCOUNT_RECOVERY_QUEUE_MIGRATION)
    if (table === 'account_recovery_settings') {
      after = after.map(({ binding_xid: bindingXid, ...row }) => {
        assert(bindingXid != null)
        return row
      })
    }
    assert.deepEqual(after, rows, 'Recovery request queue changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= ACCOUNT_RECOVERY_QUEUE_LATEST).map(row => row.name))
  await migrate('up', ACCOUNT_RECOVERY_QUEUE_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', ACCOUNT_RECOVERY_QUEUE_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', ACCOUNT_RECOVERY_QUEUE_LATEST)

  const id = randomUUID()
  await write('insert into account_recovery_requests (id,sealed_email) values ($1,$2)', [id, Buffer.alloc(32)])
  const populated = await snapshot()
  await migrate('down', ACCOUNT_RECOVERY_QUEUE_MIGRATION, 'account recovery request queue is not empty', true)
  assert.deepEqual(await snapshot(), populated)
  await write('delete from account_recovery_requests where id=$1', [id])
}
