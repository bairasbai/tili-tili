import { ApiError } from '@/lib/api/client'
import { listMyWeddings } from '@/lib/api/wedding'
import { getGuests } from '@/lib/api/weddingData'
import { isGuestInviteUrl } from '@/lib/guestInviteUrl'
import { t } from '@/lib/i18n'

interface GuestInviteAccess {
  weddingId: string
  guestId: string
  issuedUrl: string
  assertCurrent: () => void
  forbiddenMessage: string
}

export async function confirmGuestInviteAccess({ weddingId, guestId, issuedUrl, assertCurrent, forbiddenMessage }: GuestInviteAccess): Promise<string> {
  assertCurrent()
  const role = (await listMyWeddings({ assertCurrent })).find(entry => entry.id === weddingId)?.role
  assertCurrent()
  if (role !== 'couple') throw new ApiError('http', 403, 'forbidden', forbiddenMessage)

  const guest = (await getGuests(weddingId, { assertCurrent }))?.find(entry => entry.id === guestId)
  assertCurrent()
  if (!guest || guest.isPrimary === false || (guest.partyPosition ?? 1) !== 1 || guest.inviteUrl !== issuedUrl) {
    throw new ApiError('http', 409, 'invite_link_changed', t('Именная ссылка изменилась.'))
  }
  if (!isGuestInviteUrl(guest.inviteUrl, window.location.origin)) {
    throw new ApiError('http', 409, 'invite_link_invalid', t('Не удалось проверить именную ссылку.'))
  }
  return guest.inviteUrl
}
