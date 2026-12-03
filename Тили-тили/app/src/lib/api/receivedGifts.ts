import { api, ApiError, url } from './client'
import type { components } from './schema'

export type ReceivedGift = components['schemas']['ReceivedWeddingGift']
export type ReceivedGiftWrite = components['schemas']['ReceivedWeddingGiftWrite']
type Options = { assertCurrent: () => void }

const isCount = (value: number) => Number.isSafeInteger(value) && value >= 0
const isCash = (value: ReceivedGift['cash']) => value === null || (!!value && value.currency === 'RUB' && isCount(value.amount) && value.amount > 0)
const isGift = (value: ReceivedGift) => !!value && typeof value.id === 'string' && isCount(value.version) && value.version > 0
  && typeof value.giverName === 'string' && (value.giftName === null || typeof value.giftName === 'string')
  && typeof value.thanked === 'boolean' && typeof value.archived === 'boolean' && isCash(value.cash)

export async function getReceivedGifts(weddingId: string, options: Options) {
  const data = await api.get(url('/weddings/{weddingId}/received-gifts', { weddingId }), options)
  if (!data || !Array.isArray(data.items) || !data.items.every(isGift) || !isCash(data.cash)
    || !isCount(data.activeCount) || !isCount(data.thankedCount) || !isCount(data.knownCashCount)) {
    throw new ApiError('http', 502, 'missing_gifts_response', 'Сервер не подтвердил список подарков. Обновите список.')
  }
  return data
}

export async function saveReceivedGift(weddingId: string, giftId: string, body: ReceivedGiftWrite, options: Options) {
  const result = await api.put(url('/weddings/{weddingId}/received-gifts/{giftId}', { weddingId, giftId }), body, options)
  if (!result || !isGift(result) || result.id !== giftId || result.version <= body.version) {
    throw new ApiError('http', 502, 'missing_gift_receipt', 'Запись не подтверждена. Обновите список или повторите сохранение.')
  }
  return result
}
