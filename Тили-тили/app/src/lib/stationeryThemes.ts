export const stationeryThemes = [
  { id: 'white', label: 'Белая', paper: '#FFFFFF', panel: '#FFFFFF', border: '#969696', ink: '#000000', accent: '#000000' },
  { id: 'ivory', label: 'Алебастр и эспрессо', paper: '#F5F2EC', panel: '#FAF8F4', border: '#D8D1C7', ink: '#171513', accent: '#8B735B' },
  { id: 'editorial', label: 'Чёрный шёлк', paper: '#121110', panel: '#191715', border: '#322E2A', ink: '#EFEAE2', accent: '#C7B299' },
  { id: 'sage', label: 'Вилла Комо', paper: '#F2F1EC', panel: '#F9F8F4', border: '#D2D3C9', ink: '#1E241E', accent: '#4F5D4B' },
  { id: 'rose', label: 'Шёлк и бордо', paper: '#F6F2EE', panel: '#FBF9F6', border: '#DDD3CE', ink: '#22191A', accent: '#5E2830' },
] as const

export type StationeryThemeId = (typeof stationeryThemes)[number]['id']

export function getStationeryTheme(id?: StationeryThemeId) {
  return stationeryThemes.find(theme => theme.id === id) ?? stationeryThemes[0]
}
