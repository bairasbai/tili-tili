import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LodgingPanel } from './LodgingPanel'
import { ApiError } from '@/lib/api/client'
import { getLodging, putLodgingPlacement, putLodgingRoom } from '@/lib/api/lodging'

vi.mock('@/lib/api/lodging', () => ({
  getLodging: vi.fn(),
  putLodgingPlacement: vi.fn(),
  putLodgingRoom: vi.fn(),
  deleteLodgingRoom: vi.fn(),
  deleteLodgingPlacement: vi.fn(),
}))

type Plan = Awaited<ReturnType<typeof getLodging>>
const plan = (version = 1): Plan => ({
  hotels: [{ id: 'hotel', name: 'Test Hotel', used: 1, rooms: 2 }],
  rooms: [{ id: 'room', hotelId: 'hotel', label: 'Room 12', capacity: 2, version: 1, legacyPartyId: null }],
  guests: [{ id: 'guest', label: 'Guest Alpha' }],
  team: [],
  requests: [],
  placements: [{
    id: 'placement', guestName: 'Guest Alpha', roomId: 'room', guestId: 'guest', checkIn: '2026-12-11',
    checkOut: '2026-12-13', responsibleId: null, source: 'organizer', version,
  }],
})

function holdRead() {
  let resolve!: (value: Plan) => void
  let reject!: (cause: ApiError) => void
  const promise = new Promise<Plan>((accept, refuse) => { resolve = accept; reject = refuse })
  const read = vi.fn(() => promise)
  vi.mocked(getLodging).mockImplementationOnce(read)
  return { resolve, reject, read }
}

