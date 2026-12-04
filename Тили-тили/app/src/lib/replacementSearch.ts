import { isRealIso } from './weddingDate'
import { CITIES } from './cities'

export function replacementCriteria(date: string, cityInput: string) {
  const city = cityInput.trim()
  if (!isRealIso(date) || city.length < 2 || city.length > 80 || /\p{Cc}/u.test(city)) return null
  const name = CITIES.find(candidate => candidate.n.toLowerCase() === city.toLowerCase())?.n ?? city
  return { date, city: name }
}

export function replacementSearchRoute(categoryId: string, criteria: { date: string; city: string }) {
  return `/search/${encodeURIComponent(categoryId)}?${replacementSearchQuery(criteria)}`
}

export function replacementSearchQuery(criteria: { date: string; city: string }) {
  return new URLSearchParams({ replacementDate: criteria.date, replacementCity: criteria.city }).toString()
}

export function readReplacementSearch(params: URLSearchParams) {
  if (params.has('slotId') || params.has('replaceSlot')) return null
  const dates = params.getAll('replacementDate')
  const cities = params.getAll('replacementCity')
  if (dates.length !== 1 || cities.length !== 1) return null
  return replacementCriteria(dates[0], cities[0])
}
