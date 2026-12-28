import { beginLocalSessionAction, onSessionChanged, onSessionExpired } from './api/client'

type Draft = { assignmentId: string; answer: string }

const drafts = new Map<string, Draft>()
let session: ReturnType<typeof beginLocalSessionAction> | null = null
let unsubscribe: (() => void) | null = null

function warnBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}

function releaseListeners() {
  unsubscribe?.()
  unsubscribe = null
  session?.close()
  session = null
  window.removeEventListener('beforeunload', warnBeforeLeaving)
}

function clearDrafts() {
  drafts.clear()
  releaseListeners()
}

function localSessionUnchanged() {
  if (!session) return false
  try { session.assertCurrent(); return true } catch { return false }
}

export function readSupportAnswer(caseId: string, assignmentId: string): string {
  const draft = drafts.get(caseId)
  return draft?.assignmentId === assignmentId && localSessionUnchanged() ? draft.answer : ''
}

export function forgetSupportAnswer(caseId: string, activeAssignment?: string) {
  const draft = drafts.get(caseId)
  if (!draft || draft.assignmentId === activeAssignment) return
  drafts.delete(caseId)
  if (drafts.size === 0) releaseListeners()
}

export function saveSupportAnswer(caseId: string, assignmentId: string, answer: string) {
  if (!answer.trim()) {
    forgetSupportAnswer(caseId)
    return
  }
  if (!localSessionUnchanged()) {
    clearDrafts()
    session = beginLocalSessionAction()
    const changed = onSessionChanged(clearDrafts)
    const expired = onSessionExpired(clearDrafts)
    unsubscribe = () => { changed(); expired() }
    window.addEventListener('beforeunload', warnBeforeLeaving)
  }
  drafts.set(caseId, { assignmentId, answer })
}
