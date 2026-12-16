import { useEffect, useState } from 'react'
import type { getAvailability } from './api/catalog'
import { t } from './i18n'

export type VendorCalendar = Awaited<ReturnType<typeof getAvailability>>

export type VendorDayStatus = 'busy' | 'hold' | 'confirmed' | 'unknown'

function confirmationExpiry(calendar: VendorCalendar | null, date: string | null) {
  const item = calendar?.confirmedFreeDates?.find(confirmation => confirmation.date === date)
  if (!item || !/T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(item.expiresAt)) return NaN
  return Date.parse(item.expiresAt)
}

export function vendorDayStatus(calendar: VendorCalendar | null, date: string | null): VendorDayStatus {
  if (!date) return 'unknown'
  if (calendar?.busyDates?.includes(date)) return 'busy'
  if (calendar?.holdDates?.includes(date)) return 'hold'
  return confirmationExpiry(calendar, date) > Date.now() ? 'confirmed' : 'unknown'
}

export function useVendorDayStatus(calendar: VendorCalendar | null, date: string | null): VendorDayStatus {
  const [, refresh] = useState(0)
  const expiry = confirmationExpiry(calendar, date)
  useEffect(() => {
    const delay = expiry - Date.now()
    if (!Number.isFinite(delay) || delay <= 0) return
    const timer = window.setTimeout(() => refresh(value => value + 1), delay)
    return () => window.clearTimeout(timer)
  }, [expiry])
  return vendorDayStatus(calendar, date)
}

export function vendorDayDescription(status: VendorDayStatus) {
  switch (status) {
    case 'busy': return t('На эту дату в календаре есть занятость')
    case 'hold': return t('На эту дату идут переговоры')
    case 'confirmed': return t('Подрядчик подтвердил доступность на эту дату')
    case 'unknown': return t('Доступность на эту дату не подтверждена')
  }
}
