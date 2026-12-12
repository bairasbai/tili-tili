import type { Db, Queryable } from '../plugins/db.js'
import { conflict, notFound, quotaExceeded } from '../errors.js'
import { photoOccupiesQuota } from './portfolio.js'

export interface VerificationMediaScope {
  vendorId: string
  authorId: string
  assertCurrent(q?: Queryable, write?: boolean): Promise<void>
}

export function withVerificationOwner<T>(db: Db, scope: VerificationMediaScope, write: boolean,
  action: (q: Queryable) => Promise<T>): Promise<T> {
  return db.tx(async q => {
    await scope.assertCurrent(q, write)
    return action(q)
  })
}

// Called after acquiring the upload lock. Submission must lock the same upload before binding it.
export async function assertVerificationDraft(q: Queryable, id: string): Promise<void> {
  const bound = await q.query('select 1 from vendor_verifications where verification_upload_id=$1', [id])
  if (bound.rowCount) throw notFound('Черновик не найден')
  const expired = await q.query(`select 1 from media_uploads where id=$1 and state='ready'
    and ready_at+interval '24 hours'<=clock_timestamp()`, [id])
  if (expired.rowCount) throw conflict('media_upload_expired', 'Срок черновика истёк')
}

export async function assertVerificationQuota(q: Queryable, scope: VerificationMediaScope): Promise<void> {
  const usage = (await q.query<{ drafts: number; total: number }>(`select count(*) filter(where
    (a.state='ready' and a.ready_at+interval '24 hours'>clock_timestamp())
    or (a.state in ('pending','processing','failed') and a.expires_at>clock_timestamp()))::int drafts,
    count(*) filter(where ${photoOccupiesQuota})::int total from media_uploads a
    where a.verification_vendor_id=$1 and a.verification_author_id=$2 and not exists
    (select 1 from vendor_verifications v where v.verification_upload_id=a.id)`, [scope.vendorId, scope.authorId])).rows[0]!
  if (usage.drafts >= 5 || usage.total >= 20) {
    throw quotaExceeded('verification_upload_limit', 'Достигнут лимит черновиков с учётом ожидающих очистки')
  }
}
