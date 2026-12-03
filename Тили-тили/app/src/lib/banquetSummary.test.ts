import { afterEach, describe, expect, it } from 'vitest'
import { banquetPdfSections, buildBanquetSummary } from './banquetSummary'
import { setI18nLang } from './i18n'
import { seatingAssignmentsAgree } from './seatingAssignments'

afterEach(() => setI18nLang('ru'))

describe('banquet summary', () => {
  it('counts each attending family member once and exports only relevant dietary fields', () => {
    const summary = buildBanquetSummary([
      { name: 'Анна', status: 'yes', partyId: 'f', partySize: 3, plusOne: true, diet: 'vegan', tableId: 't1', phone: 'secret-phone', inviteUrl: 'secret-invitation' },
      { name: 'Илья', status: 'yes', partyId: 'f', partyPosition: 2, dietNote: '  Без арахиса  ', tableId: 'removed', childNeeds: 'secret-child' },
      { name: 'Мила', status: 'pending', partyId: 'f', partyPosition: 3, dietNote: 'не подтверждено' },
      { name: 'Глеб', status: 'no', diet: 'halal', dietNote: 'не приедет' },
      { name: 'Лена', status: 'yes', dietNote: '   ' },
    ], [{ id: 't1', name: 'Первый стол', capacity: 6 }])

    expect(summary).toMatchObject({ people: 3, cakeKg: 2, wine: 2, sparkling: 2, softDrinks: 5 })
    expect(summary.dietary).toHaveLength(2)
    const pdf = banquetPdfSections(summary).join('\n')
    expect(pdf).toContain('Анна · Первый стол\nвеган')
    expect(pdf).toContain('Илья · Без места\nБез арахиса')
    expect(pdf).not.toMatch(/Мила|Глеб|Лена|не подтверждено|не приедет|secret|removed/)
  })

  it('keeps zero quantities for an empty list and formats half kilos in the current language', () => {
    expect(buildBanquetSummary([], [])).toEqual({ people: 0, dietary: [], cakeKg: 0, wine: 0, sparkling: 0, softDrinks: 0 })
    const summary = buildBanquetSummary(Array.from({ length: 13 }, () => ({ status: 'yes' })), [])
    expect(banquetPdfSections(summary).join('\n')).toContain('Торт — 2,5 кг')
    setI18nLang('en')
    expect(banquetPdfSections(summary).join('\n')).toContain('Cake — 2.5 kg')
    expect(banquetPdfSections(summary).join('\n')).toContain('No dietary notes')
  })

  it('rejects an older roster, missing tables and duplicate assignments', () => {
    const tables = [{ id: 't1', capacity: 6, guestIds: ['g1'] }, { id: 't2', capacity: 6, guestIds: [] }]
    expect(seatingAssignmentsAgree([{ id: 'g1', tableId: 't1' }], tables)).toBe(true)
    expect(seatingAssignmentsAgree([{ id: 'g1', tableId: 't2' }], tables)).toBe(false)
    expect(seatingAssignmentsAgree([{ id: 'g1', tableId: 'deleted' }], [])).toBe(false)
    expect(seatingAssignmentsAgree([{ id: 'g1', tableId: 't1' }, { id: 'g1', tableId: 't2' }], tables)).toBe(false)
  })

  it('keeps every dietary record in a large report without exceeding one PDF section', () => {
    const notes = Array.from({ length: 300 }, (_, index) => ({
      name: `Гость ${index}`.padEnd(120, 'и'), status: 'yes' as const, dietNote: `Запись ${index} · `.padEnd(300, 'а'),
    }))
    const sections = banquetPdfSections(buildBanquetSummary(notes, []))
    expect(sections.length).toBeGreaterThan(1)
    expect(sections.every(section => section.length <= 2_400)).toBe(true)
    for (const guest of notes) expect(sections.filter(section => section.includes(guest.dietNote))).toHaveLength(1)
  })
})
