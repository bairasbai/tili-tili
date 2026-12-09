import { validationFailed } from '../errors.js'

export const ARTIST_CATEGORY_ID = 'show'
export const ARTIST_GENRES = ['vocal', 'cover_band', 'instrumental', 'dance_show', 'illusion', 'folk'] as const
export type ArtistGenre = (typeof ARTIST_GENRES)[number]

export interface ArtistProfilePatch {
  artistGenre?: ArtistGenre | null
  artistSetDuration?: string | null
  artistRider?: string | null
}

const artistFields = ['artistGenre', 'artistSetDuration', 'artistRider'] as const
export const artistProfileProperties = {
  artistGenre: { type: ['string', 'null'], enum: [...ARTIST_GENRES, null] },
  artistSetDuration: { type: ['string', 'null'], maxLength: 80 },
  artistRider: { type: ['string', 'null'], maxLength: 1200 },
} as const

/** Check the original JSON types before AJV can coerce e.g. a number to text. */
export function assertArtistProfileTypes(body: unknown): void {
  if (!body || typeof body !== 'object') return
  const raw = body as Record<string, unknown>
  for (const field of artistFields) {
    const value = raw[field]
    if (value !== undefined && value !== null && (
      typeof value !== 'string' || value.includes('\0') || /[\uD800-\uDFFF]/u.test(value)
    )) {
      throw validationFailed({ [field]: 'Ожидается текст или пустое значение' })
    }
  }
}

export function artistProfilePatch(categoryId: string, input: ArtistProfilePatch): ArtistProfilePatch {
  const patch: ArtistProfilePatch = {
    ...(input.artistGenre === undefined ? {} : { artistGenre: input.artistGenre }),
    ...(input.artistSetDuration === undefined ? {} : { artistSetDuration: input.artistSetDuration?.trim() || null }),
    ...(input.artistRider === undefined ? {} : { artistRider: input.artistRider?.trim() || null }),
  }
  if (categoryId !== ARTIST_CATEGORY_ID && artistFields.some(field => patch[field] != null)) {
    throw validationFailed({ artistGenre: 'Поля артиста доступны в категории «Шоу-программа / Артисты»' })
  }
  return patch
}
