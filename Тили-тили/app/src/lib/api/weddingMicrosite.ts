import { api, url } from './client'
import type { components } from './schema'

export type WeddingMicrositeWrite = components['schemas']['WeddingMicrositeWrite']

const micrositePath = (weddingId: string) => url('/weddings/{weddingId}/microsite', { weddingId })

export function getWeddingMicrosite(weddingId: string, assertCurrent: () => void) {
  return api.getSnapshot(micrositePath(weddingId), { assertCurrent })
}

export function publishWeddingMicrosite(weddingId: string, payload: WeddingMicrositeWrite, ifMatch: string, assertCurrent: () => void) {
  return api.put(micrositePath(weddingId), payload, { ifMatch, assertCurrent })
}

export function revokeWeddingMicrosite(weddingId: string, ifMatch: string, assertCurrent: () => void) {
  return api.delete(micrositePath(weddingId), { ifMatch, assertCurrent })
}
