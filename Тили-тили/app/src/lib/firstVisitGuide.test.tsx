// @vitest-environment jsdom
import { useRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { FirstVisitGuide } from '@/components/FirstVisitGuide'
import { FIRST_VISIT_GUIDE_KEY, forgetLocally } from './api/auth'
import { setI18nLang } from './i18n'

function Fixture() {
  const target = useRef<HTMLDivElement>(null)
  const location = useLocation()
  return <>
    <FirstVisitGuide focusAfterDismiss={() => target.current?.focus()} />
    <div ref={target} tabIndex={-1} role="region" aria-label="Quick actions" />
    <output>{location.pathname}</output>
  </>
}

function renderGuide() {
  return render(<MemoryRouter initialEntries={['/home']}><Fixture /></MemoryRouter>)
}

beforeEach(() => { localStorage.removeItem(FIRST_VISIT_GUIDE_KEY) })
afterEach(() => { cleanup(); setI18nLang('ru') })

it.each([
  ['Открыть чек-лист подготовки', '/wedding/checklist'],
  ['Найти подрядчиков для свадьбы', '/search'],
  ['Добавить первых гостей', '/wedding/guests'],
])('переходит по ссылке «%s» в %s', (name, path) => {
  renderGuide()
  const link = screen.getByRole('link', { name })
  expect(link.getAttribute('href')).toBe(path)
  fireEvent.click(link)
  expect(screen.getByText(path)).toBeTruthy()
})

it('закрывает подсказку, передаёт фокус и запоминает закрытие после нового входа на экран', () => {
  const first = renderGuide()
  const dismiss = screen.getByRole('button', { name: 'Скрыть подсказку о первых шагах' })
  dismiss.focus()
  fireEvent.click(dismiss)
  expect(screen.queryByRole('heading', { name: 'С чего начать подготовку' })).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Quick actions' }))
  first.unmount()
  forgetLocally()
  renderGuide()
  expect(screen.queryByRole('heading', { name: 'С чего начать подготовку' })).toBeNull()
})

it('переводит заголовок, ссылки и действие закрытия', () => {
  setI18nLang('en')
  renderGuide()
  expect(screen.getByRole('heading', { name: 'Get started with wedding planning' })).toBeTruthy()
  expect(screen.getAllByRole('link').map(link => link.textContent?.trim())).toEqual([
    'Open the planning checklist', 'Find wedding vendors', 'Add your first guests',
  ])
  expect(screen.getByRole('button', { name: 'Dismiss the getting-started guide' })).toBeTruthy()
})
