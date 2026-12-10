import { useLayoutEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { accessTokenForWs } from '@/lib/api/client'
import { t } from '@/lib/i18n'
import { offlineGeneration, offlineScope } from '@/lib/offlineAccess'
import { findFloorOverlap, type FloorNode, type FloorTable } from '@/lib/seatingFloor'
import { useLegacyActionScope } from '@/lib/useLegacyActionScope'
import { readSeating } from '@/lib/useSeating'

type FloorPrintProps = { weddingId: string; generation: number; nodes: readonly FloorNode[]; layoutUnchanged: () => boolean; reload: () => void }

function tableStamp(tables: readonly FloorTable[]) {
  const relevant = tables.map(({ id, name, seated, capacity }) => [id, name, seated, capacity] as const)
  return JSON.stringify(relevant.sort(([left], [right]) => left.localeCompare(right)))
}

export function SeatingFloorPrint({ weddingId, generation, nodes, layoutUnchanged, reload }: FloorPrintProps) {
  const capture = useLegacyActionScope('seating-floor-print', weddingId)
  const stamp = JSON.stringify(nodes)
  const current = useRef(stamp)
  const mounted = useRef(false)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const overlap = findFloorOverlap(nodes)

  useLayoutEffect(() => { current.current = stamp }, [stamp])
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  async function print() {
    if (pending.current || overlap) return
    const scope = offlineScope(accessTokenForWs())
    if (!scope) return
    const access = capture()
    if (!access.isCurrent()) { setFailed(true); return }
    const isCurrent = () => mounted.current && current.current === stamp && access.isCurrent()
      && navigator.onLine && generation === offlineGeneration() && layoutUnchanged()
    if (!isCurrent()) return

    const expected = tableStamp(nodes)
    const verify = async () => {
      const data = await readSeating(weddingId, scope, isCurrent)
      const counts = new Map<string, number>()
      for (const guest of data.guests) {
        if (guest.tableId && guest.status !== 'no') counts.set(guest.tableId, (counts.get(guest.tableId) ?? 0) + 1)
      }
      const tables = data.tables.map(row => ({ id: row.id ?? '', name: row.name ?? '', capacity: row.capacity ?? 8, seated: counts.get(row.id ?? '') ?? 0 }))
      if (!isCurrent()) throw new Error('Floor print is no longer current')
      if (tableStamp(tables) !== expected) {
        reload()
        throw new Error('Floor seating snapshot changed')
      }
    }
    pending.current = true
    setBusy(true)
    setFailed(false)
    try {
      await verify()
      if (!isCurrent()) return
      const { downloadSeatingFloorPdf } = await import('@/lib/localPdf')
      await downloadSeatingFloorPdf({ nodes, filename: 'tili-floor-plan-a3.pdf', isCurrent, beforeDownload: verify })
    } catch {
      if (isCurrent()) setFailed(true)
    } finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  return <div className="mt-3 space-y-2">
    {overlap && <p className="text-xs text-[var(--soft)]">{t('Разведите перекрытые столы для печати')} · {overlap[0].name}, {overlap[1].name}</p>}
    <button type="button" disabled={busy || !!overlap} aria-busy={busy} onClick={() => void print()}
      className="press inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-3 text-sm disabled:opacity-50">
      <Download size={15} aria-hidden="true" />{busy ? t('Готовим PDF…') : t('Скачать схему зала A3')}
    </button>
    {failed && <p role="alert" className="text-xs text-[var(--rose-ink)]">{t('Не удалось скачать схему. Попробуйте ещё раз.')}</p>}
  </div>
}
