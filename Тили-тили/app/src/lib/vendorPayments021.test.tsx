import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { VendorAnalytics, VendorDealCard } from '@/pages/VendorExtras'
import { VendorDeals } from '@/pages/VendorApp'
import { setI18nLang } from './i18n'

vi.mock('@/lib/store', () => ({ useStore: () => ({ weddingId: null }) }))
const money = (amount: number) => ({ amount, currency: 'RUB' })
const receipt = { id: 'r1', filename: 'чек.png', mimeType: 'image/png', sizeBytes: 8, createdAt: '2026-09-29T12:00:00Z' }
const payment = { id: 'p1', dealId: 'd1', kind: 'deposit', amount: money(250000), amountKnown: true,
  paymentMethod: 'cash', visibility: 'vendor', paidOn: '2026-09-29', status: 'recorded',
  createdAt: '2026-09-29T12:00:00Z', installmentId: null, version: 1, receipts: [receipt] }
let reads: string[]
let history: object[]
let incomplete: boolean
let historyStatus: number, receiptStatus: number
let analyticsAmountsKnown: boolean
let analyticsReplies: Record<string, Promise<Response> | undefined>
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
})
const dealPage = () => render(<MemoryRouter initialEntries={['/vendor-app/deals/d1']}>
  <Routes><Route path="/vendor-app/deals/:id" element={<VendorDealCard />} /></Routes>
</MemoryRouter>)

beforeEach(() => {
  setI18nLang('ru'); reads = []; incomplete = true; historyStatus = receiptStatus = 200
  analyticsAmountsKnown = true
  analyticsReplies = {}
  history = [payment, { ...payment, id: 'p2', amount: null, amountKnown: false, paymentMethod: 'bank_transfer', receipts: [] }]
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^\/api/, ''); reads.push(path)
    if (path.startsWith('/vendor/analytics')) {
      const period = new URLSearchParams(path.split('?')[1]).get('period') ?? 'season'
      return analyticsReplies[period] ?? json({ period,
        revenue: analyticsAmountsKnown ? money(0) : null, revenueIncomplete: incomplete, revenueDeltaPct: 25,
        funnel: { views: 200, contacts: period === 'month' ? 0 : period === 'year' ? 42 : 3, leads: 12, deals: 1 },
      })
    }
    if (path === '/vendor/deals') return json({ expected: money(750000), shortfall: money(0), amountIncomplete: incomplete,
      items: [{ id: 'd1', coupleName: 'Пара проверки', weddingDate: null, state: 'paid_deposit', price: money(1000000),
        paid: money(250000), unknownAmountPayments: incomplete ? 1 : 0 }] })
    if (path === '/deals/d1/events') return json([])
    if (path === '/deals/d1/order/next-action') return json({ action: 'prepare_brief' })
    if (path === '/deals/d1/order/banquet-menu-bookings' && (init?.method ?? 'GET') === 'GET') return json({ bookings: [] })
    if (path === '/vendor/deals/d1/payments') return historyStatus === 200 ? json(history)
      : json({ error: { code: 'db_unavailable', message: 'База недоступна' } }, historyStatus)
    if (path === '/vendor/deals/d1/payments/p1/receipts/r1/content') return receiptStatus === 200
      ? json({ filename: receipt.filename, mimeType: receipt.mimeType, contentBase64: 'iVBORw0KGgo=' })
      : json({ error: { code: 'not_found', message: 'Файл не найден' } }, receiptStatus)
    throw new Error('Unexpected API path: ' + path)
  }))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.removeItem('tt_auth') })

