import type { components } from './api/schema'

type Guest = components['schemas']['Guest']
type Table = components['schemas']['Table']

/** Guests and tables are read separately. Compare both views of each seat. */
export function seatingAssignmentsAgree(guests: readonly Guest[], tables: readonly Table[]) {
  const assigned = new Map<string, Set<string>>()
  for (const table of tables) {
    if (!table.id || assigned.has(table.id)) return false
    assigned.set(table.id, new Set())
  }
  const seated = new Set<string>()
  for (const guest of guests) {
    if (!guest.tableId) continue
    const table = assigned.get(guest.tableId)
    if (!table || !guest.id || seated.has(guest.id)) return false
    table.add(guest.id)
    seated.add(guest.id)
  }
  return tables.every(({ id, guestIds }) => {
    const guestsAtTable = id ? assigned.get(id) : undefined
    return !!guestsAtTable && Array.isArray(guestIds) && new Set(guestIds).size === guestIds.length
      && guestsAtTable.size === guestIds.length && guestIds.every(guestId => guestsAtTable.has(guestId))
  })
}
