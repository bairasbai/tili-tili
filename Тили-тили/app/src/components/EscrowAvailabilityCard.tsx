import { Link } from 'react-router'
import { t } from '@/lib/i18n'

/** The existing schedule records agreed payments; it is not an escrow provider. */
export function EscrowAvailabilityCard() {
  return <section className="card p-4 space-y-2">
    <Link to="/wedding/payments" className="press flex min-h-11 items-center font-semibold underline underline-offset-2">
      {t('График платежей')} →
    </Link>
    <p className="text-[12px] text-[var(--soft)]">{t('Планируйте платежи по сделкам и отмечайте оплаты в общем графике.')}</p>
    <p className="text-[12px] text-[var(--ink2)]">{t('Безопасная сделка (эскроу) недоступна. График не удерживает деньги и не выполняет выплаты подрядчикам.')}</p>
  </section>
}
