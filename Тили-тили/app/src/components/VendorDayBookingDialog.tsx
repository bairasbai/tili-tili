import type { ReactElement } from 'react'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { t } from '@/lib/i18n'
import { fmt } from '@/lib/money'
import { formatWeddingDate } from '@/lib/weddingDate'
import { vendorDayDescription, type VendorDayStatus } from '@/lib/vendorDayAvailability'

type VendorDayBookingDialogProps = {
  trigger: ReactElement
  date: string | null
  dayStatus: VendorDayStatus
  packageName?: string
  price?: number | null
  onConfirm: () => void
}

export function VendorDayBookingDialog({ trigger, date, dayStatus, packageName, price, onConfirm }: VendorDayBookingDialogProps) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogTitle>{t('Забронировать')}</AlertDialogTitle>
        <AlertDialogDescription>
          {date ? <>{vendorDayDescription(dayStatus)}. {t('Подтвердите время у подрядчика перед бронированием.')}</>
            : t('Дата ещё не выбрана. Занятость на конкретный день не подтверждена. Первую дату нужно согласовать с исполнителем.')}
        </AlertDialogDescription>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt>{t('Дата оказания услуги')}</dt>
          <dd className="min-w-0 break-words font-semibold">{date ? formatWeddingDate(date) : t('Дата не выбрана')}</dd>
          <dt>{t('Пакет')}</dt>
          <dd className="min-w-0 break-words font-semibold">{packageName ?? t('название не указано')}</dd>
          <dt>{t('Сумма')}</dt>
          <dd className="font-semibold">{price == null ? t('Цена не задана') : fmt(price)}</dd>
        </dl>
        {price == null && <p role="alert" className="text-sm text-[var(--rose-ink)]">{t('У этого подрядчика не указана цена пакета')}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-11">{t('Назад')}</AlertDialogCancel>
          <AlertDialogAction className="min-h-11" onClick={onConfirm} disabled={price == null}>{t('Подтвердить')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
