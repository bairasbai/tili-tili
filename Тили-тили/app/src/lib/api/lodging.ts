import { api, url, type EventWriteOptions } from './client'
import type { components } from './schema'

export type LodgingRoomWrite = components['schemas']['LodgingRoomWrite']
export type LodgingPlacementWrite = components['schemas']['LodgingPlacementWrite']
export type LodgingSource = components['schemas']['LodgingSource']

type LodgingSession = Pick<EventWriteOptions, 'assertCurrent'>

export const getLodging = (weddingId: string, options?: LodgingSession) =>
  api.get(url('/weddings/{weddingId}/logistics/lodging', { weddingId }), options)

const roomPath = (weddingId: string, id: string) =>
  url('/weddings/{weddingId}/logistics/lodging/rooms/{id}', { weddingId, id })

const placementPath = (weddingId: string, id: string) =>
  url('/weddings/{weddingId}/logistics/lodging/placements/{id}', { weddingId, id })

export const putLodgingRoom = (weddingId: string, id: string, room: LodgingRoomWrite, options?: LodgingSession) =>
  api.put(roomPath(weddingId, id), room, options)

export const putLodgingPlacement = (weddingId: string, id: string, placement: LodgingPlacementWrite, options?: LodgingSession) =>
  api.put(placementPath(weddingId, id), placement, options)

export function deleteLodgingRoom(weddingId: string, id: string, version: number, options?: LodgingSession) {
  const path = roomPath(weddingId, id)
  return api.delete(`${path}?version=${version}` as typeof path, options)
}

export function deleteLodgingPlacement(weddingId: string, id: string, version: number, options?: LodgingSession) {
  const path = placementPath(weddingId, id)
  return api.delete(`${path}?version=${version}` as typeof path, options)
}
