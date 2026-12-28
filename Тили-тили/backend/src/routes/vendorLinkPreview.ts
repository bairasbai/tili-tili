import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import sharp from 'sharp'
import { VENDOR_LIVE_JOIN } from '../catalog/vendors.js'
import { AppError, notFound } from '../errors.js'
import { UUID_ID } from '../ids.js'

type Preview = { id: string; name: string; city: string | null; category: string | null }
type PreviewRequest = { Params: { vendorId: string } }
const params = { type: 'object', required: ['vendorId'], properties: { vendorId: UUID_ID } }

function escapeMarkup(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function previewText(value: string): string {
  // The image renderer parses SVG as XML, which also rejects U+FFFE and U+FFFF.
  return value.replace(/[\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]/gu, ' ').replace(/\s+/gu, ' ').trim()
}

function clip(value: string, maximum: number): string {
  const characters = Array.from(value)
  return characters.length > maximum ? characters.slice(0, maximum - 1).join('') + '…' : value
}

const previewStyles = `
  :root { color-scheme: light dark; --bg: #F7F0E6; --paper: #FFFAF3; --ink: #281E1B; --soft: #665A50; --line: #DED0C0; --action: #7B2031; --action-ink: #FFF9F0; }
  @media (prefers-color-scheme: dark) { :root { --bg: #211817; --paper: #2E2321; --ink: #FFF2E4; --soft: #DBC9B7; --line: #5B4942; --action: #F5E0BD; --action-ink: #281E1B; } }
  body { margin: 0; padding: clamp(1.25rem, 8vw, 5rem) 1rem; background: var(--bg); color: var(--ink); font-family: system-ui, sans-serif; }
  main { box-sizing: border-box; max-width: 34rem; margin-inline: auto; padding: clamp(1.25rem, 7vw, 3rem); border: 1px solid var(--line); border-radius: 1rem; background: var(--paper); }
  header p { margin: 0 0 1rem; color: var(--action); font-weight: 700; }
  h1 { margin: 0; font: 400 clamp(1.75rem, 7vw, 3rem)/1.12 Georgia, 'Times New Roman', serif; overflow-wrap: anywhere; }
  .details { margin: .75rem 0 0; color: var(--soft); line-height: 1.5; overflow-wrap: anywhere; }
  a { display: inline-flex; box-sizing: border-box; min-height: 3rem; max-width: 100%; align-items: center; padding: .55rem 1rem; margin-top: 1.5rem; border-radius: .5rem; background: var(--action); color: var(--action-ink); font-weight: 700; text-underline-offset: .18em; }
  a:focus-visible { outline: .18rem solid var(--action); outline-offset: .2rem; }
`
const previewStyleHash = createHash('sha256').update(previewStyles).digest('base64')
const previewCsp = "default-src 'none'; style-src 'sha256-" + previewStyleHash + "'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"

function previewHtml(profile: Preview | null, origin: string): string {
  const name = profile?.name ?? 'Анкета недоступна'
  const title = escapeMarkup(clip(name, 72))
  const facts = [profile?.category, profile?.city].filter(Boolean).join(' · ')
  const place = profile?.city ? escapeMarkup(clip(profile.city, 48)) + ' · ' : ''
  const description = place + 'Анкета свадебного специалиста на Тили-тили'
  const target = escapeMarkup(new URL(profile ? '/vendor/' + profile.id : '/search', origin).href)
  const imageUrl = profile ? escapeMarkup(new URL('/api/catalog/vendors/' + profile.id + '/link-preview/image', origin).href) : ''
  const metadata = profile ? `
<meta property="og:type" content="website"><meta property="og:site_name" content="Тили-тили">
<meta property="og:title" content="${title}"><meta property="og:description" content="${description}">
<meta property="og:url" content="${target}"><meta property="og:image" content="${imageUrl}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">` : ''
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Тили-тили</title><meta name="robots" content="noindex, nofollow">${metadata}
<style>${previewStyles}</style></head><body>
<main><header><p>Тили-тили</p><h1>${escapeMarkup(name)}</h1></header>
${facts ? '<p class="details">' + escapeMarkup(facts) + '</p>' : ''}
<a href="${target}">${profile ? 'Открыть анкету' : 'Найти специалиста'}</a></main></body></html>`
}

async function previewLabel(value: string, font: string, color: string, centerY: number, height: number) {
  if (!value) return []
  const text = `<span foreground="${color}">${escapeMarkup(value)}</span>`
  const { data, info } = await sharp({ text: { text, font, rgba: true } })
    .resize({ width: 944, height, fit: 'inside', withoutEnlargement: true })
    .png().toBuffer({ resolveWithObject: true })
  return [{ input: data, left: 116, top: centerY - Math.floor(info.height / 2) }]
}

async function previewPng(profile: Preview): Promise<Buffer> {
  const characters = Array.from(profile.name)
  const firstLine = characters.slice(0, 24).join('').trimEnd()
  const secondLine = clip(characters.slice(24).join('').trimStart(), 24)
  const details = clip([profile.category, profile.city].filter(Boolean).join(' · '), 54)
  const palette = { background: '#f5f2ec', paper: '#faf8f4', ink: '#171513', caption: '#6e675f', brand: '#7b2031' }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="${palette.background}"/>
  <rect x="44" y="44" width="1112" height="542" fill="${palette.paper}" stroke="${palette.ink}" stroke-opacity="0.16"/>
  <rect x="58" y="58" width="1084" height="514" fill="none" stroke="${palette.ink}" stroke-opacity="0.08"/>
  <g fill="none" stroke="${palette.brand}">
    <circle cx="1012" cy="160" r="56" stroke-opacity="0.65"/>
    <circle cx="1012" cy="160" r="47" stroke-opacity="0.22"/>
    <path d="M116 379h94 M116 468h968" stroke-opacity="0.22"/>
  </g>
  <text x="1012" y="171" text-anchor="middle" font-family="DejaVu Serif, Georgia, serif"
    font-size="32" letter-spacing="2" fill="${palette.brand}">ТТ</text>
  <g font-family="DejaVu Sans, Arial, sans-serif" fill="${palette.caption}">
    <text x="116" y="145" font-size="19" letter-spacing="3">КАТАЛОГ ПОДРЯДЧИКОВ</text>
    <text x="116" y="526" font-size="18" letter-spacing="3">ТИЛИ-ТИЛИ</text>
  </g>
</svg>`
  const labels = await Promise.all([
    previewLabel(firstLine, 'DejaVu Serif 39', palette.ink, 268, 54),
    previewLabel(secondLine, 'DejaVu Serif 39', palette.ink, 327, 54),
    previewLabel(details, 'DejaVu Sans 26', palette.caption, 415, 36),
  ])
  return sharp(Buffer.from(svg)).composite(labels.flat()).png().toBuffer()
}

export async function vendorLinkPreviewRoutes(app: FastifyInstance) {
  async function loadPreview(vendorId: string): Promise<Preview> {
    if (!app.appConfig.vendorLinkPreviewEnabled || !app.db) throw notFound('Превью недоступно')
    const { rows: [record] } = await app.db.query<Preview>(
      `select v.id, v.name, c.name as city, k.name as category from vendors v ${VENDOR_LIVE_JOIN}
         left join cities c on c.id = v.city_id
         left join categories k on k.id = v.category_id
        where v.id = $1 and v.published_at is not null`,
      [vendorId],
    )
    if (!record) throw notFound('Превью недоступно')
    return {
      id: record.id,
      name: previewText(record.name) || 'Специалист на Тили-тили',
      city: previewText(record.city ?? '') || null,
      category: previewText(record.category ?? '') || null,
    }
  }

  app.get<PreviewRequest>('/catalog/vendors/:vendorId/link-preview', {
    schema: { params },
    async onSend(_request, reply, payload) {
      if (String(reply.getHeader('content-type')).startsWith('text/html')) reply.header('Content-Security-Policy', previewCsp)
      return payload
    },
  }, async (request, reply) => {
    const origin = app.appConfig.publicWebOrigin
    const vary = reply.getHeader('Vary')
    reply.header('Vary', vary ? String(vary) + ', Accept' : 'Accept')
    try {
      const profile = await loadPreview(request.params.vendorId)
      return reply.type('text/html; charset=utf-8').send(previewHtml(profile, origin))
    } catch (error) {
      const browser = request.headers.accept?.split(',').some(value => value.trim().split(';', 1)[0] === 'text/html')
      if (!browser || !(error instanceof AppError) || error.statusCode !== 404) throw error
      return reply.code(404).type('text/html; charset=utf-8').send(previewHtml(null, origin))
    }
  })

  app.get<PreviewRequest>('/catalog/vendors/:vendorId/link-preview/image', { schema: { params } }, async (request, reply) => {
    const profile = await loadPreview(request.params.vendorId)
    return reply.type('image/png').send(await previewPng(profile))
  })
}
