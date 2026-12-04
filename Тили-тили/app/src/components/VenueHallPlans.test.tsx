import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api/client'
import type { components } from '@/lib/api/schema'
import { setI18nLang } from '@/lib/i18n'
import { PublishedVenueHalls } from './VenueHallPlans'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('checks publication again before opening a scheme already in the list', async () => {
  setI18nLang('ru')
  type Plan = components['schemas']['PublicVenueHallPlan']
  const plan: Plan = {
    id: 'hall', name: 'Первый зал', preset: 'round', version: 1,
    tables: [{ x: 360, y: 100, shape: 'long', seats: 4, head: true, rotation: 0 }],
  }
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
