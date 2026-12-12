/** Local reference stays constant for the deal and each of its provider objects. */
export interface SafeDealReference {
  reference: string
  createdAt: Date
}
export interface SafeDealCommand { idempotencyKey: string }
export interface SafeDealLookup extends SafeDealReference { dealId: string }
export interface SafeDealAmount extends SafeDealLookup { amountMinor: number }
export interface SafeDealRefund extends SafeDealAmount { paymentId: string; paymentAmountMinor: number }

export interface SafeDealSnapshot { id: string; status: 'opened' | 'closed'; expiresAt: Date }
export interface SafeDealOperation { id: string; status: 'pending' | 'succeeded' | 'canceled' }
export interface SafeDealPayment extends SafeDealOperation { confirmationUrl: string | null }

export interface SafeDealProvider {
  checkConnection?(): Promise<void>
  createDeal(input: SafeDealReference & SafeDealCommand): Promise<SafeDealSnapshot>
  readDeal(input: SafeDealLookup): Promise<SafeDealSnapshot>
  createPayment(input: SafeDealAmount & SafeDealCommand & { returnUrl: string }): Promise<SafeDealPayment>
  readPayment(input: SafeDealAmount & { paymentId: string }): Promise<SafeDealPayment>
  findCheckoutPayment(input: SafeDealAmount & { firstAttemptAt: Date }): Promise<SafeDealPayment | null>
  createPayout(input: SafeDealAmount & SafeDealCommand & { payoutToken: string }): Promise<SafeDealOperation>
  readPayout(input: SafeDealAmount & { payoutId: string }): Promise<SafeDealOperation>
  createRefund(input: SafeDealRefund & SafeDealCommand): Promise<SafeDealOperation>
  readRefund(input: SafeDealRefund & { refundId: string }): Promise<SafeDealOperation>
  findConfirmedRefund(input: SafeDealRefund & { priorRefundId?: string }): Promise<SafeDealOperation | null>
}
