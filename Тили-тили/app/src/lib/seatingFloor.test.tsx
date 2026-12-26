// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SeatingFloorPlan } from '@/components/SeatingFloorPlan'
import { saveTokens } from './api/client'
import { setI18nLang } from './i18n'
import { FLOOR_WIDTH, findFloorOverlap, floorHeight, floorNodes, floorOverlapIds, floorTableSize, parseFloorPositions, snapFloor } from './seatingFloor'

it('starts from the server placement on a new tab and preserves a rotated local override', () => {
  const imported = { id: 'imported', name: 'Стол', capacity: 24, seated: 0,
    initialPlacement: { x: 240, y: 200, shape: 'long', rotation: 90 } as const }
  const node = floorNodes([imported], new Map())[0]!
  expect(node).toMatchObject({ x: 240, y: 200, shape: 'long', rotation: 90 })
  expect(floorTableSize(node)).toMatchObject({ width: 64, height: 144 })
  const local = parseFloorPositions(JSON.stringify([[imported.id, { ...imported.initialPlacement, x: 260 }]]))
  expect(floorNodes([imported], local)[0]).toMatchObject({ x: 260, y: 200, rotation: 90 })
})

const tabletop = (index: number) => ({ id: `table-${index}`, name: `Стол ${index}`, capacity: 8, seated: Math.min(index, 8) })
const tables = [tabletop(2), tabletop(3)]
const token = (user: string) => ({ accessToken: `e30.${btoa(JSON.stringify({ sub: user, sid: 'fixture-session' }))}.fixture`, refreshToken: 'fixture' })

