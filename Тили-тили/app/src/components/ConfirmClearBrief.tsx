import { useRef, useState } from 'react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { t } from '@/lib/i18n'

type Snapshot = { source: string; version: string; brief: object }
type Props = Snapshot & { disabled: boolean; className: string; onConfirm: () => void; focusFallback: () => void }
export function canConfirmClearBrief(snapshot: Snapshot | null, current: Snapshot & { disabled: boolean }): boolean {
  return !!snapshot && !current.disabled && snapshot.source === current.source &&
    snapshot.version === current.version && snapshot.brief === current.brief
}

export function ConfirmClearBrief({ source, version, brief, disabled, className, onConfirm, focusFallback }: Props) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const consumed = useRef(false)
  const canConfirm = canConfirmClearBrief(snapshot, { source, version, brief, disabled })
  return <AlertDialog open={snapshot !== null} onOpenChange={open => {
    if (open && !disabled) {
      consumed.current = false
      setSnapshot({ source, version, brief })
    } else setSnapshot(null)
  }}>
    <AlertDialogTrigger asChild><button ref={trigger} type="button" disabled={disabled} className={className}>{t('Очистить пожелания')}</button></AlertDialogTrigger>
    <AlertDialogContent className="bg-[var(--card)] text-[var(--ink)] border-[var(--line)]" onCloseAutoFocus={event => {
      if (!trigger.current?.isConnected || trigger.current.disabled) {
        event.preventDefault()
        focusFallback()
      }
    }}>
      <AlertDialogHeader>
        <AlertDialogTitle>{t('Очистить сохранённые пожелания?')}</AlertDialogTitle>
        <AlertDialogDescription className="text-[var(--soft)]">{t('Сохранённые пожелания будут очищены после подтверждения.')}</AlertDialogDescription>
      </AlertDialogHeader>
      {!canConfirm && <p role="status" className="text-sm text-[var(--soft)]">{t('Данные изменились. Обновите список и повторите действие')}</p>}
      <AlertDialogFooter>
        <AlertDialogCancel type="button" className="min-h-11 border-[var(--line)] bg-[var(--card)] text-[var(--ink)]">{t('Отмена')}</AlertDialogCancel>
        <AlertDialogAction type="button" disabled={!canConfirm} className="min-h-11" onClick={event => {
          if (!canConfirm || consumed.current) { event.preventDefault(); return }
          consumed.current = true
          onConfirm()
        }}>{t('Подтвердить очистку')}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
