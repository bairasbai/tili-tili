import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ServicePlans } from './ServicePlans'
import { ManualServiceReview } from './ManualServiceReview'
import { AdminServicePlans } from '@/pages/AdminServicePlans'

const link = 'https://www.sberbank.com/sms/pbpn?requisiteNumber=79990000000'
const fakeJpeg = '/9gg/9k='
const targetId = '8150f76a-1297-4edc-91da-a88f23d11125'
const orderId = '98b0f399-423f-42a0-9e9e-41bb01060d55'

function openPlans(vendor: boolean, data: object, order?: object, plans: object[] = [], target: string | null = targetId) {
  const fetch = vi.fn(async (input: string) => {
    if (input.endsWith('/users/me/service-plans')) return Response.json({ plans })
    if (input.includes('/report-transfer')) return Response.json(order)
    if (input.includes('/manual/')) return Response.json({ active: false, orders: order ? [order] : [] })
    return Response.json(data)
  })
  vi.stubGlobal('fetch', fetch)
  const { container } = render(<MemoryRouter>
    <ServicePlans vendor={vendor} targetId={target} assertOrigin={() => {}} />
  </MemoryRouter>)
  const details = container.querySelector('details')!
  details.open = true
  fireEvent(details, new Event('toggle'))
  return fetch
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Manual payment review', () => {
  it.each([false, true])('confirms a delivered receipt with copy preference %s', async saveReceiptCopy => {
    const receipt = 'https://lknpd.nalog.ru/api/v1/receipt/123456789012/test-copy/print'
    const order = { id: orderId, code: 'wedding', amount: 29900, state: 'pending',
      manual: { saveReceiptCopy, submittedAt: '2026-11-20T10:00:00Z', receiptUrl: null } }
    let confirmed = false
    const fetch = vi.fn(async (...call: [input: string, options?: RequestInit]) => {
      if (call[0].endsWith('/confirm')) {
        confirmed = true
        return Response.json({ order: { ...order, state: 'paid' } })
      }
      const focused = new URL(call[0], 'https://example.invalid').searchParams.get('orderId')
      const projected = confirmed ? { ...order, state: 'paid' } : order
      return Response.json({ reviews: focused === orderId
        ? [{ order: projected, receiptEmail: 'buyer@example.invalid', receiptInn: null }] : [] })
    })
    vi.stubGlobal('fetch', fetch)
    render(<MemoryRouter initialEntries={['/admin/service-plans?manualOrder=' + orderId]}>
      <ManualServiceReview assertOrigin={() => {}} />
    </MemoryRouter>)
    const confirm = await screen.findByRole('button', {
      name: 'Подтвердить оплату и открыть доступ', description: 'Номер заказа · ' + orderId + ' · 299 ₽',
    })
    expect((confirm as HTMLButtonElement).disabled).toBe(true)
    const received = screen.getByLabelText('Полученная сумма в рублях')
    fireEvent.change(received, { target: { value: '298' } })
    expect(screen.getByRole('alert').textContent).toContain('Сумма перевода отличается от суммы заказа · 299 ₽')
    fireEvent.change(screen.getByLabelText('Номер операции в Сбере'), { target: { value: 'TEST123' } })
    fireEvent.change(screen.getByLabelText('Дата и время поступления по времени устройства'), {
      target: { value: '2026-11-20T12:00' },
    })
    const receiptInput = screen.queryByLabelText('Ссылка на выданный чек из «Моего налога»')
    if (saveReceiptCopy) {
      expect(receiptInput).not.toBeNull()
      expect(screen.getByText('Для запрошенной копии укажите ссылку на выданный чек.')).toBeTruthy()
      fireEvent.change(receiptInput!, { target: { value: receipt } })
    } else {
      expect(receiptInput).toBeNull()
    }
    fireEvent.click(screen.getByRole('checkbox', { name: 'Чек выдан клиенту' }))
    expect((confirm as HTMLButtonElement).disabled).toBe(true)
    expect(fetch.mock.calls.some(([input]) => input.endsWith('/confirm'))).toBe(false)
    fireEvent.change(received, { target: { value: '299' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(confirm)
    await waitFor(() => expect(fetch.mock.calls.some(([input]) => input.endsWith('/confirm'))).toBe(true))
    const request = fetch.mock.calls.find(([input]) => input.endsWith('/confirm'))?.[1]
    expect(JSON.parse(String(request?.body))).toMatchObject({ amount: 29900, receiptDelivered: true })
    expect(JSON.parse(String(request?.body)).receiptUrl).toBe(saveReceiptCopy ? receipt : undefined)
    await screen.findByText(/Оплата подтверждена/)
  })

  it('возвращает к нужному заказу после чтения очереди', async () => {
    const review = (id: string) => ({ order: { id, code: 'wedding', amount: 29900, state: 'pending',
      manual: { saveReceiptCopy: false, submittedAt: null, receiptUrl: null } } })
    const fetch = vi.fn(async (input: string, options?: RequestInit) => {
      if (options?.method !== 'GET') throw new Error('Только чтение')
      const focused = new URL(input, 'https://example.invalid').searchParams.get('orderId')
      return Response.json({ reviews: focused === orderId ? [review(orderId)] : [review(targetId), review(orderId)] })
    })
    vi.stubGlobal('fetch', fetch)
    render(<MemoryRouter initialEntries={['/admin/service-plans?manualOrder=' + orderId]}>
      <ManualServiceReview assertOrigin={() => {}} />
    </MemoryRouter>)
    await screen.findByText('Номер заказа · ' + orderId)
    const back = screen.getByRole('button', { name: 'К очереди оплат' })
    back.focus()
    fireEvent.click(back)
    await waitFor(() => expect(document.activeElement?.getAttribute('data-manual-order')).toBe(orderId))
    expect(screen.getByText('Номер заказа · ' + targetId)).toBeTruthy()
    expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(['GET', 'GET'])
  })
})

describe('Тарифы администратора', () => {
  const denied = 'У вас нет доступа к управлению тарифами'
  const forbidden = () => Response.json({ error: { code: 'forbidden', message: denied } }, { status: 403 })

  function openCatalog(plans: object[]) {
    const fetch = vi.fn(async (input: string, options?: RequestInit) => {
      if (options?.method !== 'GET') throw new Error('Только чтение')
      return Response.json(input.includes('/manual-orders') ? { reviews: [] } : { plans })
    })
    vi.stubGlobal('fetch', fetch)
    render(<MemoryRouter initialEntries={['/admin/service-plans']}><AdminServicePlans /></MemoryRouter>)
    return fetch
  }

  it('различает пустую очередь и отсутствие тарифов', async () => {
    openCatalog([])
    await screen.findByText('Открытых заказов на перевод нет')
    await screen.findByText('Тарифов пока нет')
    expect(screen.getByRole('heading', { name: 'Оплаты к проверке' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Цены тарифов' })).toBeTruthy()
  })

  it('показывает один отказ по прямой ссылке и не читает очередь', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => forbidden())
    vi.stubGlobal('fetch', fetch)
    render(<MemoryRouter initialEntries={['/admin/service-plans?manualOrder=' + orderId]}>
      <AdminServicePlans />
    </MemoryRouter>)
    expect((await screen.findByRole('alert')).textContent).toBe(denied)
    expect(screen.queryByRole('heading', { name: 'Оплаты к проверке' })).toBeNull()
    expect(fetch.mock.calls.map(([input]) => input)).toEqual(['/api/admin/service-plans'])
  })

  it('после отказа очереди при обновлении скрывает обе части управления', async () => {
    let revoked = false
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.includes('/manual-orders')) return revoked ? forbidden() : Response.json({ reviews: [] })
      return Response.json({ plans: [] })
    }))
    render(<MemoryRouter initialEntries={['/admin/service-plans']}><AdminServicePlans /></MemoryRouter>)
    await screen.findByText('Открытых заказов на перевод нет')
    revoked = true
    fireEvent.click(screen.getByRole('button', { name: 'Обновить статус' }))
    expect((await screen.findByRole('alert')).textContent).toBe(denied)
    expect(screen.queryByRole('heading', { name: 'Оплаты к проверке' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Цены тарифов' })).toBeNull()
  })

  it('сохраняет заказ по прямой ссылке, пока каталог восстанавливается после ошибки', async () => {
    let unavailable = true
    const fetch = vi.fn(async (input: string) => {
      if (input.includes('/manual-orders')) {
        return Response.json({ reviews: [{ order: { id: orderId, code: 'wedding', amount: 29900,
          state: 'pending', manual: { saveReceiptCopy: false, submittedAt: null, receiptUrl: null } } }] })
      }
      return unavailable ? Response.json({}, { status: 500 }) : Response.json({ plans: [] })
    })
    vi.stubGlobal('fetch', fetch)
    render(<MemoryRouter initialEntries={['/admin/service-plans?manualOrder=' + orderId]}>
      <AdminServicePlans />
    </MemoryRouter>)
    const order = await screen.findByText('Номер заказа · ' + orderId)
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeTruthy()
    unavailable = false
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    await screen.findByText('Тарифов пока нет')
    expect(screen.getByText('Номер заказа · ' + orderId)).toBe(order)
    expect(fetch.mock.calls.map(([input]) => input)).toEqual([
      '/api/admin/service-plans', '/api/admin/service-plans/manual-orders?orderId=' + orderId, '/api/admin/service-plans',
    ])
  })

  it('показывает действующую и будущую цены и не отправляет прошедшую дату', async () => {
    const active = { id: 'active', amount: 29900, currency: 'RUB', publishedBy: null,
      effectiveAt: '2026-08-01T06:00:00Z', publishedAt: '2026-07-31T06:00:00Z' }
    const fetch = openCatalog([{ code: 'wedding', activeVersionId: 'active', scheduledVersionId: 'next',
      latestVersionId: 'next', history: [
        { ...active, id: 'next', amount: 49999, effectiveAt: '2099-01-01T06:00:00Z', publishedBy: targetId }, active,
      ] }])
    const current = await screen.findByText('Действующая цена')
    expect(current.nextElementSibling?.textContent).toBe('299 ₽')
    expect(screen.getByText('Запланированная цена').nextElementSibling?.textContent).toBe('499,99 ₽')
    fireEvent.click(screen.getByText('Последние публикации'))
    expect(screen.getAllByText(/^Опубликовано ·/)).toHaveLength(2)
    expect(screen.getByText('Автор · ' + targetId)).toBeTruthy()
    expect(screen.getByText('Автор · Профиль автора недоступен')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Применить цену сейчас' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Новая цена в рублях'), { target: { value: '400' } })
    fireEvent.change(screen.getByLabelText('Дата начала по времени устройства'), { target: { value: '2001-01-01T10:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Запланировать цену' }))
    expect(screen.getByRole('alert').textContent).toBe('Укажите будущую дату или опубликуйте сейчас')
    expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(['GET', 'GET'])
  })
})

describe('Temporary Sber QR on service plans', () => {
  it.each([false, true])('shows the configured link and JPEG for vendor=%s', async vendor => {
    const code = vendor ? 'vendor_month' : 'wedding'
    const fetch = openPlans(vendor, {
      plans: [{ code, price: { amount: 29900 }, checkoutAvailable: true }],
      manualCheckoutAvailable: true,
    }, { id: orderId, code, amount: 29900, state: 'pending',
      manual: { saveReceiptCopy: false, submittedAt: null, transfer: { url: link, qrJpegBase64: fakeJpeg } } })
    const paymentLink = await screen.findByRole('link', { name: 'Открыть ссылку Сбера' })
    expect(paymentLink.getAttribute('href')).toBe(link)
    expect(paymentLink.getAttribute('rel')).toBe('noopener noreferrer')
    const offers = fetch.mock.calls.map(([input]) => input).filter(input => input.includes('/service-plan-offers'))
    expect(offers).toHaveLength(1)
    expect(offers[0]?.endsWith('/service-plan-offers?view=' + code)).toBe(true)
    expect(screen.getByRole('img', { name: 'QR для перевода в Сбере' }).getAttribute('src')).toBe('data:image/jpeg;base64,' + fakeJpeg)
    expect(screen.getByText(orderId, { exact: false })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Я оплатил' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Перейти к оплате' })).toBeNull()
  })
  it('offers the receipt preference before showing the bank link', async () => {
    openPlans(false, {
      plans: [{ code: 'wedding', price: { amount: 29900 }, checkoutAvailable: true,
        checkoutTerms: { text: 'Чек будет отправлен на почту' } }],
      manualCheckoutAvailable: true,
    })
    const preference = await screen.findByRole('checkbox', { name: 'Сохранить копию чека в «Тили-тили»' })
    expect((preference as HTMLInputElement).checked).toBe(false)
    fireEvent.click(preference)
    expect((preference as HTMLInputElement).checked).toBe(true)
    expect(screen.queryByRole('link', { name: 'Открыть ссылку Сбера' })).toBeNull()
  })
  it('hides the transfer block when disabled', async () => {
    openPlans(false, { plans: [] })
    await screen.findByText('Тарифы пока недоступны.')
    expect(screen.queryByRole('link', { name: 'Открыть ссылку Сбера' })).toBeNull()
  })
})

