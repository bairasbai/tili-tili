import { isSharedGuestInvitePath } from './guestInviteUrl'
import { captureRecoveryLink, recoveryLinkPath } from './recoveryLink'

function takeRedirect(getStorage: () => Pick<Storage, 'getItem' | 'removeItem'>): string | null {
  try {
    const storage = getStorage()
    const redirect = storage.getItem('tt_redirect')
    if (redirect !== null) {
      try { storage.removeItem('tt_redirect') } catch { /* best effort */ }
    }
    return redirect
  } catch { return null }
}

function internalRedirect(value: string | null, origin: string): URL | null {
  if (!value?.startsWith('/') || value.startsWith('//')) return null
  const pathname = value.split(/[?#]/, 1)[0] ?? ''
  if (/[\\\s]/.test(pathname)) return null
  // WHATWG URL strips ASCII control characters. Don't allow a stored path to
  // acquire a different interpretation when History parses it again.
  if ([...value].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) return null
  try {
    const url = new URL(value, origin)
    return url.origin === origin && !url.pathname.startsWith('//') ? url : null
  } catch { return null }
}

export function canReplaceHistoryState(history: Pick<History, 'state' | 'replaceState'>): boolean {
  try {
    history.replaceState(history.state, '')
    return true
  } catch {
    return false
  }
}

// Neither storage nor History availability should decide whether React mounts.
export function restoreBootstrapLocation(
  root: string,
  location: Pick<Location, 'origin' | 'pathname' | 'hash'>,
  getStorage: () => Pick<Storage, 'getItem' | 'removeItem'>,
  replace: (target: string) => void,
): void {
  const redirect = internalRedirect(takeRedirect(getStorage), location.origin)
  const sharedInvite = isSharedGuestInvitePath(location.pathname, root)
    || (redirect !== null && isSharedGuestInvitePath(redirect.pathname, root))
  const recoveryKind = sharedInvite ? undefined
    : captureRecoveryLink(location.hash) ?? captureRecoveryLink(redirect?.hash ?? '')
  const target = recoveryKind ? root + recoveryLinkPath(recoveryKind).slice(1)
    : redirect ? redirect.href.slice(location.origin.length) : null
  if (target === null) return
  try { replace(target) } catch { /* leave the current address intact */ }
}
