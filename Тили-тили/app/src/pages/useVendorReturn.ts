import { useEffect, useRef } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router'
import { beginLocalSessionAction, onSessionChanged, onSessionExpired } from '@/lib/api/client'

type Origin = 'leads' | 'lead' | 'deals' | 'inbox' | 'profile' | 'pair-inbox' | 'admin-home' | 'admin-verifications' | 'vendor-analytics' | 'vendor-chats' | 'vendor-settings' | 'vendor-programs'
type ReturnPoint = { key: string; id: string; departed: boolean; context: unknown; session: ReturnType<typeof beginLocalSessionAction>; close: () => void }

// У списка и вложенной карточки свои точки возврата. Данные заказа здесь не храним.
const points = new Map<Origin, ReturnPoint>()

/** Read list controls before the restored list starts its fresh request. */
export function useVendorReturnContext<T>(origin: Origin): T | undefined {
  const { key } = useLocation()
  const navigation = useNavigationType()
  const point = points.get(origin)
  if (navigation !== 'POP' || !point?.departed || point.key !== key) return undefined
  try {
    point.session.assertCurrent()
    return point.context as T | undefined
  } catch {
    return undefined
  }
}

export function useVendorReturn<T = undefined>(origin: Origin, fresh: boolean) {
  const { key } = useLocation()
  const navigation = useNavigationType()
  const navigate = useNavigate()
  const region = useRef<HTMLDivElement>(null)
  const rows = useRef(new Map<string, HTMLElement>())

  useEffect(() => () => {
    const point = points.get(origin)
    if (point?.key === key) point.departed = true
  }, [origin, key])

  useEffect(() => {
    const point = points.get(origin)
    if (!fresh || navigation !== 'POP' || !point?.departed || point.key !== key) return
    // В этом же переходе оболочка сначала сбрасывает прокрутку для нового пути.
    const frame = requestAnimationFrame(() => {
      if (points.get(origin) !== point) return
      try { point.session.assertCurrent() } catch { return } finally { point.close() }
      if (document.activeElement !== document.body) return
      const target = rows.current.get(point.id) ?? region.current
      target?.focus({ preventScroll: true })
      target?.scrollIntoView?.({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [fresh, key, navigation, origin])

  function remember(id: string | undefined, context?: T) {
    points.get(origin)?.close()
    if (id) {
      const session = beginLocalSessionAction()
      const close = () => {
        changed()
        expired()
        session.close()
        points.delete(origin)
      }
      const changed = onSessionChanged(close)
      const expired = onSessionExpired(close)
      points.set(origin, { key, id, departed: false, context, session, close })
    }
  }

  function open(id: string | undefined, to: string, state?: unknown, context?: T) {
    remember(id, context)
    navigate(to, { state })
  }

  function row(id: string | undefined | null, node: HTMLElement | null) {
    if (!id) return
    if (node) rows.current.set(id, node)
    else rows.current.delete(id)
  }
  return { region, row, open, remember }
}
