import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/lib/api/client'
import type { components } from '@/lib/api/schema'
import { setI18nLang } from '@/lib/i18n'
import { PublishedVenueHalls } from './VenueHallPlans'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

type Plan = components['schemas']['PublicVenueHallPlan']
const plan: Plan = {
  id: 'hall', name: 'Первый зал', preset: 'round', version: 1,
  tables: [{ x: 360, y: 100, shape: 'long', seats: 4, head: true, rotation: 0 }],
}

it.each(['pageshow', 'visibilitychange'])('checks an open layout after %s before showing its diagram or link', async event => {
  setI18nLang('ru')
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const get = vi.spyOn(api, 'get').mockResolvedValue([plan])
  render(<MemoryRouter><PublishedVenueHalls vendorId="venue" weddingId="wedding" /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Первый зал' }))
  expect(await screen.findByRole('link', { name: 'Открыть в рассадке' })).toBeTruthy()
  expect(screen.getByText(/Мест в зале/)).toBeTruthy()
  let confirm!: (plans: Plan[]) => void
  get.mockReturnValueOnce(new Promise(resolve => { confirm = resolve }))

  if (event === 'pageshow') fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }))
  else fireEvent(document, new Event('visibilitychange'))

  expect(get).toHaveBeenCalledTimes(3)
  expect(screen.queryByText(/Мест в зале/)).toBeNull()
  expect(screen.queryByRole('link', { name: 'Открыть в рассадке' })).toBeNull()
  await act(async () => { confirm([]) })
  expect(screen.queryByRole('button', { name: 'Первый зал' })).toBeNull()
})

it('checks publication again before opening a scheme already in the list', async () => {
  setI18nLang('ru')
  let confirm!: (plans: Plan[]) => void
  const refresh = new Promise<Plan[]>(resolve => { confirm = resolve })
  const get = vi.spyOn(api, 'get').mockResolvedValueOnce([plan]).mockReturnValueOnce(refresh)
  render(<PublishedVenueHalls vendorId="venue" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Первый зал' }))
  expect(get).toHaveBeenCalledTimes(2)
  expect(screen.queryByText(/Мест в зале/)).toBeNull()
  await act(async () => { confirm([]) })
  expect(screen.queryByRole('button', { name: 'Первый зал' })).toBeNull()
})

it('hides unverified hall details and restores the preview after a temporary server failure', async () => {
  setI18nLang('ru')
  const get = vi.spyOn(api, 'get')
    .mockResolvedValueOnce([plan])
    .mockRejectedValueOnce(new ApiError('http', 503, 'unavailable', 'Сервер недоступен'))
    .mockResolvedValueOnce([plan])
  render(<MemoryRouter><PublishedVenueHalls vendorId="venue" /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Первый зал' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Сервер недоступен')
  expect(screen.queryByText(/Мест в зале/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Первый зал' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  expect(await screen.findByText(/Мест в зале\s*4/)).toBeTruthy()
  expect(get).toHaveBeenCalledTimes(3)
})

it('removes the hall preview without a retry when the venue is withdrawn', async () => {
  setI18nLang('ru')
  const get = vi.spyOn(api, 'get').mockResolvedValueOnce([plan])
    .mockRejectedValueOnce(new ApiError('http', 404, 'vendor_not_found', 'Площадка не найдена'))
  render(<MemoryRouter><PublishedVenueHalls vendorId="venue" /></MemoryRouter>)
  const hall = await screen.findByRole('button', { name: 'Первый зал' })
  await act(async () => { fireEvent.click(hall) })
  expect(get).toHaveBeenCalledTimes(2)
  expect(screen.queryByText(/Мест в зале/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Первый зал' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull()
})