it('does not read commercial offers before a target is confirmed', async () => {
  const fetch = openPlans(false, { plans: [] }, undefined, [], null)
  await screen.findByText('Тарифы пока недоступны.')
  expect(fetch.mock.calls.some(([input]) => input.includes('/service-plan-offers'))).toBe(false)
})

it.each([false, true])('preserves configured informational plans with checkout availability %s', async checkoutAvailable => {
  const informational = ['Условия первой свадьбы', 'Условия второй свадьбы'].map((title, index) => ({
    id: 'info-' + index, audience: 'couple', title, price: { amount: 12500, currency: 'RUB' },
    periodDays: 30, limits: ['Тестовый лимит'], expiryTerms: 'Чтение', refundTerms: 'Порядок возврата',
  }))
  openPlans(false, { plans: [{ code: 'wedding', price: { amount: 29900 }, checkoutAvailable }],
    manualCheckoutAvailable: checkoutAvailable }, undefined, informational)
  for (const plan of informational) await screen.findByRole('heading', { name: plan.title })
  expect(screen.getAllByText('Порядок возврата')).toHaveLength(2)
  if (checkoutAvailable) {
    expect(await screen.findByText('299 ₽')).toBeTruthy()
    expect(screen.queryByText('Оплата тарифов пока недоступна.')).toBeNull()
  } else {
    expect(screen.getByText('Оплата тарифов пока недоступна.')).toBeTruthy()
    expect(screen.queryByText('299 ₽')).toBeNull()
  }
})

it('keeps a pending manual order accessible while its commercial offer is unavailable', async () => {
  openPlans(false, { plans: [{ code: 'wedding', price: { amount: 29900 }, checkoutAvailable: false }] },
    { id: orderId, code: 'wedding', amount: 29900, state: 'pending',
    manual: { saveReceiptCopy: true, submittedAt: '2026-11-20T10:00:00Z' } })
  expect(await screen.findByText('Проверяем перевод')).toBeTruthy()
  expect(screen.queryByRole('checkbox', { name: 'Сохранить копию чека в «Тили-тили»' })).toBeNull()
})
