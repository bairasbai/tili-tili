// Only the normalized public addresses the player supports are writable here.
// The provider is never contacted by the API.
const publicAddresses = [
  /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/,
  /^https:\/\/rutube\.ru\/video\/[a-f0-9]{32}\/$/,
  /^https:\/\/vkvideo\.ru\/video-?\d{1,19}_\d{1,19}$/,
  /^https:\/\/kinescope\.io\/embed\/[\w-]{6,40}$/,
]

export const isPortfolioVideoAddress = (address: string) =>
  address === address.trim() && publicAddresses.some(pattern => pattern.test(address))

// Older profile writes kept the provider's original link. Resolve equivalent
// links when matching a new normalized address without modifying the old row.
export function legacyVideoAddress(value: string): string | null {
  let address: URL
  try { address = new URL(value) } catch { return null }
  if (address.protocol !== 'https:' || address.username || address.password || address.port || address.hash ||
    [...address.searchParams.keys()].some(name =>
      /^(?:p|hash|token|(?:access|auth|session)[-_]?token|(?:api|auth)[-_]?key|pass(?:word)?|secret|sig(?:nature)?|private|key|jwt|x-amz-.+|x-goog-.+)$/i.test(name))) return null
  const host = address.hostname.replace(/^www\./, '')
  const path = address.pathname
  if (['youtu.be', 'youtube.com', 'm.youtube.com', 'youtube-nocookie.com'].includes(host)) {
    const id = host === 'youtu.be' ? /^\/([\w-]{11})\/?$/.exec(path)?.[1]
      : host === 'youtube-nocookie.com' ? /^\/embed\/([\w-]{11})\/?$/.exec(path)?.[1]
      : path === '/watch' ? address.searchParams.get('v')
      : /^\/(?:shorts|embed)\/([\w-]{11})\/?$/.exec(path)?.[1]
    return id && /^[\w-]{11}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : null
  }
  if (host === 'rutube.ru') {
    const id = /^\/(?:video|shorts|play\/embed)\/([a-f0-9]{32})\/?$/i.exec(path)?.[1]?.toLowerCase()
    return id ? `https://rutube.ru/video/${id}/` : null
  }
  if (host === 'vk.com' || host === 'vkvideo.ru') {
    const direct = /^\/video(-?\d{1,19})_(\d{1,19})\/?$/.exec(path)
    const owner = direct?.[1] ?? (path === '/video_ext.php' ? address.searchParams.get('oid') : null)
    const id = direct?.[2] ?? (path === '/video_ext.php' ? address.searchParams.get('id') : null)
    return owner && id && /^-?\d{1,19}$/.test(owner) && /^\d{1,19}$/.test(id) ? `https://vkvideo.ru/video${owner}_${id}` : null
  }
  if (host === 'kinescope.io') {
    const id = /^\/embed\/([\w-]{6,40})\/?$/.exec(path)?.[1]
      ?? /^\/(\d{6,16}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/i.exec(path)?.[1]
    return id ? `https://kinescope.io/embed/${id}` : null
  }
  return null
}
