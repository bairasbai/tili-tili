import { describe, expect, it } from 'vitest'
import { contractDateHeader } from './documentPdf'

describe('Строка города и даты договора', () => {
  it.each([
    ['Город: Уфа · ', '23.12.2026', 'Город: Уфа · 23.12.2026'],
    ['Город: Уфа', '23.12.2026', 'Город: Уфа · 23.12.2026'],
    ['  Уфа  ', '23.12.2026', 'Уфа · 23.12.2026'],
    ['', '23.12.2026', '23.12.2026'],
    [' · ', '23.12.2026', '23.12.2026'],
  ])('город %s, дата %s', (city, generatedDate, expected) => {
    expect(contractDateHeader(city, generatedDate)).toBe(expected)
  })
})
