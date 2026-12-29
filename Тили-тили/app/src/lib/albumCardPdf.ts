import type { Schema, Template } from '@pdfme/common'
import { t } from './i18n'
import { getStationeryTheme, type StationeryThemeId } from './stationeryThemes'

export type AlbumCardPdf = { title: string; instructions: string; qrValue: string; theme?: StationeryThemeId }

export function albumCardInstructions(): string {
  return [
    t('1. Откройте личное приглашение от пары.'),
    t('2. Отсканируйте QR в том же браузере.'),
  ].join('\n')
}

export async function createAlbumCardPdf(card: AlbumCardPdf, font: Uint8Array): Promise<Uint8Array> {
  const theme = getStationeryTheme(card.theme)
  const colored = theme.id !== 'white'
  const decoration: Schema[] = colored ? [
    { name: 'face', type: 'rectangle', position: { x: 55.3, y: 115.3 }, width: 99.4, height: 81.4,
      readOnly: true, color: theme.paper, borderWidth: 0 },
    { name: 'frame', type: 'rectangle', position: { x: 58, y: 118 }, width: 94, height: 76,
      readOnly: true, color: theme.panel, borderColor: theme.border, borderWidth: 0.3 },
    { name: 'accent', type: 'line', position: { x: 95, y: 193 }, width: 20, height: 0.25,
      readOnly: true, color: theme.accent },
    { name: 'qr-background', type: 'rectangle', position: { x: 79, y: 129.5 }, width: 52, height: 47,
      readOnly: true, color: '#FFFFFF', borderWidth: 0 },
  ] : []
  const [{ generate }, { barcodes, line, rectangle, text }] = await Promise.all([
    import('@pdfme/generator'), import('@pdfme/schemas'),
  ])
  const template: Template = {
    basePdf: { width: 210, height: 297, padding: [0, 0, 0, 0] },
    schemas: [[
      { name: 'cut', type: 'rectangle', position: { x: 55, y: 33 }, width: 100, height: 164,
        readOnly: true, color: '#FFFFFF', borderColor: '#969696', borderWidth: 0.2 },
      ...decoration,
      { name: 'fold', type: 'line', position: { x: 57, y: 115 }, width: 96, height: 0.2, readOnly: true, color: '#969696' },
      { name: 'title', type: 'text', position: { x: 60, y: 119 }, width: 90, height: 10,
        fontName: 'ProjectSans', fontSize: 16, fontColor: theme.ink, alignment: 'center', verticalAlignment: 'middle' },
      { name: 'qrValue', type: 'qrcode', position: colored ? { x: 86.5, y: 134.5 } : { x: 84, y: 131 },
        width: colored ? 37 : 42, height: colored ? 37 : 42 },
      { name: 'instructions', type: 'text', position: { x: 63, y: 177 }, width: 84, height: 15,
        fontName: 'ProjectSans', fontSize: 10, fontColor: theme.ink, lineHeight: 1.25, alignment: 'center', verticalAlignment: 'middle' },
    ]],
  }
  return generate({ template, inputs: [{ title: card.title, instructions: card.instructions, qrValue: card.qrValue }],
    plugins: { qrcode: barcodes.qrcode, line, rectangle, text },
    options: { font: { ProjectSans: { data: new Uint8Array(font).buffer, fallback: true } } } })
}
