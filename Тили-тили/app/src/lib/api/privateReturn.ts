import type { PrivateDestination } from '@/lib/privateReturn'
import { ApiError } from './client'
import { getAffectedDecisions, getOwnAppeal, getStaffAppeal, getStaffAppeals } from './complaintAppeals'
import { getStaffSupportCase, getStaffSupportQueue, getSupportCase, getSupportCases } from './support'
import { getVendorProgram, getVendorPrograms } from './vendor'
import { getOwnComplaints } from './reviews'

type ReadScope = { assertCurrent: () => void }

async function readDetails({ section, id }: PrivateDestination & { id: string }, scope: ReadScope) {
  switch (section) {
    case 'programs': return (await getVendorProgram(id, scope)).data?.weddingId
    case 'support': return (await getSupportCase(id, scope))?.id
    case 'appeals': return (await getOwnAppeal(id, scope))?.original?.complaintId
    case 'staffSupport': return (await getStaffSupportCase(id, scope))?.id
    case 'staffAppeals': return (await getStaffAppeal(id, scope))?.appeal?.id
  }
}

async function readList({ section }: PrivateDestination, scope: ReadScope) {
  switch (section) {
    case 'programs': return getVendorPrograms(undefined, scope)
    case 'support': return getSupportCases(null, scope)
    case 'complaints': return getOwnComplaints(null, scope)
    case 'appeals': return getAffectedDecisions(null, scope)
    case 'staffSupport': return getStaffSupportQueue(null, scope)
    case 'staffAppeals': return getStaffAppeals(null, scope)
  }
}

function unavailable(error: unknown): boolean {
  return error instanceof ApiError && [403, 404, 410].includes(error.status)
}

/** The current account must read the record successfully. A missing record may fall back to its available list. */
export async function resolvePrivateReturn(target: PrivateDestination, scope: ReadScope): Promise<{
  path: string | null; unavailable: boolean
}> {
  scope.assertCurrent()
  if (target.id) {
    try {
      const id = await readDetails({ ...target, id: target.id }, scope)
      scope.assertCurrent()
      if (id !== target.id) throw new Error('Server returned a different or incomplete record')
      return { path: target.path, unavailable: false }
    } catch (error) {
      scope.assertCurrent()
      if (!unavailable(error)) throw error
    }
  }
  try {
    const list = await readList(target, scope)
    scope.assertCurrent()
    if (!Array.isArray(list?.items)) throw new Error('Server did not return the requested list')
    return { path: target.list, unavailable: !!target.id }
  } catch (error) {
    scope.assertCurrent()
    if (!unavailable(error)) throw error
    return { path: null, unavailable: true }
  }
}
