import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './client'
import { downloadVerificationDocument } from './adminVerificationDocument'

const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')

afterEach(() => {
  if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate)
  else Reflect.deleteProperty(URL, 'createObjectURL')
  if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke)
  else Reflect.deleteProperty(URL, 'revokeObjectURL')
  document.body.replaceChildren()
})

describe('скачивание документа верификации сотрудником', () => {
  it('использует Bearer blob-клиент, безопасное имя из Content-Disposition и отзывает object URL', async () => {
    const blob = new Blob(['private document'], { type: 'application/octet-stream' })
    let requestedPath = ''
    const getBlob = vi.spyOn(api, 'getBlob').mockImplementation((path, options) => {
      requestedPath = String(path)
      options?.onResponse?.(new Response(null, { headers: { 'Content-Disposition': 'attachment; filename="material.pdf"' } }))
      return Promise.resolve(blob)
    })
    const createObjectURL = vi.fn(() => 'blob:verification-document')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })
    let downloadedAs: string | undefined
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloadedAs = this.download })

    await downloadVerificationDocument('request id/with spaces')

    expect(requestedPath).toBe('/admin/verifications/request%20id%2Fwith%20spaces/document')
    expect(getBlob).toHaveBeenCalledOnce()
    expect(downloadedAs).toBe('material.pdf')
    expect(createObjectURL).toHaveBeenCalledWith(blob)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:verification-document')
    expect(document.querySelector('a[download]')).toBeNull()
  })

  it('игнорирует неподтверждённое имя и отзывает object URL при ошибке загрузки', async () => {
    const blob = new Blob(['private document'], { type: 'application/octet-stream' })
    vi.spyOn(api, 'getBlob').mockImplementation((_path, options) => {
      options?.onResponse?.(new Response(null, { headers: { 'Content-Disposition': 'attachment; filename="../../secret.pdf"' } }))
      return Promise.resolve(blob)
    })
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:verification-document' })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })
    let downloadedAs: string | undefined
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloadedAs = this.download
      throw new Error('synthetic download failure')
    })

    await expect(downloadVerificationDocument('request-id')).rejects.toThrow('synthetic download failure')

    expect(downloadedAs).toBe('verification-document')
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:verification-document')
    expect(document.querySelector('a[download]')).toBeNull()
  })
})
