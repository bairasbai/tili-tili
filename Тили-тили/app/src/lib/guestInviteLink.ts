import { ApiError } from '@/lib/api/client'
import { listMyWeddings } from '@/lib/api/wedding'
import { getGuests } from '@/lib/api/weddingData'
import { t } from '@/lib/i18n'

type InviteReference = { weddingId: string; guestId: string; issuedUrl: string }

/** The guest read only returns active, unused invitation URLs to the couple. */
export async function confirmLiveGuestInvite(
  { weddingId, guestId, issuedUrl }: InviteReference,
  assertCurrent: () => void,
  forbiddenMessage: string,
): Promise<string> {
  assertCurrent()
  const access = { assertCurrent }
  const role = (await listMyWeddings(access)).find(wedding => wedding.id === weddingId)?.role
  assertCurrent()
  if (role !== 'couple') throw new ApiError('http', 403, 'forbidden', t(forbiddenMessage))

  const guest = (await getGuests(weddingId, access)).find(row => row.id === guestId)
  assertCurrent()
  if (!guest || guest.isPrimary === false || (guest.partyPosition ?? 1) !== 1 || guest.inviteUrl !== issuedUrl) {
    throw new ApiError('http', 409, 'invite_link_changed', t('Именная ссылка изменилась. Обновите список гостей.'))
  }
  const url = new URL(issuedUrl)
  if (url.href !== issuedUrl || url.protocol !== 'https:' ||
    (url.origin !== window.location.origin && url.origin !== 'https://tili-tili.ru') ||
    url.username || url.password || url.search || url.hash ||
    !/^\/i\/[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(url.pathname)) {
    throw new ApiError('http', 409, 'invite_link_invalid', t('Именная ссылка изменилась. Обновите список гостей.'))
  }
  return url.href
}
