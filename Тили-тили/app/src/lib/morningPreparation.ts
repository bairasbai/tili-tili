export const MAX_PREPARATION_PEOPLE = 12

export type PreparationPerson = { id: number; name: string; duration: string }
export type PreparationSlot = { id: number; name: string; artist: number; start: number; end: number }
type TimedPerson = Omit<PreparationPerson, 'duration'> & { duration: number }

function minutes(value: string, min: number, max: number): number | null {
  if (!/^\d{1,3}$/.test(value)) return null
  const number = Number(value)
  return number >= min && number <= max ? number : null
}

function balancedFirstArtist(people: readonly TimedPerson[]): number {
  const total = people.reduce((sum, person) => sum + person.duration, 0)
  let best = 1
  let bestDifference = total
  // There are at most 12 people. Keeping the first on artist one removes
  // mirror assignments and gives each equally good split a stable order.
  for (let mask = 1; mask < 2 ** people.length; mask += 2) {
    const first = people.reduce((sum, person, index) => sum + ((mask & (1 << index)) ? person.duration : 0), 0)
    const difference = Math.abs(total - 2 * first)
    if (difference < bestDifference) {
      best = mask
      bestDifference = difference
      if (difference === 0) break
    }
  }
  return best
}

export function preparationSchedule(departure: string, artists: 1 | 2, reserve: string, people: readonly PreparationPerson[]) {
  const time = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(departure)
  const buffer = minutes(reserve, 0, 180)
  if (!time || buffer === null) return { status: 'settings' } as const
  if (!people.length) return { status: 'empty' } as const
  if (people.length > MAX_PREPARATION_PEOPLE) return { status: 'people' } as const

  const prepared: TimedPerson[] = []
  for (const person of people) {
    const duration = minutes(person.duration, 5, 240)
    const name = person.name.trim()
    if (!name || name.length > 80 || duration === null) return { status: 'people' } as const
    prepared.push({ id: person.id, name, duration })
  }

  const finish = Number(time[1]) * 60 + Number(time[2]) - buffer
  const available = Array.from({ length: artists }, () => finish)
  const slots: PreparationSlot[] = []
  prepared.sort((a, b) => b.duration - a.duration)
  const firstArtist = artists === 1 ? (1 << prepared.length) - 1 : balancedFirstArtist(prepared)
  for (const [index, person] of prepared.entries()) {
    const artist = (firstArtist & (1 << index)) ? 0 : 1
    const end = available[artist]!
    const start = end - person.duration
    if (start < -1440) return { status: 'too-long' } as const
    available[artist] = start
    slots.push({ id: person.id, name: person.name, artist: artist + 1, start, end })
  }
  slots.sort((a, b) => a.start - b.start || a.artist - b.artist)
  return { status: 'ready', slots, start: slots[0]!.start, finish } as const
}

export function preparationClock(minute: number): string {
  const local = minute < 0 ? minute + 1440 : minute
  const parts = [Math.floor(local / 60), local % 60]
  return parts.map(part => String(part).padStart(2, '0')).join(':')
}
