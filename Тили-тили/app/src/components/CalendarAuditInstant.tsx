import { getI18nLang } from '@/lib/i18n'
import { formatAuditInstantUtc } from '@/lib/formatAuditInstantUtc'

export function CalendarAuditInstant({ value }: { value: string }) {
  const readable = formatAuditInstantUtc(value, getI18nLang())
  return readable
    ? <time dateTime={value} className="break-words [overflow-wrap:anywhere]">{readable} <span>({value})</span></time>
    : <span className="break-words [overflow-wrap:anywhere]">{value}</span>
}
