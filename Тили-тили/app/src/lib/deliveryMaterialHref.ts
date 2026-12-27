/** Display-side defense in depth: material links are stored by the server
 * as HTTPS without username/password. No delivery write is performed here. */
export function deliveryMaterialHref(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() !== value || !value.startsWith('https://')) return null
  try {
    const link = new URL(value)
    if (!link.hostname || link.protocol !== 'https:' || link.username || link.password || link.href.length > 2048) return null
    return link.href
  } catch {
    return null
  }
}
