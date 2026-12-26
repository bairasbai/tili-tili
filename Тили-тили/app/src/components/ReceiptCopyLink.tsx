import { t } from '@/lib/i18n'
import { storedReceiptHref } from '@/lib/storedReceiptHref'

export function ReceiptCopyLink({ value, className = 'font-semibold underline' }: {
  value: string | null | undefined; className?: string
}) {
  const href = storedReceiptHref(value)
  return href ? <a href={href} target="_blank" rel="noopener noreferrer"
    className={className}>{t('Открыть чек')}</a> : null
}
