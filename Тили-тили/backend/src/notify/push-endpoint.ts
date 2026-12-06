/** Browser push providers, not arbitrary user-selected HTTPS destinations.
 * Endpoints are opaque: preserve path/query, but pin the HTTPS authority.
 * Apple documents *.push.apple.com; Microsoft documents *.notify.windows.com.
 * Firefox production uses updates.push.services.mozilla.com; Chromium uses FCM.
 */
export function isSupportedPushEndpoint(endpoint: string): boolean {
  // WHATWG and legacy node:url (used by web-push) must agree on the authority.
  // Reject userinfo, escaped hosts, backslashes, control characters and fragments.
  if (endpoint.length > 2000 || [...endpoint].some(char => char.charCodeAt(0) <= 32
    || char.charCodeAt(0) === 127 || char === '\\')) return false
  const authority = /^https:\/\/([^/?#]+)/i.exec(endpoint)?.[1]
  if (!authority || !/^[a-z\d.-]+(?::443)?$/i.test(authority)) return false
  try {
    const url = new URL(endpoint)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false
    const host = url.hostname
    return host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com'
      || /^[a-z\d](?:[a-z\d.-]*[a-z\d])?\.push\.apple\.com$/.test(host)
      || /^[a-z\d](?:[a-z\d.-]*[a-z\d])?\.notify\.windows\.com$/.test(host)
  } catch { return false }
}
