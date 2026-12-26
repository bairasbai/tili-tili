// @vitest-environment node
import { readFileSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import { setI18nLang } from './i18n'
import { findFloorOverlap, floorNodes, type FloorNode } from './seatingFloor'
import { createSeatingFloorPdf, prepareFloorPdf } from './seatingFloorPdf'

const table = (id: string, x: number, y: number, shape: FloorNode['shape'] = 'round'): FloorNode => ({ id, name: `Стол ${id}`, x, y, shape, seated: 2, capacity: 8 })
afterEach(() => setI18nLang('ru'))

it('lays out every server table once across A3 sheets and keeps band-edge figures inside each page', () => {
  const nodes = [table('0', 120, 100), table('1', 400, 340), table('2', 120, 350, 'rect'), table('3', 400, 720, 'long')]
  const { template, fields } = prepareFloorPdf(nodes)
  expect(template.basePdf).toEqual({ width: 420, height: 297, padding: [0, 0, 0, 0] })
  expect(template.schemas).toHaveLength(3)
  expect(template.schemas.flat().filter(schema => schema.name.startsWith('table-')).map(schema => schema.type)).toEqual(['ellipse', 'ellipse', 'rectangle', 'rectangle'])
  for (const node of nodes) expect(Object.values(fields).filter(text => text === node.name)).toHaveLength(1)
  for (const page of template.schemas) for (const item of page) {
    const { x, y } = item.position
    expect(x).toBeGreaterThan(0)
    expect(x + item.width).toBeLessThan(420)
    expect(y).toBeGreaterThan(0)
    expect(y + item.height).toBeLessThan(297)
  }
})

it('keeps table name and occupancy text boxes positive and separate for every supported shape and rotation', () => {
  for (const shape of ['round', 'rect', 'long'] as const) for (const rotation of [0, 90] as const) {
    const node = { ...table('test', 240, 200, shape), name: 'Очень длинное название стола', rotation }
    const { template, fields } = prepareFloorPdf([node])
    const page = template.schemas[0]!
    const frame = page.find(item => item.name.startsWith('table-'))!
    const name = page.find(item => fields[item.name] === node.name)!
    const occupancy = page.find(item => fields[item.name] === '2/8')!
    for (const item of [name, occupancy]) {
      expect(item.width).toBeGreaterThan(0)
      expect(item.height).toBeGreaterThan(0)
      expect(item.position.x).toBeGreaterThanOrEqual(frame.position.x)
      expect(item.position.y).toBeGreaterThanOrEqual(frame.position.y)
      expect(item.position.x + item.width).toBeLessThanOrEqual(frame.position.x + frame.width + 1e-9)
      expect(item.position.y + item.height).toBeLessThanOrEqual(frame.position.y + frame.height + 1e-9)
    }
    expect(occupancy.position.y - (name.position.y + name.height)).toBeCloseTo(1, 9)
  }
})

it('rejects overlapped circles and rectangles and allows a touching boundary', () => {
  const a = table('a', 120, 120)
  expect(findFloorOverlap([a, table('b', 120, 120)])).not.toBeNull()
  expect(findFloorOverlap([a, table('b', 208, 120)])).toBeNull()
  expect(findFloorOverlap([a, table('b', 215, 120, 'rect')])).not.toBeNull()
  expect(findFloorOverlap([a, table('b', 215, 190, 'rect')])).toBeNull()
  expect(findFloorOverlap([table('a', 120, 120, 'long'), table('b', 250, 120, 'long')])).not.toBeNull()
  expect(findFloorOverlap([table('a', 120, 120, 'long'), table('b', 260, 180, 'long')])).toBeNull()
  expect(() => prepareFloorPdf([a, table('b', 120, 120)])).toThrow()
  expect(() => prepareFloorPdf([])).toThrow()
})

it('keeps rotated tables inside the page outlines at the edges of an A3 band', () => {
  const nodes = [
    { ...table('1', 240, 340, 'long'), rotation: 90 as const },
    { ...table('2', 520, 660, 'long'), rotation: 90 as const },
  ]
  const { template } = prepareFloorPdf(nodes)
  for (const page of template.schemas) {
    const outline = page.find(item => item.name.startsWith('outline-'))!
    for (const item of page.filter(field => field.name.startsWith('table-'))) {
      expect(item.height).toBeGreaterThan(item.width)
      expect(item.position.y).toBeGreaterThan(outline.position.y)
      expect(item.position.y + item.height).toBeLessThan(outline.position.y + outline.height)
    }
  }
})

it('keeps unrelated roster fields out of the drawing model', () => {
  const tableWithDetails = { id: 't1', name: 'Семья', capacity: 8, seated: 2, guests: [{ name: 'PRIVATE', diet: 'PRIVATE' }] }
  expect(floorNodes([tableWithDetails], new Map())[0]).toEqual({ id: 't1', name: 'Семья', capacity: 8, seated: 2, x: 120, y: 120, shape: 'round' })
})

it('marks the stage direction and original section even if earlier sections are empty', () => {
  const { template, fields } = prepareFloorPdf([table('1', 120, 360), table('2', 300, 420)])
  expect(template.schemas).toHaveLength(1)
  expect(Object.values(fields)).toContain('Лист 1/1 · Полоса схемы 2 · Условная схема')
  expect(Object.values(fields)).toContain('Сцена вверху')
})

it.each(['ru', 'en'] as const)('generates an actual PDF with 31 tables in %s', async lang => {
  setI18nLang(lang)
  const font = new Uint8Array(readFileSync('public/fonts/pdf/ProjectSans.ttf'))
  const nodes = floorNodes(Array.from({ length: 31 }, (_, index) => ({ id: String(index), name: `${lang === 'ru' ? 'Семья' : 'Family'} ${index + 1}`, seated: 1, capacity: 10 })), new Map())
  const prepared = prepareFloorPdf(nodes)
  expect(prepared.template.schemas).toHaveLength(4)
  const bytes = await createSeatingFloorPdf(nodes, font)
  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe('%PDF-')
}, 30000)
