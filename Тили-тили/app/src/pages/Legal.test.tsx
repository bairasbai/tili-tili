// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigationType } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setI18nLang } from '@/lib/i18n'
import { Offer, Privacy } from './Legal'

const operator = 'Тестовый оператор «Тили-тили Демо»'
const contact = 'privacy@tili-tili.example'
const section = 'Реквизиты оператора для согласования'

beforeEach(() => {
  vi.stubEnv('VITE_LEGAL_OPERATOR_NAME', '')
  vi.stubEnv('VITE_LEGAL_OPERATOR_DETAILS', '')
  vi.stubEnv('VITE_LEGAL_PRIVACY_EMAIL', '')
})

afterEach(() => {
  cleanup()
  setI18nLang('ru')
  vi.unstubAllEnvs()
})

function renderPolicy() {
  render(<MemoryRouter><Privacy /></MemoryRouter>)
}

it('показывает синтетические реквизиты только как часть черновика', () => {
  vi.stubEnv('VITE_LEGAL_OPERATOR_NAME', ` ${operator} `)
  vi.stubEnv('VITE_LEGAL_OPERATOR_DETAILS', 'Репетиция T013')
  vi.stubEnv('VITE_LEGAL_PRIVACY_EMAIL', ` ${contact} `)
  renderPolicy()
  expect(screen.getByText('Черновик.')).toBeTruthy()
  expect(screen.getByText(section)).toBeTruthy()
  expect(screen.getByText(operator)).toBeTruthy()
  expect(screen.getByText('Репетиция T013')).toBeTruthy()
  expect(screen.getByText(`Адрес для запросов по данным: ${contact}`).tagName).toBe('P')
  expect(screen.queryByRole('link', { name: new RegExp(contact) })).toBeNull()
})

it('переводит заголовок и подпись в английском интерфейсе', () => {
  setI18nLang('en')
  vi.stubEnv('VITE_LEGAL_OPERATOR_NAME', operator)
  vi.stubEnv('VITE_LEGAL_PRIVACY_EMAIL', contact)
  renderPolicy()
  expect(screen.getByText('Draft.')).toBeTruthy()
  expect(screen.getByText('Data controller details for review')).toBeTruthy()
  expect(screen.getByText(`Email for data requests: ${contact}`)).toBeTruthy()
})

it.each(['', 'нет адреса', 'missing-domain@localhost', `${contact}/path`, 'privacy@tili,tili.example'])('скрывает раздел с недопустимым адресом %j', (email) => {
  vi.stubEnv('VITE_LEGAL_OPERATOR_NAME', operator)
  vi.stubEnv('VITE_LEGAL_PRIVACY_EMAIL', email)
  renderPolicy()
  expect(screen.queryByText(section)).toBeNull()
  expect(screen.queryByText(operator)).toBeNull()
})

it('скрывает адрес без имени оператора', () => {
  vi.stubEnv('VITE_LEGAL_OPERATOR_NAME', '   ')
  vi.stubEnv('VITE_LEGAL_PRIVACY_EMAIL', contact)
  renderPolicy()
  expect(screen.queryByText(section)).toBeNull()
  expect(screen.queryByText(contact, { exact: false })).toBeNull()
})

it.each([
  [Offer, '5. Возраст'], [Privacy, '4. Как удалить'],
] as const)('переводит фокус из оглавления в раздел %s и обратно', (Page, title) => {
  render(<MemoryRouter><Page /></MemoryRouter>)
  const contents = within(screen.getByRole('navigation', { name: 'Оглавление' }))
  const section = screen.getByRole('heading', { level: 2, name: title })
  fireEvent.click(contents.getByRole('link', { name: title }))
  expect(document.activeElement).toBe(section)
  fireEvent.click(screen.getByRole('link', { name: 'К оглавлению' }))
  expect(document.activeElement).toBe(contents.getByRole('heading', { name: 'Оглавление' }))
})

function NavigationMethod() {
  return <span data-testid="navigation-method">{useNavigationType()}</span>
}

it('переключает документы с заменой записи, а прямое открытие возвращает ко входу', () => {
  render(<MemoryRouter initialEntries={['/legal/offer']}><NavigationMethod /><Routes>
    <Route path="/legal/offer" element={<Offer />} />
    <Route path="/legal/privacy" element={<Privacy />} />
    <Route path="/auth" element={<h1>Форма входа</h1>} />
  </Routes></MemoryRouter>)
  fireEvent.click(screen.getByRole('link', { name: 'Персональные данные' }))
  expect(screen.getByRole('heading', { name: 'Персональные данные', level: 1 })).toBeTruthy()
  expect(screen.getByTestId('navigation-method').textContent).toBe('REPLACE')
  fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
  expect(screen.getByRole('heading', { name: 'Форма входа' })).toBeTruthy()
  expect(screen.getByTestId('navigation-method').textContent).toBe('REPLACE')
})
