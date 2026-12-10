import type { getSlots } from './api/weddingData'
import type { OfflineDay } from './offlineDay'

type Slot = Awaited<ReturnType<typeof getSlots>>[number]
type Contact = { name: string; phone: string }

export function isDayXContactRole(role: string | undefined): role is OfflineDay['role'] {
  return role === 'couple' || role === 'helper' || role === 'coordinator'
}

export function isDayXTeamSlot(slot: Slot): boolean {
  const state = slot.deal?.state
  return state === 'booked' || state === 'paid_deposit' || state === 'done'
}

export function dayXContacts(slots: readonly Slot[]): Contact[] {
  const contacts = new Map<string, Contact>()
  for (const slot of slots) {
    if (!isDayXTeamSlot(slot)) continue
    const name = contactName(slot.deal?.vendor?.name ?? slot.deal?.externalName)
    const phone = slot.deal?.externalPhone?.replace(/[\s.()-]/g, '')
    if (name && phone && /^\+?[0-9]{3,15}$/.test(phone)) contacts.set(JSON.stringify([name, phone]), { name, phone })
  }
  return [...contacts.values()]
}

function contactName(name: string | null | undefined): string {
  // eslint-disable-next-line no-control-regex -- RFC 6350 permits tabs and escaped line breaks in text values.
  return name?.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim() ?? ''
}

const encoder = new TextEncoder()

function foldLine(line: string): string {
  let bytes = 0
  let result = ''
  for (const character of line) {
    const width = encoder.encode(character).length
    if (bytes + width > 75) {
      result += '\r\n '
      bytes = 1
    }
    result += character
    bytes += width
  }
  return result
}

function escapeName(name: string): string {
  return name.replace(/\\/g, '\\\\').replace(/\r\n?|\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;')
}

/** RFC 6350. Each logical line is folded at UTF-8 character boundaries. */
export function dayXContactCards(contacts: readonly Contact[]): string {
  const lines = contacts.flatMap(contact => [
    'BEGIN:VCARD',
    'VERSION:4.0',
    foldLine(`FN:${escapeName(contact.name)}`),
    `TEL;VALUE=text;TYPE=work:${contact.phone}`,
    'END:VCARD',
  ])
  return lines.length ? [...lines, ''].join('\r\n') : ''
}
