import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useRef, useState } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WeddingDateChange } from '@/components/WeddingDateChange'
import { Timeline } from '@/pages/Wedding'
import { ApiError, saveTokens } from './api/client'
import { previewWeddingReschedule, type WeddingReschedulePreview } from './api/wedding'

vi.mock('./api/wedding', async importOriginal => ({ ...await importOriginal<typeof import('./api/wedding')>(), previewWeddingReschedule: vi.fn() }))
vi.mock('./useLegacyActionScope', () => ({
  useLegacyActionScope: () => () => ({ isCurrent: () => true, assertCurrent: () => undefined }),
  useLegacySessionKey: (scope: string) => scope,
}))
vi.mock('./store', () => ({ useStore: () => ({ weddingId: 'wedding', weddingDate: '2027-06-10' }), useSlotsForRole: () => false }))

const date = '2027-06-15'
const response: WeddingReschedulePreview = {
  previewToken: 'preview-one', currentDate: '2027-06-10', newDate: date, timeZone: 'Europe/Moscow',
  tasks: [{ id: 'task', title: 'Забрать декор', before: '2027-06-08', after: '2027-06-13' }],
  events: [], timeline: [], closingRequests: 0, canConfirm: true,
  bookings: [{ id: 'booking', name: 'Кондитер', eventId: null, moves: true, availability: 'unknown' }],
}

function open(onApply = vi.fn().mockResolvedValue(undefined), onRepairBlock = vi.fn()) {
  const onClose = vi.fn()
  function ProfileDate() {
    const [currentDate, setCurrentDate] = useState(response.currentDate)
    const [opened, setOpened] = useState(false)
    const returnFocusRef = useRef<HTMLButtonElement>(null)
    return <>
      <button type="button" ref={returnFocusRef} onClick={() => setOpened(true)}>Дата {currentDate}</button>
      {opened && <WeddingDateChange weddingId="wedding" currentDate={currentDate} now={new Date(2027, 5, 10)}
        returnFocusRef={returnFocusRef}
        onRepairBlock={onRepairBlock}
        onApply={async (nextDate, confirmation) => {
          await onApply(nextDate, confirmation)
          setCurrentDate(nextDate)
        }}
        onClose={() => { setOpened(false); onClose() }} />}
    </>
  }
  render(<ProfileDate />)
  const trigger = screen.getByRole('button', { name: /^Дата 2027-06-10$/ })
  trigger.focus()
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: /15 июня/ }))
  return { onApply, onClose, onRepairBlock, trigger }
}

