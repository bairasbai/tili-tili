import { expect, it } from 'vitest'
import { sharePreviewImageTags } from '../../build/sharePreviewImage'

it('uses the same fixed public icon for both preview formats', () => {
  const tags = sharePreviewImageTags('https://tili-preview.example/')
  expect(tags).toContain('property="og:image" content="https://tili-preview.example/icon-512.png"')
  expect(tags).toContain('name="twitter:image" content="https://tili-preview.example/icon-512.png"')
  expect(tags.match(/https:\/\/tili-preview\.example\/icon-512\.png/g)).toHaveLength(2)
})

it('leaves the preview text-only when the build has no public origin', () => {
  expect(sharePreviewImageTags(undefined)).toBe('')
  expect(sharePreviewImageTags(' ')).toBe('')
})

it.each([
  'http://tili-preview.example',
  'https://name:password@tili-preview.example',
  'https://tili-preview.example/private',
  'https://tili-preview.example/private/..',
  'https://tili-preview.example/?token=demo',
  'https://tili-preview.example/#guest',
  'https://a"b.example',
])('rejects an invalid preview origin %s', origin => {
  expect(() => sharePreviewImageTags(origin)).toThrow('VITE_PUBLIC_WEB_ORIGIN')
})
