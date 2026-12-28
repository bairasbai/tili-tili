import { useEffect, useRef } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router'
import { beginLocalSessionAction, onSessionChanged, onSessionExpired } from '@/lib/api/client'

type Origin = 'leads' | 'lead' | 'deals' | 'inbox'
type ReturnPoint = { key: string; id: string; session: ReturnType<typeof beginLocalSessionAction>; close: () => void }

// У списка и вложенной карточки свои точки возврата. Данные заказа здесь не храним.
const points = new Map<Origin, ReturnPoint>()

export function useVendorReturn(origin: Origin, fresh: boolean) {
  const { key } = useLocation()
  const navigation = useNavigationType()
  const navigate = useNavigate()
  const region = useRef<HTMLDivElement>(null)
  const rows = useRef(new Map<string, HTMLButtonElement>())

  useEffect(() => {
    const point = points.get(origin)
    if (!fresh || navigation !== 'POP' || point?.key !== key) return
    try { point.session.assertCurrent() } catch { return } finally { point.close() }
    // Не забирать фокус, если человек уже продолжил работу во время загрузки.
    if (document.activeElement !== document.body) return
    const target = rows.current.get(point.id) ?? region.current
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'center' })
  }, [fresh, key, navigation, origin])

  function open(id: string | undefined, to: string) {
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
      points.set(origin, { key, id, session, close })
    }
    navigate(to)
  }

  function row(id: string | undefined | null, button: HTMLButtonElement | null) {
    if (!id) return
    if (button) rows.current.set(id, button)
    else rows.current.delete(id)
  }
  return { region, row, open }
}
