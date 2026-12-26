import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { key, t } from '@/lib/i18n'
import { FLOOR_STEP, FLOOR_WIDTH, floorHeight, floorNodes, floorOverlapIds, floorTableSize, floorShapes, parseFloorPositions, snapFloor, type FloorNode, type FloorPlacement, type FloorTable } from '@/lib/seatingFloor'
import { useRegisteredProgramNamespace } from '@/lib/offlineProgramHooks'
import { SeatingFloorPrint } from './SeatingFloorPrint'

const shapes = {
  round: key('Круглый стол'),
  rect: key('Прямоугольный стол'),
  long: key('Длинный стол'),
}
const arrows: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
}
type Drag = { id: string; pointer: number; dx: number; dy: number; position: FloorPlacement; moved: boolean }

type SeatingFloorProps = { weddingId: string; generation: number; tables: readonly FloorTable[]; reload: () => void }

export function SeatingFloorPlan({ weddingId, generation, tables, reload }: SeatingFloorProps) {
  const namespace = useRegisteredProgramNamespace()
  const storageKey = namespace ? `tt_seating_floor_v1:${JSON.stringify([namespace, weddingId])}` : null
  return <FloorEditor key={storageKey ?? weddingId} storageKey={storageKey} weddingId={weddingId} generation={generation} tables={tables} reload={reload} />
}

