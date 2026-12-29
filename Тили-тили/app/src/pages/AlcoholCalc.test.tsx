// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it } from 'vitest'
import { AlcoholCalc } from './Extras'
import { setI18nLang } from '@/lib/i18n'

afterEach(() => { cleanup(); setI18nLang('ru') })

it.each([
  ['ru', 'Уменьшить число гостей', 'Увеличить число гостей', 'Крепкие напитки'],
  ['en', 'Decrease guest count', 'Increase guest count', 'Spirits'],
] as const)('names the controls and exposes the switch state in %s', (lang, decrease, increase, toggle) => {
  setI18nLang(lang)
  render(<MemoryRouter><AlcoholCalc /></MemoryRouter>)
  const minus = screen.getByRole('button', { name: decrease })
  const plus = screen.getByRole('button', { name: increase })
  const control = screen.getByRole('switch', { name: toggle })
  expect(minus.getAttribute('type')).toBe('button')
  expect(plus.getAttribute('type')).toBe('button')
  expect(control.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(control)
  expect(screen.getByRole('switch', { name: toggle }).getAttribute('aria-checked')).toBe('false')
  fireEvent.click(control)
  expect(control.getAttribute('aria-checked')).toBe('true')
})

it('uses ten-guest steps and shows the same reference prices and quantities at both limits', () => {
  render(<MemoryRouter><AlcoholCalc /></MemoryRouter>)
  const minus = screen.getByRole<HTMLButtonElement>('button', { name: 'Уменьшить число гостей' })
  const plus = screen.getByRole<HTMLButtonElement>('button', { name: 'Увеличить число гостей' })
  const count = screen.getByRole('status', { name: 'Гостей для расчёта' })
  const budget = () => screen.getByText('Ориентир по выбранным настройкам').nextElementSibling?.textContent?.replace(/\s/g, '')
  expect(count.textContent).toBe('80')
  expect(screen.getByText('От 10 до 300 гостей с шагом 10')).toBeTruthy()
  expect(budget()).toBe('60000₽')
  for (let guest = 80; guest > 10; guest -= 10) fireEvent.click(minus)
  expect(count.textContent).toBe('10')
  expect(minus.disabled).toBe(true)
  expect(screen.getByText('Достигнут минимум: 10 гостей.')).toBeTruthy()
  fireEvent.click(screen.getByRole('switch', { name: 'Крепкие напитки' }))
  expect(screen.queryByText('Крепкое')).toBeNull()
  expect(budget()).toBe('5000₽')
  expect(screen.getByText('Вода и соки').parentElement?.nextElementSibling?.textContent).toBe('10 бут.')
  for (let guest = 10; guest < 300; guest += 10) fireEvent.click(plus)
  expect(count.textContent).toBe('300')
  expect(plus.disabled).toBe(true)
  expect(screen.getByText('Достигнут максимум: 300 гостей.')).toBeTruthy()
  expect(budget()).toBe('150000₽')
})
