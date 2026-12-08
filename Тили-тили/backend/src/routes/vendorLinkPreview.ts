import type { FastifyInstance } from 'fastify'
import sharp from 'sharp'
import { VENDOR_LIVE_JOIN } from '../catalog/vendors.js'
import { notFound } from '../errors.js'
import { UUID_ID } from '../ids.js'

type Preview = { id: string; name: string; city: string | null }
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

function previewHtml(profile: Preview, origin: string): string {
  const title = escapeMarkup(clip(profile.name, 72))
  const city = profile.city ? escapeMarkup(clip(profile.city, 48)) + ' · ' : ''
  const description = city + 'Анкета свадебного специалиста на Тили-тили'
  const profileUrl = new URL(`/vendor/${profile.id}`, origin).href
  const imageUrl = new URL(`/api/catalog/vendors/${profile.id}/link-preview/image`, origin).href
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<title>${title} · Тили-тили</title><meta name="robots" content="noindex, nofollow">
<meta property="og:type" content="website"><meta property="og:site_name" content="Тили-тили">
<meta property="og:title" content="${title}"><meta property="og:description" content="${description}">
<meta property="og:url" content="${escapeMarkup(profileUrl)}">
<meta property="og:image" content="${escapeMarkup(imageUrl)}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image"></head>
<body><a href="${escapeMarkup(profileUrl)}">Открыть анкету</a></body></html>`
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
  const city = clip(profile.city ?? '', 38)
  const palette = { background: '#f5f2ec', paper: '#faf8f4', ink: '#171513', caption: '#6e675f' }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="${palette.background}"/>
  <rect x="44" y="44" width="1112" height="542" fill="${palette.paper}" stroke="${palette.ink}" stroke-opacity="0.16"/>
  <rect x="58" y="58" width="1084" height="514" fill="none" stroke="${palette.ink}" stroke-opacity="0.08"/>
  <g fill="none" stroke="${palette.ink}">
    <circle cx="1012" cy="160" r="56" stroke-opacity="0.65"/>
    <circle cx="1012" cy="160" r="47" stroke-opacity="0.22"/>
    <path d="M116 379h94 M116 468h968" stroke-opacity="0.22"/>
  </g>
  <text x="1012" y="171" text-anchor="middle" font-family="DejaVu Serif, Georgia, serif"
    font-size="32" letter-spacing="2" fill="${palette.ink}">ТТ</text>
  <g font-family="DejaVu Sans, Arial, sans-serif" fill="${palette.caption}">
    <text x="116" y="145" font-size="19" letter-spacing="3">КАТАЛОГ ПОДРЯДЧИКОВ</text>
    <text x="116" y="526" font-size="18" letter-spacing="3">ТИЛИ-ТИЛИ</text>
  </g>
</svg>`
  const labels = await Promise.all([
    previewLabel(firstLine, 'DejaVu Serif 39', palette.ink, 268, 54),
    previewLabel(secondLine, 'DejaVu Serif 39', palette.ink, 327, 54),
    previewLabel(city, 'DejaVu Sans 26', palette.caption, 415, 36),
  ])
  return sharp(Buffer.from(svg)).composite(labels.flat()).png().toBuffer()
}

export async function vendorLinkPreviewRoutes(app: FastifyInstance) {
  async function loadPreview(vendorId: string): Promise<Preview> {
    if (!app.appConfig.vendorLinkPreviewEnabled || !app.db) throw notFound('Превью недоступно')
    const { rows: [record] } = await app.db.query<Preview>(
      `select v.id, v.name, c.name as city from vendors v ${VENDOR_LIVE_JOIN}
         left join cities c on c.id = v.city_id
        where v.id = $1 and v.published_at is not null`,
      [vendorId],
    )
    if (!record) throw notFound('Превью недоступно')
    return { id: record.id, name: previewText(record.name) || 'Специалист на Тили-тили', city: previewText(record.city ?? '') || null }
  }

  app.get<PreviewRequest>('/catalog/vendors/:vendorId/link-preview', { schema: { params } }, async (request, reply) => {
    const profile = await loadPreview(request.params.vendorId)
    return reply.type('text/html; charset=utf-8').send(previewHtml(profile, app.appConfig.publicWebOrigin))
  })

  app.get<PreviewRequest>('/catalog/vendors/:vendorId/link-preview/image', { schema: { params } }, async (request, reply) => {
    const profile = await loadPreview(request.params.vendorId)
    return reply.type('image/png').send(await previewPng(profile))
  })
}
