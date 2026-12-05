import { api, url } from './client'
import type { components } from './schema'

type Access = { assertCurrent: () => void }
export type BanquetBooking = components['schemas']['VenueBanquetMenuBookings']['bookings'][number]
export type BanquetAgreement = components['schemas']['VenueBanquetMenuAgreement']
export type BanquetAction = components['schemas']['VenueBanquetMenuAction']
export type BanquetSummary = components['schemas']['BanquetMenuSummary']

export const getWeddingBanquetBookings = (weddingId: string, access: Access) =>
  api.get(url('/weddings/{weddingId}/banquet-menu-bookings', { weddingId }), access)

export const getDealBanquetBookings = (dealId: string, access: Access) =>
  api.get(url('/deals/{dealId}/order/banquet-menu-bookings', { dealId }), access)

export const getBanquetPreview = (dealId: string, eventId: string, access: Access) =>
  api.get(url('/deals/{dealId}/order/events/{eventId}/banquet-menu/preview', { dealId, eventId }), access)

export const getBanquetAgreement = (dealId: string, eventId: string, access: Access) =>
  api.get(url('/deals/{dealId}/order/events/{eventId}/banquet-menu/agreement', { dealId, eventId }), access)

export const changeBanquetAgreement = (dealId: string, eventId: string, body: BanquetAction, key: string, access: Access) =>
  api.post(url('/deals/{dealId}/order/events/{eventId}/banquet-menu/agreement', { dealId, eventId }), body,
    { ...access, idempotencyKey: key })

export const getEventBanquetMenu = (weddingId: string, eventId: string, access: Access) =>
  api.get(url('/weddings/{weddingId}/events/{eventId}/banquet-menu', { weddingId, eventId }), access)

export const saveEventBanquetMenu = (weddingId: string, eventId: string, body: { expectedRevision: string | null; options: string[] }, access: Access) =>
  api.put(url('/weddings/{weddingId}/events/{eventId}/banquet-menu', { weddingId, eventId }), body, access)

export const getGuestBanquetMenu = (guestToken: string, eventId: string, access: Access) =>
  api.get(url('/rsvp/{guestToken}/events/{eventId}/banquet-menu', { guestToken, eventId }), { ...access, auth: false })

export const saveGuestBanquetDish = (guestToken: string, eventId: string, body: {
  guestId: string; optionId: string | null; menuRevision: string; expectedRevision: string | null
}, access: Access) => api.put(url('/rsvp/{guestToken}/events/{eventId}/banquet-menu/choice', { guestToken, eventId }), body, { ...access, auth: false })
