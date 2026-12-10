import { api } from './client'
import type { components } from './schema'

export type SafeDealActivation = components['schemas']['VendorSafeDealActivation']

type Options = Parameters<typeof api.get>[1]
const path = '/admin/safe-deals/activation'

export const getSafeDealActivation = (options?: Options) => api.get(path, options)

export const verifySafeDealActivation = (options?: Options) => api.post(`${path}/verify`, {}, options)

export const setSafeDealActivation = (enabled: boolean, expectedRevision: number, options?: Options) =>
  api.post(path, { enabled, expectedRevision }, options)
