import { describe, expect, it } from 'vitest'
import { legacyAlbumImageUrl } from './legacyAlbumImageUrl'

describe('legacyAlbumImageUrl', () => {
  it.each([
    'https://album.example.invalid/photo.webp',
    'http://album.example.invalid/photo.jpg',
    'https://album.example.invalid/photo?q=a%20b&signature=f%2B1',
    'HTTPS://album.example.invalid/photo.jpg',
  ])('preserves valid legacy URL %s without normalization', value => {
    expect(legacyAlbumImageUrl(value)).toBe(value)
  })

  it.each([
    '', null, undefined, 42, '/album/photo', '//album.example.invalid/photo',
    'data:image/png;base64,AAAA', 'blob:https://album.example.invalid/synthetic',
    'file:///photo.jpg', 'https://', 'https:///album.example.invalid/photo', 'https://[invalid]/photo',
    ' https://album.example.invalid/photo', 'https://album.example.invalid/a b',
    'https://album.example.invalid/a\n', 'https://album.example.invalid/\u0000a',
    'https://album.example.invalid\\photo',
  ])('rejects non-HTTP(S) or malformed legacy input %s', value => {
    expect(legacyAlbumImageUrl(value)).toBeNull()
  })
})
