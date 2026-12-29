import { key } from '@/lib/i18n'

export const VENDOR_CHAT_RESTRICTED = key('Переписку с подрядчиками ведёт пара')

export function vendorChatRestricted(vendorId?: string | null, role?: string | null): boolean {
  return Boolean(vendorId && role && role !== 'couple')
}

export function vendorChatAccessMessage({ role, pending, failed, noWedding = false }: {
  role?: string | null; pending: boolean; failed: boolean; noWedding?: boolean
}): string | null {
  if (pending) return key('Проверяем доступ…')
  if (failed) return key('Сервер недоступен. Попробуйте позже')
  if (noWedding) return key('Сначала заведите свадьбу')
  if (!role) return key('Доступ к этой свадьбе закрыт')
  return role === 'couple' ? null : VENDOR_CHAT_RESTRICTED
}
