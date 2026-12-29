import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SeatingPdfButton } from '@/components/SeatingPdfButton'
import { AlbumTableCardButton } from '@/components/AlbumTableCardButton'
import type { AlbumCardPdf } from './albumCardPdf'
import { seatingPdfBody, seatingPlaceCards } from './seatingPdf'
import type { SeatingRead } from './useSeating'
import type { PlaceCard } from './placeCardsPdf'
import type { StationeryThemeId } from './stationeryThemes'
import { setI18nLang } from './i18n'

const state = vi.hoisted(() => ({ generation: 1, token: 'A', calls: [] as Array<{ isCurrent: () => boolean; body: string }>, downloads: 0,
  cardCalls: [] as Array<{ isCurrent: () => boolean; cards: readonly PlaceCard[]; theme?: StationeryThemeId }>,
  albumCalls: [] as AlbumCardPdf[], albumMarker: 'a'.repeat(43), finish: null as (() => void) | null, fail: false }))
vi.mock('./api/client', () => ({ accessTokenForWs: () => state.token }))
vi.mock('./api/weddingData', () => ({ getGuests: async () => [] }))
vi.mock('./api/album', () => ({ getAlbumCard: async () => ({ card: state.albumMarker }) }))
vi.mock('./api/useApi', () => ({
  useApi: () => ({ loading: false, refreshing: false, forbidden: false, error: null, data: { card: 'a'.repeat(43) } }),
}))
vi.mock('./useLegacyActionScope', () => ({
  useLegacySessionKey: () => state.token,
  useLegacyActionScope: () => () => { const token = state.token, generation = state.generation
    return { isCurrent: () => token === state.token && generation === state.generation, assertCurrent: () => undefined }
  },
}))
vi.mock('./offlineAccess', () => ({ offlineGeneration: () => state.generation, offlineScope: (token: string) => token,
  sameOfflineScope: (a: string, b: string) => !!a && a === b }))
vi.mock('./localPdf', () => ({ downloadTextPdf: async (options: { isCurrent: () => boolean; body: string }) => {
  state.calls.push(options)
  if (state.fail) throw new Error('Synthetic renderer failure')
  await new Promise<void>(resolve => { state.finish = resolve })
  if (options.isCurrent()) { state.downloads++; return true }
  return false
}, downloadPlaceCardsPdf: async (options: { isCurrent: () => boolean; cards: readonly PlaceCard[]; theme?: StationeryThemeId }) => {
  state.cardCalls.push(options)
  await new Promise<void>(resolve => { state.finish = resolve })
  if (!options.isCurrent()) return false
  state.downloads++
  return true
}, downloadAlbumCardPdf: async (options: AlbumCardPdf) => {
  state.albumCalls.push(options)
  return true
} }))

const data = () => ({ generation: 1, guests: [
  { id: 'g1', name: 'Әлиә <script>alert(1)</script>', status: 'yes', tableId: 't1', phone: 'PRIVATE_PHONE', diet: 'PRIVATE_DIET', token: 'PRIVATE_TOKEN' },
  { id: 'g2', name: 'Иван', status: 'pending', tableId: null },
  { id: 'g3', name: 'Отказался', status: 'no', tableId: 't1' },
], tables: [{ id: 't1', name: 'Семья', capacity: 8 }] } as unknown as SeatingRead)

beforeEach(() => {
  state.generation = 1; state.token = 'A'; state.calls = []; state.cardCalls = []; state.albumCalls = []; state.albumMarker = 'a'.repeat(43)
  state.downloads = 0; state.finish = null; state.fail = false; setI18nLang('ru')
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('local seating PDF', () => {
  it('exports each attending person once and excludes declined/contact/diet/token fields', () => {
    const text = seatingPdfBody(data())
    expect(text).toContain('Семья · 1/8')
    expect(text).toContain('Әлиә <script>alert(1)</script>')
    expect(text).toContain('Иван')
    for (const secret of ['Отказался', 'PRIVATE_PHONE', 'PRIVATE_DIET', 'PRIVATE_TOKEN']) expect(text).not.toContain(secret)
  })
  it('counts all attending family members, including an orphaned table assignment', () => {
    const value = data(); value.guests[1].tableId = 'missing'
    expect(seatingPdfBody(value)).toContain('Иван')
  })
  it.each(['logout', 'generation', 'wedding', 'refresh', 'editing', 'unmount'])('blocks a late download after %s', async reason => {
    const value = data()
    const view = render(<SeatingPdfButton weddingId="w1" data={value} disabled={false} />)
    fireEvent.click(screen.getByRole('button'))
    await waitFor(() => expect(state.calls).toHaveLength(1))
    if (reason === 'logout') state.token = 'B'
    if (reason === 'generation') state.generation = 2
    if (reason === 'wedding') view.rerender(<SeatingPdfButton weddingId="w2" data={value} disabled={false} />)
    if (reason === 'refresh') view.rerender(<SeatingPdfButton weddingId="w1" data={data()} disabled={false} />)
    if (reason === 'editing') view.rerender(<SeatingPdfButton weddingId="w1" data={value} disabled />)
    if (reason === 'unmount') view.unmount()
    state.finish?.()
    await waitFor(() => expect(state.calls[0].isCurrent()).toBe(false))
    expect(state.downloads).toBe(0)
  })
  it('ignores repeated clicks and completes one export', async () => {
    render(<SeatingPdfButton weddingId="w1" data={data()} disabled={false} />)
    fireEvent.click(screen.getByRole('button')); fireEvent.click(screen.getByRole('button'))
    await waitFor(() => expect(state.calls).toHaveLength(1))
    state.finish?.()
    await waitFor(() => expect(state.downloads).toBe(1))
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false)
  })
  it('remains canceled after editing is opened and closed during generation', async () => {
    const value = data()
    const view = render(<SeatingPdfButton weddingId="w1" data={value} disabled={false} />)
    fireEvent.click(screen.getByRole('button'))
    await waitFor(() => expect(state.calls).toHaveLength(1))
    view.rerender(<SeatingPdfButton weddingId="w1" data={value} disabled />)
    view.rerender(<SeatingPdfButton weddingId="w1" data={value} disabled={false} />)
    expect(state.calls[0].isCurrent()).toBe(false)
    state.finish?.()
    await waitFor(() => expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false))
    expect(state.downloads).toBe(0)
  })
  it('uses English headings for unnamed tables and unseated guests', () => {
    setI18nLang('en')
    const value = data(); value.tables[0].name = ''
    const body = seatingPdfBody(value)
    expect(body).toContain('Table 1')
    expect(body).toContain('Unseated')
    expect(body).not.toContain('Без места')
  })
  it('shows a translated error and allows retry', async () => {
    setI18nLang('en'); state.fail = true
    render(<SeatingPdfButton weddingId="w1" data={data()} disabled={false} />)
    fireEvent.click(screen.getByRole('button'))
    expect((await screen.findByRole('alert')).textContent).toContain('Could not save the PDF')
    state.fail = false; fireEvent.click(screen.getByRole('button'))
    await waitFor(() => expect(state.calls).toHaveLength(2))
    state.finish?.()
    await waitFor(() => expect(state.downloads).toBe(1))
  })
})

