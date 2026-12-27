// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AlbumPhotoImage } from './AlbumPhotoImage'
import type { AlbumPhoto } from '@/lib/api/album'
import { t } from '@/lib/i18n'

afterEach(cleanup)
const photo = (url: string): AlbumPhoto => ({
  id: 'synthetic', url, managed: false, approved: true, createdAt: '2026-12-01T00:00:00Z',
})

describe('AlbumPhotoImage legacy preview', () => {
  it('preserves a valid legacy image and referrer policy without invoking the managed loader', () => {
    const url = 'https://album.example.invalid/photo.webp?sig=f%2B1'
    const load = vi.fn(async () => new Blob())
    render(<AlbumPhotoImage photo={photo(url)} load={load} alt="legacy" />)
    const image = screen.getByRole('img', { name: 'legacy' })
    expect(image.getAttribute('src')).toBe(url)
    expect(image.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(load).not.toHaveBeenCalled()
  })

  it('does not render an image for unsupported legacy input', () => {
    const load = vi.fn(async () => new Blob())
    render(<AlbumPhotoImage photo={photo('data:image/png;base64,AAAA')} load={load} alt="legacy" />)
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText(t('Кадр недоступен'))).toBeTruthy()
    expect(load).not.toHaveBeenCalled()
  })
})
