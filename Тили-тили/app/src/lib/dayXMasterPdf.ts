import type { components } from './api/schema'
import type { dayXContacts } from './dayXContacts'
import { getI18nLang, t } from './i18n'
import { instant, programTime, programZone } from './timelineClock'
import { formatWeddingDate } from './weddingDate'

type Timeline = {
  blocks: readonly components['schemas']['TimelineEvent'][]
  events: readonly components['schemas']['WeddingEvent'][]
}

type Seating = {
  guests: readonly components['schemas']['Guest'][]
  tables: readonly components['schemas']['Table'][]
}

// Keep long itineraries and rosters in separate inputs to the PDF layout engine.
const pdfSectionSize = 2_400

function printSection(heading: string, rows: readonly string[], empty: string) {
  const pages: string[] = []
  let page = heading
  for (const row of rows.length ? rows : [empty]) {
    if (page !== heading && page.length + row.length + 2 > pdfSectionSize) {
      pages.push(page)
      page = heading
    }
    page += `\n\n${row}`
  }
  pages.push(page)
  return pages
}

function printClock(block: Timeline['blocks'][number], events: Timeline['events'], weddingZone?: string) {
  const startInstant = instant(block.startsAt)
  if (startInstant === null) return t('Время не задано')
  const zone = programZone(block, events, weddingZone)
  const locale = getI18nLang()
  const start = programTime(block.startsAt, zone, locale)
  if (!start) return [t('Часовой пояс неизвестен'), block.startsAt].join(' · ')
  const endInstant = instant(block.endsAt)
  const end = endInstant !== null && endInstant <= startInstant
    ? t('Недопустимый интервал')
    : programTime(block.endsAt, zone, locale) ?? t('Окончание неизвестно')
  return [start, end, zone].join(' · ')
}

function printTimeline({ blocks, events }: Timeline, weddingZone?: string) {
  const eventNames = new Map(events.map(event => [event.id, event.name]))
  const rows = blocks.map(block => [
    printClock(block, events, weddingZone),
    block.name,
    block.eventId ? eventNames.get(block.eventId) : null,
    block.location,
  ].filter(Boolean).join('\n'))
  return printSection(t('Тайминг'), rows, t('Запланированных блоков пока нет'))
}

function printContacts(contacts: ReturnType<typeof dayXContacts>) {
  const rows = contacts.map(contact => [contact.name, contact.phone].join(' · '))
  return printSection(t('Контакты команды'), rows, t('В актуальном списке нет телефонов для выгрузки.'))
}

function printSeating({ guests, tables }: Seating) {
  const guestNames = new Map(guests.map(guest => [guest.id, guest.name]))
  const rows = tables.map(table => {
    const names = (table.guestIds ?? []).map(id => guestNames.get(id)).filter(Boolean)
    return [table.name?.trim() || t('Стол без названия'), names.join('\n') || t('Нет назначенных гостей')].join('\n')
  })
  return printSection(t('Рассадка'), rows, t('Столы пока не добавлены'))
}

/** The brief includes team contacts and selected seat assignments. Guest credentials and notes stay private. */
export function dayXMasterPdfBody({ wedding, timeline, contacts, seating }: {
  wedding: Pick<components['schemas']['Wedding'], 'title' | 'date' | 'tz'>
  timeline: Timeline | null
  contacts: ReturnType<typeof dayXContacts> | null
  seating: Seating | null
}): string[] {
  const title = [wedding.title, formatWeddingDate(wedding.date ?? null)].filter(Boolean).join(' · ')
  const sections: string[] = []
  if (timeline) sections.push(...printTimeline(timeline, wedding.tz))
  if (contacts) sections.push(...printContacts(contacts))
  if (seating) sections.push(...printSeating(seating))
  return sections.map((section, index) => index === 0 && title ? [title, section].join('\n\n') : section)
}
