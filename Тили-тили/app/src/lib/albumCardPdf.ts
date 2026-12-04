import type { Template } from '@pdfme/common'

export type AlbumCardPdf = { title: string; instructions: string; qrValue: string }

export async function createAlbumCardPdf(card: AlbumCardPdf, font: Uint8Array): Promise<Uint8Array> {
  const [{ generate }, { barcodes, line, rectangle, text }] = await Promise.all([
    import('@pdfme/generator'), import('@pdfme/schemas'),
  ])
  const template: Template = {
    basePdf: { width: 210, height: 297, padding: [0, 0, 0, 0] },
    schemas: [[
      { name: 'cut', type: 'rectangle', position: { x: 55, y: 33 }, width: 100, height: 164,
        readOnly: true, color: '#FFFFFF', borderColor: '#969696', borderWidth: 0.2 },
      { name: 'fold', type: 'line', position: { x: 57, y: 115 }, width: 96, height: 0.2, readOnly: true, color: '#969696' },
      { name: 'title', type: 'text', position: { x: 60, y: 119 }, width: 90, height: 10,
        fontName: 'ProjectSans', fontSize: 16, alignment: 'center', verticalAlignment: 'middle' },
      { name: 'qrValue', type: 'qrcode', position: { x: 84, y: 131 }, width: 42, height: 42 },
      { name: 'instructions', type: 'text', position: { x: 63, y: 177 }, width: 84, height: 15,
        fontName: 'ProjectSans', fontSize: 10, lineHeight: 1.25, alignment: 'center', verticalAlignment: 'middle' },
    ]],
  }
  return generate({ template, inputs: [{ title: card.title, instructions: card.instructions, qrValue: card.qrValue }],
    plugins: { qrcode: barcodes.qrcode, line, rectangle, text },
    options: { font: { ProjectSans: { data: new Uint8Array(font).buffer, fallback: true } } } })
}