afterEach(() => { cleanup(); saveTokens(null); sessionStorage.clear(); setI18nLang('ru'); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('allocates distinct initial positions and fits the final row even with many real tables', () => {
  const large = Array.from({ length: 31 }, (_, index) => tabletop(index))
  const height = floorHeight(large.length)
  const nodes = floorNodes(large, new Map())
  expect(new Set(nodes.map(({ x, y }) => `${x}:${y}`)).size).toBe(31)
  expect(nodes[30]).toMatchObject({ id: 'table-30', seated: 8, x: 120, y: 1320 })
  expect(nodes.every(node => node.x >= 80 && node.x <= FLOOR_WIDTH - 80 && node.y >= 100 && node.y <= height - 60)).toBe(true)
})

it('marks every intersecting table but keeps the first print-blocking pair and excludes touching outlines', () => {
  const nodes = [
    { ...tabletop(1), x: 100, y: 120, shape: 'round' },
    { ...tabletop(2), x: 180, y: 120, shape: 'round' },
    { ...tabletop(3), x: 400, y: 220, shape: 'rect' },
    { ...tabletop(4), x: 500, y: 220, shape: 'rect' },
    { ...tabletop(5), x: 612, y: 220, shape: 'rect' },
  ] as const
  expect([...floorOverlapIds(nodes)].sort()).toEqual(['table-1', 'table-2', 'table-3', 'table-4'])
  expect(findFloorOverlap(nodes)?.map(node => node.id)).toEqual(['table-1', 'table-2'])
  expect(findFloorOverlap([nodes[3], nodes[4]])).toBeNull()
})

it('rejects invalid stored positions, clamps valid extremes, and handles deleted tables', () => {
  const restore = parseFloorPositions(JSON.stringify([
    ['table-2', { x: -20, y: 99999, shape: 'long' }],
    ['table-3', { x: '100', y: 120, shape: 'round' }],
    ['table-removed', { x: 120, y: 100, shape: 'rect' }],
  ]))
  expect(restore.size).toBe(2)
  const height = floorHeight(tables.length)
  expect(snapFloor(719, -1, height)).toEqual({ x: 640, y: 100 })
  expect(floorNodes(tables, restore)).toMatchObject([{ id: 'table-2', x: 80, y: height - 60, shape: 'long' }, { id: 'table-3', x: 360, y: 120, shape: 'round' }])
  expect(parseFloorPositions('{unreadable')).toEqual(new Map())
})

const open = async (weddingId: string) => {
  const mounted = render(<SeatingFloorPlan weddingId={weddingId} tables={tables} generation={0} reload={() => {}} />)
  fireEvent.click(screen.getByText('Схема зала', { selector: 'summary' }))
  await screen.findByRole('region', { name: 'Расположение столов' })
  return mounted
}
const first = () => screen.getByRole('button', { name: 'Стол 2 · 2/8' })

it('moves the actual table using the keyboard and restores tab-local geometry only for the same wedding and session', async () => {
  saveTokens(token('fixture-user1'))
  const initial = await open('w1')
  expect(first().style.left).toBe('76px')
  const reveal = vi.fn()
  Object.defineProperty(first(), 'scrollIntoView', { configurable: true, value: reveal })
  first().focus()
  fireEvent.keyDown(first(), { key: 'ArrowRight' })
  expect(first().style.left).toBe('96px')
  expect(reveal).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
  fireEvent.change(screen.getByRole('combobox', { name: 'Форма стола' }), { target: { value: 'long' } })
  expect(first().style.left).toBe('68px')
  expect(screen.getByRole('status').textContent).toContain('7, 6')
  expect(sessionStorage.getItem(sessionStorage.key(0)!)).toBe('[["table-2",{"x":140,"y":120,"shape":"long"}]]')
  initial.unmount()
  const b = await open('w2')
  expect(first().style.left).toBe('76px')
  b.unmount()
  const restored = await open('w1')
  expect(first().style.left).toBe('68px')
  restored.unmount()
  saveTokens(token('fixture-user2'))
  await open('w1')
  expect(first().style.left).toBe('76px')
})

it('can select and raise either table when their positions overlap', async () => {
  await open('w1')
  const a = first()
  expect(a.getAttribute('data-overlap')).toBeNull()
  for (let i = 0; i < 12; i++) fireEvent.keyDown(a, { key: 'ArrowRight' })
  const b = screen.getByRole('button', { name: 'Стол 3 · 3/8' })
  expect(a.style.left).toBe(b.style.left)
  expect(a.getAttribute('data-overlap')).toBe('true')
  expect(b.getAttribute('data-overlap')).toBe('true')
  const descriptions = (a.getAttribute('aria-describedby') ?? '').split(' ')
  expect(descriptions.some(id => document.getElementById(id)?.textContent?.includes('Разведите перекрытые столы для печати'))).toBe(true)
  expect(a.style.zIndex).toBe('1')
  fireEvent.change(screen.getByRole('combobox', { name: 'Стол на схеме' }), { target: { value: 'table-3' } })
  expect(b.getAttribute('aria-pressed')).toBe('true')
  expect(b.style.zIndex).toBe('1')
  expect(a.style.zIndex).toBe('0')
  for (let i = 0; i < 5; i++) fireEvent.keyDown(b, { key: 'ArrowRight' })
  expect(a.getAttribute('data-overlap')).toBeNull()
  expect(b.getAttribute('data-overlap')).toBeNull()
})

it('never commits a cancelled gesture and places a dragged table at the grid position on release', async () => {
  class PointerFixture extends MouseEvent {
    pointerId: number
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1 }
  }
  vi.stubGlobal('PointerEvent', PointerFixture)
  await open('w1')
  const board = screen.getByRole('region', { name: 'Расположение столов' }).firstElementChild!
  vi.spyOn(board, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 25, FLOOR_WIDTH, floorHeight(tables.length)))
  const table = first()
  fireEvent.pointerDown(table, { button: 0, pointerId: 3, clientX: 135, clientY: 150 })
  fireEvent.pointerMove(table, { pointerId: 3, clientX: 195, clientY: 190 })
  expect(table.style.left).toBe('136px')
  fireEvent.pointerCancel(table, { pointerId: 3 })
  expect(table.style.left).toBe('76px')
  fireEvent.pointerDown(table, { button: 0, pointerId: 4, clientX: 135, clientY: 150 })
  fireEvent.pointerMove(table, { pointerId: 4, clientX: 195, clientY: 190 })
  fireEvent.pointerUp(table, { pointerId: 4 })
  expect(table.style.left).toBe('136px')
  expect(table.style.top).toBe('116px')
  expect(screen.getByRole('status').textContent).toContain('9, 8')

  // The warning is after the scrolling region, so it cannot push the board down.
  const region = screen.getByRole('region', { name: 'Расположение столов' })
  const second = screen.getByRole('button', { name: 'Стол 3 · 3/8' })
  const indicators = (expected: string | null) => {
    expect(table.getAttribute('data-overlap')).toBe(expected)
    expect(second.getAttribute('data-overlap')).toBe(expected)
  }
  indicators(null)
  fireEvent.pointerDown(table, { button: 0, pointerId: 5, clientX: 195, clientY: 190 })
  fireEvent.pointerMove(table, { pointerId: 5, clientX: 375, clientY: 150 })
  expect(table.style.left).toBe('316px')
  expect(table.style.top).toBe('76px')
  indicators('true')
  const ids = (table.getAttribute('aria-describedby') ?? '').split(' ')
  const warning = ids.map(id => document.getElementById(id)).find(el => el?.textContent?.includes('Разведите перекрытые столы для печати'))
  expect(warning).toBeTruthy()
  expect(region.compareDocumentPosition(warning!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  fireEvent.pointerCancel(table, { pointerId: 5 })
  expect(table.style.left).toBe('136px')
  expect(table.style.top).toBe('116px')
  indicators(null)
  expect(warning!.isConnected).toBe(false)
  fireEvent.pointerDown(table, { button: 0, pointerId: 6, clientX: 195, clientY: 190 })
  fireEvent.pointerMove(table, { pointerId: 6, clientX: 375, clientY: 150 })
  indicators('true')
  fireEvent.pointerUp(table, { pointerId: 6 })
  expect(table.style.left).toBe('316px')
  expect(table.style.top).toBe('76px')
  indicators('true')
  expect(screen.getByRole('status').textContent).toContain('18, 6')
})
