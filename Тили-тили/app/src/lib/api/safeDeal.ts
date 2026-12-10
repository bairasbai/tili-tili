import { api, url } from './client'
import type { components } from './schema'

export type SafeDealView = components['schemas']['VendorSafeDealView'] & {
  canSync?: boolean
  ownPartialConsentMinor?: number | null
  agreedPartialRefundMinor?: number | null
}

type SafeDealAction =
  | { name: 'checkout'; body: components['schemas']['VendorSafeDealCheckout'] }
  | { name: 'sync' }
  | { name: 'dispute'; body: components['schemas']['VendorSafeDealDispute'] }
  | { name: 'partial-consent'; body: components['schemas']['VendorSafeDealPartialConsent'] }
  | { name: 'payout'; body: components['schemas']['VendorSafeDealPayout'] }

const path = '/deals/{dealId}/order/safe-deal'
type Options = Parameters<typeof api.get>[1]

export const getSafeDeal = (dealId: string, options?: Options): Promise<SafeDealView> => api.get(url(path, { dealId }), options)

export function updateSafeDeal(dealId: string, action: SafeDealAction, options?: Options): Promise<SafeDealView> {
  const endpoint = url(`${path}/${action.name}`, { dealId })
  return api.post(endpoint, 'body' in action ? action.body : undefined, options)
}
