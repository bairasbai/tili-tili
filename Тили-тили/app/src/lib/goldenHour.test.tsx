// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GoldenHourCalculator } from '@/components/GoldenHourCalculator'
import { eveningPhotoWindow } from './goldenHour'
import { setI18nLang } from './i18n'

afterEach(() => { cleanup(); setI18nLang('ru'); vi.restoreAllMocks() })

it('calculates a one-hour window and distinguishes summer from winter', () => {
  const summer = eveningPhotoWindow('2026-06-21', 55.7558, 37.6173)!
  const winter = eveningPhotoWindow('2026-12-21', 55.7558, 37.6173)!
  expect(summer.sunset - summer.start).toBe(3_600_000)
  expect(new Date(summer.sunset).getUTCHours()).toBeGreaterThan(new Date(winter.sunset).getUTCHours())
})

it('rejects invalid dates and coordinates and distinguishes polar day', () => {
  expect(eveningPhotoWindow('2026-02-29', 55.7558, 37.6173)).toBeNull()
  expect(eveningPhotoWindow('2028-02-29', 55.7558, 37.6173)).not.toBeNull()
  expect(eveningPhotoWindow('2026-06-21', 91, 37.6173)).toBeNull()
  expect(eveningPhotoWindow('2026-06-21', 69.6492, 18.9553)).toBeNull()
})

it('uses the selected city clock and travel time without contacting the API', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch')
  render(<GoldenHourCalculator defaultDate="2026-06-21" defaultCity="Москва" />)
  fireEvent.click(screen.getByText('Съёмка перед закатом'))
  expect(await screen.findByText('21:18')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Время на дорогу, мин'), { target: { value: '35' } })
  expect(screen.getByText(/19:43/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Город съёмки'), { target: { value: 'Уфа' } })
  expect(screen.getByText('21:57')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Время на дорогу, мин'), { target: { value: '-1' } })
  expect(screen.getByText('Введите целое число минут от 0 до 1440.')).toBeTruthy()
  expect(screen.queryByText('Выезд к месту съёмки')).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})

it('lets the user select a location and date without wedding defaults', async () => {
  setI18nLang('en')
  render(<GoldenHourCalculator />)
  fireEvent.click(screen.getByText('Pre-sunset photography'))
  fireEvent.change(await screen.findByLabelText('Photo location'), { target: { value: 'Москва' } })
  expect(screen.queryByText('Sunset', { exact: true })).toBeNull()
  fireEvent.change(screen.getByLabelText('Photo date'), { target: { value: '2026-12-21' } })
  expect(screen.getByText('15:58')).toBeTruthy()
})
