import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ApiError, accessTokenForWs, consentOutdated } from './api/client'
import { noWedding, useApi } from './api/useApi'
import { getGuests, getMembers } from './api/weddingData'
import { getTables } from './api/weddingWrite'
import { forgetOfflineSeating, offlineGeneration, offlineScope, onOfflineSeatingRefused, sameOfflineScope, subscribeOfflineChanges, type OfflineScope } from './offlineAccess'
import { useProgramOnline, useRegisteredProgramNamespace } from './offlineProgramHooks'
import { onSeatingRoleChanged, parseSeating, recallSeating, rememberSeating } from './offlineSeating'
import { seatingAssignmentsAgree } from './seatingAssignments'

export async function readSeating(weddingId: string, scope: OfflineScope | null, isCurrent: () => boolean = () => true) {
  let generation = offlineGeneration()
  const assertCurrent = () => {
    if (!isCurrent()) {
      throw new ApiError('http', 409, 'offline_scope_changed', 'Доступ изменился — перечитайте рассадку')
    }
  }
  const [guestRead, tableRead, members] = await Promise.all([
    getGuests(weddingId, { assertCurrent }).then(guests => ({ guests, receivedAt: new Date().toISOString() })),
    getTables(weddingId, { assertCurrent }).then(tables => ({ tables, receivedAt: new Date().toISOString() })),
    scope ? getMembers(weddingId, { assertCurrent }) : Promise.resolve(null),
  ])
  assertCurrent()
  if (generation !== offlineGeneration() || (scope && !sameOfflineScope(scope, offlineScope(accessTokenForWs())))) {
    throw new ApiError('http', 409, 'offline_scope_changed', 'Доступ изменился — перечитайте рассадку')
  }
  if (scope && members) {
    const role = members.find(m => m.user?.id === scope.userId)?.role
    if (role !== 'couple' && role !== 'helper' && role !== 'coordinator') {
      const refusal = new ApiError('http', 403, 'seating_role_denied', 'Доступ к рассадке не подтверждён')
      forgetOfflineSeating(weddingId, refusal)
      throw refusal
    }
    const previous = recallSeating(weddingId, scope)
    if (previous && previous.role !== role) {
      forgetOfflineSeating(weddingId)
      generation = offlineGeneration()
    }
    const assignmentsAgree = seatingAssignmentsAgree(guestRead.guests, tableRead.tables)
    const copy = assignmentsAgree && parseSeating({ schema: 1, scope, weddingId, role, savedAt: new Date().toISOString(),
      guestsReadAt: guestRead.receivedAt, tablesReadAt: tableRead.receivedAt,
      guests: guestRead.guests.map(g => ({ id: g.id, name: g.name, status: g.status, tableId: g.tableId ?? null })),
      tables: tableRead.tables,
    })
    if (!copy) throw new ApiError('http', 409, 'seating_inconsistent', 'Гости и столы не согласованы — перечитайте рассадку')
    if (navigator.onLine && !consentOutdated()) rememberSeating(copy, generation)
  }
  return { guests: guestRead.guests, tables: tableRead.tables, generation }
}

export type SeatingRead = Awaited<ReturnType<typeof readSeating>>

export function useSeating(weddingId: string | null) {
  const namespace = useRegisteredProgramNamespace()
  const generation = useSyncExternalStore(subscribeOfflineChanges, offlineGeneration)
  const lifetime = useRef({ active: false, request: 0 })
  const [revision, setRevision] = useState(0)
  const [checkedRevision, setCheckedRevision] = useState(0)
  const recheckAccess = useCallback(() => {
    lifetime.current.request++
    setRevision(previous => previous + 1)
  }, [])
  const online = useProgramOnline(recheckAccess, true)
  useEffect(() => {
    const reader = lifetime.current
    reader.active = true
    return () => { reader.active = false; reader.request++ }
  }, [weddingId, namespace, online])
  const [refusal, setRefusal] = useState<ApiError | null>(null)
  useEffect(() => weddingId ? onSeatingRoleChanged(weddingId, recheckAccess) : undefined, [weddingId, recheckAccess])
  useEffect(() => weddingId ? onOfflineSeatingRefused(weddingId, error => {
    lifetime.current.request++
    setRefusal(error)
  }) : undefined, [weddingId])
  const q = useApi(async () => {
    if (!weddingId) return noWedding<SeatingRead>()
    if (!online) throw new ApiError('network', 0, 'offline', 'Сервер недоступен. Попробуйте позже')
    const request = ++lifetime.current.request
    const isCurrent = () => lifetime.current.active && request === lifetime.current.request
    try {
      const result = await readSeating(weddingId, offlineScope(accessTokenForWs()), isCurrent)
      if (isCurrent()) setRefusal(null)
      return result
    } finally {
      if (isCurrent()) setCheckedRevision(revision)
    }
  }, [weddingId, namespace, online, revision])
  const failedAccess = !!q.failure && [401, 403, 404, 410].includes(q.failure.status)
  const checking = online && (revision !== checkedRevision || q.loading || q.refreshing)
  const copy = !checking && !refusal && !failedAccess && !consentOutdated()
    ? recallSeating(weddingId, offlineScope(accessTokenForWs())) : null
  const live = online && !refusal && !consentOutdated() && !checking
    && !q.error && !q.forbidden && q.data?.generation === generation
  return { q, copy, live, online, refusal }
}
