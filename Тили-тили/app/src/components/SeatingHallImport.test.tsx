import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/lib/api/client'
import type { components } from '@/lib/api/schema'
import { setI18nLang } from '@/lib/i18n'
import { SeatingHallImport } from './SeatingHallImport'

const vendor = '00000000-0000-4000-8000-000000000001'
const hall = '00000000-0000-4000-8000-000000000002'
const wedding = '00000000-0000-4000-8000-000000000003'
const route = `/wedding/seating?venue=${vendor}&hall=${hall}&wedding=${wedding}`
const plan: components['schemas']['PublicVenueHallPlan'] = {
  id: hall, name: 'Зал «Свет»', preset: 'round', version: 2,
  tables: [{ x: 360, y: 100, shape: 'long', seats: 4, head: true, rotation: 0 }],
}
const assertCurrent = vi.fn()
const captureAction = () => ({ assertCurrent, isCurrent: () => true })

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

function renderImport(tableCount: number, selectedWedding = wedding) {
  setI18nLang('ru')
  const post = vi.spyOn(api, 'post').mockResolvedValue({ tableCount: 1 })
  const get = vi.spyOn(api, 'get').mockResolvedValue([plan])
  const feedback = vi.fn()
  render(<MemoryRouter initialEntries={[route]}>
    <SeatingHallImport weddingId={selectedWedding} tableCount={tableCount} busy={false}
      captureAction={captureAction} write={async (fn, fail) => { try { await fn(assertCurrent) } catch (error) { fail(error) } }}
      getAttemptKey={() => 'test-import-key'} onFeedback={feedback} />
  </MemoryRouter>)
  return { post, get, feedback }
}

it('previews the published selection and sends the confirmed revision with a retry key', async () => {
  const { post, feedback } = renderImport(0)
  fireEvent.click(await screen.findByRole('button', { name: 'Перенести столы' }))
  await waitFor(() => expect(feedback).toHaveBeenCalledWith({ kind: 'success', text: 'Столы перенесены в рассадку' }))
  expect(post).toHaveBeenCalledWith(`/weddings/${wedding}/tables/import-hall-plan`,
    { vendorId: vendor, hallId: hall, version: 2 }, { idempotencyKey: expect.any(String), assertCurrent })
  expect(screen.queryByRole('heading', { name: 'Перенос схемы площадки' })).toBeNull()
})

it('reuses the same import key after the preview remounts on a failed response', async () => {
  const post = vi.spyOn(api, 'post').mockRejectedValueOnce(new ApiError('network', 0, 'offline', 'No connection'))
    .mockResolvedValueOnce({ tableCount: 1 })
  vi.spyOn(api, 'get').mockResolvedValue([plan])
  const feedback = vi.fn()
  const getAttemptKey = vi.fn(() => 'same-import-key')
  const view = (shown: boolean) => <MemoryRouter initialEntries={[route]}>
    {shown && <SeatingHallImport weddingId={wedding} tableCount={0} busy={false}
      captureAction={captureAction} getAttemptKey={getAttemptKey} onFeedback={feedback}
      write={async (fn, fail) => { try { await fn(assertCurrent) } catch (error) { fail(error) } }} />}
  </MemoryRouter>
  const mounted = render(view(true))
  fireEvent.click(await screen.findByRole('button', { name: 'Перенести столы' }))
  await waitFor(() => expect(feedback).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' })))
  mounted.rerender(view(false))
  mounted.rerender(view(true))
  fireEvent.click(await screen.findByRole('button', { name: 'Перенести столы' }))
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  expect(getAttemptKey.mock.calls[1]).toEqual(getAttemptKey.mock.calls[0])
  expect(post.mock.calls[1]?.[2]?.idempotencyKey).toEqual(post.mock.calls[0]?.[2]?.idempotencyKey)
})

it('keeps the preview but hides the mutation when any table exists', async () => {
  const { post } = renderImport(1)
  expect(await screen.findByText('Зал «Свет»')).toBeTruthy()
  expect(screen.getByText('Импорт доступен только в рассадку без столов')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Перенести столы' })).toBeNull()
  expect(post).not.toHaveBeenCalled()
})

it('hides an unpublished scheme when focus returns to a seating plan with existing tables', async () => {
  const { get, post } = renderImport(1)
  expect(await screen.findByText('Зал «Свет»')).toBeTruthy()
  let finish!: (plans: typeof plan[]) => void
  get.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))

  fireEvent.focus(window)
  expect(screen.queryByText('Зал «Свет»')).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('Загружаем…')
  await act(async () => { finish([]) })

  expect(await screen.findByText('Схема зала недоступна')).toBeTruthy()
  expect(get).toHaveBeenCalledTimes(2)
  expect(post).not.toHaveBeenCalled()
})

it('checks publication every 30 seconds while a scheme is visible', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const { get, post } = renderImport(0)
  await act(async () => {})
  expect(screen.getByText('Зал «Свет»')).toBeTruthy()
  get.mockRejectedValueOnce(new ApiError('http', 404, 'vendor_not_found', 'Площадка не найдена'))

  await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })

  expect(screen.getByText('Схема зала недоступна')).toBeTruthy()
  expect(screen.queryByText('Зал «Свет»')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Перенести столы' })).toBeNull()
  expect(get).toHaveBeenCalledTimes(2)
  expect(post).not.toHaveBeenCalled()
})

it('hides the preview and the import action until a restored page verifies publication', async () => {
  const { get, post } = renderImport(0)
  expect(await screen.findByRole('button', { name: 'Перенести столы' })).toBeTruthy()
  let finish!: (plans: typeof plan[]) => void
  get.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))

  fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }))

  expect(get).toHaveBeenCalledTimes(2)
  expect(screen.queryByText('Зал «Свет»')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Перенести столы' })).toBeNull()
  await act(async () => { finish([plan]) })
  expect(await screen.findByRole('button', { name: 'Перенести столы' })).toBeTruthy()
  expect(post).not.toHaveBeenCalled()
})

it('hides the scheme offline and verifies it after reconnecting', async () => {
  const { get, post } = renderImport(0)
  expect(await screen.findByText('Зал «Свет»')).toBeTruthy()
  fireEvent(window, new Event('offline'))
  expect(screen.getByText('Подключитесь к интернету, чтобы проверить схему зала')).toBeTruthy()
  expect(screen.queryByText('Зал «Свет»')).toBeNull()

  let finish!: (plans: typeof plan[]) => void
  get.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  fireEvent(window, new Event('online'))
  expect(screen.queryByText('Зал «Свет»')).toBeNull()
  await act(async () => { finish([plan]) })

  expect(await screen.findByText('Зал «Свет»')).toBeTruthy()
  expect(get).toHaveBeenCalledTimes(2)
  expect(post).not.toHaveBeenCalled()
})

it('reports when another person added tables before confirmation', async () => {
  const { post, feedback } = renderImport(0)
  post.mockRejectedValueOnce(new ApiError('http', 409, 'seating_not_empty', 'Импорт доступен только в рассадку без столов'))
  fireEvent.click(await screen.findByRole('button', { name: 'Перенести столы' }))
  await waitFor(() => expect(feedback).toHaveBeenCalledWith({
    kind: 'error', text: 'В рассадке появились столы. Схема не перенесена.',
  }))
})

it('ignores a link from a different selected wedding', () => {
  const { get, post } = renderImport(0, 'other')
  expect(screen.queryByRole('heading', { name: 'Перенос схемы площадки' })).toBeNull()
  expect(get).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})
