import { api } from './client'

export type SafeDealActivation = {
  mode: 'unconfigured' | 'sandbox' | 'live'
  status: 'unconfigured' | 'configured' | 'verified' | 'unreachable'
  acceptingNew: boolean
  canManage: boolean
  revision: number
}

type Options = Parameters<typeof api.get>[1]
const path = '/admin/safe-deals/activation'

// Temporary boundary until the activation endpoints are generated from OpenAPI.
export const getSafeDealActivation = (options?: Options) =>
  api.get(path as Parameters<typeof api.get>[0], options) as unknown as Promise<SafeDealActivation>

export const verifySafeDealActivation = (options?: Options) =>
  api.post((path + '/verify') as Parameters<typeof api.post>[0], {}, options) as unknown as Promise<SafeDealActivation>

export const setSafeDealActivation = (enabled: boolean, expectedRevision: number, options?: Options) =>
  api.post(path as Parameters<typeof api.post>[0], { enabled, expectedRevision }, options) as unknown as Promise<SafeDealActivation>
