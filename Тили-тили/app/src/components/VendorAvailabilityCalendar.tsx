import { Calendar } from 'lucide-react'
import { AsyncState } from '@/components/AsyncState'
import type { AsyncData } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { formatWeddingDate, monthGrid, monthTitle } from '@/lib/weddingDate'
import { vendorDayDescription, type VendorCalendar, type VendorDayStatus } from '@/lib/vendorDayAvailability'

type Props = {
  query: AsyncData<VendorCalendar | null>
  month: string
  date: string | null
  noDateText: string
  online: boolean
  ready: boolean
  mode: 'legacy_day' | 'resources' | null
  status: VendorDayStatus
  urgent: boolean
  refreshPolicy: () => void
}

export function VendorAvailabilityCalendar({ query, month, date, noDateText, online, ready, mode, status, urgent, refreshPolicy }: Props) {
  const { blanks, days } = monthGrid(month)
  const busyDates = query.data?.busyDates ?? []
  const holdDates = query.data?.holdDates ?? []
  const message = mode === 'resources' ? t('Для этой компании согласуются отдельные ресурсы и время. Календарь дней не подтверждает их доступность.')
    : !online ? t('Нет связи. Доступность на эту дату не подтверждена')
    : !mode ? t('Способ бронирования пока неизвестен — свободная дата не подтверждена')
    : query.loading || query.refreshing ? t('Загружаем занятость…')
    : !ready ? t('Занятость не загрузилась — свободна ли дата, пока неизвестно')
    : date ? vendorDayDescription(status) : noDateText

  return (
    <div className="px-5 mt-5">
      <h2 className="font-serif-d text-[19px] px-1 mb-2">{monthTitle(month)}</h2>
      <div className="card p-4">
        <div className="grid grid-cols-7 gap-1 text-center text-[11.5px] text-[var(--soft)] font-semibold mb-1">
          {[t('Пн'), t('Вт'), t('Ср'), t('Чт'), t('Пт'), t('Сб'), t('Вс')].map(day => <span key={day}>{day}</span>)}
        </div>
        {online && (ready ? (
          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: blanks }, (_, index) => <div key={`blank-${index}`} />)}
            {Array.from({ length: days }, (_, index) => {
              const day = index + 1
              const iso = `${month}-${String(day).padStart(2, '0')}`
              const selected = iso === date
              const dayStatus = busyDates.includes(iso) ? 'busy' : holdDates.includes(iso) ? 'hold'
                : selected && mode === 'legacy_day' && status === 'confirmed' ? 'confirmed' : null
              const calendarDate = formatWeddingDate(iso)
              return <div key={day} className={cn(
                'aspect-square rounded-xl flex items-center justify-center text-[11.5px] font-medium',
                dayStatus === 'busy' ? 'bg-[var(--rose-soft)] text-[var(--rose-ink)] line-through'
                  : dayStatus === 'hold' ? 'bg-[var(--honey)] text-[var(--honey-ink)]'
                  : dayStatus === 'confirmed' ? 'bg-[var(--sage-soft)] text-[var(--sage-ink)] font-bold'
                  : selected ? 'ring-2 ring-[var(--rose)] font-bold' : 'text-[var(--ink)]',
              )}>
                <span aria-hidden="true">{day}</span>
                <span className="sr-only">{dayStatus ? `${calendarDate}, ${vendorDayDescription(dayStatus)}` : calendarDate}</span>
              </div>
            })}
          </div>
        ) : <AsyncState q={query} />)}
        <p aria-live="polite" className="text-[11.5px] text-[var(--soft)] mt-3 flex items-center gap-1.5">
          <Calendar size={11} aria-hidden="true" /><span>{message}</span>
        </p>
        {urgent && ready && mode === 'legacy_day' && (status === 'unknown' || status === 'confirmed') &&
          <p className="text-[11.5px] text-[var(--soft)] mt-1">{t('Подтвердите время у подрядчика перед бронированием.')}</p>}
        {online && !mode && <button type="button" className="press min-h-11 text-xs underline" onClick={refreshPolicy}>{t('Обновить способ бронирования')}</button>}
      </div>
    </div>
  )
}
