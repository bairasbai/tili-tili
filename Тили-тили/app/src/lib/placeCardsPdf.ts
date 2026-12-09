import type { Schema, Template } from '@pdfme/common'
import { getStationeryTheme, type StationeryThemeId } from './stationeryThemes'

export type PlaceCard = { title: string; subtitle?: string }

const width = 88
const height = 62
const cardsPerPage = 8
const fontName = 'ProjectSans'

export async function createPlaceCardsPdf(cards: readonly PlaceCard[], font: Uint8Array, themeId?: StationeryThemeId): Promise<Uint8Array> {
  if (cards.length === 0) throw new Error('No place cards to print')
  const theme = getStationeryTheme(themeId)
  const [{ generate }, { line, rectangle, text }] = await Promise.all([
    import('@pdfme/generator'), import('@pdfme/schemas'),
  ])
  const pages: Schema[][] = []
  const fields: Record<string, string> = {}

  for (let index = 0; index < cards.length; index++) {
    const card = cards[index]
    const cell = index % cardsPerPage
    if (cell === 0) pages.push([])
    const page = pages[pages.length - 1]
    const x = 13 + (cell % 2) * (width + 8)
    const y = 13 + Math.floor(cell / 2) * (height + 5)
    const title = `title-${index}`
    const subtitle = `subtitle-${index}`
    fields[title] = card.title.replace(/\s+/g, ' ').trim()
    const tableLabel = (card.subtitle ?? '').replace(/\s+/g, ' ').trim()
    fields[subtitle] = tableLabel
    page.push(
      { name: `cut-${index}`, type: 'rectangle', position: { x, y }, width, height,
        readOnly: true, color: '#FFFFFF', borderColor: '#969696', borderWidth: 0.2 },
    )
    if (theme.id !== 'white') {
      page.push(
        { name: `face-${index}`, type: 'rectangle', position: { x: x + 0.3, y: y + 31.3 }, width: width - 0.6,
          height: height / 2 - 0.6, readOnly: true, color: theme.paper, borderWidth: 0 },
        { name: `frame-${index}`, type: 'rectangle', position: { x: x + 2, y: y + 33 }, width: width - 4,
          height: height / 2 - 5, readOnly: true, color: theme.panel, borderColor: theme.border, borderWidth: 0.25 },
        { name: `accent-${index}`, type: 'line', position: { x: x + 37, y: y + 60.2 }, width: 14,
          height: 0.24, readOnly: true, color: theme.accent },
      )
    }
    page.push(
      { name: `fold-${index}`, type: 'line', position: { x: x + 2, y: y + height / 2 },
        width: width - 4, height: 0.2, readOnly: true, color: '#969696' },
      { name: title, type: 'text', position: { x: x + 4, y: y + 33 }, width: width - 8, height: tableLabel ? 17 : 25,
        fontName, fontSize: 19, fontColor: theme.ink, alignment: 'center', verticalAlignment: 'middle',
        dynamicFontSize: { min: 9, max: 19, fit: 'vertical' } },
      { name: subtitle, type: 'text', position: { x: x + 4, y: y + 50 }, width: width - 8, height: 9,
        fontName, fontSize: 11, fontColor: theme.ink, alignment: 'center', verticalAlignment: 'middle',
        dynamicFontSize: { min: 8, max: 11, fit: 'vertical' } },
    )
  }

  const template: Template = { basePdf: { width: 210, height: 297, padding: [0, 0, 0, 0] }, schemas: pages }
  return generate({ template, inputs: [fields], plugins: { line, rectangle, text },
    options: { font: { [fontName]: { data: new Uint8Array(font).buffer, fallback: true } } } })
}
