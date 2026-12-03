import type { components } from './api/schema'
import { key, t } from './i18n'

export type ArtistGenre = components['schemas']['ArtistGenre']
export const ARTIST_CATEGORY_ID = 'show'

const labels = {
  vocal: key('Вокал'),
  cover_band: key('Кавер-группа'),
  instrumental: key('Инструментальная музыка'),
  dance_show: key('Танцевальное шоу'),
  illusion: key('Иллюзия и фокусы'),
  folk: key('Народный ансамбль'),
} satisfies Record<ArtistGenre, string>

export const artistGenres = Object.keys(labels) as ArtistGenre[]
export const artistGenreLabel = (genre: ArtistGenre) => t(labels[genre])
