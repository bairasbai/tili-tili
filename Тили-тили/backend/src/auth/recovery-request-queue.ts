import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { recoveryHash } from './recovery-proofs.js'
import type { Queryable } from '../plugins/db.js'
import { uuidv7 } from '../ids.js'

const NONCE_BYTES = 12
const TAG_BYTES = 16
const key = (secret: string) => Buffer.from(recoveryHash(secret, 'request-queue', 'email-encryption'), 'hex')

export async function enqueueRecoveryRequest(db: Queryable, secret: string, email: string) {
  const id = uuidv7()
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key(secret), nonce)
  cipher.setAAD(Buffer.from(id))
  const body = Buffer.concat([cipher.update(email, 'utf8'), cipher.final()])
  const sealed = Buffer.concat([nonce, cipher.getAuthTag(), body])
  await db.query('insert into account_recovery_requests (id, sealed_email) values ($1, $2)', [id, sealed])
}

export function readRecoveryRequest(secret: string, id: string, sealed: Buffer): string | null {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(secret), sealed.subarray(0, NONCE_BYTES))
    decipher.setAAD(Buffer.from(id))
    decipher.setAuthTag(sealed.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES))
    return Buffer.concat([decipher.update(sealed.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}
