export const FLOOR_WIDTH = 720
export const FLOOR_STEP = 20
export const floorShapes = ['round', 'rect', 'long'] as const
export type FloorShape = typeof floorShapes[number]
export const floorShapeSize = {
  round: { width: 88, height: 88, radius: 44 },
  rect: { width: 112, height: 64, radius: 8 },
  long: { width: 144, height: 64, radius: 8 },
} as const
export type FloorPlacement = { x: number; y: number; shape: FloorShape; rotation?: 0 | 90 }
export type FloorTable = { id: string; name: string; capacity: number; seated: number; initialPlacement?: FloorPlacement }
export type FloorNode = FloorTable & FloorPlacement
export type FloorPositions = ReadonlyMap<string, FloorPlacement>

export const floorHeight = (count: number) => 120 + Math.max(2, Math.ceil(count / 3)) * 120

export function floorTableSize({ shape, rotation }: Pick<FloorPlacement, 'shape' | 'rotation'>) {
  const { width, height, radius } = floorShapeSize[shape]
  return rotation === 90 ? { width: height, height: width, radius } : { width, height, radius }
}

export function snapFloor(x: number, y: number, height: number) {
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value / FLOOR_STEP) * FLOOR_STEP))
  return { x: clamp(x, 80, FLOOR_WIDTH - 80), y: clamp(y, 100, height - 60) }
}

export function floorNodes(tables: readonly FloorTable[], positions: FloorPositions): FloorNode[] {
  const height = floorHeight(tables.length)
  return tables.map(({ id, name, capacity, seated, initialPlacement }, index) => {
    const point = positions.get(id) ?? initialPlacement
    return { id, name, capacity, seated, ...snapFloor(point?.x ?? 120 + index % 3 * 240, point?.y ?? 120 + Math.floor(index / 3) * 120, height),
      shape: point?.shape ?? 'round', ...(point?.rotation === 90 ? { rotation: 90 } : {}) }
  })
}

function tablesIntersect(a: FloorNode, b: FloorNode): boolean {
  const first = floorTableSize(a), second = floorTableSize(b)
  const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y)
  const radius = first.radius + second.radius
  // Each outline is an inner rectangle expanded by its corner radius.
  const innerX = (first.width + second.width) / 2 - radius
  const innerY = (first.height + second.height) / 2 - radius
  return Math.hypot(Math.max(0, dx - innerX), Math.max(0, dy - innerY)) < radius
}

function* floorOverlapPairs(nodes: readonly FloorNode[]): Generator<readonly [FloorNode, FloorNode], void, undefined> {
  const ordered = [...nodes].sort((a, b) => a.x - b.x)
  for (const [index, a] of ordered.entries()) {
    for (let next = index + 1; next < ordered.length; next++) {
      const b = ordered[next]!
      if (b.x - a.x >= floorShapeSize.long.width) break
      if (tablesIntersect(a, b)) yield [a, b]
    }
  }
}

export function findFloorOverlap(nodes: readonly FloorNode[]): readonly [FloorNode, FloorNode] | null {
  for (const pair of floorOverlapPairs(nodes)) return pair
  return null
}

export function floorOverlapIds(nodes: readonly FloorNode[]): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const [a, b] of floorOverlapPairs(nodes)) { ids.add(a.id); ids.add(b.id) }
  return ids
}

export function parseFloorPositions(raw: string | null): Map<string, FloorPlacement> {
  const positions = new Map<string, FloorPlacement>()
  if (!raw || raw.length > 100_000) return positions
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return positions }
  if (!Array.isArray(parsed)) return positions
  for (const item of parsed) {
    if (!Array.isArray(item) || typeof item[0] !== 'string' || item[0].length > 128) continue
    const entry: unknown = item[1]
    if (!entry || typeof entry !== 'object' || !('x' in entry) || !('y' in entry) || !('shape' in entry)) continue
    const { x, y, shape } = entry
    const knownShape = floorShapes.find(value => value === shape)
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) && knownShape) {
      positions.set(item[0], { x, y, shape: knownShape, ...('rotation' in entry && entry.rotation === 90 ? { rotation: 90 } : {}) })
    }
  }
  return positions
}
