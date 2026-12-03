// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { VendorPortfolioVideos } from '@/components/VendorPortfolioVideos'
import { VendorVideoEditor } from '@/components/VendorVideoEditor'
import { parseVendorVideo, portfolioVideoItems, writableVendorVideoAddress } from './vendorVideo'

const youtube = 'https://www.youtube.com/watch?v=AbCdEf789_-&si=tracking-code'
const rutubeId = '1234567890abcdef1234567890abcdef'
const rutube = `https://rutube.ru/video/${rutubeId}/`
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear() })

it.each([
  [youtube, 'https://www.youtube-nocookie.com/embed/AbCdEf789_-'],
  ['https://youtu.be/AbCdEf789_-?t=40', 'https://www.youtube-nocookie.com/embed/AbCdEf789_-'],
  ['https://m.youtube.com/shorts/AbCdEf789_-', 'https://www.youtube-nocookie.com/embed/AbCdEf789_-'],
  [rutube, `https://rutube.ru/play/embed/${rutubeId}`],
  ['https://vkvideo.ru/video-123_456', 'https://vk.com/video_ext.php?oid=-123&id=456'],
  ['https://vk.com/video_ext.php?oid=-123&id=456&autoplay=1', 'https://vk.com/video_ext.php?oid=-123&id=456'],
  ['https://kinescope.io/6fb5cf82-16a4-4ee5-8b70-aeefddc368b3', 'https://kinescope.io/embed/6fb5cf82-16a4-4ee5-8b70-aeefddc368b3'],
  ['https://kinescope.io/embed/202589431', 'https://kinescope.io/embed/202589431'],
])('normalizes the allowed video provider for %s', (source, result) => {
  expect(parseVendorVideo(source)?.playerUrl).toBe(result)
})

it.each([
  'http://youtu.be/AbCdEf789_-', 'https://youtube.com.invalid.example/watch?v=AbCdEf789_-',
  'https://user@youtube.com/watch?v=AbCdEf789_-', 'https://youtube.com:444/watch?v=AbCdEf789_-',
  'https://youtube.com/other?v=AbCdEf789_-', 'https://youtu.be/AbCdEf789_-/profile', 'javascript:void(0)',
  'https://vk.com/video_ext.php?oid=-123&id=456&hash=private',
  `https://rutube.ru/play/embed/${rutubeId}/?p=private`, `https://rutube.ru/video/private/${rutubeId}/`,
  'https://www.youtube-nocookie.com/shorts/AbCdEf789_-', 'https://kinescope.io/pricing',
])('rejects inputs outside the public supported formats: %s', source => {
  expect(parseVendorVideo(source)).toBeNull()
})

it('uses only real video rows, avoiding duplicate players and invented durations', () => {
  const items = portfolioVideoItems([
    { kind: 'photo', url: rutube }, { kind: 'video', url: youtube, durationS: 73 },
    { kind: 'video', url: 'https://youtu.be/AbCdEf789_-' },
    { kind: 'video', url: 'https://kinescope.io/202589431' },
  ])
  expect(items.map(item => [item.provider, item.duration])).toEqual([['YouTube', 73], ['Kinescope', null]])
})

it('keeps the valid embed route for opening a Kinescope ID without a known public page format', () => {
  const source = 'https://kinescope.io/embed/ShortVideoId'
  expect(parseVendorVideo(source)).toMatchObject({ playerUrl: source, watchUrl: source })
})

