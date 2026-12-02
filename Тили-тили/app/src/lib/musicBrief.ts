import { key, t } from './i18n'

export const trackLength = 160
export const trackLimit = 80
export const hostNoteLength = 2_000

export const musicListLabels = {
  play: key('Обязательно включить'),
  skip: key('Не включать'),
}
export type MusicList = keyof typeof musicListLabels
export type MusicBrief = Record<MusicList, string[]> & { notes: string }

export function musicBriefKey(userId: string, weddingId: string) {
  return `tt_music_brief:${JSON.stringify([userId, weddingId])}`
}

export function parseMusicBrief(raw: string | null): MusicBrief {
  const empty = { play: [], skip: [], notes: '' }
  if (!raw) return empty
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return empty
    const readList = (value: unknown) => Array.isArray(value)
      ? [...new Set(value.filter((item): item is string => typeof item === 'string' && !!item.trim())
        .map(track => track.trim().slice(0, trackLength)))].slice(0, trackLimit) : []
    return {
      play: readList('play' in parsed && parsed.play),
      skip: readList('skip' in parsed && parsed.skip),
      notes: 'notes' in parsed && typeof parsed.notes === 'string' ? parsed.notes.slice(0, hostNoteLength) : '',
    }
  } catch { return empty }
}

export function musicBriefBody(brief: MusicBrief) {
  const lines = (tracks: readonly string[]) => tracks.length ? tracks.map((track, index) => `${index + 1}. ${track}`) : ['—']
  return [t(musicListLabels.play), ...lines(brief.play), '', t(musicListLabels.skip), ...lines(brief.skip), '',
    t('Пожелания ведущему'), brief.notes.trim() || '—',
  ].join('\n')
}
