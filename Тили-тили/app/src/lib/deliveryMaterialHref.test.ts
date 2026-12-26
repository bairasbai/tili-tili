import { describe, expect, it } from 'vitest'
import { deliveryMaterialHref } from './deliveryMaterialHref'

describe('deliveryMaterialHref', () => {
  it.each([
    'https://example.invalid/private-material',
    'https://example.invalid/material?q=a%20b&sig=f%2B1',
    'https://example.invalid:8443/material',
    'https://example.invalid/' + 'a'.repeat(2048 - 'https://example.invalid/'.length),
  ])('returns valid HTTPS material %s', href => {
    expect(deliveryMaterialHref(href)).toBe(href)
  })

  it.each([
    null, undefined, 42, '', '/private-material', '//example.invalid/material',
    'http://example.invalid/material', 'https://', 'https://[invalid]/material',
    ' https://example.invalid/material', 'https://example.invalid/material ',
    'https://user@example.invalid/material', 'https://user:pass@example.invalid/material',
    'data:text/plain,synthetic', 'https://example.invalid/' + 'a'.repeat(2049 - 'https://example.invalid/'.length),
  ])('does not expose an invalid material link %s', value => {
    expect(deliveryMaterialHref(value)).toBeNull()
  })
})