it('opens one restricted player only on demand and removes it on collapse or replacement', () => {
  const view = render(<VendorPortfolioVideos media={[{ kind: 'video', url: youtube, durationS: 73 }, { kind: 'video', url: rutube }]} />)
  const region = within(screen.getByRole('region', { name: 'Видеопортфолио' }))
  expect(view.container.querySelectorAll('iframe')).toHaveLength(0)
  fireEvent.click(region.getByRole('button', { name: /Смотреть видео 1/ }))
  const player = region.getByTitle('Видео 1 · YouTube')
  expect(player.getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/AbCdEf789_-')
  expect(player.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin')
  expect(region.getByRole('link').getAttribute('href')).toBe('https://www.youtube.com/watch?v=AbCdEf789_-')
  fireEvent.click(region.getByRole('button', { name: /Смотреть видео 2/ }))
  expect(view.container.querySelectorAll('iframe')).toHaveLength(1)
  expect(region.getByTitle('Видео 2 · RUTUBE').getAttribute('src')).toBe(`https://rutube.ru/play/embed/${rutubeId}`)
  fireEvent.click(region.getByRole('button', { name: /Свернуть видео 2/ }))
  expect(view.container.querySelectorAll('iframe')).toHaveLength(0)
  view.rerender(<VendorPortfolioVideos media={[{ kind: 'photo', url: youtube }]} />)
  expect(screen.queryByRole('region', { name: 'Видеопортфолио' })).toBeNull()
})

it('requires a new click if a removed video reappears in a later portfolio response', () => {
  const view = render(<VendorPortfolioVideos media={[{ kind: 'video', url: youtube }]} />)
  fireEvent.click(screen.getByRole('button', { name: /Смотреть видео 1/ }))
  expect(view.container.querySelectorAll('iframe')).toHaveLength(1)
  view.rerender(<VendorPortfolioVideos media={[{ kind: 'video', url: rutube }]} />)
  view.rerender(<VendorPortfolioVideos media={[{ kind: 'video', url: youtube }]} />)
  expect(screen.getByRole('button', { name: /Смотреть видео 1/ })).toBeTruthy()
  expect(view.container.querySelectorAll('iframe')).toHaveLength(0)
})

it('publishes normalized provider links and refuses addresses with a key or token', () => {
  expect(writableVendorVideoAddress(youtube)).toBe('https://www.youtube.com/watch?v=AbCdEf789_-')
  expect(writableVendorVideoAddress('https://kinescope.io/6fb5cf82-16a4-4ee5-8b70-aeefddc368b3')).toBe('https://kinescope.io/embed/6fb5cf82-16a4-4ee5-8b70-aeefddc368b3')
  for (const key of ['apiKey', 'authToken', 'sessionToken', 'jwt', 'private', 'X-Goog-Signature']) {
    expect(writableVendorVideoAddress(`${youtube}&${key}=fixture`)).toBeNull()
  }
})

it('adds only the normalized address and confirms before removing it from the owner list', async () => {
  const row = { id: 'bda9239f-dcbb-4bd8-836d-3f22e0eb52c9', url: 'https://www.youtube.com/watch?v=AbCdEf789_-', durationS: 35 }
  const endpoint = '/vendor/profile/videos'
  let items: typeof row[] = []
  const transport = vi.fn(async (_input: RequestInfo | URL, options?: RequestInit) => {
    if (options?.method === 'DELETE') { items = []; return new Response(null, { status: 204 }) }
    if (options?.method === 'POST') items = [row]
    return Response.json(options?.method === 'POST' ? row : items)
  })
  localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'fixture', refreshToken: 'fixture' }))
  vi.stubGlobal('fetch', transport)
  render(<VendorVideoEditor profileId="v1" confirmed published={false} blocked={false} />)
  const field = await screen.findByRole('textbox', { name: 'Ссылка на видео' })
  fireEvent.change(field, { target: { value: `${youtube}&apiKey=fixture` } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Длительность видео в секундах' }), { target: { value: '35' } })
  fireEvent.click(screen.getByRole('button', { name: 'Добавить видео' }))
  expect(field.getAttribute('aria-invalid')).toBe('true')
  expect(transport.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false)
  fireEvent.change(field, { target: { value: youtube } })
  fireEvent.click(screen.getByRole('button', { name: 'Добавить видео' }))
  const remove = await screen.findByRole('button', { name: 'Удалить видео 1' })
  const posted = transport.mock.calls.find(([, options]) => options?.method === 'POST')
  expect(String(posted?.[0])).toContain(endpoint)
  expect(JSON.parse(String(posted?.[1]?.body))).toEqual({ url: row.url, durationS: 35 })
  fireEvent.click(remove)
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Отмена' }))
  expect(transport.mock.calls.some(([, options]) => options?.method === 'DELETE')).toBe(false)
  fireEvent.click(remove)
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Удалить видео' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Удалить видео 1' })).toBeNull())
  expect(transport.mock.calls.filter(([, options]) => options?.method === 'DELETE').map(([input]) => String(input))).toEqual([`/api${endpoint}/${row.id}`])
})
