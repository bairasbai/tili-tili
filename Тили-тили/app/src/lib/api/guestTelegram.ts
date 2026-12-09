import { api, url } from './client'
import type { components } from './schema'

export type GuestTelegramLink = components['schemas']['GuestTelegramLink']
type Scope = () => void

export const readGuestTelegram = (guestToken: string, assertCurrent: Scope) =>
  api.get(url('/join/{guestToken}/telegram', { guestToken }), { auth: false, assertCurrent })

export const issueGuestTelegram = (guestToken: string, assertCurrent: Scope) =>
  api.post(url('/join/{guestToken}/telegram/link', { guestToken }), { consent: true }, { auth: false, assertCurrent })

export const confirmGuestTelegram = (guestToken: string, code: string, assertCurrent: Scope) =>
  api.post(url('/join/{guestToken}/telegram/confirm', { guestToken }), { code }, { auth: false, assertCurrent })

export const disconnectGuestTelegram = (guestToken: string, assertCurrent: Scope) =>
  api.delete(url('/join/{guestToken}/telegram', { guestToken }), { auth: false, assertCurrent })

export function telegramStartUrl(value: string): string | null {
  const link = URL.parse(value)
  if (!link || link.origin !== 'https://t.me' || link.username || link.password || link.hash
    || !/^\/[a-z0-9_]{2,29}bot$/i.test(link.pathname)
    || !/^\?start=tt_[a-zA-Z0-9_-]{40}$/.test(link.search)) return null
  return link.href
}
