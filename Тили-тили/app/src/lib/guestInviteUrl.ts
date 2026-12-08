export function isGuestInviteUrl(value: string, currentOrigin: string): boolean {
  try {
    const url = new URL(value)
    return url.href === value && url.protocol === 'https:' &&
      (url.origin === currentOrigin || url.origin === 'https://tili-tili.ru') &&
      !url.username && !url.password && !url.search && !url.hash && /^\/i\/[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(url.pathname)
  } catch {
    return false
  }
}
