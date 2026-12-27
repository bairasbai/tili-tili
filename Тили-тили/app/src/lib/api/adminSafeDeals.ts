import { api, url } from './client'
import type { components } from './schema'

export type SafeDealQueueItem = components['schemas']['VendorSafeDealAdminQueue']['items'][number]
export type SafeDealOperatorAction =
  | { action: 'resolve'; body: components['schemas']['VendorSafeDealResolution'] }
  | { action: 'reconcile-payment'; body?: components['schemas']['VendorSafeDealReconciliation'] }
  | { action: 'reconcile-transfer'; body: components['schemas']['VendorSafeDealTransferReconciliation'] }
  | { action: 'refund'; body?: components['schemas']['VendorSafeDealRefundCommand'] }

type Options = Parameters<typeof api.get>[1]
const path = '/admin/safe-deals'

export const getSafeDealQueue = (options?: Options) => api.get(path, options)

export const submitSafeDealOperatorAction = (dealId: string, command: SafeDealOperatorAction, options?: Options) =>
  api.post(url(`${path}/{dealId}/${command.action}`, { dealId }), 'body' in command ? command.body : undefined, options)
