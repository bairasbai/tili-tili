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
  return value.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, ' ').replace(/\s+/gu, ' ').trim()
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

async function previewPng(profile: Preview): Promise<Buffer> {
  const characters = Array.from(profile.name)
  const firstLine = escapeMarkup(characters.slice(0, 24).join('').trimEnd())
  const secondLine = escapeMarkup(clip(characters.slice(24).join('').trimStart(), 24))
  const city = escapeMarkup(clip(profile.city ?? '', 38))
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#f5e8e0"/>
  <rect x="52" y="52" width="1096" height="526" rx="30" fill="#fffaf7"/>
  <g font-family="DejaVu Sans, Arial, sans-serif" fill="#37252c">
    <text x="112" y="167" font-size="26" fill="#845466">Тили-тили · Каталог подрядчиков</text>
    <text x="112" y="290" font-size="44" font-weight="bold">${firstLine}</text>
    <text x="112" y="351" font-size="44" font-weight="bold">${secondLine}</text>
    <text x="112" y="450" font-size="32" fill="#845466">${city}</text>
  </g></svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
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