function FloorEditor({ storageKey, tables, weddingId, generation, reload }: SeatingFloorProps & { storageKey: string | null }) {
  const help = useId()
  const board = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const revealAfterMove = useRef<HTMLButtonElement | null>(null)
  const [state, setState] = useState(() => {
    try { return { positions: parseFloorPositions(storageKey ? sessionStorage.getItem(storageKey) : null), available: !!storageKey } }
    catch { return { positions: parseFloorPositions(null), available: false } }
  })
  const positionsRef = useRef(state.positions)
  const [expanded, setExpanded] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [preview, setPreview] = useState<Drag | null>(null)
  const height = floorHeight(tables.length)
  const nodes = floorNodes(tables, state.positions)
  const active = nodes.find(node => node.id === activeId) ?? nodes[0]
  const overlapIds = expanded ? floorOverlapIds(nodes.map(node => preview?.id === node.id ? { ...node, ...preview.position } : node)) : new Set<string>()
  const overlapHelp = `${help}-overlap`

  useLayoutEffect(() => {
    const button = revealAfterMove.current
    revealAfterMove.current = null
    if (button && button === document.activeElement) button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [state.positions])

  const save = (id: string, point: FloorPlacement) => {
    const next = new Map(positionsRef.current)
    next.set(id, point)
    const existing = new Set(tables.map(table => table.id))
    for (const tableId of next.keys()) if (!existing.has(tableId)) next.delete(tableId)
    positionsRef.current = next
    let available = !!storageKey
    try { if (storageKey) sessionStorage.setItem(storageKey, JSON.stringify([...next])) }
    catch { available = false }
    setState({ positions: next, available })
  }

  const pointOnBoard = (event: PointerEvent<HTMLButtonElement>) => {
    const rect = board.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return null
    return { x: (event.clientX - rect.left) / rect.width * FLOOR_WIDTH, y: (event.clientY - rect.top) / rect.height * height }
  }
  const beginDrag = (event: PointerEvent<HTMLButtonElement>, node: FloorNode) => {
    if (event.button !== 0 || drag.current) return
    const point = pointOnBoard(event)
    if (!point) return
    setActiveId(node.id)
    drag.current = { id: node.id, pointer: event.pointerId, dx: point.x - node.x, dy: point.y - node.y, position: node, moved: false }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const dragTo = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current
    const point = pointOnBoard(event)
    if (!current || current.pointer !== event.pointerId || !point) return
    const { shape, rotation } = current.position
    const position = { shape, rotation, ...snapFloor(point.x - current.dx, point.y - current.dy, height) }
    if (position.x === current.position.x && position.y === current.position.y) return
    const updated = { ...current, position, moved: true }
    drag.current = updated
    setPreview(updated)
  }
  const endDrag = (event: PointerEvent<HTMLButtonElement>, keep: boolean) => {
    const current = drag.current
    if (!current || current.pointer !== event.pointerId) return
    drag.current = null
    setPreview(null)
    if (keep && current.moved) save(current.id, current.position)
  }

  return <details className="card-s px-3.5 py-2 text-sm" onToggle={e => {
    setExpanded(e.currentTarget.open)
    if (!e.currentTarget.open) { drag.current = null; setPreview(null) }
  }}>
    <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">{t('Схема зала')}</summary>
    {expanded && active && <>
      <p id={help} className="pb-2 text-xs text-[var(--soft)]">{t('Перетаскивайте столы или двигайте их стрелками. Схема условная.')}</p>
      <div className="max-h-[460px] max-w-full overflow-auto rounded-lg border border-[var(--line)]" aria-label={t('Расположение столов')} role="region" tabIndex={0}>
        <div ref={board} className="relative bg-[var(--bg)]" style={{ width: FLOOR_WIDTH, height, backgroundImage: 'radial-gradient(var(--line) 1px, transparent 1px)', backgroundSize: `${FLOOR_STEP}px ${FLOOR_STEP}px` }}>
          <div className="absolute left-1/2 top-4 -translate-x-1/2 rounded-md border border-[var(--line)] bg-[var(--card)] px-4 py-1 text-xs">{t('Сторона сцены')}</div>
          {nodes.map(node => {
            const current = preview?.id === node.id ? preview.position : node
            const style = floorTableSize(current)
            const overlaps = overlapIds.has(node.id)
            return <button key={node.id} id={`${help}-table-${node.id}`} type="button" aria-pressed={active.id === node.id} aria-describedby={overlaps ? `${help} ${overlapHelp}` : help} data-overlap={overlaps ? 'true' : undefined}
              aria-label={`${node.name} · ${node.seated}/${node.capacity}`}
              className={`absolute flex touch-none cursor-grab flex-col items-center justify-center gap-0.5 border-2 border-[var(--line)] bg-[var(--card)] p-1 text-xs aria-pressed:border-[var(--rose-deep)] focus-visible:outline-2 focus-visible:outline-offset-2 ${overlaps ? 'ring-2 ring-[var(--rose-deep)]' : ''}`}
              style={{ left: current.x - style.width / 2, top: current.y - style.height / 2, width: style.width, height: style.height, borderRadius: style.radius, zIndex: active.id === node.id ? 1 : 0 }}
              onClick={() => setActiveId(node.id)} onPointerDown={e => beginDrag(e, node)} onPointerMove={dragTo}
              onPointerUp={e => endDrag(e, true)} onPointerCancel={e => endDrag(e, false)} onLostPointerCapture={e => endDrag(e, false)}
              onKeyDown={e => {
                const move = Object.hasOwn(arrows, e.key) ? arrows[e.key] : undefined
                if (!move) return
                e.preventDefault()
                if (drag.current) return
                revealAfterMove.current = e.currentTarget
                setActiveId(node.id)
                save(node.id, { shape: node.shape, rotation: node.rotation, ...snapFloor(node.x + FLOOR_STEP * move[0], node.y + FLOOR_STEP * move[1], height) })
              }}>
              {overlaps && <span aria-hidden="true" className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full border border-current bg-[var(--card)] font-bold text-[var(--ink)]">!</span>}
              <span className="max-w-full truncate font-semibold" title={node.name}>{node.name}</span>
              <span className="tabular-nums">{node.seated}/{node.capacity}</span>
            </button>
          })}
        </div>
      </div>
      {overlapIds.size > 0 && <p id={overlapHelp} className="pt-2 text-xs font-semibold text-[var(--ink)]">{t('Разведите перекрытые столы для печати')}</p>}
      <SeatingFloorPrint weddingId={weddingId} generation={generation} nodes={nodes} reload={reload}
        layoutUnchanged={() => !drag.current && positionsRef.current === state.positions} />
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <label className="flex min-w-0 items-center gap-2 text-xs">{t('Стол на схеме')}
          <select className="min-h-11 min-w-0 max-w-full rounded-md border border-[var(--line)] bg-[var(--card)] px-2" value={active.id}
            onChange={e => {
              setActiveId(e.target.value)
              document.getElementById(`${help}-table-${e.target.value}`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
            }}>
            {nodes.map(node => <option key={node.id} value={node.id}>{node.name} · {node.seated}/{node.capacity}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs">{t('Форма стола')}
          <select className="min-h-11 rounded-md border border-[var(--line)] bg-[var(--card)] px-2" value={active.shape}
            onChange={e => {
              const shape = floorShapes.find(value => value === e.target.value)
              if (shape) save(active.id, { x: active.x, y: active.y, shape, rotation: shape === 'round' ? undefined : active.rotation })
            }}>
            {floorShapes.map(shape => <option key={shape} value={shape}>{t(shapes[shape])}</option>)}
          </select>
        </label>
      </div>
      <p role="status" className="sr-only">{active.name} · {t('Позиция на схеме')}: {active.x / FLOOR_STEP}, {active.y / FLOOR_STEP}</p>
      <p className="pt-2 text-xs text-[var(--soft)]">{state.available ? t('Расположение сохраняется в этой вкладке.') : t('Расположение сохраняется, пока открыт этот экран.')}</p>
    </>}
  </details>
}