async function openEditor() {
  render(<MemoryRouter><LodgingPanel weddingId="wedding" hotelIds="hotel" onRoomsChanged={vi.fn()} /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Изменить размещение' }))
  fireEvent.change(screen.getByLabelText('Источник подтверждения'), { target: { value: 'hotel' } })
}

function expectHidden() {
  expect(screen.queryByText(/Guest Alpha/)).toBeNull()
  expect(screen.queryByText(/Room 12/)).toBeNull()
  expect(screen.queryByLabelText('Источник подтверждения')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Сохранить размещение' })).toBeNull()
}

describe('доступ к плану размещения', () => {
  let online: boolean

  beforeEach(() => {
    online = true
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
    vi.mocked(getLodging).mockReset().mockResolvedValue(plan())
    vi.mocked(putLodgingPlacement).mockReset().mockResolvedValue({ id: 'placement', version: 2 })
    vi.mocked(putLodgingRoom).mockReset()
  })

  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it('скрывает данные без связи и возвращает черновик только после успешного перечитывания', async () => {
    await openEditor()
    online = false
    fireEvent(window, new Event('offline'))
    expectHidden()
    expect(screen.getByRole('status').textContent).toContain('Нет связи с сервером')

    const fresh = holdRead()
    online = true
    fireEvent(window, new Event('online'))
    expectHidden()
    expect(putLodgingPlacement).not.toHaveBeenCalled()
    await act(async () => fresh.resolve(plan()))

    expect(screen.getByLabelText<HTMLSelectElement>('Источник подтверждения').value).toBe('hotel')
    expect(putLodgingPlacement).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить размещение' }))
    await waitFor(() => expect(putLodgingPlacement).toHaveBeenCalledTimes(1))
    expect(vi.mocked(putLodgingPlacement).mock.calls[0]?.[2]).toMatchObject({ source: 'hotel', version: 1 })
    await waitFor(() => expect(screen.queryByLabelText('Источник подтверждения')).toBeNull())
  })

  it('скрывает строки и форму при возврате из истории, после отказа сбрасывает черновик', async () => {
    await openEditor()
    fireEvent(window, new PageTransitionEvent('pagehide', { persisted: true }))
    expectHidden()

    const fresh = holdRead()
    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }))
    expectHidden()
    await waitFor(() => expect(fresh.read).toHaveBeenCalledOnce())
    await act(async () => fresh.reject(new ApiError('http', 404, 'not_found', 'Свадьба не найдена')))
    expect(screen.getByRole('alert').textContent).toContain('Свадьба не найдена')
    expectHidden()

    fireEvent.focus(window)
    expect(await screen.findByText(/Guest Alpha/)).toBeTruthy()
    expect(screen.queryByLabelText('Источник подтверждения')).toBeNull()
    expect(putLodgingPlacement).not.toHaveBeenCalled()
  })

  it('сбрасывает черновик, если после отказа записи чтение тоже запрещено', async () => {
    await openEditor()
    const fresh = holdRead()
    vi.mocked(putLodgingPlacement).mockRejectedValueOnce(new ApiError('http', 403, 'forbidden', 'Нет доступа'))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить размещение' }))
    await waitFor(expectHidden)
    await waitFor(() => expect(fresh.read).toHaveBeenCalledOnce())
    await act(async () => fresh.reject(new ApiError('http', 403, 'forbidden', 'Нет доступа')))
    expect(screen.getByRole('alert').textContent).toContain('Нет доступа')
    expectHidden()

    fireEvent.focus(window)
    expect(await screen.findByText(/Guest Alpha/)).toBeTruthy()
    expect(screen.queryByLabelText('Источник подтверждения')).toBeNull()
  })

  it('сохраняет черновик и объясняет отказ, когда тариф запрещает запись, но чтение доступно', async () => {
    await openEditor()
    const fresh = holdRead()
    vi.mocked(putLodgingPlacement).mockRejectedValueOnce(new ApiError('http', 403, 'service_plan_required', 'Требуется тариф'))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить размещение' }))
    await waitFor(expectHidden)
    await act(async () => fresh.resolve(plan()))

    expect(screen.getByRole('alert').textContent).toContain('Требуется тариф')
    expect(screen.getByLabelText<HTMLSelectElement>('Источник подтверждения').value).toBe('hotel')
    expect(putLodgingPlacement).toHaveBeenCalledTimes(1)
  })

  it('после конфликта не записывает старый черновик поверх обновлённой версии', async () => {
    await openEditor()
    const fresh = holdRead()
    const saveButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Сохранить размещение' })
    vi.mocked(putLodgingPlacement).mockRejectedValueOnce(new ApiError('http', 409, 'lodging_stale', 'Данные изменились'))
    fireEvent.click(saveButton())
    await waitFor(expectHidden)
    await act(async () => fresh.resolve(plan(2)))

    expect(screen.getByLabelText<HTMLSelectElement>('Источник подтверждения').value).toBe('hotel')
    expect(saveButton().disabled).toBe(true)
    fireEvent.click(saveButton())
    expect(putLodgingPlacement).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Изменить размещение' }))
    expect(screen.getByLabelText<HTMLSelectElement>('Источник подтверждения').value).toBe('organizer')
    expect(saveButton().disabled).toBe(false)
  })

  it('не повторяет создание, если номер сохранился, а ответ потерялся', async () => {
    render(<MemoryRouter><LodgingPanel weddingId="wedding" hotelIds="hotel" onRoomsChanged={vi.fn()} /></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Добавить номер' }))
    fireEvent.change(screen.getByLabelText('Номер или название комнаты'), { target: { value: 'Room 13' } })
    const fresh = holdRead()
    vi.mocked(putLodgingRoom).mockRejectedValueOnce(new ApiError('timeout', 0, 'timeout', 'Сервер не ответил вовремя'))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить номер' }))
    await waitFor(expectHidden)
    const [[, id]] = vi.mocked(putLodgingRoom).mock.calls
    const saved = { id, hotelId: 'hotel', label: 'Room 13', capacity: 1, version: 1, legacyPartyId: null }
    await act(async () => fresh.resolve({ ...plan(), rooms: [...plan().rooms, saved] }))

    expect(screen.getByText(/Room 13/)).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Сохранить номер' }).disabled).toBe(true)
    expect(putLodgingRoom).toHaveBeenCalledTimes(1)
  })
})
