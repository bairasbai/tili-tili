export function isGuestInviteUrl(value: string, currentOrigin: string): boolean {
  try {
    const url = new URL(value)
    const sameOrigin = url.origin === currentOrigin
    const sameLoopback = sameOrigin && url.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    const trustedHttps = url.protocol === 'https:' && (sameOrigin || url.origin === 'https://tili-tili.ru')
    return url.href === value && (sameLoopback || trustedHttps) &&
      !url.username && !url.password && !url.search && !url.hash && /^\/i\/[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(url.pathname)
  } catch {
    return false
  }
}
