import { ApiError, api, url } from './client'
import { t } from '@/lib/i18n'
import type { paths } from './schema'

const boardPath = '/weddings/{weddingId}/dayx/guest-arrivals'
export type GuestArrivalInput = paths[typeof boardPath]['post']['requestBody']['content']['application/json']

export async function guestArrivals(weddingId: string, assertCurrent: () => void) {
  const data = await api.get(url(boardPath, { weddingId }), { assertCurrent })
  if (!Array.isArray(data?.parties) || !Array.isArray(data.items)) {
    throw new ApiError('http', 200, 'invalid_response', t('Сервер не подтвердил список встреч гостей.'))
  }
  return data
}

export const addGuestArrival = (weddingId: string, body: GuestArrivalInput, idempotencyKey: string, assertCurrent: () => void) =>
  api.post(url(boardPath, { weddingId }), body, { idempotencyKey, assertCurrent })

export const deleteGuestArrival = (weddingId: string, arrivalId: string, assertCurrent: () => void) =>
  api.delete(url('/weddings/{weddingId}/dayx/guest-arrivals/{arrivalId}', { weddingId, arrivalId }), { assertCurrent })
