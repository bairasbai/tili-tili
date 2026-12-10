// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { api, ApiError, saveTokens, url } from './client'
import { OFFLINE_PROGRAM_KEY } from '../offlineAccess'

const deadlineMs = 15_000
const timeout = { kind: 'timeout', code: 'timeout' }
const credentials = (revision: number) => ({
  accessToken: `header.${btoa(JSON.stringify({ sub: 'account', sid: 'session', revision }))}.synthetic`,
  refreshToken: `refresh-${revision}`,
})
const openStreams = new Set<() => void>()

function watch<T>(pending: Promise<T>) {
  let result: { state: 'pending' } | { state: 'fulfilled'; value: T } | { state: 'rejected'; reason: unknown } =
    { state: 'pending' }
  void pending.then(value => { result = { state: 'fulfilled', value } }, (reason: unknown) => { result = { state: 'rejected', reason } })
  return () => result
}

function unfinishedBody(
  status: number, signal?: AbortSignal | null, headers: HeadersInit = { 'content-type': 'application/json' },
) {
  let complete: () => void = () => undefined
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder()
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort)
        openStreams.delete(release)
      }
      const fail = (reason: unknown) => { cleanup(); controller.error(reason) }
      const onAbort = () => fail(signal?.reason)
      const release = () => fail(new Error('Test released an unfinished response'))
      complete = () => {
        if (!openStreams.has(release)) return
        cleanup()
        controller.enqueue(encoder.encode('"account"}'))
        controller.close()
      }
      controller.enqueue(encoder.encode('{"id":'))
      openStreams.add(release)
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) onAbort()
    },
  })
  return { response: new Response(stream, { status, headers }), complete }
}

function delayedHeaders(delay: number, response: () => Response, signal?: AbortSignal | null): Promise<Response> {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort) }
    const abort = () => { cleanup(); reject(signal?.reason) }
    const timer = setTimeout(() => { cleanup(); resolve(response()) }, delay)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}

afterEach(async () => {
  for (const release of openStreams) release()
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it.each([
  { status: 200, read: 'JSON', contentType: 'application/json', blob: false, auth: false },
  { status: 200, read: 'download', contentType: 'application/octet-stream', blob: true, auth: false },
  { status: 200, read: 'unused body disposal', contentType: 'text/plain', blob: false, auth: false },
  { status: 503, read: 'error JSON', contentType: 'application/json', blob: false, auth: false },
  { status: 401, read: 'original 401 disposal', contentType: 'application/json', blob: false, auth: true },
])('keeps the deadline through $read', async ({ status, contentType, blob, auth }) => {
  vi.useFakeTimers()
  const initial = credentials(0)
  if (auth) saveTokens(initial)
  const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => unfinishedBody(
    status, init?.signal, { 'content-type': contentType },
  ).response)
  vi.stubGlobal('fetch', fetcher)
  const outcome = watch<unknown>(blob ? api.getBlob('/users/me', { auth }) : api.get('/users/me', { auth }))

  await vi.advanceTimersByTimeAsync(deadlineMs - 1)
  const signal = fetcher.mock.calls[0]?.[1]?.signal
  expect(signal?.aborted).toBe(false)
  expect(outcome()).toEqual({ state: 'pending' })
  await vi.advanceTimersByTimeAsync(1)

  expect(signal?.aborted).toBe(true)
  expect(outcome()).toMatchObject({ state: 'rejected', reason: timeout })
  expect(outcome()).toMatchObject({ reason: expect.any(ApiError) })
  expect(fetcher).toHaveBeenCalledTimes(1)
  if (auth) expect(JSON.parse(localStorage.getItem('tt_auth')!)).toEqual(initial)
  expect(vi.getTimerCount()).toBe(0)
})

it('counts time spent waiting for headers against a custom body deadline', async () => {
  vi.useFakeTimers()
  const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
    delayedHeaders(900, () => unfinishedBody(200, init?.signal).response, init?.signal))
  vi.stubGlobal('fetch', fetcher)
  const outcome = watch(api.get('/users/me', { auth: false, timeoutMs: 1_250 }))

  await vi.advanceTimersByTimeAsync(1_249)
  expect(outcome()).toEqual({ state: 'pending' })
  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)

  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  expect(outcome()).toMatchObject({ state: 'rejected', reason: timeout })
})

