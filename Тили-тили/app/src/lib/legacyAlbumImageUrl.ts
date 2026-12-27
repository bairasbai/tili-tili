/** Legacy album links were accepted only as absolute HTTP(S) URLs.
 * Managed previews use the authenticated Blob flow, not this parser. */
export function legacyAlbumImageUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !/^https?:\/\/[^/?#\s\\][^\s\\]*$/i.test(value)) return null
  // Reject control characters instead of letting the URL parser normalize them.
  if (Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return null
  try {
    const url = new URL(value)
    return url.hostname && (url.protocol === 'https:' || url.protocol === 'http:') ? value : null
  } catch {
    return null
  }
}
