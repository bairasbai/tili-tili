import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { accessTokenForWs, beginLocalSessionAction, CONSENT_OUTDATED_KEY, consentOutdated, onConsentOutdated } from './api/client'
import { offlineScope, sameOfflineScope } from './offlineAccess'
import { discardQuizDraft, EMPTY_QUIZ_DRAFT, readQuizDraft, writeQuizDraft, type QuizDraft } from './quizDraftStorage'

const currentOwner = () => offlineScope(accessTokenForWs())

export function useQuizDraft(lastStep: number, resetView: () => void) {
  const [owner] = useState(currentOwner)
  const [draft, setDraft] = useState(() => (consentOutdated() ? null : readQuizDraft(owner, lastStep)) ?? EMPTY_QUIZ_DRAFT)
  const action = useRef<ReturnType<typeof beginLocalSessionAction> | null>(null)
  const completed = useRef(false)

  const assertDraftCurrent = useCallback(() => {
    const scope = action.current
    if (!scope || completed.current || consentOutdated() || (owner && !sameOfflineScope(owner, currentOwner()))) {
      throw new Error('Quiz draft context changed')
    }
    scope.assertCurrent()
  }, [owner])

  useLayoutEffect(() => {
    const scope = beginLocalSessionAction()
    action.current = scope
    const retire = () => {
      scope.close()
      action.current = null
      discardQuizDraft()
      resetView()
    }
    const crossTab = (event: StorageEvent) => {
      if (event.storageArea === localStorage && event.key === CONSENT_OUTDATED_KEY && event.newValue === '1') retire()
    }
    const stop = onConsentOutdated(retire)
    window.addEventListener('storage', crossTab)
    return () => {
      scope.close()
      action.current = null
      stop()
      window.removeEventListener('storage', crossTab)
    }
  }, [resetView])
  useLayoutEffect(() => {
    if (!owner) return
    try { assertDraftCurrent() } catch { return }
    if (draft === EMPTY_QUIZ_DRAFT) discardQuizDraft()
    else writeQuizDraft(owner, draft)
  }, [assertDraftCurrent, draft, owner])

  const updateDraft = (patch: Partial<QuizDraft>) => setDraft(previous => ({ ...previous, ...patch }))
  const finishDraft = () => {
    completed.current = true
    discardQuizDraft()
  }
  return { draft, updateDraft, finishDraft, assertDraftCurrent }
}
