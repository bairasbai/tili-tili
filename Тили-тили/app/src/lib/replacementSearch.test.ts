import { expect, it } from 'vitest'
import { readReplacementSearch, replacementCriteria, replacementSearchRoute } from './replacementSearch'

it('preserves an exact calendar date and the selected city', () => {
  const criteria = replacementCriteria('2028-02-29', '  нижний новгород  ')!
  const route = new URL(replacementSearchRoute('show', criteria), 'http://fixture.invalid')
  expect(route.pathname).toBe('/search/show')
  expect(readReplacementSearch(route.searchParams)).toEqual({ date: '2028-02-29', city: 'Нижний Новгород' })
})

it('ignores invalid dates, duplicate parameters and searches linked to a slot', () => {
  expect(replacementCriteria('2027-02-29', 'Казань')).toBeNull()
  expect(replacementCriteria('2027-06-14', 'Казань\nУфа')).toBeNull()
  const params = new URLSearchParams({ replacementDate: '2027-06-16', replacementCity: 'Казань', slotId: 's1' })
  expect(readReplacementSearch(params)).toBeNull()
  params.delete('slotId')
  params.append('replacementCity', 'Уфа')
  expect(readReplacementSearch(params)).toBeNull()
})
