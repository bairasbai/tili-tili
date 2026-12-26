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
