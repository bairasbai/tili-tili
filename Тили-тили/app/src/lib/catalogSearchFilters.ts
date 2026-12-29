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

export type CatalogReturnPosition = { key: string; vendorId: string; pages: number; showFilters: boolean }

export function readCatalogReturnPosition(state: unknown): CatalogReturnPosition | null {
  if (!state || typeof state !== 'object' || !('catalogReturn' in state)) return null
  const position = state.catalogReturn
  if (!position || typeof position !== 'object' ||
    !('key' in position) || typeof position.key !== 'string' ||
    !('vendorId' in position) || typeof position.vendorId !== 'string' || !position.vendorId ||
    !('pages' in position) || typeof position.pages !== 'number' || !Number.isSafeInteger(position.pages) || position.pages < 0 ||
    !('showFilters' in position) || typeof position.showFilters !== 'boolean') return null
  return { key: position.key, vendorId: position.vendorId, pages: position.pages, showFilters: position.showFilters }
}
