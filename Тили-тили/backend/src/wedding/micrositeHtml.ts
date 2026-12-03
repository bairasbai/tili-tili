import { createHash } from 'node:crypto'

export interface MicrositeFields {
  title: string
  date: string | null
  city: string | null
  story: string | null
}

const heading = 'Сайт свадьбы · Тили-тили'
const description = 'Свадебная страница, опубликованная парой в «Тили-тили».'
const stylesheet = `
    :root { color-scheme: light; --bg: #fbf6f1; --card: #fff; --ink: #2a2421; --line: #d8cfc5; --soft: #5e554f; }
    body { margin: 0; padding: clamp(1rem, 8vw, 5rem) 1rem; background: var(--bg); color: var(--ink); font-family: system-ui, sans-serif; }
    main { max-width: 36rem; margin: auto; padding: clamp(1.5rem, 5vw, 3rem); border: 1px solid var(--line); border-radius: 1.5rem; background: var(--card); }
    h1 { margin-top: 0; font: 600 clamp(2rem, 6vw, 3.5rem)/1.15 Georgia, serif; }
    h1, p { overflow-wrap: anywhere; }
    p { line-height: 1.6; }
    .story { white-space: pre-wrap; }
    .note { margin: 2rem 0 0; padding-top: 1rem; border-top: 1px solid var(--line); font-size: .95rem; color: var(--soft); }
  `
const styleDigest = createHash('sha256').update(stylesheet).digest('base64')
export const micrositeContentSecurityPolicy = `default-src 'none'; style-src 'sha256-${styleDigest}'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

export function weddingMicrositeHtml(origin: string, page?: { fields: MicrositeFields; url: string }): string {
  const image = escapeHtml(new URL('/icon-512.png', origin).href)
  const fields = page?.fields
  const body = fields ? `
      <h1>${escapeHtml(fields.title)}</h1>
      ${fields.date ? `<p><time datetime="${escapeHtml(fields.date)}">${escapeHtml(fields.date.split('-').reverse().join('.'))}</time></p>` : ''}
      ${fields.city ? `<p>${escapeHtml(fields.city)}</p>` : ''}
      ${fields.story ? `<p class="story">${escapeHtml(fields.story)}</p>` : ''}
      <p class="note">Если нужно подтвердить участие, откройте личное приглашение от пары.</p>`
    : '<h1>Страница недоступна</h1><p>Если вы получили ссылку от пары, уточните у неё действующий адрес.</p>'

  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>${heading}</title>
  <meta name="description" content="${description}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Тили-тили">
  <meta property="og:title" content="${heading}">
  <meta property="og:description" content="${description}">
  <meta property="og:image" content="${image}">
  ${page ? `<meta property="og:url" content="${escapeHtml(page.url)}">` : ''}
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${heading}">
  <meta name="twitter:description" content="${description}">
  <meta name="twitter:image" content="${image}">
  <style>${stylesheet}</style>
</head>
<body><main>${body}</main></body>
</html>`
}
