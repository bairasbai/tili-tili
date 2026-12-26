// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { setI18nLang } from './i18n'
import { printableSeatingLabel } from './printableSeatingLabel'
import { seatingPdfBody, seatingPlaceCards } from './seatingPdf'
import { prepareFloorPdf } from './seatingFloorPdf'
import type { SeatingRead } from './useSeating'

const data = () => ({
  tables: [{ id: 't', name: '  Семья\nА', capacity: 8 }],
  guests: [
    { id: 'g1', name: 'Әлиә\t\nҒәлиева', status: 'yes', tableId: 't' },
    { id: 'g2', name: 'Test\nGuest', status: 'pending', tableId: null },
    { id: 'g3', name: 'Declined', status: 'no', tableId: 't' },
  ],
} as unknown as SeatingRead)
afterEach(() => setI18nLang('ru'))

it('keeps printable labels on one line without changing normal names', () => {
  expect(printableSeatingLabel('  Әлиә\t\nҒәлиева ')).toBe('Әлиә Ғәлиева')
  expect(printableSeatingLabel('A\u200e-B')).toBe('A\u200e-B')
  expect(printableSeatingLabel('Анна-Мария O’Neil')).toBe('Анна-Мария O’Neil')
  expect(printableSeatingLabel('  \t\n ')).toBe('')
  expect(printableSeatingLabel(undefined)).toBe('')
})

it('keeps roster separators, card labels and stored data separate', () => {
  setI18nLang('ru')
  const fixture = data()
  const before = JSON.stringify(fixture)
  expect(seatingPdfBody(fixture)).toBe('Семья А · 1/8\nӘлиә Ғәлиева\n\nБез места\nTest Guest')
  expect(seatingPlaceCards(fixture)).toEqual([{ title: 'Әлиә Ғәлиева', subtitle: 'Семья А' }, { title: 'Семья А' }])
  expect(JSON.stringify(fixture)).toBe(before)
})

it('uses the existing translated fallback for an empty printable table label', () => {
  for (const lang of ['ru', 'en'] as const) {
    setI18nLang(lang)
    const floor = prepareFloorPdf([{ id: 't', name: ' \t\n ', x: 120, y: 120, shape: 'round', seated: 1, capacity: 8 }])
    expect(Object.values(floor.fields)).toContain(lang === 'ru' ? 'Стол' : 'Table')
    expect(Object.values(floor.fields)).toContain('1/8')
  }
})
