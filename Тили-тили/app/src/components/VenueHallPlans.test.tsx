import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/lib/api/client'
import type { components } from '@/lib/api/schema'
import { setI18nLang } from '@/lib/i18n'
import { PublishedVenueHalls, VenueHallEditor } from './VenueHallPlans'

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


it('keeps a dirty hall draft and waits for explicit review of a newer version', async () => {
  setI18nLang('ru')
  const saved = { ...plan, published: true }
  const newer = { ...saved, name: 'Название второй сессии', preset: 'lines' as const, published: false, version: 2 }
  const preservesDraft = { ...newer, name: 'Моё название', version: 3 }
  const presets: components['schemas']['VenueHallPlanWorkspace']['presets'] = [
    { id: 'round', tables: saved.tables },
    { id: 'lines', tables: newer.tables },
  ]
  vi.spyOn(api, 'get')
    .mockResolvedValueOnce({ plans: [saved], presets })
    .mockResolvedValueOnce({ plans: [newer], presets })
    .mockResolvedValue({ plans: [preservesDraft], presets })
  const put = vi.spyOn(api, 'put')
    .mockRejectedValueOnce(new ApiError('http', 409, 'stale_hall_plan', 'Схема зала изменилась. Обновите список схем.'))
    .mockResolvedValueOnce(preservesDraft)
  render(<VenueHallEditor profileId="venue" published />)

  fireEvent.click(await screen.findByRole('button', { name: 'Первый зал · Опубликована' }))
  const name = screen.getByRole<HTMLInputElement>('textbox', { name: 'Название зала' })
  fireEvent.change(name, { target: { value: 'Моё название' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))

  const currentHall = await screen.findByRole('button', { name: 'Название второй сессии · Черновик' })
  fireEvent.click(currentHall)
  expect(name.value).toBe('Моё название')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Сохранить изменения' }).disabled).toBe(true)
  expect(put).toHaveBeenCalledTimes(1)
  const adopt = screen.getByRole('button', { name: 'Перенести мои правки в новую версию' })
  adopt.focus()
  fireEvent.click(adopt)
  expect(document.activeElement).toBe(name)
  expect(name.value).toBe('Моё название')
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Расстановка столов' }).value).toBe('lines')
  expect(put).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: 'Сохранить черновик' }))
  await screen.findByText('Схема сохранена как черновик')
  expect(put).toHaveBeenCalledTimes(2)
  expect(put.mock.calls[1]?.[1]).toEqual({ name: 'Моё название', preset: 'lines', version: 2, published: false })
})

it('preserves a remote rename if only the table layout was edited locally', async () => {
  setI18nLang('ru')
  const before = { ...plan, published: true }
  const after = { ...before, name: 'Имя второй сессии', version: 2 }
  const presets: components['schemas']['VenueHallPlanWorkspace']['presets'] = [
    { id: 'round', tables: before.tables },
    { id: 'lines', tables: before.tables },
  ]
  vi.spyOn(api, 'get')
    .mockResolvedValueOnce({ plans: [before], presets })
    .mockResolvedValue({ plans: [after], presets })
  const put = vi.spyOn(api, 'put').mockResolvedValue({ ...after, preset: 'lines', version: 3 })
  render(<VenueHallEditor profileId="venue" published />)
  fireEvent.click(await screen.findByRole('button', { name: 'Первый зал · Опубликована' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Название зала' }), { target: { value: before.name + ' ' } })
  const preset = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Расстановка столов' })
  fireEvent.change(preset, { target: { value: 'lines' } })
  fireEvent(window, new Event('focus'))

  fireEvent.click(await screen.findByRole('button', { name: 'Перенести мои правки в новую версию' }))
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Название зала' }).value).toBe(after.name)
  expect(preset.value).toBe('lines')
  expect(put).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
  expect(put.mock.calls[0]?.[1]).toEqual({ name: after.name, preset: 'lines', version: 2, published: true })
})


it('keeps writes locked after a conflict until a newer response arrives', async () => {
  setI18nLang('ru')
  const saved = { ...plan, published: true }
  const presets: components['schemas']['VenueHallPlanWorkspace']['presets'] = [{ id: 'round', tables: saved.tables }]
  let finishAutomaticRead!: () => void
  const automaticRead = new Promise<components['schemas']['VenueHallPlanWorkspace']>(resolve => {
    finishAutomaticRead = () => resolve({ plans: [saved], presets })
  })
  const get = vi.spyOn(api, 'get')
    .mockResolvedValueOnce({ plans: [saved], presets })
    .mockReturnValueOnce(automaticRead)
    .mockResolvedValueOnce({ plans: [{ ...saved, version: 2 }], presets })
  const put = vi.spyOn(api, 'put').mockRejectedValue(new ApiError('http', 409, 'stale_hall_plan', 'Схема зала изменилась. Обновите список схем.'))

  render(<VenueHallEditor profileId="venue" published />)
  fireEvent.click(await screen.findByRole('button', { name: 'Первый зал · Опубликована' }))
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Сохранить изменения' })
  fireEvent.click(save)

  const retry = await screen.findByRole<HTMLButtonElement>('button', { name: 'Проверить актуальную схему' })
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  expect(retry.disabled).toBe(true)
  expect(save.disabled).toBe(true)
  fireEvent.click(retry)
  expect(get).toHaveBeenCalledTimes(2)
  await act(async () => { finishAutomaticRead() })
  expect(retry.disabled).toBe(false)
  expect(save.disabled).toBe(true)
  expect(screen.queryByRole('button', { name: 'Перенести мои правки в новую версию' })).toBeNull()
  fireEvent.click(retry)
  expect(await screen.findByRole('button', { name: 'Перенести мои правки в новую версию' })).toBeTruthy()
  expect(get).toHaveBeenCalledTimes(3)
  expect(put).toHaveBeenCalledTimes(1)
})
