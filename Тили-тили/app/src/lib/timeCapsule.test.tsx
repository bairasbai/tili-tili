// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TimeCapsule } from '@/components/TimeCapsule'
import { setI18nLang } from '@/lib/i18n'
import { capsuleFile, firstAnniversary, parseCapsule } from './timeCapsule'

const state = vi.hoisted(() => ({ owner: 'one', current: true, allow: true }))
vi.mock('@/lib/api/client', () => ({ accessTokenForWs: () => 'token', ApiError: class extends Error {} }))
vi.mock('@/lib/offlineAccess', () => ({ offlineScope: () => ({ userId: state.owner, sessionId: 'session' }) }))
vi.mock('@/lib/useLegacyActionScope', () => ({
  useLegacySessionKey: (scope: string) => scope,
  useLegacyActionScope: () => () => ({ isCurrent: () => state.current, assertCurrent: () => { if (!state.current) throw Error('stale') } }),
}))
vi.mock('@/lib/api/weddingData', () => ({ getWeddingCompletion: async () => ({ state: 'ready', canManage: state.allow }) }))

const props = { weddingId: 'w1', day: '2030-07-14', zone: 'Europe/Moscow', checking: false, onAccessChanged: vi.fn() }
const letter = { id: '94df49da-8dc3-447c-9d00-000000000000', author: 'Мы', text: 'Храним эту историю', unlockDate: '2031-07-14' }
const second = { ...letter, id: '8f1c9479-8078-445a-9715-967886f8de14', author: 'Лена', text: 'Вторая записка' }

beforeEach(() => {
  vi.setSystemTime(new Date('2030-07-15T11:00:00Z'))
  localStorage.clear(); state.owner = 'one'; state.current = true; state.allow = true; props.onAccessChanged.mockClear(); setI18nLang('ru')
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

function editor() {
  const result = render(<TimeCapsule {...props} />)
  fireEvent.click(screen.getByText('Капсула времени', { selector: 'summary' }))
  return result
}

function enter(author: string, body: string) {
  fireEvent.change(screen.getByLabelText('От кого письмо'), { target: { value: author } })
  fireEvent.change(screen.getByLabelText('Текст письма'), { target: { value: body } })
  fireEvent.click(screen.getByRole('button', { name: 'Запечатать письмо' }))
}

it('chooses the anniversary and clamps a leap-day wedding to February 28', () => {
  expect(firstAnniversary('2028-02-29')).toBe('2029-02-28')
  expect(firstAnniversary('2030-07-14')).toBe('2031-07-14')
  expect(firstAnniversary('2029-02-29')).toBe('')
  expect(firstAnniversary(null)).toBe('')
})

it('round trips a versioned backup and rejects duplicates, invalid dates and excessive data', () => {
  expect(parseCapsule(capsuleFile([letter, second]))).toEqual([letter, second])
  expect(parseCapsule(capsuleFile([letter, { ...letter, id: letter.id.toUpperCase() }]))).toBeNull()
  expect(parseCapsule(capsuleFile([{ ...letter, unlockDate: '2031-02-29' }]))).toBeNull()
  expect(parseCapsule(capsuleFile([{ ...letter, text: 'a'.repeat(1601) }]))).toBeNull()
  expect(parseCapsule(JSON.stringify({ version: 2, letters: [] }))).toBeNull()
})

it('seals a letter and reads only the selected letter early without persisting the reveal', () => {
  const first = editor()
  expect(screen.getByLabelText('Дата открытия письма')).toHaveProperty('value', '2031-07-14')
  enter(letter.author, letter.text)
  enter(second.author, second.text)
  const cards = screen.getAllByRole('listitem')
  expect(screen.queryByText(letter.text)).toBeNull()
  fireEvent.click(within(cards[0]!).getByRole('button', { name: 'Прочитать досрочно · Мы' }))
  expect(screen.getByText(letter.text)).toBeTruthy()
  expect(screen.queryByText(second.text)).toBeNull()
  first.unmount()
  editor()
  expect(screen.getByText(letter.author, { exact: true })).toBeTruthy()
  expect(screen.queryByText(letter.text)).toBeNull()
})

it('does not save after switching the account and does not show its old letter in the new account', () => {
  const first = editor()
  enter(letter.author, letter.text)
  state.current = false
  enter(second.author, second.text)
  expect(screen.queryByText(second.author, { exact: true })).toBeNull()
  state.owner = 'two'; state.current = true
  first.rerender(<TimeCapsule {...props} />)
  expect(screen.queryByText(letter.author, { exact: true })).toBeNull()
})

it('requires fresh couple access and restores each letter at most once', async () => {
  const denied = editor()
  enter(second.author, second.text)
  const backup = new File(['data'], 'capsule.json', { type: 'application/json' })
  Object.defineProperty(backup, 'text', { value: async () => capsuleFile([letter]) })
  state.allow = false
  fireEvent.change(screen.getByLabelText('Восстановить письма из копии'), { target: { files: [backup] } })
  expect((await screen.findByRole('alert')).textContent).toContain('Капсула доступна паре')
  expect(screen.queryByRole('listitem')).toBeNull()
  expect(props.onAccessChanged).toHaveBeenCalledTimes(1)
  denied.unmount()
  state.allow = true
  editor()
  const upload = screen.getByLabelText('Восстановить письма из копии')
  upload.focus()
  fireEvent.change(upload, { target: { files: [backup] } })
  expect(document.activeElement).toBe(upload)
  expect(screen.getByRole('status').textContent).toContain('Проверяем доступ')
  await screen.findByText(letter.author, { exact: true })
  fireEvent.change(upload, { target: { files: [backup] } })
  await waitFor(() => expect(upload.getAttribute('aria-disabled')).toBe('false'))
  expect(screen.getAllByRole('listitem')).toHaveLength(2)
})
