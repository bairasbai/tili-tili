import { describe, expect, it } from 'vitest'
import { canPrepareDayXBrief, dayXBriefPages, readDayXBriefParts, type BriefMaterial } from './dayXBrief'

const labels = (key: string) => key
const material: BriefMaterial = {
  title: 'А & Б',
  date: '2026-12-06',
  zone: 'Asia/Yekaterinburg',
  contexts: [{ id: 'midnight', timeZone: 'Europe/Moscow' }],
  timeline: [
    { eventId: 'midnight', startsAt: '2026-12-06T22:00:00Z', endsAt: '2026-12-06T23:00:00Z', name: '<Чай>', location: 'Зал\n2' },
    { eventId: 'missing', startsAt: '2026-12-06T08:00:00Z', name: 'Фото' },
    { name: 'Обед' },
  ],
  team: [{ label: 'Площадка', vendor: 'Роза\u202e', phone: '+70000000000' }],
}

describe('Day X printable brief content', () => {
  it('uses the event timezone across midnight and does not guess missing zones', () => {
    const [timeline] = dayXBriefPages(material, { timeline: true, contacts: false }, 'en', labels)
    expect(timeline).toContain('07/12/2026 · 01:00')
    expect(timeline).toContain('Europe/Moscow')
    expect(timeline).toContain('Часовой пояс неизвестен · 2026-12-06T08:00:00Z')
    expect(timeline).toContain('Время не задано | Обед')
    expect(timeline).toContain('<Чай> | Зал 2')
    expect(timeline).not.toContain('+70000000000')
  })

  it('includes contacts only when selected, as plain text without bidi overrides', () => {
    const [contacts] = dayXBriefPages(material, { timeline: false, contacts: true }, 'en', labels)
    expect(contacts).toContain('Площадка | Роза | +70000000000')
    expect(contacts).not.toContain('\u202e')
    expect(contacts).not.toContain('<Чай>')
    expect(dayXBriefPages(material, { timeline: false, contacts: false }, 'en', labels)).toEqual([])
  })

  it('represents empty sections and continues after a full page without losing rows', () => {
    expect(dayXBriefPages({ ...material, timeline: [], team: [] }, { timeline: true, contacts: true }, 'en', labels))
      .toEqual([expect.stringContaining('Тайминг пока не заполнен'), expect.stringContaining('Команда подрядчиков пока не назначена')])
    const pages = dayXBriefPages({ ...material, timeline: Array.from({ length: 13 }, (_, i) => ({ name: `Блок-${i}.` })) },
      { timeline: true, contacts: false }, 'en', labels)
    expect(pages).toHaveLength(2)
    expect(pages[0]).toContain('Блок-11.')
    expect(pages[0]).not.toContain('Блок-12.')
    expect(pages[1]).toContain('Блок-12.')
  })
})

describe('Day X selected sources', () => {
  it('requires only selected sections and at least one section', () => {
    expect(canPrepareDayXBrief({ timeline: true, contacts: false }, { timeline: true, contacts: false })).toBe(true)
    expect(canPrepareDayXBrief({ timeline: false, contacts: true }, { timeline: false, contacts: true })).toBe(true)
    expect(canPrepareDayXBrief({ timeline: true, contacts: true }, { timeline: true, contacts: false })).toBe(false)
    expect(canPrepareDayXBrief({ timeline: false, contacts: false }, { timeline: true, contacts: true })).toBe(false)
  })

  it('confirms role twice and skips unselected sources', async () => {
    const calls: string[] = []
    const readers = {
      authorizedWedding: async () => { calls.push('role'); return {} },
      readTimeline: async () => { calls.push('timeline'); return { timeline: [], contexts: [], revision: 'v1' } },
      readContacts: async () => { calls.push('contacts'); return [{ label: 'Команда' }] },
    }
    const timeline = await readDayXBriefParts({ timeline: true, contacts: false }, readers)
    expect(calls).toEqual(['role', 'timeline', 'role'])
    expect(timeline.revision).toBe('v1')
    expect(timeline.material.team).toEqual([])
    calls.length = 0
    const contacts = await readDayXBriefParts({ timeline: false, contacts: true }, readers)
    expect(calls).toEqual(['role', 'contacts', 'role'])
    expect(contacts.revision).toBeNull()
    expect(contacts.material.timeline).toEqual([])
  })

  it('does not return data if access was lost during the selected read', async () => {
    let checks = 0
    const read = readDayXBriefParts({ timeline: false, contacts: true }, {
      authorizedWedding: async () => { if (++checks === 2) throw new Error('role changed'); return {} },
      readTimeline: async () => { throw new Error('unselected') },
      readContacts: async () => [{ label: 'Команда' }],
    })
    await expect(read).rejects.toThrow('role changed')
  })

  it('preserves both observed instants when the timezone is unknown', () => {
    const [page] = dayXBriefPages({ ...material, timeline: [{ eventId: 'unknown',
      startsAt: '2026-12-06T22:00:00Z', endsAt: '2026-12-06T23:00:00Z' }] },
      { timeline: true, contacts: false }, 'en', labels)
    expect(page).toContain('Часовой пояс неизвестен · 2026-12-06T22:00:00Z · 2026-12-06T23:00:00Z')
  })
})
