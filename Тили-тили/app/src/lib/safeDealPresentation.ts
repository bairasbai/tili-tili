import { getI18nLang } from './i18n'
import type { components } from './api/schema'

export const safeDealPhaseLabels: Record<components['schemas']['VendorSafeDealPhase'], string> = {
  unavailable: 'Пилот пока недоступен',
  unpaid: 'Оплата ещё не начата',
  payment_pending: 'Ожидается подтверждение оплаты',
  payment_canceled: 'Оплата отменена',
  held: 'Средства зарезервированы',
  review: 'Результат на семидневной приёмке',
  manual_review: 'Срок приёмки истёк, начата ручная проверка',
  disputed: 'Финансовый спор рассматривается',
  release_ready: 'Средства готовы к выплате',
  refund_ready: 'Средства готовы к возврату',
  payout_processing: 'Выплата обрабатывается',
  refund_processing: 'Возврат обрабатывается',
  paid_out: 'Средства выплачены',
  refunded: 'Средства возвращены',
}

export function formatSafeDealTime(value: string) {
  const date = new Date(value)
  return new Intl.DateTimeFormat(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', {
    dateStyle: 'medium', timeStyle: 'short',
  }).format(date)
}
