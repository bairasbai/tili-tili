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
    :root { color-scheme: light; --bg: #f5f2ec; --card: #faf8f4; --ink: #171513; --line: #d8d1c7; --soft: #5c5248; }
    body { margin: 0; padding: clamp(1.25rem, 7vw, 4.5rem) 1rem; background: var(--bg); color: var(--ink); font-family: system-ui, sans-serif; }
    main { box-sizing: border-box; max-width: 42rem; margin: auto; padding: clamp(1.5rem, 6vw, 4rem); border: 1px solid var(--line); background: var(--card); }
    .publication { border-radius: 50% 50% .75rem .75rem / 5rem 5rem .75rem .75rem; padding-top: clamp(4.5rem, 15vw, 7.5rem); }
    header { text-align: center; }
    header::after { content: ''; display: block; width: 3rem; margin: 1.75rem auto 0; border-top: 1px solid var(--soft); }
    h1 { margin: 0; font: 400 clamp(2rem, 7vw, 4rem)/1.1 Georgia, 'Times New Roman', serif; }
    h1, p { overflow-wrap: anywhere; }
    p { line-height: 1.6; }
    .details { display: flex; flex-wrap: wrap; justify-content: center; gap: .25rem 1rem; margin: 1rem 0 0; color: var(--soft); }
    .story { max-width: 42ch; margin: 1.75rem auto 0; white-space: pre-wrap; font: 1.125rem/1.65 Georgia, 'Times New Roman', serif; }
    .note { max-width: 48ch; margin: 1.75rem auto 0; font-size: .95rem; color: var(--soft); text-align: center; }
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
  const date = fields?.date
  const city = fields?.city
  const body = fields ? `
      <header>
        <h1>${escapeHtml(fields.title)}</h1>
        ${date || city ? `<p class="details">
          ${date ? `<time datetime="${escapeHtml(date)}">${escapeHtml(date.split('-').reverse().join('.'))}</time>` : ''}
          ${city ? `<span>${escapeHtml(city)}</span>` : ''}
        </p>` : ''}
      </header>
      ${fields.story ? `<p class="story">${escapeHtml(fields.story)}</p>` : ''}
      <p class="note">Если нужно подтвердить участие, откройте личное приглашение от пары.<br>
        Если личного приглашения пока нет, попросите пару прислать его вам.</p>`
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
<body><main${fields ? ' class="publication"' : ''}>${body}</main></body>
</html>`
}