describe('предпросмотр даты на экране пары', () => {
  beforeEach(() => vi.mocked(previewWeddingReschedule).mockReset())
  afterEach(cleanup)

  it('сначала показывает последствия и предупреждает о неизвестной доступности', async () => {
    vi.mocked(previewWeddingReschedule).mockResolvedValue(response)
    const { onApply, onClose } = open()
    const confirm = await screen.findByRole('button', { name: 'Подтвердить перенос' })
    expect(screen.getByText('Доступность неизвестна, уточните у исполнителя')).not.toBeNull()
    expect(screen.getByText('08.06.2027 → 13.06.2027')).not.toBeNull()
    expect(onApply).not.toHaveBeenCalled()
    fireEvent.click(confirm)
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(onApply).toHaveBeenCalledWith(date, expect.objectContaining({
      previewToken: 'preview-one', idempotencyKey: expect.any(String),
    }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Дата 2027-06-15' })))
  })

  it('по Escape из предпросмотра возвращает фокус на кнопку прежней даты', async () => {
    vi.mocked(previewWeddingReschedule).mockResolvedValue(response)
    const { onApply, trigger } = open()
    const preview = await screen.findByRole('dialog', { name: 'Предпросмотр переноса' })
    fireEvent.keyDown(preview, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(trigger))
    expect(onApply).not.toHaveBeenCalled()
  })

  it('при выборе другой даты удерживает фокус в календаре и возвращает его при закрытии', async () => {
    vi.mocked(previewWeddingReschedule).mockResolvedValue(response)
    const { trigger } = open()
    fireEvent.click(await screen.findByRole('button', { name: 'Выбрать другую дату' }))
    const calendar = await screen.findByRole('dialog', { name: 'Выбор даты свадьбы' })
    await waitFor(() => expect(calendar.contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(calendar, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('после изменения условий показывает новый снимок и блокирует подтверждение конфликта', async () => {
    vi.mocked(previewWeddingReschedule).mockResolvedValueOnce(response).mockResolvedValueOnce({
      ...response, previewToken: 'preview-two', canConfirm: false,
      bookings: [{ ...response.bookings[0]!, availability: 'busy' }],
    })
    const { onApply, onClose } = open(vi.fn().mockRejectedValueOnce(
      new ApiError('http', 409, 'reschedule_preview_changed', 'Изменились условия'),
    ))
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить перенос' }))
    expect(await screen.findByText('В календаре есть конфликт')).not.toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('Условия изменились')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Подтвердить перенос' }).disabled).toBe(true)
    const preview = screen.getByRole('dialog', { name: 'Предпросмотр переноса' })
    await waitFor(() => expect(preview.contains(document.activeElement)).toBe(true))
    expect(onApply).toHaveBeenCalledOnce()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('показывает, какой интервал нужно исправить, и блокирует перенос до исправления', async () => {
    vi.mocked(previewWeddingReschedule).mockResolvedValue({ ...response, canConfirm: false, timeline: [{
      id: 'block', name: 'Сборы', blockingReason: 'invalid_interval', beforeStart: null, afterStart: null,
      beforeEnd: '2027-06-10T10:00:00Z', afterEnd: '2027-06-15T10:00:00Z',
    }, {
      id: 'valid', name: 'Церемония', beforeStart: '2027-06-10T10:00:00Z', afterStart: '2027-06-15T10:00:00Z',
      beforeEnd: null, afterEnd: null,
    }] })
    const { onApply, onRepairBlock } = open()
    const confirm = await screen.findByRole<HTMLButtonElement>('button', { name: 'Подтвердить перенос' })
    const block = screen.getByText('Сборы').closest('li')!
    expect(block.textContent).toContain('Исправьте время начала или окончания, чтобы перенести блок.')
    expect(confirm.disabled).toBe(true)
    fireEvent.click(confirm)
    expect(onApply).not.toHaveBeenCalled()
    expect(within(screen.getByText('Церемония').closest('li')!).queryByRole('button')).toBeNull()
    fireEvent.click(within(block).getByRole('button', { name: 'Изменить блок: Сборы' }))
    expect(onRepairBlock).toHaveBeenCalledExactlyOnceWith('block')
  })

  it('различает свежую отметку, предварительную бронь и неизвестную доступность', async () => {
    vi.mocked(previewWeddingReschedule).mockResolvedValue({ ...response, bookings: [
      response.bookings[0]!,
      { id: 'venue', name: 'Площадка', eventId: null, moves: true, availability: 'calendar_clear' },
      { id: 'host', name: 'Ведущий', eventId: null, moves: true, availability: 'hold' },
    ] })
    const { onApply } = open()
    expect(await screen.findByText('Подрядчик подтвердил свободную дату в календаре')).toBeTruthy()
    expect(screen.getByText('На эту дату есть предварительная бронь, уточните у исполнителя')).toBeTruthy()
    expect(screen.getByText('Доступность неизвестна, уточните у исполнителя')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Подтвердить перенос' }).disabled).toBe(false)
    expect(onApply).not.toHaveBeenCalled()
  })
})

describe('вход в тайминг из предпросмотра', () => {
  const wedding = { id: 'wedding', date: response.currentDate, tz: 'Europe/Moscow' }
  const timeline = [
    { id: 'block', eventId: 'main', name: 'Сборы', startsAt: null, endsAt: '2027-06-10T10:00:00Z' },
    { id: 'other', eventId: 'extra', name: 'Ужин второго дня', startsAt: null, endsAt: null },
  ]
  const target = { weddingId: wedding.id, currentDate: wedding.date, blockId: 'block' }

  function openTimeline(repair = target, role = 'couple', readDate = () => wedding.date) {
    saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: 'qa', sid: 'date' }))}.signature`, refreshToken: 'qa-date' })
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname.replace(/^\/api/, '')
      const currentWedding = { ...wedding, date: readDate() }
      const bodies: Record<string, unknown> = {
        '/weddings': [{ ...currentWedding, role }],
        '/weddings/wedding': currentWedding,
        '/weddings/wedding/timeline': timeline,
        '/weddings/wedding/events': [
          { id: 'main', date: currentWedding.date, timeZone: wedding.tz, isMain: true },
          { id: 'extra', timeZone: wedding.tz, isMain: false },
        ],
      }
      return new Response(JSON.stringify(bodies[path] ?? []), { headers: { 'Content-Type': 'application/json', ETag: '"current"' } })
    })
    vi.stubGlobal('fetch', fetcher)
    render(<MemoryRouter initialEntries={[{ pathname: '/wedding/timeline', state: { timelineRepair: repair } }]}><Timeline /></MemoryRouter>)
    return fetcher
  }

  afterEach(() => { cleanup(); saveTokens(null); vi.unstubAllGlobals() })

  it('фокусирует правку нужного блока и открывает редактор только по нажатию', async () => {
    openTimeline()
    const edit = await screen.findByRole('button', { name: 'Изменить блок: Сборы' })
    expect(document.activeElement).toBe(edit)
    expect(screen.queryByRole('button', { name: 'Изменить блок: Ужин второго дня' })).toBeNull()
    expect(screen.queryByRole('form', { name: 'Планирование блока' })).toBeNull()
    fireEvent.click(edit)
    const editor = screen.getByRole('form', { name: 'Планирование блока' })
    const name = within(editor).getByLabelText<HTMLInputElement>('Название блока')
    expect(name.value).toBe('Сборы')
    expect(document.activeElement).toBe(name)
  })

  it('закрывает переход после смены даты в другой вкладке при прежнем ID блока', async () => {
    let currentDate = wedding.date
    const fetcher = openTimeline(target, 'couple', () => currentDate)
    const edit = await screen.findByRole('button', { name: 'Изменить блок: Сборы' })
    await waitFor(() => expect(edit.getAttribute('aria-disabled')).toBe('false'))
    edit.blur()
    fetcher.mockClear()

    currentDate = date
    fireEvent.focus(window)

    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/events'))).toBe(true))
    expect(await screen.findByText('Текущий выбор недоступен')).toBeTruthy()
    expect(screen.getByText('Сборы')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Изменить блок: Сборы' })).toBeNull()
    expect(screen.queryByRole('form', { name: 'Планирование блока' })).toBeNull()
  })

  it.each([
    ['чужая свадьба', { ...target, weddingId: 'another-wedding' }, 'couple'],
    ['устаревшая дата', { ...target, currentDate: '2027-06-01' }, 'couple'],
    ['дополнительное мероприятие', { ...target, blockId: 'other' }, 'couple'],
    ['удалённый блок', { ...target, blockId: 'removed' }, 'couple'],
    ['сменившаяся роль', target, 'helper'],
  ] as const)('оставляет обычный тайминг, если %s', async (_case, repair, role) => {
    const fetcher = openTimeline(repair, role)
    expect(await screen.findByText('Текущий выбор недоступен')).toBeTruthy()
    expect(screen.getByText('Сборы')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Изменить блок:/ })).toBeNull()
    expect(screen.queryByRole('form', { name: 'Планирование блока' })).toBeNull()
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('another-wedding'))).toBe(false)
  })
})
