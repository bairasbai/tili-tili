const sharedGuestInvitePath = '/i/shared'

export function isSharedGuestInvitePath(pathname: string, root = '/'): boolean {
  return pathname.replace(/\/$/, '') === root + sharedGuestInvitePath.slice(1)
}

const guestInvitePathPrefix = '/i/'
const guestInviteCodePattern = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/i

export function sharedGuestInviteTarget(hash: string): string | null {
  const code = hash.slice(1)
  return hash.startsWith('#') && guestInviteCodePattern.test(code) ? guestInvitePathPrefix + code : null
}

export function isGuestInviteUrl(value: string, currentOrigin: string): boolean {
  try {
    const url = new URL(value)
    const sameOrigin = url.origin === currentOrigin
    const sameLoopback = sameOrigin && url.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    const trustedHttps = url.protocol === 'https:' && (sameOrigin || url.origin === 'https://tili-tili.ru')
    return url.href === value && (sameLoopback || trustedHttps) &&
      !url.username && !url.password && !url.search && !url.hash &&
      url.pathname.startsWith(guestInvitePathPrefix) && guestInviteCodePattern.test(url.pathname.slice(guestInvitePathPrefix.length))
  } catch {
    return false
  }
}

export function buildGuestInviteShareUrls(issuedUrl: string, currentOrigin: string) {
  if (!isGuestInviteUrl(issuedUrl, currentOrigin)) return null

  const issued = new URL(issuedUrl)
  const shared = new URL(sharedGuestInvitePath, issued.origin)
  // Previewers open only the landing page. The recipient activates the code there.
  shared.hash = issued.pathname.slice(guestInvitePathPrefix.length)
  const whatsapp = new URL('https://wa.me/')
  whatsapp.searchParams.set('text', shared.href)
  const telegram = new URL('https://t.me/share/url')
  telegram.searchParams.set('url', shared.href)
  return { whatsapp: whatsapp.href, telegram: telegram.href }
}
