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
