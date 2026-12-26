import { useRef, useState } from 'react'
import { X } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { t } from '@/lib/i18n'

type Props = {
  label: string
  weddingId: string | null
  base: readonly string[]
  shown: unknown
  locked: boolean
  onConfirm: () => void
  focusFallback: () => void
}
type Snapshot = Pick<Props, 'label' | 'weddingId' | 'base' | 'shown'>

// Confirm only the list revision and item the user actually saw.
export function canConfirmAntiGiftRemoval(snapshot: Snapshot | null, current: Snapshot & { locked: boolean }): boolean {
  return !!snapshot && !current.locked && current.weddingId !== null &&
    snapshot.weddingId === current.weddingId && snapshot.label === current.label &&
    snapshot.base === current.base && snapshot.shown === current.shown && current.base.includes(current.label)
}

export function AntiGiftRemoveButton({ label, weddingId, base, shown, locked, onConfirm, focusFallback }: Props) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const consumed = useRef(false)
  const current = { label, weddingId, base, shown, locked }
  const canOpen = !locked && weddingId !== null && base.includes(label)
  const canConfirm = canConfirmAntiGiftRemoval(snapshot, current)
  return <AlertDialog open={snapshot !== null} onOpenChange={open => {
    if (open && canOpen) {
      consumed.current = false
      setSnapshot({ label, weddingId, base, shown })
    } else setSnapshot(null)
  }}>
    <AlertDialogTrigger asChild>
      <button ref={trigger} type="button" disabled={!canOpen} className="press min-h-11 min-w-11 inline-flex items-center justify-center disabled:opacity-50" aria-label={`${t('Удалить')}: ${label}`}><X size={12} aria-hidden /></button>
    </AlertDialogTrigger>
    <AlertDialogContent className="bg-[var(--card)] text-[var(--ink)] border-[var(--line)]" onCloseAutoFocus={event => {
      if (!trigger.current?.isConnected || trigger.current.disabled) {
        event.preventDefault()
        focusFallback()
      }
    }}>
      <AlertDialogHeader>
        <AlertDialogTitle>{t('Удалить?')}</AlertDialogTitle>
        <AlertDialogDescription className="min-w-0 break-words text-[var(--soft)]">{label}</AlertDialogDescription>
      </AlertDialogHeader>
      {!canConfirm && <p role="status" className="text-sm text-[var(--soft)]">{t('Данные изменились. Обновите список и повторите действие')}</p>}
      <AlertDialogFooter>
        <AlertDialogCancel type="button" className="min-h-11 border-[var(--line)] bg-[var(--card)] text-[var(--ink)]">{t('Отмена')}</AlertDialogCancel>
        <AlertDialogAction type="button" disabled={!canConfirm} className="min-h-11" onClick={event => {
          if (!canConfirm || consumed.current) { event.preventDefault(); return }
          consumed.current = true
          onConfirm()
        }}>{t('Удалить')}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
