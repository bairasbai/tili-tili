import { sameOfflineScope, type OfflineScope } from './offlineAccess'
import type { components } from './api/schema'
import { isRealIso } from './weddingDate'

const DRAFT_KEY = 'tt_quiz_draft'

export interface QuizDraft {
  step: number
  flow?: 'short' | 'full' | 'extended'
  review?: 'shown' | 'editing'
  creationUncertain?: boolean
  answers: Record<number, string[]>
  city: { name: string; region: string } | null
  date: string | null
  venue: string
  ownEdit: string | null
  partner: string
  attentionMode: components['schemas']['WeddingAttention']['mode']
}

export const EMPTY_QUIZ_DRAFT: QuizDraft = {
  step: 0, answers: {}, city: null, date: null, venue: '', ownEdit: null, partner: '', attentionMode: 'essential',
}

function validAnswers(answers: unknown, lastStep: number): boolean {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return false
  return Object.entries(answers).every(([step, values]) =>
    /^(0|[1-9]\d*)$/.test(step) && Number(step) <= lastStep &&
    Array.isArray(values) && values.every(value => typeof value === 'string'))
}

function validDraft(value: unknown, lastStep: number): value is QuizDraft {
  if (!value || typeof value !== 'object') return false
  const { step, answers, city, date, venue, ownEdit, partner, attentionMode, flow, review, creationUncertain } = value as Partial<QuizDraft>
  return typeof step === 'number' && Number.isInteger(step) && step >= 0 && step <= lastStep &&
    (flow === undefined || flow === 'short' || flow === 'full' || flow === 'extended') &&
    (review === undefined || review === 'shown' || review === 'editing') &&
    (creationUncertain === undefined || typeof creationUncertain === 'boolean') &&
    validAnswers(answers, lastStep) &&
    (city === null || (typeof city?.name === 'string' && typeof city.region === 'string')) &&
    (date === null || (typeof date === 'string' && isRealIso(date))) &&
    typeof venue === 'string' && venue.length <= 200 &&
    (ownEdit === null || (typeof ownEdit === 'string' && ownEdit.length <= 120)) &&
    typeof partner === 'string' && partner.length <= 120 &&
    (attentionMode === 'essential' || attentionMode === 'coordinator' || attentionMode === 'detailed')
}

export function readQuizDraft(owner: OfflineScope | null, lastStep: number): QuizDraft | null {
  if (!owner) return null
  try {
    const saved = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null') as {
      version?: unknown; owner?: OfflineScope; draft?: unknown
    } | null
    return saved?.version === 1 && sameOfflineScope(saved.owner ?? null, owner) && validDraft(saved.draft, lastStep)
      ? saved.draft : null
  } catch { return null }
}

export function writeQuizDraft(owner: OfflineScope, draft: QuizDraft): void {
  try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ version: 1, owner, draft })) } catch { discardQuizDraft() }
}

export function discardQuizDraft(): void {
  try { sessionStorage.removeItem(DRAFT_KEY) } catch { /* storage unavailable */ }
}
