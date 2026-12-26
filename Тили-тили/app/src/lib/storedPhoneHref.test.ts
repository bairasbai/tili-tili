import { describe, expect, it } from 'vitest'
import { storedPhoneHref } from './storedPhoneHref'

describe('storedPhoneHref', () => {
  it.each(['+12345678', '+123456789012345'])('preserves the canonical form %s', phone => {
    expect(storedPhoneHref(phone)).toBe(`tel:${phone}`)
  })
  it.each([null, undefined, 123, '', '12345678', '+02345678', '+1234567',
    '+1234567890123456', '+1234 5678', '+12345678\n', ' +12345678',
    '+12345678 ext 2', '+12345678;2', '+1234-5678', '++12345678'])('does not turn invalid input %s into a dial link', phone => {
    expect(storedPhoneHref(phone)).toBeNull()
  })
})
