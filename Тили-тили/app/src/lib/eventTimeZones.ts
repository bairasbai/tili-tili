export function eventTimeZones(...selected: string[]): string[] {
  const supported = typeof Intl.supportedValuesOf === 'function'
    ? Intl.supportedValuesOf('timeZone')
    : [Intl.DateTimeFormat().resolvedOptions().timeZone]

  return [...new Set(['UTC', ...selected, ...supported].filter(Boolean))].sort()
}
