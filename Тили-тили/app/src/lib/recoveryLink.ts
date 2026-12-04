export interface RecoveryLink {
  attemptId: string
  emailProof: string
}
export type RecoveryLinkKind = 'restore' | 'setup'

const ATTEMPT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const PROOF = /^[0-9a-f]{64}$/

// Browser memory only. Undefined means an ordinary visit and null a malformed link.
let pending: { kind: RecoveryLinkKind; link: RecoveryLink | null } | undefined

export function captureRecoveryLink(fragment: string): RecoveryLinkKind | undefined {
  const params = new URLSearchParams(fragment.replace(/^#/, ''))
  const restore = params.has('recovery')
  const setup = params.has('recoverySetup')
  if (!restore && !setup) return
  const kind = restore ? 'restore' : 'setup'
  const ids = params.getAll(restore ? 'recovery' : 'recoverySetup')
  const proofs = params.getAll('proof')
  const [attemptId] = ids
  const [emailProof] = proofs
  const link = !(restore && setup) && ids.length === 1 && proofs.length === 1
    && attemptId && emailProof && ATTEMPT_ID.test(attemptId) && PROOF.test(emailProof)
    ? { attemptId, emailProof } : null
  pending = { kind, link }
  return kind
}

export function recoveryLink(kind: RecoveryLinkKind = 'restore'): RecoveryLink | null | undefined {
  return pending?.kind === kind ? pending.link : undefined
}
export function recoveryLinkPath(kind: RecoveryLinkKind): '/auth/recovery' | '/settings/recovery' {
  return kind === 'restore' ? '/auth/recovery' : '/settings/recovery'
}
export function clearRecoveryLink(): void { pending = undefined }
export function clearSetupRecoveryLink(): void { if (pending?.kind === 'setup') clearRecoveryLink() }