describe.each(['ru', 'en'] as const)('FR012: обозначения оплаты у подрядчика (%s)', lang => {
  const labels = [
    ['recorded', 'deposit', 'Оплата отмечена', 'Payment recorded'],
    ['confirmed', 'deposit', 'Оплата отмечена · проверка провайдером не установлена', 'Payment recorded · provider verification not established'],
    ['recorded', 'refund', 'Возврат отмечен', 'Refund recorded'],
    ['confirmed', 'refund', 'Возврат отмечен · проверка провайдером не установлена', 'Refund recorded · provider verification not established'],
    ['cancelled', 'deposit', 'Отметка отменена', 'Record cancelled'],
    ['cancelled', 'refund', 'Отметка отменена', 'Record cancelled'],
  ] as const
  it.each(labels)('различает %s/%s без выдуманной провайдерской проверки', async (status, kind, ru, en) => {
    setI18nLang(lang)
    history = [{ ...payment, status, kind, ...{ provider_ref: 'untrusted-legacy-reference' } }]
    dealPage()
    await screen.findByText(lang === 'ru' ? ru : en)
    expect(screen.queryByText('Оплата подтверждена')).toBeNull()
    expect(screen.queryByText('Payment confirmed')).toBeNull()
  })
  it('доступный документ явно отделён от проверки банковской операции', async () => {
    setI18nLang(lang); history = [payment]; dealPage()
    await screen.findByText(lang === 'ru' ? 'Приложенные документы' : 'Attached documents')
    expect(screen.getByText(lang === 'ru'
      ? 'Файл приложен пользователем. Приложение не сверяет его с банковской операцией.'
      : 'This file was attached by a user. The app does not match it to a bank transaction.')).toBeTruthy()
    expect(screen.getByRole('button', { name: lang === 'ru' ? 'Скачать чек.png' : 'Download чек.png' })).toBeTruthy()
  })
})

