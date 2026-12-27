import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { setI18nLang } from '@/lib/i18n'
import Onboarding from './Onboarding'

vi.mock('@/lib/store', () => ({ useStore: () => ({ lang: 'ru' }) }))
afterEach(() => { cleanup(); setI18nLang('ru') })

function open() {
  render(<MemoryRouter><Routes>
    <Route path="/" element={<Onboarding />} />
    <Route path="/auth" element={<h1>Auth</h1>} />
  </Routes></MemoryRouter>)
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

it('показывает гостю путь до входа и отмечает активную сцену в обе стороны', () => {
  open()
  expect(screen.getByText(/Откройте ссылку от пары/)).toBeTruthy()
  click('Далее')
  expect(screen.getByRole('button', { name: 'Слайд 2', current: 'step' })).toBeTruthy()
  click('Назад')
  expect(screen.getByRole('button', { name: 'Слайд 1', current: 'step' })).toBeTruthy()
  click('Слайд 4')
  click('Начать')
  expect(screen.getByText('Auth')).toBeTruthy()
})

it('сохраняет быстрый вход и перевод всех сцен', () => {
  setI18nLang('en')
  open()
  for (const i of [1, 2, 3, 4]) {
    click('Slide ' + i)
    expect(screen.getByRole('main').textContent).not.toMatch(/[а-яё]/i)
  }
  expect(screen.getByText('Couples can track their budget and tasks. Vendors can manage enquiries and their calendar in a dedicated workspace.').tagName).toBe('P')
  click('Skip')
  expect(screen.getByText('Auth')).toBeTruthy()
})
