import type { MouseEvent } from 'react'
import { beginLocalSessionAction, onSessionChanged, onSessionExpired } from '@/lib/api/client'

type Origin = 'items' | 'week' | 'slot'
type RowPoint = { id: string; position: number }
type Point = RowPoint & {
  weddingId: string
  key: string
  source: symbol
  session: ReturnType<typeof beginLocalSessionAction>
  close: () => void
}

// Только одно место возврата на страницу. Названия и содержимое записей здесь не хранятся.
const points = new Map<Origin, Point>()

export const weddingRowState = (origin: Origin, key: string) => ({ weddingRowOrigin: origin, weddingRowKey: key })

function matchingPoint(origin: Origin, weddingId: string | null, key: string | undefined) {
  const point = points.get(origin)
  if (!key || !point || point.weddingId !== weddingId || point.key !== key) return
  try { point.session.assertCurrent(); return point } catch { point.close() }
}

function originKey(state: unknown, origin: Origin): string | undefined {
  const value = state as Partial<ReturnType<typeof weddingRowState>> | null
  if (value?.weddingRowOrigin === origin && typeof value.weddingRowKey === 'string') return value.weddingRowKey
}

export function rememberWeddingRow(event: MouseEvent<HTMLElement>, origin: Origin, weddingId: string | null,
  key: string, source: symbol, id: string, position = 0) {
  if (!weddingId || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  points.get(origin)?.close()
  const session = beginLocalSessionAction()
  const close = () => {
    changed()
    expired()
    session.close()
    if (points.get(origin)?.close === close) points.delete(origin)
  }
  const changed = onSessionChanged(close)
  const expired = onSessionExpired(close)
  points.set(origin, { weddingId, key, source, id, position, session, close })
}

export function weddingRowBackState(origin: Origin, weddingId: string | null, state: unknown) {
  const point = matchingPoint(origin, weddingId, originKey(state, origin))
  return point ? weddingRowState(origin, point.key) : undefined
}

export function takeWeddingRow(origin: Origin, weddingId: string | null, state: unknown, reader: symbol, backKey?: string): RowPoint | null {
  const point = matchingPoint(origin, weddingId, originKey(state, origin) ?? backKey)
  // Пока новый маршрут загружается, исходный экран может перечитать данные.
  // Он оставляет сохранённую точку для экземпляра, который смонтируется при возврате.
  if (!point || point.source === reader) return null
  point.close()
  return { id: point.id, position: point.position }
}
