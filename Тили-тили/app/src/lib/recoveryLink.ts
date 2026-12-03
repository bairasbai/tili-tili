export interface RecoveryLink {
  attemptId: string
  emailProof: string
}

const ATTEMPT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const PROOF = /^[0-9a-f]{64}$/

// Browser memory only. Undefined means an ordinary visit and null a malformed link.
let pending: RecoveryLink | null | undefined

export function captureRecoveryLink(fragment: string): boolean {
  const params = new URLSearchParams(fragment.replace(/^#/, ''))
  if (!params.has('recovery')) return false
  const ids = params.getAll('recovery')
  const proofs = params.getAll('proof')
  const [attemptId] = ids
  const [emailProof] = proofs
  pending = !params.has('recoverySetup') && ids.length === 1 && proofs.length === 1
    && attemptId && emailProof && ATTEMPT_ID.test(attemptId) && PROOF.test(emailProof)
    ? { attemptId, emailProof } : null
  return true
}

export function recoveryLink(): RecoveryLink | null | undefined { return pending }
export function clearRecoveryLink(): void { pending = undefined }
