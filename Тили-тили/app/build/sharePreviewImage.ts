export function sharePreviewImageTags(configuredOrigin: string | undefined): string {
  const raw = configuredOrigin?.trim()
  if (!raw) return ''
  const origin = URL.parse(raw)
  if (!origin || !/^https:\/\/[^:/\\?#@\s]+(?::\d+)?\/?$/i.test(raw)
    || origin.href !== origin.origin + '/' || !/^[a-z0-9.-]+$/i.test(origin.hostname)) {
    throw new Error('VITE_PUBLIC_WEB_ORIGIN must be an HTTPS origin with no path, credentials, query, or fragment')
  }
  const image = new URL('/icon-512.png', origin).href
  return [
    `<meta property="og:image" content="${image}" />`,
    '<meta property="og:image:width" content="512" />',
    '<meta property="og:image:height" content="512" />',
    '<meta property="og:image:alt" content="Иконка приложения Тили-тили" />',
    `<meta name="twitter:image" content="${image}" />`,
  ].join('\n    ')
}