describe('021: финансовые данные в кабинете подрядчика', () => {
  it('показывает только свежий период и возвращается из анкеты к тому же выбору', async () => {
    localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'analytics-fixture', refreshToken: 'analytics-refresh-fixture' }))
    let releaseMonth!: (body: Response) => void
    let releaseYear!: (body: Response) => void
    analyticsReplies.month = new Promise(resolve => { releaseMonth = resolve })
    analyticsReplies.year = new Promise(resolve => { releaseYear = resolve })
    function Profile() {
      const navigate = useNavigate()
      return <button type="button" onClick={() => navigate(-1)}>Вернуться из анкеты</button>
    }
    render(<MemoryRouter initialEntries={['/vendor-app/analytics']}><Routes>
      <Route path="/vendor-app/analytics" element={<VendorAnalytics />} />
      <Route path="/vendor-app/profile" element={<Profile />} />
    </Routes></MemoryRouter>)
    await screen.findByText('Новые чаты')
    fireEvent.click(screen.getByRole('button', { name: 'Месяц' }))
    expect(screen.queryByText('Новые чаты')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Год' }))
    await act(async () => releaseYear(json({ period: 'year', revenue: money(2100), funnel: { views: 200, contacts: 42 } })))
    expect((await screen.findByText('Новые чаты')).parentElement?.textContent).toContain('42')
    await act(async () => releaseMonth(json({ period: 'month', revenue: money(100), funnel: { views: 200, contacts: 9 } })))
    expect(screen.getByText('Новые чаты').parentElement?.textContent).toContain('42')
    expect(screen.getByText('200')).toBeTruthy()
    delete analyticsReplies.year
    fireEvent.click(screen.getByRole('button', { name: 'Открыть анкету' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Вернуться из анкеты' }))
    expect(screen.getByRole('button', { name: 'Год', pressed: true })).toBeTruthy()
    await screen.findByText('Новые чаты')
    expect(reads.filter(path => path === '/vendor/analytics?period=year')).toHaveLength(2)
  })

  it('FR-051: показывает неизвестную сумму и отделяет просмотры от активности за период', async () => {
    analyticsAmountsKnown = false
    render(<MemoryRouter><VendorAnalytics /></MemoryRouter>)
    await screen.findByText('Сумма неизвестна')
    expect(screen.getByText('Активность за период')).toBeTruthy()
    expect(screen.getByText('Просмотры анкеты за всё время')).toBeTruthy()
    expect(screen.getByText('200')).toBeTruthy()
    expect(screen.getByText('Новые чаты').parentElement?.textContent).toContain('3')
    expect(screen.queryByText(/в заявку|6%/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Месяц' }))
    await waitFor(() => expect(screen.getByText('Новые чаты').parentElement?.textContent).toContain('0'))
    expect(screen.getByText('200')).toBeTruthy()
  })
  it('помечает неполный доход, включая нулевую известную сумму, и скрывает процент', async () => {
    render(<MemoryRouter><VendorAnalytics /></MemoryRouter>)
    await screen.findByText('Доход по известным суммам')
    expect(screen.getByText('Есть оплаты с неизвестной суммой')).toBeTruthy()
    expect(screen.getByText('Показаны только платежи, которыми пара поделилась с вами.')).toBeTruthy()
    expect(screen.queryByText('25%')).toBeNull()
  })

  it('сохраняет доход и процент при полных суммах', async () => {
    incomplete = false
    render(<MemoryRouter><VendorAnalytics /></MemoryRouter>)
    await screen.findByText('Доход')
    expect(screen.getByText('+25%')).toBeTruthy()
    expect(screen.queryByText('Есть оплаты с неизвестной суммой')).toBeNull()
  })

  it('предупреждает о неполноте итогов и конкретной сделки в списке', async () => {
    render(<MemoryRouter><VendorDeals /></MemoryRouter>)
    await screen.findByText('Пара проверки')
    expect(screen.getByText('Есть оплаты с неизвестной суммой. Итоги рассчитаны только по известным суммам.')).toBeTruthy()
    expect(screen.getByText('Есть оплаты с неизвестной суммой')).toBeTruthy()
  })

  it('читает историю своей сделки и показывает дату, способ, неизвестную сумму и отмену', async () => {
    history.push({ ...payment, id: 'p3', kind: 'refund', status: 'cancelled', paymentMethod: 'card', receipts: [] })
    dealPage()
    await screen.findByText('История платежей')
    await screen.findByText('Сумма не сохранена')
    expect(reads).toContain('/vendor/deals/d1/payments')
    expect(screen.getByText('Известные оплаты')).toBeTruthy()
    expect(screen.getByText('Числовой остаток их не учитывает.')).toBeTruthy()
    expect(screen.getByText(/29 сентября 2026.*Наличные/)).toBeTruthy()
    expect(screen.getByText(/Банковский перевод/)).toBeTruthy()
    expect(screen.getByText('Отметка отменена')).toBeTruthy()
    expect(screen.getByText('Возврат')).toBeTruthy()
  })

  it('скачивает подтверждение через vendor-scoped endpoint с данными файла сервера', async () => {
    const create = vi.fn<(blob: Blob) => string>(() => 'blob:vendor-receipt'), revoke = vi.fn()
    vi.stubGlobal('URL', class extends URL { static createObjectURL = create; static revokeObjectURL = revoke })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('чек.png')
      expect(this.isConnected).toBe(true)
    })
    dealPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Скачать чек.png' }))
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
    expect(reads).toContain('/vendor/deals/d1/payments/p1/receipts/r1/content')
    expect(create.mock.calls[0][0]).toMatchObject({ type: 'image/png', size: 8 })
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:vendor-receipt'), { timeout: 2000 })
  })

  it('показывает отказ скачивания и позволяет повторить запрос', async () => {
    receiptStatus = 404
    dealPage()
    const button = await screen.findByRole('button', { name: 'Скачать чек.png' })
    fireEvent.click(button)
    await screen.findByText('Файл не найден')
    expect(button.hasAttribute('disabled')).toBe(false)
    fireEvent.click(button)
    await waitFor(() => expect(reads.filter(x => x.endsWith('/receipts/r1/content'))).toHaveLength(2))
  })

  it('различает отказ истории и пустой ответ, повтор запрашивает свежие данные', async () => {
    historyStatus = 503; history = []
    dealPage()
    await screen.findByText('Сервер недоступен. Попробуйте позже')
    expect(screen.queryByText('Пара пока не поделилась платежами')).toBeNull()
    historyStatus = 200
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    await screen.findByText('Пара пока не поделилась платежами')
    expect(reads.filter(x => x === '/vendor/deals/d1/payments')).toHaveLength(2)
  })

  it('переводит новые предупреждения и историю на английский', async () => {
    setI18nLang('en')
    dealPage()
    await screen.findByText('Payment history')
    await screen.findByText('Amount not stored')
    expect(screen.getByText('Known payments')).toBeTruthy()
    expect(screen.getByText('There are payments with an unknown amount')).toBeTruthy()
    expect(screen.getByText('Only payments the couple shared with you are shown.')).toBeTruthy()
  })
})
