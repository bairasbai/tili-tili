import { conflict, forbidden, validationFailed } from '../errors.js'

export type SafeDealPhase = 'unpaid' | 'payment_pending' | 'payment_canceled' | 'held' | 'review' | 'disputed' |
  'release_ready' | 'refund_ready' | 'payout_processing' | 'refund_processing' | 'paid_out' | 'refunded'
export type SafeDealDisplayPhase = SafeDealPhase | 'manual_review'

interface ReviewState {
  phase: SafeDealPhase
  reviewerId: string | null
  reviewDueAt: Date | null
}

export function safeDealDisplayPhase(state: ReviewState, now: Date): SafeDealDisplayPhase {
  return state.phase === 'review' && state.reviewDueAt !== null && state.reviewDueAt <= now ? 'manual_review' : state.phase
}

export function deliveryPaymentPhase(state: ReviewState, kind: 'submitted' | 'accepted' | 'changes_requested',
  actorId: string, now: Date): 'held' | 'review' | 'release_ready' {
  if (kind === 'submitted' && state.phase === 'held') return 'review'
  if (kind !== 'submitted' && state.reviewerId !== actorId) {
    throw forbidden('Результат принимает назначенный представитель пары')
  }
  if (kind !== 'submitted' && safeDealDisplayPhase(state, now) === 'review') {
    return kind === 'accepted' ? 'release_ready' : 'held'
  }
  throw conflict('safe_deal_delivery_unavailable', 'Действие недоступно на текущем этапе безопасной сделки')
}

export function safeDealResolutionAmount(decision: 'release' | 'refund', amount: number,
  requestedRefund: number | undefined, customerConsent: number | null, vendorConsent: number | null): number {
  if (decision === 'release') {
    if (requestedRefund !== undefined) throw validationFailed({ refundMinor: 'Укажите сумму только для возврата' })
    return 0
  }
  const refund = requestedRefund ?? amount
  if (!Number.isSafeInteger(refund) || refund < 1 || refund > amount) {
    throw validationFailed({ refundMinor: 'Укажите сумму от одной копейки до суммы оплаты' })
  }
  if (refund < amount && (refund !== customerConsent || refund !== vendorConsent)) {
    throw conflict('safe_deal_partial_refund_requires_consent', 'Обе стороны должны подтвердить одну сумму частичного возврата')
  }
  return refund
}
