// @vitest-environment jsdom
import { Suspense, use } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import WeddingPurchases from './WeddingPurchases'
import WeddingItemSets from './WeddingItemSets'
import { saveTokens } from '@/lib/api/client'
import type { Purchase, PurchaseList, PurchaseWrite } from '@/lib/api/purchases'

vi.mock('@/lib/store', () => ({ useStore: () => ({ weddingId: 'w1' }) }))
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })

const chair: Purchase = {
  id: 'rent-chair', version: 7, title: 'Стулья', categoryId: 'rent', status: 'received', nextStatuses: ['returned'],
  quantity: '4', unit: 'шт', updatedAt: '2027-06-12T12:00:00Z', assigneeId: 'u1',
  rental: { pickupOn: '2027-06-14', returnOn: '2027-06-16', depositAmount: 500000, paidAmount: 500000, refundedAmount: 0, disputedAmount: 0 },
}

function fixture(readOnly = false, sameDayRentals = false) {
  localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
  saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: 'u1', sid: 'test', exp: 2000000000 }))}.signature`, refreshToken: 'fixture' })
  const writes: Array<{ path: string; body: PurchaseWrite }> = []
  const list: PurchaseList = {
    readOnly, categories: [{ id: 'rent', label: 'Инвентарь' }], members: [{ id: 'u1', label: 'Ирина' }], events: [], deals: [],
    items: [
      { ...chair, id: 'rent-arch', title: 'Арка', status: 'ordered', nextStatuses: ['received'],
        rental: { ...chair.rental!, returnOn: sameDayRentals ? '2027-06-16' : '2027-06-18', returnTime: '13:00' } },
      { ...chair, id: 'buy-ribbon', title: 'Ленты', rental: undefined, nextStatuses: ['done'] },
      chair,
      { ...chair, id: 'rent-light', title: 'Светильники', status: 'returned', nextStatuses: [] },
    ],
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    if (init?.method === 'PUT') {
      const body: PurchaseWrite = JSON.parse(String(init.body))
      writes.push({ path, body })
      const saved: Purchase = { ...chair, ...body, version: 8, nextStatuses: [] }
      list.items = list.items.map(item => item.id === saved.id ? saved : item)
      return Response.json(saved)
    }
    if (path.endsWith('/item-sets')) return Response.json({
      readOnly: false, kits: ['ceremony'], members: [], purchases: [],
      items: [
        { id: 'similar', title: 'Ленты для церемонии', kit: 'ceremony', version: 2, archived: false,
          holderName: null, delivererName: null, purchaseId: null, possiblePurchases: [{ id: 'buy-ribbon', label: 'Ленты' }] },
        { id: 'linked', title: 'Стулья для церемонии', kit: 'ceremony', version: 2, archived: false,
          holderName: 'Анна', delivererName: 'Борис', purchaseId: 'rent-chair' },
      ],
    })
    if (path.endsWith('/rent-chair/history')) return Response.json({
      items: [{ version: 8, status: 'returned', actorName: 'Ирина', recordedAt: '2027-06-16T11:00:00Z', rental: list.items.find(item => item.id === chair.id)?.rental }],
    })
    return Response.json(list)
  }))
  return writes
}

it('uses one versioned server record for the return and its history', async () => {
  const writes = fixture()
  render(<MemoryRouter initialEntries={['/wedding/purchases']}><WeddingPurchases /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Ленты' })
  fireEvent.click(screen.getByRole('link', { name: 'Возвраты аренды' }))
  await screen.findByRole('heading', { name: 'Стулья' })
  expect(screen.queryByRole('heading', { name: 'Ленты' })).toBeNull()
  expect(screen.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent)).toEqual(['Стулья', 'Арка', 'Светильники'])
  expect(screen.queryByRole('button', { name: 'Отметить возврат аренды · Арка' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Отметить возврат аренды · Стулья' }))
  expect((screen.getByLabelText('Статус') as HTMLSelectElement).value).toBe('returned')
  expect(screen.queryByRole('link', { name: 'Все записи' })).toBeNull()
  expect(writes).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Отметить возврат аренды · Стулья' })))
  expect(writes).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Отметить возврат аренды · Стулья' }))
  fireEvent.change(screen.getByLabelText('Возвращено залога, ₽'), { target: { value: '2000' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить аренду' }))
  const rentalCard = () => within(screen.getByRole('heading', { name: 'Стулья' }).closest('article')!)
  await waitFor(() => expect(rentalCard().getByText('Возвращено')).toBeTruthy())
  expect(writes).toEqual([{ path: '/api/weddings/w1/purchases/rent-chair', body: expect.objectContaining({
    version: 7, status: 'returned', assigneeId: 'u1', rental: { ...chair.rental, refundedAmount: 200000, returnTime: null, returnAddress: null },
  }) }])
  expect(rentalCard().getByText('Залог ещё не возвращён полностью')).toBeTruthy()
  expect(rentalCard().getByText('Остаётся у арендодателя').nextElementSibling?.textContent?.replace(/\s/g, '')).toBe('3000₽')
  expect(rentalCard().getByRole('button', { name: 'Изменить сведения о залоге · Стулья' })).toBeTruthy()
  fireEvent.click(rentalCard().getByRole('button', { name: 'История аренды' }))
  expect(await rentalCard().findByText(/Версия 8 · Возвращено/)).toBeTruthy()
})

it('sorts same-day returns by local time and displays the saved details in rental history', async () => {
  const writes = fixture(false, true)
  render(<MemoryRouter initialEntries={['/wedding/purchases?view=returns']}><WeddingPurchases /></MemoryRouter>)
  const edit = await screen.findByRole('button', { name: 'Изменить аренду · Стулья' })
  const order = () => screen.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent)
  expect(order()).toEqual(['Арка', 'Стулья', 'Светильники'])
  fireEvent.click(edit)
  fireEvent.change(screen.getByLabelText('Время возврата по местному времени'), { target: { value: '09:15' } })
  fireEvent.change(screen.getByLabelText('Адрес возврата'), { target: { value: 'Тестовая улица, 5' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить аренду' }))
  await waitFor(() => expect(writes[0]?.body).toMatchObject({
    version: 7, rental: { returnTime: '09:15', returnAddress: 'Тестовая улица, 5' },
  }))
  const card = () => within(screen.getByRole('heading', { name: 'Стулья' }).closest('article')!)
  await waitFor(() => expect(card().getByText('09:15')).toBeTruthy())
  expect(card().getByText('Адрес возврата · Тестовая улица, 5')).toBeTruthy()
  expect(order()).toEqual(['Стулья', 'Арка', 'Светильники'])
  fireEvent.click(card().getByRole('button', { name: 'История аренды' }))
  const history = within(await card().findByRole('list'))
  expect(history.getByText('09:15')).toBeTruthy()
  expect(history.getByText('Адрес возврата · Тестовая улица, 5')).toBeTruthy()
})

it('keeps rental history visible for a read-only wedding', async () => {
  const writes = fixture(true)
  render(<MemoryRouter initialEntries={['/wedding/purchases?view=returns']}><WeddingPurchases /></MemoryRouter>)
  expect(await screen.findByRole('heading', { name: 'Стулья' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Отметить возврат аренды/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /Изменить аренду/ })).toBeNull()
  const card = within(screen.getByRole('heading', { name: 'Стулья' }).closest('article')!)
  fireEvent.click(card.getByRole('button', { name: 'История аренды' }))
  expect(await card.findByText(/Версия 8 · Возвращено/)).toBeTruthy()
  expect(writes).toHaveLength(0)
})

it('validates the address limit without truncating an emoji at the limit', async () => {
  const writes = fixture()
  render(<MemoryRouter initialEntries={['/wedding/purchases?view=returns']}><WeddingPurchases /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Изменить аренду · Стулья' }))
  const field = screen.getByLabelText('Адрес возврата')
  expect(field.getAttribute('maxlength')).toBeNull()
  const address = 'Я'.repeat(239) + '📍'
  fireEvent.change(field, { target: { value: address + 'Я' } })
  const save = screen.getByRole('button', { name: 'Сохранить аренду' })
  fireEvent.click(save)
  expect(screen.getByRole('alert').textContent).toContain('Адрес возврата должен содержать не более 240 символов')
  expect(writes).toHaveLength(0)
  fireEvent.change(field, { target: { value: address } })
  fireEvent.click(save)
  await waitFor(() => expect(writes[0]?.body.rental?.returnAddress).toBe(address))
})

it('opens distinct item-set links without connecting a suggestion and returns focus to the original item', async () => {
  const writes = fixture()
  let openPurchase!: () => void
  const purchaseReady = new Promise<void>(resolve => { openPurchase = resolve })
  function PendingPurchase() {
    use(purchaseReady)
    return <WeddingPurchases />
  }
  render(<MemoryRouter initialEntries={['/wedding/item-sets']}><Suspense fallback={null}><Routes>
    <Route path="/wedding/item-sets" element={<WeddingItemSets />} />
    <Route path="/wedding/purchases" element={<PendingPurchase />} />
  </Routes></Suspense></MemoryRouter>)
  const similarName = 'Открыть похожую покупку или аренду · Ленты'
  const similar = await screen.findByRole('link', { name: similarName })
  expect(screen.getByRole('link', { name: 'Открыть связанную покупку или аренду' }).getAttribute('href'))
    .toBe('/wedding/purchases?purchase=rent-chair')
  await act(async () => { fireEvent.click(similar) })
  expect(screen.getByRole('link', { name: similarName })).toBe(similar)
  const itemReads = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/item-sets')).length
  const before = itemReads()
  // Revalidation can finish on the source page while the purchase route is still loading.
  await act(async () => { fireEvent(window, new Event('focus')) })
  await waitFor(() => expect(itemReads()).toBe(before + 1))
  await screen.findByRole('link', { name: similarName })
  await act(async () => { openPurchase() })
  const purchase = (await screen.findByRole('heading', { name: 'Ленты' })).closest('article')
  await waitFor(() => expect(document.activeElement).toBe(purchase))
  fireEvent.click(screen.getByRole('link', { name: /Вернуться к вещи/ }))
  const item = (await screen.findByRole('heading', { name: 'Ленты для церемонии' })).closest('article')
  await waitFor(() => expect(document.activeElement).toBe(item))
  expect(within(item!).queryByRole('link', { name: 'Открыть связанную покупку или аренду' })).toBeNull()
  expect(writes).toEqual([])
})

it('keeps a linked purchase at the top of the all-records view', async () => {
  fixture()
  render(<MemoryRouter initialEntries={['/wedding/purchases?purchase=buy-ribbon']}><WeddingPurchases /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Ленты' })
  expect(screen.getAllByRole('heading', { level: 2 })[0].textContent).toBe('Ленты')
  expect(screen.getByRole('link', { name: 'Все записи' }).getAttribute('aria-current')).toBe('page')
})

it('does not carry a purchase form into the returns view on back navigation', async () => {
  const writes = fixture()
  vi.spyOn(window.history, 'state', 'get').mockReturnValue({ idx: 1 })
  render(<MemoryRouter initialEntries={['/wedding/purchases?view=returns', '/wedding/purchases']} initialIndex={1}><WeddingPurchases /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Изменить покупку · Ленты' }))
  expect(screen.getByRole('button', { name: 'Сохранить покупку' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
  await screen.findByRole('link', { name: 'Возвраты аренды', current: 'page' })
  expect(screen.queryByRole('button', { name: 'Сохранить покупку' })).toBeNull()
  expect(writes).toHaveLength(0)
})
