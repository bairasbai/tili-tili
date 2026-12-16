import { artistGenres } from './artistProfile'

export const CATALOG_RADII = [0, 50, 100, 300] as const
export const DEFAULT_CATALOG_RADIUS = 100

const filterKeys = ['dateFilter', 'budget', 'rating', 'video', 'radius', 'genre'] as const
export type CatalogFilterKey = typeof filterKeys[number]

/** Keep every route parameter, including ambiguous slot links, when clearing filters. */
export function catalogSearchContext(query: URLSearchParams) {
  const context = new URLSearchParams(query)
  for (const key of filterKeys) context.delete(key)
  return context
}

export function readCatalogSearchFilters(query: URLSearchParams) {
  return {
    onDate: query.get('dateFilter') !== 'off',
    budget: query.get('budget') === '1',
    rating: query.get('rating') === '1',
    video: query.get('video') === '1',
    radius: CATALOG_RADII.find(value => String(value) === query.get('radius')) ?? DEFAULT_CATALOG_RADIUS,
    artistGenre: artistGenres.find(value => value === query.get('genre')),
  }
}
