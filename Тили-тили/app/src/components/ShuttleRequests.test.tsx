import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/client'
import { getShuttleRequests, resolveShuttleRequest, type ShuttleChange } from '@/lib/api/shuttleChanges'
import { ShuttleRequestList } from './ShuttleRequests'

vi.mock('@/lib/api/shuttleChanges', () => ({
  getShuttleRequests: vi.fn(),
  resolveShuttleRequest: vi.fn(),
}))

const request: ShuttleChange = {
  id: 'change', guestId: 'guest', passengerName: 'Пассажир Тест',
  fromBusId: 'original', toBusId: 'replacement', fromLabel: 'Утренний рейс',
  toLabel: 'Дневной рейс', status: 'pending', createdAt: '2026-12-10T00:00:00Z', resolvedAt: null,
}
const original = { requests: [request] }
const noAccess = () => new ApiError('http', 404, 'not_found', 'Свадьба не найдена')
const approve = () => screen.getByRole('button', { name: 'Подтвердить перенос' })

function holdRead() {
  let resolve!: (value: typeof original) => void
  let reject!: (reason: ApiError) => void
  vi.mocked(getShuttleRequests).mockReturnValueOnce(new Promise((accept, refuse) => {
    resolve = accept
    reject = refuse
  }))
  return { resolve, reject }
}

async function openRequests() {
  const onChanged = vi.fn()
  render(<MemoryRouter><ShuttleRequestList weddingId="wedding" open onChanged={onChanged} /></MemoryRouter>)
  await screen.findByText(request.passengerName)
  return onChanged
}

function expectHidden() {
  expect(screen.queryByText(request.passengerName)).toBeNull()
  expect(screen.queryByText(/Утренний рейс/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Подтвердить перенос' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Отклонить перенос' })).toBeNull()
}

describe('доступ к запросам на перенос рейса', () => {
  let online: boolean

  beforeEach(() => {
    online = true
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
    vi.mocked(getShuttleRequests).mockReset().mockResolvedValue(original)
    vi.mocked(resolveShuttleRequest).mockReset().mockResolvedValue({ ...request, status: 'approved' })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it.each(['сеть', 'история'] as const)('скрывает запрос до свежей проверки прав при возврате: %s', async trigger => {
    await openRequests()
    approve().focus()
    const next = holdRead()

    if (trigger === 'сеть') {
      online = false
      fireEvent(window, new Event('offline'))
    } else {
      fireEvent(window, new PageTransitionEvent('pagehide', { persisted: true }))
    }
    expectHidden()
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Запросы на перенос рейса' }))

    if (trigger === 'сеть') {
      online = true
      fireEvent(window, new Event('online'))
    } else {
      fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }))
    }
    expectHidden()
    expect(getShuttleRequests).toHaveBeenCalledTimes(2)
    expect(resolveShuttleRequest).not.toHaveBeenCalled()
    await act(async () => next.reject(noAccess()))
    expect(screen.getByRole('alert').textContent).toContain('Свадьба не найдена')
    expectHidden()
  })

  it('скрывает прежние данные и перечитывает список после отказа записи', async () => {
    const onChanged = await openRequests()
    const next = holdRead()
    vi.mocked(resolveShuttleRequest).mockRejectedValueOnce(noAccess())

    fireEvent.click(approve())
    await waitFor(expectHidden)
    await waitFor(() => expect(getShuttleRequests).toHaveBeenCalledTimes(2))
    expectHidden()
    expect(onChanged).not.toHaveBeenCalled()
    await act(async () => next.reject(noAccess()))
    expect(screen.getByRole('alert').textContent).toContain('Свадьба не найдена')
    expectHidden()
  })

  it('после конфликта возвращает актуальный ожидающий запрос и объясняет отказ', async () => {
    const onChanged = await openRequests()
    const next = holdRead()
    vi.mocked(resolveShuttleRequest).mockRejectedValueOnce(new ApiError('http', 409, 'bus_full', 'Недостаточно мест'))
    fireEvent.click(approve())
    await waitFor(expectHidden)
    await act(async () => next.resolve(original))
    expect(screen.getByText(request.passengerName)).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Недостаточно мест')
    expect(resolveShuttleRequest).toHaveBeenCalledTimes(1)
    expect(onChanged).not.toHaveBeenCalled()
    expect(approve()).toBeTruthy()
  })

  it.each(['свёрнутый список', 'другая свадьба'] as const)('не теряет границу результата при изменении экрана: %s', async destination => {
    const onChanged = vi.fn()
    const screenFor = (weddingId: string, open: boolean) =>
      <MemoryRouter><ShuttleRequestList weddingId={weddingId} open={open} onChanged={onChanged} /></MemoryRouter>
    const view = render(screenFor('wedding', false))
    expect(getShuttleRequests).not.toHaveBeenCalled()
    view.rerender(screenFor('wedding', true))
    await screen.findByText(request.passengerName)

    let finish!: (value: ShuttleChange) => void
    vi.mocked(resolveShuttleRequest).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    fireEvent.click(approve())
    expect(resolveShuttleRequest).toHaveBeenCalledTimes(1)
    const sameWedding = destination === 'свёрнутый список'
    view.rerender(screenFor(sameWedding ? 'wedding' : 'other', false))
    expectHidden()
    await act(async () => finish({ ...request, status: 'approved' }))

    expect(onChanged).toHaveBeenCalledTimes(sameWedding ? 1 : 0)
    expect(getShuttleRequests).toHaveBeenCalledTimes(1)
  })
})
