import { expect, it } from 'vitest'
import { isGuestInviteUrl } from './guestInviteUrl'

const localOrigin = 'http://127.0.0.1:43173'
const path = '/i/ACDE-F234'

it('принимает приглашение на том же локальном стенде, а также публичное приглашение', () => {
  expect(isGuestInviteUrl(localOrigin + path, localOrigin)).toBe(true)
  expect(isGuestInviteUrl('https://tili-tili.ru' + path, localOrigin)).toBe(true)
})

it.each([
  'http://127.0.0.1:43174' + path,
  'http://example.test' + path,
  'http://guest@127.0.0.1:43173' + path,
  localOrigin + path + '?next=1',
  localOrigin + path + '#extra',
  localOrigin + '/auth',
])('отклоняет URL за пределами разрешённого сценария: %s', url => {
  expect(isGuestInviteUrl(url, localOrigin)).toBe(false)
})

it('отклоняет приглашение через открытый HTTP вне локального стенда', () => {
  const origin = 'http://example.test'
  expect(isGuestInviteUrl(origin + path, origin)).toBe(false)
})
