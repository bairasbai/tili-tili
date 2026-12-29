import { key } from '@/lib/i18n'

export const VENDOR_CHAT_RESTRICTED = key('Переписку с подрядчиками ведёт пара')

export function vendorChatRestricted(vendorId?: string | null, role?: string | null): boolean {
  return Boolean(vendorId && role && role !== 'couple')
}
