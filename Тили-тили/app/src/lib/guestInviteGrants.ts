import { safeGet, safeSet } from './usePersist'

const GRANT_PREFIX = 'tt_guest_invite_grant:'
const FORGET_FENCE = 'tt_guest_invite_forget_fence'
const MAX_GRANTS = 4
const HASH = /^[a-f0-9]{64}$/

export interface GuestInviteGrant {
  key: string
  token: string
  savedAt: number
  raw: string
}

function stamp(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`
}

export async function guestInviteGrantKey(normalizedCode: string): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizedCode))
    return GRANT_PREFIX + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  } catch {
    return null
  }
}

export function getGuestInviteGrant(key: string | null): GuestInviteGrant | null {
  if (!key || !key.startsWith(GRANT_PREFIX) || !HASH.test(key.slice(GRANT_PREFIX.length))) return null
  const raw = safeGet(key)
  if (!raw) return null
  try {
    const { token, savedAt, stamp } = JSON.parse(raw) as Record<string, unknown>
    if (typeof token !== 'string' || !token || token.trim() !== token || token.length > 200
      || typeof savedAt !== 'number' || !Number.isFinite(savedAt) || typeof stamp !== 'string' || !stamp) return null
    return { key, token, savedAt, raw }
  } catch {
    return null
  }
}

/** A delayed response started before a forget or storage clear may not write a grant. */
export function captureGuestInviteGrantFence(): () => boolean {
  if (safeGet(FORGET_FENCE) === null) safeSet(FORGET_FENCE, stamp())
  const current = safeGet(FORGET_FENCE)
  return () => safeGet(FORGET_FENCE) === current
}

function listGrants(): GuestInviteGrant[] | null {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
    return keys.map(getGuestInviteGrant).filter(grant => grant !== null)
  } catch {
    return null
  }
}

export function isUnmappedGuestInviteToken(token: string): boolean {
  const grants = listGrants()
  return grants !== null && !grants.some(grant => grant.token === token)
}

function trimGrants(currentKey: string): void {
  try {
    const previous = (listGrants() ?? []).filter(grant => grant.key !== currentKey)
      .sort((a, b) => b.savedAt - a.savedAt || a.key.localeCompare(b.key))
    for (const grant of previous.slice(MAX_GRANTS - 1)) {
      if (safeGet(grant.key) === grant.raw) localStorage.removeItem(grant.key)
    }
  } catch { /* Blocked storage cannot grant access. */ }
}

export function rememberGuestInviteGrant(key: string, token: string): boolean {
  const raw = JSON.stringify({ token, savedAt: Date.now(), stamp: stamp() })
  safeSet(key, raw)
  if (safeGet(key) !== raw) return false
  trimGrants(key)
  return true
}

export function guestInviteGrantIsCurrent(grant: GuestInviteGrant): boolean {
  return safeGet(grant.key) === grant.raw
}

export function forgetGuestInviteGrant(grant: GuestInviteGrant): boolean {
  if (!guestInviteGrantIsCurrent(grant)) return false
  const next = stamp()
  safeSet(FORGET_FENCE, next)
  if (safeGet(FORGET_FENCE) !== next || !guestInviteGrantIsCurrent(grant)) return false
  try { localStorage.removeItem(grant.key) } catch { return false }
  return safeGet(grant.key) === null
}
