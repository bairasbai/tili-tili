export function parseSbpGiftLink(input: string): string | null {
  const value = input.trim()
  if (value.length > 512 || !value.startsWith('https://') || /[\\\s\p{Cc}]/u.test(value)) return null
  let link: URL
  try { link = new URL(value) } catch { return null }
  if (link.origin !== 'https://qr.nspk.ru' || link.username || link.password || link.hash ||
      !/^\/[A-Za-z0-9]{16,64}$/.test(link.pathname)) return null
  return link.href
}
