import { describe, expect, it } from 'vitest'
import { parseBusSeats } from './busSeats'

describe('parseBusSeats', () => {
  it.each([['1', 1], ['20', 20], [' 0020 ', 20], ['9007199254740991', Number.MAX_SAFE_INTEGER]] as const)(
    'accepts a positive whole capacity: %s', (value, expected) => {
      expect(parseBusSeats(value)).toBe(expected)
    },
  )
  it.each(['', ' ', '0', '000', '-1', 'abc', '12abc', '1.5', '1e2', '+2', '9007199254740992'])(
    'does not replace or truncate an invalid capacity: %s', value => {
      expect(parseBusSeats(value)).toBeNull()
    },
  )
})
