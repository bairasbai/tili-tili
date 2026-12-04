import { api, ApiError, url } from './client'
import type { components } from './schema'

export type FamilyContribution = components['schemas']['FamilyContribution']
export type FamilyContributionWrite = components['schemas']['FamilyContributionWrite']
export type FamilyContributionSide = components['schemas']['FamilyContributionSide']
export const listFamilyContributions = (weddingId: string, assertCurrent?: () => void) =>
  api.get(url('/weddings/{weddingId}/budget/family-contributions', { weddingId }), { assertCurrent })
export const getFamilyContributionHistory = (weddingId: string, contributionId: string, assertCurrent?: () => void) =>
  api.get(url('/weddings/{weddingId}/budget/family-contributions/{contributionId}/history', { weddingId, contributionId }), { assertCurrent })
export async function saveFamilyContribution(weddingId: string, contributionId: string, body: FamilyContributionWrite, assertCurrent: () => void) {
  const result = await api.put(url('/weddings/{weddingId}/budget/family-contributions/{contributionId}', { weddingId, contributionId }), body, { assertCurrent })
  if (body.side !== undefined && (!result || result.id !== contributionId || result.side !== body.side)) {
    throw new ApiError('http', 502, 'family_side_not_confirmed', 'Сервер не подтвердил группу вклада. Обновите список.')
  }
  return result
}
