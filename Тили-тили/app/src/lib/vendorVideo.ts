import type { components } from './api/schema'

type VendorMedia = NonNullable<components['schemas']['VendorDetail']['media']>[number]

export type VendorVideo = {
  provider: 'YouTube' | 'RUTUBE' | 'VK Видео' | 'Kinescope'
  playerUrl: string
  watchUrl: string
}

export function parseVendorVideo(value: string): VendorVideo | null {
  if (!value.trim() || value.length > 500) return null
  let url: URL
  try { url = new URL(value) } catch { return null }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  const host = url.hostname.replace(/^www\./, '')
  const path = url.pathname

  if (host === 'youtu.be' || host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
    let id: string | null | undefined
    if (host === 'youtu.be') id = /^\/([\w-]{11})\/?$/.exec(path)?.[1]
    else if (host === 'youtube-nocookie.com') id = /^\/embed\/([\w-]{11})\/?$/.exec(path)?.[1]
    else id = path === '/watch' ? url.searchParams.get('v') : /^\/(?:shorts|embed)\/([\w-]{11})\/?$/.exec(path)?.[1]
    if (!id || !/^[\w-]{11}$/.test(id)) return null
    return { provider: 'YouTube', playerUrl: `https://www.youtube-nocookie.com/embed/${id}`, watchUrl: `https://www.youtube.com/watch?v=${id}` }
  }

  if (host === 'rutube.ru') {
    const id = /^\/(?:video|shorts|play\/embed)\/([a-f0-9]{32})\/?$/i.exec(path)?.[1]?.toLowerCase()
    if (!id || url.searchParams.has('p')) return null
    return { provider: 'RUTUBE', playerUrl: `https://rutube.ru/play/embed/${id}`, watchUrl: `https://rutube.ru/video/${id}/` }
  }

  if (host === 'vk.com' || host === 'vkvideo.ru') {
    const direct = /^\/video(-?\d{1,19})_(\d{1,19})\/?$/.exec(path)
    const owner = direct?.[1] ?? (path === '/video_ext.php' ? url.searchParams.get('oid') : null)
    const id = direct?.[2] ?? (path === '/video_ext.php' ? url.searchParams.get('id') : null)
    if (!owner || !id || !/^-?\d{1,19}$/.test(owner) || !/^\d{1,19}$/.test(id) || url.searchParams.has('hash')) return null
    return { provider: 'VK Видео', playerUrl: `https://vk.com/video_ext.php?oid=${owner}&id=${id}`, watchUrl: `https://vkvideo.ru/video${owner}_${id}` }
  }

  if (host === 'kinescope.io') {
    const embedded = /^\/embed\/([\w-]{6,40})\/?$/.exec(path)?.[1]
    const direct = /^\/(\d{6,16}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/i.exec(path)?.[1]
    const id = embedded ?? direct
    if (!id) return null
    const playerUrl = `https://kinescope.io/embed/${id}`
    return { provider: 'Kinescope', playerUrl, watchUrl: direct ? `https://kinescope.io/${id}` : playerUrl }
  }
  return null
}

export function portfolioVideoItems(media: readonly VendorMedia[] | undefined) {
  const unique = new Map<string, VendorVideo & { duration: number | null }>()
  for (const item of media ?? []) {
    if (item.kind !== 'video' || !item.url) continue
    const video = parseVendorVideo(item.url)
    if (!video || unique.has(video.playerUrl)) continue
    const duration = item.durationS
    unique.set(video.playerUrl, { ...video, duration: typeof duration === 'number' && Number.isInteger(duration) && duration > 0 ? duration : null })
  }
  return [...unique.values()]
}

export function writableVendorVideoAddress(value: string): string | null {
  const video = parseVendorVideo(value)
  if (!video) return null
  const address = new URL(value)
  if (address.hash || [...address.searchParams.keys()].some(name =>
    /^(?:p|hash|jwt|policy|private|pass|key-pair-id|(?:[^=&#;]*[-_])?(?:token|key|secret|signature|credential|auth|authorization|password|sig)|(?:access|auth|session)token|(?:api|auth)key)$/i.test(name))) return null
  return video.provider === 'Kinescope' ? video.playerUrl : video.watchUrl
}
