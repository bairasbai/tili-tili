export const referenceCategories = ['decor', 'bouquet', 'look', 'cake'] as const
export type ReferenceCategory = typeof referenceCategories[number]
export type WeddingReference = { id: string; category: ReferenceCategory; url: string; note: string }
export const REFERENCE_LIMIT = 24
export const REFERENCE_NOTE_LIMIT = 240
const storePrefix = 'tt_moodboard_v1:'

export const referenceStorageKey = (namespace: string, weddingId: string) => `${storePrefix}${JSON.stringify([namespace, weddingId])}`

export function forgetReferenceDraft(storageKey: string): void {
  if (!storageKey.startsWith(storePrefix)) return
  try { sessionStorage.removeItem(storageKey) } catch { /* This tab may have storage disabled. */ }
}

export function forgetReferenceDrafts(): void {
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index)
      if (key?.startsWith(storePrefix)) sessionStorage.removeItem(key)
    }
  } catch { /* This tab may have storage disabled. */ }
}

export function referenceCategory(value: unknown): ReferenceCategory | undefined {
  return referenceCategories.find(category => category === value)
}

export function referenceUrl(raw: string): string | null {
  const text = raw.trim()
  if (!text || text.length > 1000) return null
  try {
    const url = new URL(text)
    const host = url.hostname.replace(/\.$/, '')
    const privateName = /(?:^|\.)(?:local|localhost|internal|home|lan)$/.test(host)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !host.includes('.') || privateName || /^[\d.]+$/.test(host)) return null
    for (const name of url.searchParams.keys()) {
      const normalized = name.toLowerCase().replace(/[-_]/g, '')
      if (/^(?:p|sig|hash|policy|expires|authorization|jwt)$/.test(normalized)
        || /(?:token|auth|credential|signature|secret|password|apikey|accesskey|keypairid)$/.test(normalized)) return null
    }
    url.hash = ''
    return url.href.length <= 1000 ? url.href : null
  } catch { return null }
}

export function readReferences(raw: string | null): WeddingReference[] {
  if (!raw || raw.length > 60_000) return []
  let values: unknown
  try { values = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(values)) return []
  const seen = new Set<string>()
  const items: WeddingReference[] = []
  for (const value of values) {
    if (!value || typeof value !== 'object') continue
    const { id, category, url, note } = value as Record<string, unknown>
    const type = referenceCategory(category)
    const link = typeof url === 'string' && referenceUrl(url)
    if (typeof id !== 'string' || !id || id.length > 50 || !type || !link || typeof note !== 'string' || note.length > REFERENCE_NOTE_LIMIT || seen.has(id)) continue
    seen.add(id)
    items.push({ id, category: type, url: link, note })
    if (items.length >= REFERENCE_LIMIT) break
  }
  return items
}
