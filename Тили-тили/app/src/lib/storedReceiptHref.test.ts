import { describe, expect, it } from 'vitest'
import { storedReceiptHref } from './storedReceiptHref'

const prefix = 'https://lknpd.nalog.ru/api/v1/receipt/000000000000/'
describe('storedReceiptHref', () => {
  it.each([prefix + 'example/print', prefix + 'A-1/print/', prefix + 'a'.repeat(64) + '/print'])('preserves the stored receipt shape %s', href => {
    expect(storedReceiptHref(href)).toBe(href)
  })

  it.each([null, undefined, 42, '', 'http://lknpd.nalog.ru/api/v1/receipt/000000000000/example/print',
    'https://example.invalid/api/v1/receipt/000000000000/example/print',
    '/api/v1/receipt/000000000000/example/print', prefix + 'example',
    prefix + 'a'.repeat(65) + '/print', prefix + 'example/print?query=1',
    ' ' + prefix + 'example/print', prefix + 'example/print\n',
    prefix + 'example/other', 'https://lknpd.nalog.ru/api/v1/receipt/000/example/print',
  ])('does not expose a non-matching receipt link %s', value => {
    expect(storedReceiptHref(value)).toBeNull()
  })
})
