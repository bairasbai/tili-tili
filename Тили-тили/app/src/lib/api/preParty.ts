import { t } from '@/lib/i18n'
import { ApiError, api, url } from './client'
import type { components } from './schema'

type Schemas = components['schemas']
export type PrePartyPlan = Schemas['PrePartyPlanFields']
export type PrePartyWrite = Schemas['PrePartyPlanWrite']
const path = '/weddings/{weddingId}/pre-party'

export async function getPreParty(weddingId: string, assertCurrent: () => void) {
  const view = await api.get(url(path, { weddingId }), { assertCurrent })
  if (!view || ![view.revision, view.membershipRevision].every(value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)) || !('plan' in view)) {
    throw new ApiError('http', 200, 'invalid_response', t('Сервер не подтвердил личный план.'))
  }
  return view
}

export const savePreParty = (weddingId: string, body: PrePartyWrite, assertCurrent: () => void) =>
  api.put(url(path, { weddingId }), body, { assertCurrent })
