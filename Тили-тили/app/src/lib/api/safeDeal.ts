import { api, url } from './client'

export type SafeDealView = {
  phase: 'unavailable' | 'unpaid' | 'payment_pending' | 'payment_canceled' | 'held' | 'review' | 'manual_review' |
    'disputed' | 'release_ready' | 'refund_ready' | 'payout_processing' | 'refund_processing' | 'paid_out' | 'refunded'
  amountMinor: number | null
  refundedMinor: number
  plannedDeliveryAt: string | null
  reviewDeadline: string | null
  processorExpiresAt: string | null
  checkoutUrl?: string | null
  canCheckout: boolean
  canDispute: boolean
  canPayout: boolean
  canConsentToPartialRefund: boolean
}

type SafeDealAction =
  | { name: 'checkout'; body: { reviewerId?: string } }
  | { name: 'sync' }
  | { name: 'dispute'; body: { reason: string } }
  | { name: 'partial-consent'; body: { refundMinor: number } }
  | { name: 'payout'; body: { payoutToken: string } }

const path = '/deals/{dealId}/order/safe-deal'
type Options = Parameters<typeof api.get>[1]

// Keep the temporary contract boundary in this module until OpenAPI is regenerated.
export const getSafeDeal = (dealId: string, options?: Options) =>
  api.get(url(path as Parameters<typeof api.get>[0], { dealId }), options) as unknown as Promise<SafeDealView>

export function updateSafeDeal(dealId: string, action: SafeDealAction, options?: Options): Promise<SafeDealView> {
  const endpoint = url((path + '/' + action.name) as Parameters<typeof api.post>[0], { dealId })
  return api.post(endpoint, 'body' in action ? action.body : undefined, options) as unknown as Promise<SafeDealView>
}
