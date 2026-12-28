import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { setI18nLang } from '@/lib/i18n'
import Onboarding from './Onboarding'

vi.mock('@/lib/store', () => ({ useStore: () => ({ lang: 'ru' }) }))
afterEach(() => { cleanup(); setI18nLang('ru') })

function open(path = '/') {
  render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/" element={<Onboarding />} />
    <Route path="/auth" element={<h1>Auth</h1>} />
  </Routes></MemoryRouter>)
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

it('даёт войти напрямую и подсказывает гостю открыть ссылку', () => {
  open()
  expect(screen.getByRole('heading', { name: 'Спланируйте свадьбу вместе' })).toBeTruthy()
  expect(screen.getByText(/Откройте ссылку от пары/)).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: 'Войти по телефону' }))
  expect(screen.getByRole('heading', { name: 'Auth' })).toBeTruthy()
})

it('позволяет открыть любой шаг, вернуться назад и закрыть знакомство', () => {
  open()
  click('Как это работает')
  click('Далее')
  expect(screen.getByRole('button', { name: 'Слайд 2', current: 'step' })).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Составьте план дня' }))
  click('Назад')
  expect(screen.getByRole('button', { name: 'Слайд 1', current: 'step' })).toBeTruthy()
  click('Слайд 4')
  click('Закрыть')
  expect(screen.getByRole('heading', { name: 'Спланируйте свадьбу вместе' })).toBeTruthy()
  click('Как это работает')
  expect(screen.getByRole('button', { name: 'Слайд 1', current: 'step' })).toBeTruthy()
  click('Назад')
  expect(screen.getByRole('heading', { name: 'Спланируйте свадьбу вместе' })).toBeTruthy()
})

it('открывает сохранённый шаг и показывает все тексты на английском', () => {
  setI18nLang('en')
  open('/?welcome=3')
  expect(screen.getByRole('button', { name: 'Slide 3', current: 'step' })).toBeTruthy()
  for (const i of [1, 2, 3, 4]) {
    click('Slide ' + i)
    expect(screen.getByRole('main').textContent).not.toMatch(/[а-яё]/i)
  }
  fireEvent.click(screen.getByRole('link', { name: 'Sign in with your phone' }))
  expect(screen.getByRole('heading', { name: 'Auth' })).toBeTruthy()
})

it('открывает старт при неизвестном номере шага', () => {
  open('/?welcome=10')
  expect(screen.getByRole('heading', { name: 'Спланируйте свадьбу вместе' })).toBeTruthy()
})
