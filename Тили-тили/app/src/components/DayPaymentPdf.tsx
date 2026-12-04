import { useMemo } from 'react'
import { OwnedPdfButton } from './OwnedPdfButton'
import { getPaymentSchedule, type PaymentScheduleData } from '@/lib/api/paymentSchedule'
import { ApiError } from '@/lib/api/client'
import { t } from '@/lib/i18n'
import { fmt } from '@/lib/money'
import { formatWeddingDate } from '@/lib/weddingDate'

const PAYMENTS_PER_PAGE = 25

function printableLabel(value: string | undefined, fallback: string) {
  return value?.replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim() || fallback
}

function paymentDaySnapshot(data: PaymentScheduleData, date: string) {
  if (data.readOnly || data.range.from !== date || data.range.to !== date || data.range.includeOverdue || data.range.includeCancelled) return null
  const deals = new Map(data.deals.map(deal => [deal.id, deal]))
  return data.items
    .filter(item => item.due === date && (item.status === 'pending' || item.status === 'partial') && item.remaining.amount > 0)
    .map(item => {
      const deal = deals.get(item.dealId)
      return { id: item.id, title: item.title, recipient: deal?.name, remaining: item.remaining,
        unknownPayments: item.unknownAmountPayments > 0 || (deal?.unknownAmountPayments ?? 0) > 0 }
    })
}

export function DayPaymentPdf({ weddingId, date, data, disabled, reload, revoke }: {
  weddingId: string
  date: string
  data: PaymentScheduleData
  disabled: boolean
  reload: () => void
  revoke: () => void
}) {
  const snapshot = useMemo(() => paymentDaySnapshot(data, date), [data, date])
  if (!snapshot?.length) return null

  async function verifyAccess() {
    try {
      const fresh = await getPaymentSchedule(weddingId, { from: date, to: date, includeOverdue: false, includeCancelled: false })
      if (JSON.stringify(paymentDaySnapshot(fresh, date)) === JSON.stringify(snapshot)) return
    } catch (cause) {
      if (cause instanceof ApiError && [401, 403, 404, 410].includes(cause.status)) revoke()
      else reload()
      throw cause
    }
    reload()
    throw new Error('Payment schedule changed')
  }

  return <OwnedPdfButton weddingId={weddingId} disabled={disabled} snapshot={snapshot} verifyAccess={verifyAccess}
    label={t('Скачать PDF доплат')} canExport={() => navigator.onLine}
    className="press min-h-11 rounded-xl bg-[var(--card)] px-4 py-2.5 text-sm font-semibold flex items-center gap-2 disabled:opacity-50"
    createDocument={() => {
      const rows = snapshot.map(item =>
        `[${printableLabel(item.recipient, t('Подрядчик'))}] ${printableLabel(item.title, t('Этап платежа'))} · ${fmt(item.remaining.amount)}${item.unknownPayments ? ` · ${t('Есть оплаты с неизвестной суммой')}` : ''}`)
      const body: string[] = []
      for (let start = 0; start < rows.length; start += PAYMENTS_PER_PAGE) {
        body.push([
          formatWeddingDate(date),
          t('Остаток показан по известным суммам в графике платежей.'),
          ...rows.slice(start, start + PAYMENTS_PER_PAGE),
        ].join('\n'))
      }
      return { title: t('Доплаты по графику'), filename: `tili-payments-${date}.pdf`, body }
    }} />
}
