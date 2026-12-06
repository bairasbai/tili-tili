// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { api, ApiError, saveTokens } from './client'

const credentials = (revision: number) => ({
  accessToken: `header.${btoa(JSON.stringify({ sub: 'account', sid: 'session', revision }))}.synthetic`,
  refreshToken: `refresh-${revision}`,
})
const timeout = { kind: 'timeout', code: 'timeout' }
const timeoutMs = 15_000

function unfinishedBody(status: number, signal?: AbortSignal | null) {
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(new TextEncoder().encode('{"id":'))
    signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true })
  } })
  return new Response(stream, { status, headers: { 'content-type': 'application/json' } })
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it.each([
  { status: 200, read: 'JSON', blob: false, auth: false },
  { status: 200, read: 'download', blob: true, auth: false },
  { status: 503, read: 'error JSON', blob: false, auth: false },
  { status: 401, read: 'original 401 disposal', blob: false, auth: true },
])('keeps the deadline through $read', async ({ status, blob, auth }) => {
  vi.useFakeTimers()
  if (auth) saveTokens(credentials(0))
  const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => unfinishedBody(status, init?.signal))
  vi.stubGlobal('fetch', fetcher)
  const pending = blob ? api.getBlob('/users/me', { auth }) : api.get('/users/me', { auth })
  const outcome = pending.catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(timeoutMs - 1)
  const signal = fetcher.mock.calls[0]?.[1]?.signal
  expect(signal?.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(signal?.aborted).toBe(true)
  expect(await outcome).toBeInstanceOf(ApiError)
  expect(await outcome).toMatchObject(timeout)
  expect(fetcher).toHaveBeenCalledTimes(1)
  if (auth) expect(JSON.parse(localStorage.getItem('tt_auth')!)).toEqual(credentials(0))
})

it.each(['refresh body', 'retry body'] as const)('applies the deadline to the %s after a drained 401', async stage => {
  vi.useFakeTimers()
  saveTokens(credentials(0))
  const renewed = credentials(1)
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/auth/refresh')) {
      return stage === 'refresh body' ? unfinishedBody(401, init?.signal) : Response.json(renewed)
    }
    if (new Headers(init?.headers).get('authorization') === `Bearer ${renewed.accessToken}`) return unfinishedBody(200, init?.signal)
    return Response.json({ error: { code: 'unauthorized' } }, { status: 401 })
  })
  vi.stubGlobal('fetch', fetcher)
  const outcome = api.get('/users/me').catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(timeoutMs)
  expect(await outcome).toMatchObject(timeout)
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual(stage === 'refresh body'
    ? ['/api/users/me', '/api/auth/refresh'] : ['/api/users/me', '/api/auth/refresh', '/api/users/me'])
  expect(JSON.parse(localStorage.getItem('tt_auth')!)).toEqual(stage === 'refresh body' ? credentials(0) : renewed)
})

it('preserves the external abort reason after the response headers and clears its timer', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const reason = new DOMException('Caller closed the view', 'AbortError')
  const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => unfinishedBody(503, init?.signal))
  vi.stubGlobal('fetch', fetcher)
  const outcome = api.get('/users/me', { auth: false, signal: controller.signal }).catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(0)
  controller.abort(reason)
  expect(await outcome).toBe(reason)
  expect(fetcher.mock.calls[0]?.[1]?.signal?.reason).toBe(reason)
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels one caller while the shared refresh remains available to another', async () => {
  vi.useFakeTimers()
  saveTokens(credentials(0))
  const renewed = credentials(1)
  let deliverRefresh!: (response: Response) => void
  const refresh = new Promise<Response>(resolve => { deliverRefresh = resolve })
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/auth/refresh')) return refresh
    if (new Headers(init?.headers).get('authorization') === `Bearer ${renewed.accessToken}`) return Response.json({ id: 'account' })
    return Response.json({ error: { code: 'unauthorized' } }, { status: 401 })
  })
  vi.stubGlobal('fetch', fetcher)
  const controller = new AbortController()
  const cancelled = api.get('/users/me', { signal: controller.signal }).catch((error: unknown) => error)
  const active = api.get('/users/me')
  await vi.advanceTimersByTimeAsync(0)
  expect(fetcher).toHaveBeenCalledTimes(3)
  controller.abort()
  expect(await cancelled).toBe(controller.signal.reason)
  deliverRefresh(Response.json(renewed))
  await expect(active).resolves.toEqual({ id: 'account' })
  expect(fetcher).toHaveBeenCalledTimes(4)
  await vi.advanceTimersByTimeAsync(timeoutMs)
  expect(fetcher.mock.calls.map(([, init]) => init?.signal?.aborted)).toEqual([true, false, false, false])
})

it('expires a caller during refresh without retrying it or cancelling another caller', async () => {
  vi.useFakeTimers()
  saveTokens(credentials(0))
  const renewed = credentials(1)
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input === '/api/auth/refresh') {
      await new Promise(resolve => setTimeout(resolve, 2_000))
      return Response.json(renewed)
    }
    if (new Headers(init?.headers).get('authorization') === `Bearer ${renewed.accessToken}`) {
      return Response.json([])
    }
    if (input === '/api/users/me') await new Promise(resolve => setTimeout(resolve, 14_000))
    return Response.json({ error: { code: 'unauthorized' } }, { status: 401 })
  })
  vi.stubGlobal('fetch', fetcher)
  const original = api.get('/users/me').catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(14_500)
  const other = api.get('/weddings')
  await vi.advanceTimersByTimeAsync(500)

  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  expect(await original).toMatchObject(timeout)
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual(['/api/users/me', '/api/auth/refresh', '/api/weddings'])
  expect(fetcher.mock.calls[1]?.[1]?.signal?.aborted).toBe(false)

  await vi.advanceTimersByTimeAsync(1_000)
  await expect(other).resolves.toEqual([])
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual(['/api/users/me', '/api/auth/refresh', '/api/weddings', '/api/weddings'])
  await vi.advanceTimersByTimeAsync(timeoutMs)
  expect(fetcher.mock.calls.map(([, init]) => init?.signal?.aborted)).toEqual([true, false, false, false])
  expect(vi.getTimerCount()).toBe(0)
})
