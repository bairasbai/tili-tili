// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveTokens } from '@/lib/api/client'
import type { downloadTextPdf } from '@/lib/localPdf'
import { DayXMasterPdfCard } from './DayXMasterPdfCard'

const download = vi.hoisted(() => vi.fn<typeof downloadTextPdf>())
vi.mock('@/lib/localPdf', () => ({ downloadTextPdf: download }))

const exportLabel = 'Скачать Папку Дня X (PDF)'
const paths = {
  wedding: '/api/weddings/dayx',
  timeline: '/api/weddings/dayx/timeline',
  events: '/api/weddings/dayx/events',
  slots: '/api/weddings/dayx/slots',
  guests: '/api/weddings/dayx/guests',
  tables: '/api/weddings/dayx/tables',
}
const wedding = (role = 'couple') => ({
  id: 'dayx', title: 'Саша и Женя', date: '2027-06-06', tz: 'Asia/Yekaterinburg',
  members: [{ user: { id: 'actor' }, role }],
})
const timeline = [{
  eventId: 'event', name: 'Монтаж света', location: 'Малый зал', who: 'Личная подсказка',
  startsAt: '2027-06-06T08:15:00Z', endsAt: '2027-06-06T09:15:00Z',
}]
const events = [{ id: 'event', name: 'Банкет', timeZone: 'Asia/Dubai' }]
const slots = [
  { deal: { state: 'booked', externalName: 'Команда света', externalPhone: '+7 (900) 000-00-00' } },
  { deal: { state: 'cancelled', externalName: 'Отменённый подрядчик', externalPhone: '+7 (901) 000-00-00' } },
]
const guests = [{
  id: 'guest', tableId: 'table', name: 'Лена', comment: 'Частный комментарий',
  dietNote: 'Частная отметка о питании', phone: '+79020000000', inviteUrl: 'https://tili-tili.ru/i/private-link',
}]
const tables = [{ id: 'table', name: 'Стол у сцены', guestIds: ['guest'] }]
const json = (data: unknown, status = 200, etag?: string) => Response.json(data, { status, headers: etag ? { ETag: etag } : {} })
const dataFor: Record<string, unknown> = {
  [paths.wedding]: wedding(), [paths.timeline]: timeline, [paths.events]: events,
  [paths.slots]: slots, [paths.guests]: guests, [paths.tables]: tables,
}

function mockReads(overrides: Record<string, () => Response | Promise<Response>> = {}) {
  const read = vi.fn(async (path: string) => {
    if (overrides[path]) return overrides[path]()
    if (path in dataFor) return json(dataFor[path], 200, '"dayx-timeline-1"')
    throw new Error(`Unexpected request: ${path}`)
  })
  vi.stubGlobal('fetch', read)
  return read
}

function show(role = 'couple') {
  return render(<DayXMasterPdfCard weddingId="dayx" actorId="actor" role={role} />)
}

const deliver = vi.fn()
const finishPdf: typeof downloadTextPdf = async options => {
  await options.beforeDownload?.()
  if (!options.isCurrent()) return false
  deliver(options.body)
  return true
}

beforeEach(() => {
  localStorage.clear()
  saveTokens({ accessToken: 'actor-token', refreshToken: 'refresh' })
  localStorage.setItem('tt_wedding_id', JSON.stringify('dayx'))
  download.mockReset().mockImplementation(finishPdf)
  deliver.mockClear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  saveTokens(null)
  localStorage.clear()
})