describe('place cards PDF', () => {
  it('exports names of assigned guests and signs for all tables', () => {
    const value = data()
    value.tables.push({ ...value.tables[0], id: 'empty', name: '' })
    value.guests.push({ ...value.guests[0], id: 'unnamed', name: undefined })
    value.guests.push({ ...value.guests[0], id: 'placeholder', name: 'Спутник', isPlaceholder: true })
    expect(seatingPlaceCards(value)).toEqual([
      { title: 'Әлиә <script>alert(1)</script>', subtitle: 'Семья' },
      { title: 'Семья' },
      { title: 'Стол 2' },
    ])
  })

  it('disables an export with no tables', () => {
    render(<SeatingPdfButton placeCards weddingId="w1" data={{ ...data(), tables: [] }} disabled={false} />)
    expect((screen.getByRole('button', { name: 'Карточки гостей и столов · PDF' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it.each([false, true])('handles access changes during card generation (revoked = %s)', async (revoked) => {
    render(<SeatingPdfButton placeCards weddingId="w1" data={data()} disabled={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Карточки гостей и столов · PDF' }))
    await waitFor(() => expect(state.cardCalls).toHaveLength(1))
    expect(state.cardCalls[0].cards).toEqual(seatingPlaceCards(data()))
    expect(state.cardCalls[0].theme).toBe('white')
    if (revoked) state.generation++
    state.finish?.()
    await waitFor(() => expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false))
    expect(state.downloads).toBe(revoked ? 0 : 1)
  })

  it('exports the selected palette and cancels a download when the choice changes', async () => {
    setI18nLang('en')
    render(<SeatingPdfButton placeCards weddingId="w1" data={data()} disabled={false} />)
    const palette = screen.getByRole('combobox', { name: 'Print palette' })
    expect(screen.getByRole('option', { name: 'Black silk' })).toBeTruthy()
    fireEvent.change(palette, { target: { value: 'editorial' } })
    const exportButton = screen.getByRole('button', { name: 'Guest and table cards · PDF' })
    fireEvent.click(exportButton)
    await waitFor(() => expect(state.cardCalls[0].theme).toBe('editorial'))

    fireEvent.change(palette, { target: { value: 'sage' } })
    state.finish?.()
    await waitFor(() => expect((exportButton as HTMLButtonElement).disabled).toBe(false))
    expect(state.downloads).toBe(0)

    fireEvent.click(exportButton)
    await waitFor(() => expect(state.cardCalls[1].theme).toBe('sage'))
    state.finish?.()
    await waitFor(() => expect(state.downloads).toBe(1))
  })
})

describe('album table card PDF', () => {
  it('passes the selected palette and uses only the checked album marker in the QR', async () => {
    render(<AlbumTableCardButton scope="synthetic" weddingId="w1" />)
    fireEvent.change(screen.getByRole('combobox', { name: 'Палитра для печати' }), { target: { value: 'rose' } })
    fireEvent.click(screen.getByRole('button', { name: 'Скачать QR-карточку альбома' }))
    await waitFor(() => expect(state.albumCalls).toHaveLength(1))
    expect(state.albumCalls[0].theme).toBe('rose')
    expect(state.albumCalls[0].instructions.split('\n')).toEqual([
      '1. Откройте личное приглашение от пары.',
      '2. Отсканируйте QR в том же браузере.',
    ])
    expect(screen.getByText('Гость сначала открывает личное приглашение, затем сканирует QR в том же браузере.')).toBeTruthy()
    const qr = new URL(state.albumCalls[0].qrValue)
    expect(qr.pathname).toMatch(/\/invite\/album$/)
    expect(qr.hash).toBe(`#album=${state.albumMarker}`)
    expect(qr.search).toBe('')

    state.albumMarker = 'b'.repeat(43)
    fireEvent.click(await screen.findByRole('button', { name: 'Скачать QR-карточку альбома' }))
    await screen.findByRole('alert')
    expect(state.albumCalls).toHaveLength(1)
  })
})
