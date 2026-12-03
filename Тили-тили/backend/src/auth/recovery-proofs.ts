import { createHmac } from 'node:crypto'

export function setupHash(secret: string, scope: string, value: string): string {
  return createHmac('sha256', secret).update(`tili/recovery/setup/1/${scope}\0${value}`).digest('hex')
}

/** The dispatcher reconstructs the proof without storing it in the queue. */
export function setupEmailProof(secret: string, attemptId: string): string {
  return setupHash(secret, 'email-link', attemptId)
}

export function recoveryHash(secret: string, scope: string, value: string): string {
  return createHmac('sha256', secret).update(`tili/recovery/restore/1/${scope}\0${value}`).digest('hex')
}

export function recoveryEmailProof(secret: string, attemptId: string): string {
  return recoveryHash(secret, 'email-link', attemptId)
}
