// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { CoupleDecision } from './api/coupleDecisions'
import { DecisionCard } from '@/pages/WeddingDecisions'
import { setI18nLang } from './i18n'

afterEach(() => { cleanup(); setI18nLang('ru') })
const item = (version: number, text: string): CoupleDecision => ({
  id: 'fixture-decision', title: 'Fixture', partnerName: null, partnerAvailable: true,
  proposal: { version, text, myResponse: null, partnerResponse: null }, effective: null,
})
const card = (item: CoupleDecision, save: () => Promise<boolean>, disabled = false) =>
  <DecisionCard item={item} weddingId="fixture-wedding" disabled={disabled} save={save} />

it('keeps the pending partner response with the new wording and the earlier agreement separate', () => {
  const save = vi.fn(async () => false)
  const decision = item(2, 'Встреча в саду\nу входа')
  decision.partnerName = 'Марина'
  decision.proposal.myResponse = 'approved'
  decision.effective = { version: 1, text: 'Встреча в зале', activatedAt: '2027-03-01T08:00:00Z' }
  const v = render(card(decision, save))
  const current = screen.getByRole('heading', { name: 'Обсуждаем' }).closest('section')!
  const agreed = screen.getByRole('heading', { name: 'Уже решили' }).closest('section')!
  expect(current.textContent).toContain('Предложение, версия 2')
  expect(current.textContent).toContain(decision.proposal.text)
  expect(current.textContent).not.toContain(decision.effective.text)
  expect(screen.getByText('Марина').nextElementSibling?.textContent).toBe('Ждём ответа')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Согласиться' }).disabled).toBe(true)
  expect(agreed.textContent).toContain('Действующая версия 1')
  expect(agreed.textContent).toContain(decision.effective.text)
  v.rerender(card({ ...decision, partnerAvailable: false }, save))
  expect(screen.queryByText('Ждём ответа')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Согласиться' })).toBeNull()
  v.rerender(card({ ...decision, proposal: { ...decision.proposal, partnerResponse: 'approved' },
    effective: { ...decision.effective, version: 2, text: decision.proposal.text } }, save))
  expect(screen.queryByText('Обсуждаем')).toBeNull()
  expect(screen.getByText('Действующая версия 2')).toBeTruthy()
  expect(screen.getAllByText('Встреча в саду у входа')).toHaveLength(1)
  expect(screen.queryByText('Встреча в зале')).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

it('preserves draft across a new version and requires explicit review before another save', () => {
  const save = vi.fn(async () => false)
  const v = render(card(item(1, 'original fixture'), save))
  fireEvent.click(screen.getByRole('button', { name: 'Предложить новый вариант' }))
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Новый вариант' })
  fireEvent.change(field, { target: { value: 'local fixture draft' } })
  v.rerender(card(item(2, 'new fixture'), save))
  const stale = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Ваш черновик' })
  expect(stale.value).toBe('local fixture draft')
  expect(stale.readOnly).toBe(true)
  expect(screen.getByText('new fixture')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Отправить на согласование' })).toBeNull()
  fireEvent.submit(stale.closest('form')!)
  expect(save).not.toHaveBeenCalled()
  expect(fireEvent.click(screen.getByRole('button', { name: 'Продолжить редактирование' }))).toBe(false)
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Новый вариант' }).value).toBe('local fixture draft')
  expect(save).not.toHaveBeenCalled()
  v.rerender(card(item(3, 'third fixture'), save))
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Ваш черновик' }).readOnly).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Предложить новый вариант' }))
  fireEvent.click(screen.getByRole('button', { name: 'Предложить новый вариант' }))
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Новый вариант' }).value).toBe('third fixture')
  expect(save).not.toHaveBeenCalled()
})

it('offers the translated comparison without performing a save', () => {
  setI18nLang('en')
  const save = vi.fn(async () => false)
  const v = render(card(item(1, 'original fixture'), save))
  fireEvent.click(screen.getByRole('button', { name: 'Propose a revision' }))
  const field = screen.getByRole<HTMLTextAreaElement>('textbox')
  fireEvent.change(field, { target: { value: 'local fixture draft' } })
  v.rerender(card(item(2, 'new fixture'), save, true))
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your draft' }).value).toBe('local fixture draft')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Continue editing' }).disabled).toBe(true)
  expect(save).not.toHaveBeenCalled()
})
