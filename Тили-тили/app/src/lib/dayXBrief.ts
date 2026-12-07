import { instant, programTime, programZone, type ClockBlock } from './timelineClock'

type BriefBlock = ClockBlock & { name?: string | null; location?: string | null }
type BriefContext = { id: string; timeZone: string | null }
type BriefTeamItem = { label: string; vendor?: string; phone?: string }
export type BriefMaterial = {
  title?: string | null
  date?: string | null
  zone?: string | null
  timeline: readonly BriefBlock[]
  contexts: readonly BriefContext[]
  team: readonly BriefTeamItem[]
}
export type BriefParts = { timeline: boolean; contacts: boolean }

export function canPrepareDayXBrief(parts: BriefParts, ready: BriefParts): boolean {
  return (parts.timeline || parts.contacts) && (!parts.timeline || ready.timeline) && (!parts.contacts || ready.contacts)
}

type BriefWedding = Pick<BriefMaterial, 'title' | 'date' | 'zone'>
type BriefTimeline = Pick<BriefMaterial, 'timeline' | 'contexts'> & { revision: string }

export async function readDayXBriefParts(parts: BriefParts, sources: {
  authorizedWedding: () => Promise<BriefWedding>
  readTimeline: () => Promise<BriefTimeline>
  readContacts: () => Promise<BriefMaterial['team']>
}) {
  await sources.authorizedWedding()
  const [timeline, team] = await Promise.all([
    parts.timeline ? sources.readTimeline() : Promise.resolve(null),
    parts.contacts ? sources.readContacts() : Promise.resolve([]),
  ])
  const wedding = await sources.authorizedWedding()
  return {
    revision: timeline?.revision ?? null,
    material: { ...wedding, timeline: timeline?.timeline ?? [], contexts: timeline?.contexts ?? [], team },
  }
}

const printable = (value?: string | null) => value?.replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim() ?? ''

/** Same deterministic projection used for the rendered selection and fresh server reads. */
export function dayXBriefPages(material: BriefMaterial, parts: BriefParts, language: string, label: (value: string) => string) {
  const heading = [printable(material.title), printable(material.date)].filter(Boolean).join(' · ')
  const pages: string[] = []
  function section(name: string, rows: string[], empty: string) {
    const content = rows.length ? rows : [label(empty)]
    for (let start = 0; start < content.length; start += 12) {
      pages.push([heading, label(name), ...content.slice(start, start + 12)].filter(Boolean).join('\n'))
    }
  }
  if (parts.timeline) {
    section('Тайминг Дня X', material.timeline.map(block => {
      const zone = programZone(block, material.contexts, material.zone)
      const start = programTime(block.startsAt, zone, language)
      const end = programTime(block.endsAt, zone, language)
      const startInstant = instant(block.startsAt)
      const endInstant = instant(block.endsAt)
      const clock = !start
        ? (startInstant === null ? label('Время не задано') : [label('Часовой пояс неизвестен'), block.startsAt,
            ...(endInstant === null ? [label('Окончание неизвестно')] : endInstant <= startInstant
              ? [label('Недопустимый интервал'), block.endsAt] : [block.endsAt])].join(' · '))
        : [start, endInstant !== null && startInstant !== null && endInstant <= startInstant
            ? label('Недопустимый интервал') : end ?? label('Окончание неизвестно'), zone].filter(Boolean).join(' · ')
      return [clock, printable(block.name) || '—', printable(block.location)].filter(Boolean).join(' | ')
    }), 'Тайминг пока не заполнен')
  }
  if (parts.contacts) {
    section('Контакты команды и подрядчиков', material.team.map(item => {
      return [printable(item.label) || '—', printable(item.vendor), printable(item.phone)].filter(Boolean).join(' | ')
    }), 'Команда подрядчиков пока не назначена')
  }
  return pages
}
