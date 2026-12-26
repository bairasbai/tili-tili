import type { Schema, Template } from '@pdfme/common'
import { t } from './i18n'
import { printableSeatingLabel } from './printableSeatingLabel'
import { FLOOR_WIDTH, findFloorOverlap, floorTableSize, type FloorNode } from './seatingFloor'

const paper = { width: 420, height: 297 }
const scale = 0.53
const top = 35
const left = (paper.width - FLOOR_WIDTH * scale) / 2
const fontName = 'ProjectSans'

export function prepareFloorPdf(nodes: readonly FloorNode[]): { template: Template; fields: Record<string, string> } {
  if (!nodes.length || findFloorOverlap(nodes)) throw new Error('Floor plan has no printable layout')
  const buffer = nodes.reduce((largest, node) => Math.max(largest, Math.ceil(floorTableSize(node).height / 2) + 2), 50)
  const band = Math.min(350, Math.floor((paper.height - top - 3) / scale) - 2 * buffer)
  const zones = new Map<number, FloorNode[]>()
  for (const node of nodes) {
    const zone = Math.floor(node.y / band)
    const group = zones.get(zone) ?? []
    group.push(node)
    zones.set(zone, group)
  }
  let sequence = 0
  const fields: Record<string, string> = {}
  const addText = (page: Schema[], text: string, x: number, y: number, width: number, height: number, fontSize: number, center = false) => {
    const name = `field-${++sequence}`
    fields[name] = printableSeatingLabel(text)
    page.push({ name, type: 'text', position: { x, y }, width, height, fontName, fontSize,
      alignment: center ? 'center' : 'left', verticalAlignment: 'middle', fontColor: '#1E1A16',
      dynamicFontSize: { min: 8, max: fontSize, fit: 'vertical' } })
  }
  const schemas = Array.from(zones.entries()).sort(([a], [b]) => a - b).map(([zone, group], pageIndex): Schema[] => {
    const page: Schema[] = []
    const yOnPage = (y: number) => top + (y - zone * band + buffer) * scale
    page.push({ type: 'rectangle', name: `outline-${zone}`, position: { x: left, y: top },
      width: FLOOR_WIDTH * scale, height: (band + 2 * buffer) * scale,
      readOnly: true, color: '#FFFFFF', borderColor: '#77706B', borderWidth: 0.3 })
    addText(page, t('Схема зала'), left, 11, 250, 12, 21)
    addText(page, `${t('Лист')} ${pageIndex + 1}/${zones.size} · ${t('Полоса схемы')} ${zone + 1} · ${t('Условная схема')}`, left, 25, 300, 7, 11)
    addText(page, t('Сцена вверху'), left + 305, 25, 76, 7, 12)
    if (zone === 0) addText(page, t('Сторона сцены'), left, yOnPage(15), FLOOR_WIDTH * scale, 10, 13, true)
    for (const [index, node] of group.entries()) {
      const shape = floorTableSize(node)
      const width = shape.width * scale, height = shape.height * scale
      const x = left + node.x * scale - width / 2, y = yOnPage(node.y) - height / 2
      page.push({ name: `table-${zone}-${index}`, type: node.shape === 'round' ? 'ellipse' : 'rectangle', position: { x, y }, width, height,
        readOnly: true, color: '#F7F3EE', borderColor: '#614E49', borderWidth: 0.45, radius: shape.radius * scale })
      // Leave a 1 mm gap above the occupancy line (at y + height - 12).
      addText(page, printableSeatingLabel(node.name) || t('Стол'), x + 5, y + 5, width - 10, height - 18, 14, true)
      addText(page, `${node.seated}/${node.capacity}`, x + 5, y + height - 12, width - 10, 8, 11, true)
    }
    return page
  })
  return { template: { basePdf: { ...paper, padding: [0, 0, 0, 0] }, schemas }, fields }
}

export async function createSeatingFloorPdf(nodes: readonly FloorNode[], font: Uint8Array): Promise<Uint8Array> {
  const prepared = prepareFloorPdf(nodes)
  const [{ generate }, { ellipse, rectangle, text }] = await Promise.all([import('@pdfme/generator'), import('@pdfme/schemas')])
  return generate({ template: prepared.template, inputs: [prepared.fields], plugins: { ellipse, rectangle, text },
    options: { font: { [fontName]: { data: new Uint8Array(font).buffer, fallback: true } } } })
}
