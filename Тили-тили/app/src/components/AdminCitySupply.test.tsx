// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { setI18nLang } from '@/lib/i18n'
import { AdminCitySupply } from './AdminCitySupply'

beforeEach(() => { setI18nLang('ru') })
afterEach(cleanup)

it('uses server readiness and ranks at most five known gaps in ascending order', () => {
  render(<AdminCitySupply cities={[
    { city: 'Уфа', launchReady: true, vendors: 48 },
    { city: 'Приоритет 6', launchReady: false, vendors: 51 },
    { city: 'Приоритет 4', launchReady: false, vendors: 19 },
    { city: 'Приоритет 3', launchReady: false, vendors: 12 },
    { city: 'Приоритет 5', launchReady: false, vendors: 24 },
    { city: 'Приоритет 2', launchReady: false, vendors: 2 },
    { city: 'Приоритет 1', launchReady: false, vendors: 1 },
    { city: 'Без статуса', vendors: 100 },
    { city: 'Без счётчика', launchReady: false },
  ]} />)
  expect(screen.getByText(/К запуску готовы 1 из 8/)).toBeTruthy()
  expect(screen.getByText('готов к запуску')).toBeTruthy()
  const priorityList = screen.getByText(/Меньше всего анкет/).nextElementSibling as HTMLElement
  expect(within(priorityList).getAllByRole('listitem').map(item => item.querySelector('b')?.textContent)).toEqual([
    'Приоритет 1', 'Приоритет 2', 'Приоритет 3', 'Приоритет 4', 'Приоритет 5',
  ])
  const rest = screen.getByRole('list', { name: 'Остальные города из отчёта' })
  expect(within(rest).getByText('Приоритет 6')).toBeTruthy()
  expect(within(rest).getByText('Без статуса')).toBeTruthy()
  expect(within(rest).getByText('Без счётчика').closest('li')?.textContent).toBe('Без счётчика')
})

it('distinguishes missing metrics, an empty list and unknown readiness', () => {
  const page = render(<AdminCitySupply />)
  expect(screen.getByText('Данные о городах недоступны.')).toBeTruthy()
  expect(screen.queryByText(/К запуску готовы/)).toBeNull()
  page.rerender(<AdminCitySupply cities={[]} />)
  expect(screen.getByText('Городов с анкетами пока нет')).toBeTruthy()
  page.rerender(<AdminCitySupply cities={[{ city: 'Сибай', vendors: 3 }]} />)
  expect(screen.getByText('Статус готовности городов недоступен.')).toBeTruthy()
  expect(screen.getByText('Сибай')).toBeTruthy()
  expect(screen.queryByText(/Меньше всего анкет/)).toBeNull()
})
