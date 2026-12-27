/** Only format a canonical server UTC instant. Keep the original separately.
 * Local civil times, offsets and historic raw evidence are not reinterpreted. */
export function formatAuditInstantUtc(value: string, language: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value)
  if (!match?.[1] || match[0] !== value) return null
  const date = new Date(value)
  const canonical = match[1] + '.' + (match[2] ?? '').padEnd(3, '0') + 'Z'
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== canonical) return null
  return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'ru-RU', {
    dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC', hourCycle: 'h23',
  }).format(date) + ' UTC'
}
