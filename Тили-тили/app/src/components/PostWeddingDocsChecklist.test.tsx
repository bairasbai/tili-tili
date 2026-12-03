// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PostWeddingDocsChecklist } from './PostWeddingDocsChecklist'
import { setI18nLang } from '@/lib/i18n'

const session = vi.hoisted(() => ({ user: 'first', current: true }))
vi.mock('@/lib/api/client', () => ({ accessTokenForWs: () => 'token' }))
vi.mock('@/lib/offlineAccess', () => ({ offlineScope: () => ({ userId: session.user }) }))
vi.mock('@/lib/useLegacyActionScope', () => ({
  useLegacySessionKey: (scope: string) => scope,
  useLegacyActionScope: () => () => ({ isCurrent: () => session.current }),
}))

const defaults = { weddingId: 'wedding', checking: false }
const storageKey = 'tt_postwedding_docs_v1:["first","wedding"]'
const passport = () => screen.getByLabelText('Паспорт РФ')
const change = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } })

beforeEach(() => {
  localStorage.clear()
  session.user = 'first'
  session.current = true
  setI18nLang('ru')
})

afterEach(() => { cleanup(); vi.restoreAllMocks() })

function openChecklist() {
  screen.getByText('Документы при смене фамилии', { selector: 'summary' }).closest('details')!.open = true
}

it('counts only applicable documents and restores the saved marks', () => {
  const page = render(<PostWeddingDocsChecklist {...defaults} />)
  openChecklist()
  expect(screen.getAllByRole('combobox')).toHaveLength(8)
  change(passport(), 'done')
  change(screen.getByLabelText('Полис ОМС'), 'skipped')
  expect(screen.getByText('Готово 1 / 7')).toBeTruthy()
  page.unmount()
  render(<PostWeddingDocsChecklist {...defaults} />)
  openChecklist()
  expect(passport()).toHaveProperty('value', 'done')
  expect(screen.getByLabelText('Полис ОМС')).toHaveProperty('value', 'skipped')
  change(passport(), '')
  expect(localStorage.getItem(storageKey)).toBe('{"health":"skipped"}')
  for (const field of screen.getAllByRole('combobox')) change(field, 'skipped')
  expect(screen.getByText('Все пункты отмечены как неприменимые.')).toBeTruthy()
})

it('ignores invalid stored values and prevents stale or checking sessions from writing', () => {
  localStorage.setItem(storageKey, '{"passport":"unexpected","driver":"done","unknown":"done"}')
  const view = render(<PostWeddingDocsChecklist {...defaults} />)
  openChecklist()
  expect(passport()).toHaveProperty('value', '')
  expect(screen.getByText('Готово 1 / 8')).toBeTruthy()
  const previous = localStorage.getItem(storageKey)
  session.current = false
  change(passport(), 'done')
  expect(localStorage.getItem(storageKey)).toBe(previous)
  session.current = true
  view.rerender(<PostWeddingDocsChecklist {...defaults} checking />)
  expect(passport().closest('fieldset')?.disabled).toBe(true)
  change(passport(), 'done')
  expect(localStorage.getItem(storageKey)).toBe(previous)
})

it('keeps wedding and account marks independent', () => {
  const view = render(<PostWeddingDocsChecklist {...defaults} />)
  openChecklist()
  change(passport(), 'done')
  view.rerender(<PostWeddingDocsChecklist weddingId="other" checking={false} />)
  openChecklist()
  expect(passport()).toHaveProperty('value', '')
  session.user = 'second'
  view.rerender(<PostWeddingDocsChecklist {...defaults} />)
  openChecklist()
  expect(passport()).toHaveProperty('value', '')
  expect(localStorage.getItem(storageKey)).toBe('{"passport":"done"}')
})

it('keeps edits on screen and warns when browser storage refuses them', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Quota', 'QuotaExceededError') })
  render(<PostWeddingDocsChecklist {...defaults} />)
  openChecklist()
  change(passport(), 'done')
  change(screen.getByLabelText('Полис ОМС'), 'skipped')
  expect(screen.getByText('Готово 1 / 7')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('Отметки могут сброситься')
})
