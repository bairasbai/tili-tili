import { isRealIso } from './weddingDate'

export const capsuleLimit = 20
export const capsuleAuthorLimit = 80
export const capsuleTextLimit = 1600
export const capsuleBackupSize = 256_000

export type CapsuleLetter = { id: string; author: string; text: string; unlockDate: string }

export function firstAnniversary(date: string | null): string {
  if (!date || !isRealIso(date)) return ''
  const followingYear = Number(date.slice(0, 4)) + 1
  const next = `${followingYear}${date.slice(4)}`
  return isRealIso(next) ? next : date.endsWith('-02-29') ? `${followingYear}-02-28` : ''
}

export function parseCapsule(raw: string | null): CapsuleLetter[] | null {
  if (!raw || raw.length > capsuleBackupSize) return null
  try {
    const data = JSON.parse(raw) as Partial<{ version: number; letters: CapsuleLetter[] }> | null
    if (data?.version !== 1 || !Array.isArray(data.letters) || data.letters.length > capsuleLimit) return null
    const seen = new Set<string>()
    const letters: CapsuleLetter[] = []
    for (const value of data.letters) {
      if (!value || typeof value.id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value.id)
        || typeof value.author !== 'string' || !value.author.trim() || value.author.length > capsuleAuthorLimit
        || typeof value.text !== 'string' || !value.text.trim() || value.text.length > capsuleTextLimit
        || typeof value.unlockDate !== 'string' || !isRealIso(value.unlockDate)) return null
      const id = value.id.toLowerCase()
      if (seen.has(id)) return null
      seen.add(id)
      letters.push({ id, author: value.author, text: value.text, unlockDate: value.unlockDate })
    }
    return letters
  } catch { return null }
}

export const capsuleFile = (letters: CapsuleLetter[]) => JSON.stringify({ version: 1, letters })
