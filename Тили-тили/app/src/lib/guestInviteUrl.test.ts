import { expect, it } from 'vitest'
import { buildGuestInviteShareUrls, isGuestInviteUrl, isSharedGuestInvitePath } from './guestInviteUrl'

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
  expect(buildGuestInviteShareUrls(url, localOrigin)).toBeNull()
})

it('отклоняет приглашение через открытый HTTP вне локального стенда', () => {
  const origin = 'http://example.test'
  expect(isGuestInviteUrl(origin + path, origin)).toBe(false)
})

it('распознаёт канонический путь, в том числе под префиксом стенда и с завершающим слешем', () => {
  expect(isSharedGuestInvitePath('/i/shared')).toBe(true)
  expect(isSharedGuestInvitePath('/preview/i/shared/', '/preview/')).toBe(true)
  expect(isSharedGuestInvitePath('/I/SHARED/')).toBe(false)
  expect(isSharedGuestInvitePath('/i/SHARED')).toBe(false)
})

it('передаёт обоим мессенджерам один семейный URL с явным открытием', () => {
  const links = buildGuestInviteShareUrls('https://tili-tili.ru' + path, localOrigin)!
  const whatsapp = new URL(links.whatsapp)
  const telegram = new URL(links.telegram)

  expect(whatsapp.origin + whatsapp.pathname).toBe('https://wa.me/')
  expect(telegram.origin + telegram.pathname).toBe('https://t.me/share/url')
  expect([...whatsapp.searchParams]).toEqual([['text', 'https://tili-tili.ru/i/shared#ACDE-F234']])
  expect([...telegram.searchParams]).toEqual([['url', 'https://tili-tili.ru/i/shared#ACDE-F234']])
})
