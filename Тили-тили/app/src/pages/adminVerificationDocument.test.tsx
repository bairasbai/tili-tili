// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { AdminVerification } from './Admin'

const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')

function signedIn() {
  localStorage.clear()
  localStorage.setItem('tt_onboarded', '1')
  localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'staff-access', refreshToken: 'staff-refresh' }))
}

function mockApi(card: Record<string, unknown>, delayedDocument?: Promise<Response>) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    if (url.endsWith('/admin/verifications/r1')) {
      return Promise.resolve(new Response(JSON.stringify(card), { headers: { 'content-type': 'application/json' } }))
    }
    if (url.endsWith('/admin/verifications/r1/document')) {
      return delayedDocument ?? Promise.resolve(new Response('private document', { headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="material.webp"',
      } }))
    }
    return Promise.resolve(new Response(JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }), {
      status: 404, headers: { 'content-type': 'application/json' },
    }))
  }))
  return calls
}

function openCard() {
  return render(<MemoryRouter initialEntries={['/admin/verifications/r1']}>
    <Routes><Route path="/admin/verifications/:requestId" element={<AdminVerification />} /></Routes>
  </MemoryRouter>)
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate)
  else Reflect.deleteProperty(URL, 'createObjectURL')
  if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke)
  else Reflect.deleteProperty(URL, 'revokeObjectURL')
})

describe('карточка верификации и защищённый документ', () => {
  it('скачивает managed-файл через Bearer API и не показывает исходную ссылку', async () => {
    signedIn()
    const calls = mockApi({
      id: 'r1', vendorId: 'v1', vendorName: 'Фото', vendorPublished: true, kind: 'company',
      fileUrl: 'https://storage.example/private', hasManagedDocument: true,
      status: 'pending', createdAt: '2026-12-01T00:00:00.000Z', checkedAt: null,
    })
    const createObjectURL = vi.fn(() => 'blob:managed-document')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })
    let downloadedAs: string | undefined
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloadedAs = this.download })

    const { container } = openCard()
    const button = await screen.findByRole('button', { name: 'Скачать документ' })
    expect(container.querySelector('a[href^="https://storage.example"]')).toBeNull()
    fireEvent.click(button)

    await waitFor(() => expect(downloadedAs).toBe('material.webp'))
    const call = calls.find(item => item.url.endsWith('/admin/verifications/r1/document'))
    expect(call?.init?.headers).toMatchObject({ authorization: 'Bearer staff-access' })
    expect(createObjectURL).toHaveBeenCalledOnce()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:managed-document')
  })

  it('не скачивает документ после ухода из карточки, пока ответ в пути', async () => {
    signedIn()
    let finish!: (value: Response) => void
    const response = new Promise<Response>(resolve => { finish = resolve })
    const calls = mockApi({ id: 'r1', vendorId: 'v1', vendorName: 'Фото', kind: 'company', hasManagedDocument: true }, response)
    const createObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    const card = openCard()
    fireEvent.click(await screen.findByRole('button', { name: 'Скачать документ' }))
    await waitFor(() => expect(calls.some(call => call.url.endsWith('/r1/document'))).toBe(true))
    card.unmount()
    await act(async () => { finish(new Response('private document')) })
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('оставляет историческую HTTPS-ссылку для старой заявки', async () => {
    signedIn()
    mockApi({
      id: 'r1', vendorId: 'v1', vendorName: 'Фото', vendorPublished: true, kind: 'company',
      fileUrl: 'https://legacy.example/document.pdf', status: 'pending',
      createdAt: '2026-12-01T00:00:00.000Z', checkedAt: null,
    })

    openCard()
    const link = await screen.findByRole('link', { name: 'Открыть документ в новой вкладке' })
    expect(link.getAttribute('href')).toBe('https://legacy.example/document.pdf')
    expect(screen.queryByRole('button', { name: 'Скачать документ' })).toBeNull()
  })
})
