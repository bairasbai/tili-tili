import { t } from './i18n'
import { printableSeatingLabel } from './printableSeatingLabel'
import type { PlaceCard } from './placeCardsPdf'
import type { SeatingRead } from './useSeating'

/** Export names and seat counts only; no contact, diet or guest-token fields. */
export function seatingPdfBody(data: SeatingRead): string {
  const guests = data.guests.filter(guest => guest.status !== 'no')
  const guestLabel = (name: string | null | undefined) => printableSeatingLabel(name) || t('Без имени')
  const sections = data.tables.map((table, index) => {
    const seated = guests.filter(guest => guest.tableId === table.id)
    return `${printableSeatingLabel(table.name) || `${t('Стол')} ${index + 1}`} · ${seated.length}/${table.capacity}\n${seated.map(guest => guestLabel(guest.name)).join('\n') || t('Пока пусто')}`
  })
  const unseated = guests.filter(guest => !data.tables.some(table => table.id === guest.tableId))
  if (unseated.length) sections.push(`${t('Без места')}\n${unseated.map(guest => guestLabel(guest.name)).join('\n')}`)
  return sections.join('\n\n') || t('Пока пусто')
}

export function seatingPlaceCards(data: SeatingRead): PlaceCard[] {
  const tables = new Map(data.tables.map((table, index) => [table.id, printableSeatingLabel(table.name) || `${t('Стол')} ${index + 1}`]))
  const cards: PlaceCard[] = []
  for (const guest of data.guests) {
    if (guest.status === 'no' || guest.isPlaceholder || !guest.tableId) continue
    const table = tables.get(guest.tableId)
    const name = printableSeatingLabel(guest.name)
    if (table && name) cards.push({ title: name, subtitle: table })
  }
  for (const title of tables.values()) cards.push({ title })
  return cards
}