describe('Day X brief', () => {
  it('reads a live timeline and booked contacts, with event-local time and no default guest data', async () => {
    const read = mockReads()
    show()
    expect((screen.getByRole('checkbox', { name: 'Рассадка с именами гостей' }) as HTMLInputElement).checked).toBe(false)
    expect(read).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: exportLabel }))
    await waitFor(() => expect(deliver).toHaveBeenCalledOnce())

    expect(read.mock.calls.map(([path]) => path)).toEqual([
      paths.wedding, paths.timeline, paths.events, paths.slots, paths.wedding,
    ])
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ title: 'Папка Дня X', filename: 'tili-day-x.pdf' }))
    const body = deliver.mock.calls[0]![0].join('\n')
    expect(body).toContain('Монтаж света\nБанкет\nМалый зал')
    expect(body).toMatch(/12:15.+13:15.+Asia\/Dubai/)
    expect(body).toContain('Команда света · +79000000000')
    expect(body).not.toMatch(/Личная подсказка|Отменённый подрядчик|Лена|Рассадка/)
  })

  it('exports assigned names and table labels only when the couple selects seating', async () => {
    const read = mockReads()
    show()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Тайминг' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Контакты команды' }))
    expect(screen.getByRole('button', { name: exportLabel }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Рассадка с именами гостей' }))
    fireEvent.click(screen.getByRole('button', { name: exportLabel }))
    await waitFor(() => expect(deliver).toHaveBeenCalledOnce())

    expect(read.mock.calls.map(([path]) => path)).toEqual([
      paths.wedding, paths.guests, paths.tables, paths.wedding,
    ])
    const body = deliver.mock.calls[0]![0].join('\n')
    expect(body).toContain('Стол у сцены\nЛена')
    expect(body).not.toMatch(/Частный|Частная|79020000000|private-link|Контакты команды|Монтаж света/)
  })

  it('distinguishes confirmed empty sections from failed reads', async () => {
    mockReads({ [paths.timeline]: () => json([], 200, '"dayx-timeline-1"'), [paths.slots]: () => json([]) })
    show()
    fireEvent.click(screen.getByRole('button', { name: exportLabel }))
    await waitFor(() => expect(deliver).toHaveBeenCalledOnce())
    expect(deliver.mock.calls[0]![0].join('\n')).toMatch(/Запланированных блоков пока нет[\s\S]+нет телефонов для выгрузки/)
  })

  it.each([
    ['failed selected read', { [paths.slots]: () => json({}, 503) }],
    ['different timeline revisions', { [paths.events]: () => json(events, 200, '"dayx-timeline-2"') }],
    ['seating changed while reading', { [paths.tables]: () => json([{ id: 'table', guestIds: [] }]) }],
  ] as const)('blocks the entire document when %s', async (scenario, overrides) => {
    mockReads(overrides)
    show()
    if (scenario === 'seating changed while reading') fireEvent.click(screen.getByRole('checkbox', { name: 'Рассадка с именами гостей' }))
    fireEvent.click(screen.getByRole('button', { name: exportLabel }))
    await screen.findByRole('alert')
    expect(download).not.toHaveBeenCalled()
  })

  it('never requests brief data if the fresh membership no longer belongs to the couple', async () => {
    const read = mockReads({ [paths.wedding]: () => json(wedding('coordinator')) })
    show()
    fireEvent.click(screen.getByRole('button', { name: exportLabel }))
    await screen.findByRole('alert')
    expect(read.mock.calls.map(([path]) => path)).toEqual([paths.wedding])
    expect(download).not.toHaveBeenCalled()
  })

  it('denies delivery if membership is revoked while the file is being prepared', async () => {
    let membership = 'couple'
    let finish!: () => void
    const rendered = new Promise<void>(resolve => { finish = resolve })
    mockReads({ [paths.wedding]: () => json(wedding(membership)) })
    download.mockImplementation(async options => { await rendered; return finishPdf(options) })
    show()
    fireEvent.click(screen.getByRole('button', { name: exportLabel }))
    await waitFor(() => expect(download).toHaveBeenCalledOnce())
    membership = 'helper'
    finish()
    await screen.findByRole('alert')
    expect(deliver).not.toHaveBeenCalled()
  })

  it.each(['session', 'wedding', 'connection'] as const)('retires in-flight data after a %s change', async invalidation => {
    let finish!: (response: Response) => void
    const contactRead = new Promise<Response>(resolve => { finish = resolve })
    const read = mockReads({ [paths.slots]: () => contactRead })
    show()
    fireEvent.click(screen.getByRole('button', { name: exportLabel }))
    await waitFor(() => expect(read).toHaveBeenCalledWith(paths.slots, expect.anything()))
    await act(async () => {
      if (invalidation === 'session') saveTokens(null)
      if (invalidation === 'wedding') localStorage.setItem('tt_wedding_id', JSON.stringify('different'))
      if (invalidation === 'connection') {
        window.dispatchEvent(new Event('offline'))
        window.dispatchEvent(new Event('online'))
      }
      finish(json(slots))
    })
    expect(download).not.toHaveBeenCalled()
    expect(read.mock.calls.filter(([path]) => path === paths.wedding)).toHaveLength(1)
  })

  it('does not offer the brief to a coordinator or start an export offline', () => {
    const read = mockReads()
    const view = show('coordinator')
    expect(screen.queryByRole('button', { name: exportLabel })).toBeNull()
    view.unmount()

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    show()
    const button = screen.getByRole('button', { name: exportLabel })
    expect(button.hasAttribute('disabled')).toBe(true)
    fireEvent.click(button)
    expect(read).not.toHaveBeenCalled()
  })
})
