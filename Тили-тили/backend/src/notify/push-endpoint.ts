/** Validate the subscription address and prepare the wire URL for Web Push. */
export function pushProviderUrl(endpoint: string): string | null {
  if (endpoint.length > 2000 || /[\\#]/.test(endpoint)) return null
  if (Array.from(endpoint).some(char => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)) return null

  const authority = /^https:\/\/([a-z\d.-]+)(?::443)?(?=[/?]|$)/i.exec(endpoint)
  const host = authority?.[1]?.toLowerCase()
  if (!authority || !host || host.length > 253) return null

  if (host !== 'fcm.googleapis.com' && host !== 'updates.push.services.mozilla.com') {
    const provider = ['.push.apple.com', '.notify.windows.com'].find(suffix => host.endsWith(suffix))
    if (!provider) return null
    const subdomain = host.slice(0, -provider.length)
    if (!subdomain.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))) return null
  }

  // VAPID uses the serialized origin (RFC 8292 §2), with the default port omitted.
  // Keep the opaque path and query byte for byte and leave the stored key intact.
  return `https://${host}${endpoint.slice(authority[0].length)}`
}