it('keeps an incomplete final 410 classified as a refusal, without refreshing', async () => {
  vi.useFakeTimers()
  const initial = credentials(0)
  saveTokens(initial)
  const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => unfinishedBody(410, init?.signal).response)
  vi.stubGlobal('fetch', fetcher)
  const path = url('/guest-vendor/{token}/timeline', { token: 'synthetic-link' })
  const outcome = watch(api.get(path, { auth: false }))

  await vi.advanceTimersByTimeAsync(deadlineMs)

  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false)
  expect(fetcher).toHaveBeenCalledTimes(1)
  const result = outcome()
  expect(result).toMatchObject({ state: 'rejected', reason: { kind: 'http', status: 410, isDown: false } })
  expect(JSON.parse(localStorage.getItem('tt_auth')!)).toEqual(initial)
})

it('invalidates the external cache if the namespace lookup runs past a final refusal deadline', async () => {
  vi.useFakeTimers()
  const digest = vi.fn(() => new Promise<ArrayBuffer>(() => {}))
  vi.stubGlobal('crypto', { subtle: { digest } })
  const external = { namespace: 'external:stored', program: { weddingId: 'external-wedding' } }
  const registered = { namespace: 'registered:stored', program: { weddingId: 'registered-wedding' } }
  localStorage.setItem(OFFLINE_PROGRAM_KEY, JSON.stringify({ schema: 1, entries: [external, registered] }))
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: 'gone' } }, { status: 410 })))
  const path = url('/guest-vendor/{token}/timeline', { token: 'synthetic-link' })
  const outcome = watch(api.get(path, { auth: false }))

  await vi.advanceTimersByTimeAsync(deadlineMs - 1)
  expect(digest).toHaveBeenCalledOnce()
  expect(outcome()).toEqual({ state: 'pending' })
  await vi.advanceTimersByTimeAsync(1)

  expect(outcome()).toMatchObject({ state: 'rejected', reason: { kind: 'http', status: 410, isDown: false } })
  expect(JSON.parse(localStorage.getItem(OFFLINE_PROGRAM_KEY)!)).toEqual({ schema: 1, entries: [registered] })
})

it.each(['refresh body', 'retry body'] as const)('applies the deadline to the %s after a drained 401', async stage => {
  vi.useFakeTimers()
  const initial = credentials(0)
  const renewed = credentials(1)
  saveTokens(initial)
  const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/auth/refresh')) {
      return Promise.resolve(stage === 'refresh body' ? unfinishedBody(401, init?.signal).response : Response.json(renewed))
    }
    if (new Headers(init?.headers).get('authorization') === `Bearer ${renewed.accessToken}`) {
      return Promise.resolve(unfinishedBody(200, init?.signal).response)
    }
    return delayedHeaders(4_000, () => Response.json({ error: { code: 'unauthorized' } }, { status: 401 }), init?.signal)
  })
  vi.stubGlobal('fetch', fetcher)
  // Give the refresh enough of the caller's budget to test its own independent deadline.
  const outcome = watch(api.get('/users/me', { timeoutMs: stage === 'refresh body' ? 25_000 : deadlineMs }))

  await vi.advanceTimersByTimeAsync(stage === 'refresh body' ? 4_000 + deadlineMs : deadlineMs)

  expect(outcome()).toMatchObject({ state: 'rejected', reason: timeout })
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual(stage === 'refresh body'
    ? ['/api/users/me', '/api/auth/refresh'] : ['/api/users/me', '/api/auth/refresh', '/api/users/me'])
  expect(JSON.parse(localStorage.getItem('tt_auth')!)).toEqual(stage === 'refresh body' ? initial : renewed)
})

it.each(['before headers', 'after headers'] as const)('preserves the external abort reason %s and clears its timer', async stage => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const reason = new DOMException('Caller closed the view', 'AbortError')
  const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => stage === 'before headers'
    ? delayedHeaders(5_000, () => Response.json({}), init?.signal)
    : Promise.resolve(unfinishedBody(503, init?.signal).response))
  vi.stubGlobal('fetch', fetcher)
  const outcome = watch(api.get('/users/me', { auth: false, signal: controller.signal }))
  await vi.advanceTimersByTimeAsync(0)
  controller.abort(reason)
  await vi.advanceTimersByTimeAsync(0)

  const result = outcome()
  expect(result.state).toBe('rejected')
  if (result.state === 'rejected') expect(result.reason).toBe(reason)
  expect(fetcher.mock.calls[0]?.[1]?.signal?.reason).toBe(reason)
  expect(vi.getTimerCount()).toBe(0)
})

