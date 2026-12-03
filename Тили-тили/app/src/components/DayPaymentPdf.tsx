import { useMemo } from 'react'
import { OwnedPdfButton } from './OwnedPdfButton'
import { getPaymentSchedule, type PaymentScheduleData } from '@/lib/api/paymentSchedule'
import { t } from '@/lib/i18n'
import { fmt } from '@/lib/money'
import { formatWeddingDate } from '@/lib/weddingDate'

function paymentDaySnapshot(data: PaymentScheduleData, date: string) {
  if (data.readOnly || data.range.from !== date || data.range.to !== date || data.range.includeOverdue || data.range.includeCancelled) return null
  const recipients = new Map(data.deals.map(deal => [deal.id, deal.name]))
  const payments = data.items
    .filter(item => item.due === date && (item.status === 'pending' || item.status === 'partial') && item.remaining.amount > 0)
    .map(item => ({
      id: item.id,
      title: item.title,
      recipient: recipients.get(item.dealId),
      remaining: item.remaining,
      unknownPayments: item.unknownAmountPayments,
    }))
  return { payments, amountIncomplete: data.summary.amountIncomplete }
}

export function DayPaymentPdf({ weddingId, date, data, disabled, reload }: {
  weddingId: string
  date: string
  data: PaymentScheduleData
  disabled: boolean
  reload: () => void
}) {
  const snapshot = useMemo(() => paymentDaySnapshot(data, date), [data, date])
  if (!snapshot?.payments.length) return null

  async function verifyAccess() {
    try {
      const fresh = await getPaymentSchedule(weddingId, { from: date, to: date, includeOverdue: false, includeCancelled: false })
      if (JSON.stringify(paymentDaySnapshot(fresh, date)) === JSON.stringify(snapshot)) return
    } catch {
      reload()
      throw new Error('Payment schedule could not be verified')
    }
    reload()
    throw new Error('Payment schedule changed')
  }

  return <OwnedPdfButton weddingId={weddingId} disabled={disabled} snapshot={snapshot} verifyAccess={verifyAccess}
    label={t('Скачать PDF доплат на день свадьбы')} canExport={() => navigator.onLine}
    className="press min-h-11 rounded-xl bg-[var(--card)] px-4 py-2.5 text-sm font-semibold flex items-center gap-2 disabled:opacity-50"
    createDocument={() => ({
      title: t('Доплаты на день свадьбы'),
      filename: `tili-payments-${date}.pdf`,
      body: [
        formatWeddingDate(date),
        t('Остаток показан по известным суммам в графике платежей.'),
        ...snapshot.payments.map(item =>
          `[${item.recipient ?? t('Подрядчик')}] ${item.title} · ${fmt(item.remaining.amount)}${item.unknownPayments ? ` · ${t('Есть оплаты с неизвестной суммой')}` : ''}`),
        ...(snapshot.amountIncomplete ? [t('Есть оплаты с неизвестной суммой')] : []),
      ],
    })} />
}
