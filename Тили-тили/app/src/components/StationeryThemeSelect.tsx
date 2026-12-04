import { t } from '@/lib/i18n'
import { getStationeryTheme, stationeryThemes, type StationeryThemeId } from '@/lib/stationeryThemes'

export function StationeryThemeSelect({ value, onChange, disabled }: {
  value: StationeryThemeId
  onChange: (value: StationeryThemeId) => void
  disabled?: boolean
}) {
  const theme = getStationeryTheme(value)
  return <label className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
    <span>{t('Палитра для печати')}</span>
    <span aria-hidden="true" className="h-4 w-4 shrink-0 rounded-full border border-[var(--line)]"
      style={{ backgroundColor: theme.panel, boxShadow: `inset 0 -5px ${theme.accent}` }} />
    <select value={value} disabled={disabled}
      onChange={event => {
        const option = stationeryThemes.find(item => item.id === event.target.value)
        if (option) onChange(option.id)
      }}
      className="min-h-11 max-w-full min-w-0 rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 text-[var(--ink)] disabled:opacity-50">
      {stationeryThemes.map(item => <option key={item.id} value={item.id}>{t(item.label)}</option>)}
    </select>
  </label>
}