it('returns the successful retry metadata with its complete snapshot', async () => {
  vi.useFakeTimers()
  const renewed = credentials(1)
  saveTokens(credentials(0))
  let finalBody: ReturnType<typeof unfinishedBody> | undefined
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/auth/refresh')) return Response.json(renewed, { headers: { etag: '"refresh"' } })
    if (new Headers(init?.headers).get('authorization') === `Bearer ${renewed.accessToken}`) {
      finalBody = unfinishedBody(200, init?.signal, { 'content-type': 'application/json', etag: '"retry"' })
      return finalBody.response
    }
    return Response.json({ error: { code: 'unauthorized' } }, { status: 401, headers: { etag: '"first"' } })
  })
  vi.stubGlobal('fetch', fetcher)
  const outcome = watch(api.getSnapshot('/users/me'))
  await vi.advanceTimersByTimeAsync(deadlineMs - 1)
  const pending = outcome()
  const liveTimers = vi.getTimerCount()
  finalBody?.complete()
  await vi.advanceTimersByTimeAsync(0)

  expect(pending).toEqual({ state: 'pending' })
  expect(liveTimers).toBe(1)
  const result = outcome()
  expect(result).toMatchObject({ state: 'fulfilled', value: { etag: '"retry"', data: { id: 'account' } } })
  if (result.state === 'fulfilled') expect(result.value.headers.get('etag')).toBe('"retry"')
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels one caller while the shared refresh remains available to another', async () => {
  vi.useFakeTimers()
  saveTokens(credentials(0))
  const renewed = credentials(1)
  const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/auth/refresh')) return delayedHeaders(1_000, () => Response.json(renewed), init?.signal)
    if (new Headers(init?.headers).get('authorization') === `Bearer ${renewed.accessToken}`) return Promise.resolve(Response.json({ id: 'account' }))
    return Promise.resolve(Response.json({ error: { code: 'unauthorized' } }, { status: 401 }))
  })
  vi.stubGlobal('fetch', fetcher)
  const controller = new AbortController()
  const cancelled = watch(api.get('/users/me', { signal: controller.signal }))
  const active = watch(api.get('/users/me'))
  await vi.advanceTimersByTimeAsync(0)
  const callsBeforeCancellation = fetcher.mock.calls.length
  controller.abort()
  await vi.advanceTimersByTimeAsync(0)
  const immediatelyCancelled = cancelled()
  const refreshRemainedActive = fetcher.mock.calls[2]?.[1]?.signal?.aborted
  await vi.advanceTimersByTimeAsync(1_000)

  expect(callsBeforeCancellation).toBe(3)
  expect(immediatelyCancelled).toEqual({ state: 'rejected', reason: controller.signal.reason })
  expect(refreshRemainedActive).toBe(false)
  expect(active()).toEqual({ state: 'fulfilled', value: { id: 'account' } })
  expect(fetcher).toHaveBeenCalledTimes(4)
  // jsdom delivers the storage event from saving renewed credentials on the next tick.
  await vi.advanceTimersByTimeAsync(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('expires a caller during refresh without retrying it or cancelling another caller', async () => {
  vi.useFakeTimers()
  saveTokens(credentials(0))
  const renewed = credentials(1)
  const unauthorized = () => Response.json({ error: { code: 'unauthorized' } }, { status: 401 })
  const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (input === '/api/auth/refresh') return delayedHeaders(2_000, () => Response.json(renewed), init?.signal)
    if (new Headers(init?.headers).get('authorization') === `Bearer ${renewed.accessToken}`) return Promise.resolve(Response.json([]))
    if (input === '/api/users/me') return delayedHeaders(14_000, unauthorized, init?.signal)
    return Promise.resolve(unauthorized())
  })
  vi.stubGlobal('fetch', fetcher)
  const original = watch(api.get('/users/me'))
  await vi.advanceTimersByTimeAsync(14_500)
  const other = watch(api.get('/weddings'))
  await vi.advanceTimersByTimeAsync(500)
  const originalAtDeadline = original()
  const refreshStillActive = fetcher.mock.calls[1]?.[1]?.signal?.aborted
  await vi.advanceTimersByTimeAsync(1_000)

  expect(originalAtDeadline).toMatchObject({ state: 'rejected', reason: timeout })
  expect(refreshStillActive).toBe(false)
  expect(other()).toEqual({ state: 'fulfilled', value: [] })
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual(['/api/users/me', '/api/auth/refresh', '/api/weddings', '/api/weddings'])
  await vi.advanceTimersByTimeAsync(1)
  expect(vi.getTimerCount()).toBe(0)
})
