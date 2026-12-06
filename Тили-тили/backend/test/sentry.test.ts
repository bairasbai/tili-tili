import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as Sentry from '@sentry/node'
import { buildApp } from '../src/app.js'
import { maskUrl } from '../src/redact.js'

/* Подменяется весь модуль: в ESM пространство имён неизменяемо, и
 * шпионить за отдельным экспортом нельзя. */
vi.mock('@sentry/node', () => ({
  init: vi.fn(),
  flush: vi.fn(async () => true),
  captureException: vi.fn(() => 'id'),
  nativeNodeFetchIntegration: vi.fn((options: object) => ({ name: 'NodeFetch', options })),
  withScope: vi.fn((fn: (scope: { setTag: () => void }) => void) => fn({ setTag: () => undefined })),
}))

/**
 * Отправка ошибок наружу.
 *
 * Sentry — чужой сервис, и в него уезжают адреса запросов. Гостевой токен
 * стоит в пути, токен живого канала — в строке запроса: то, что маскируется
 * в логе (ERR-0050), обязано маскироваться и здесь.
 */
const SECRET_A = 'a'.repeat(48)
const SECRET_R = 'b'.repeat(48)

const base = {
  env: 'test' as const,
  databaseUrl: null,
  redisUrl: null,
  corsOrigins: [],
  jwtAccessSecret: SECRET_A,
  jwtRefreshSecret: SECRET_R,
  policyVersion: '2026-09-02',
}

describe('отправка ошибок', () => {
  const sent = () => vi.mocked(Sentry.captureException).mock.calls.map((c) => c[0])

  beforeEach(() => {
    vi.mocked(Sentry.captureException).mockClear()
  })

  it('без DSN не отправляется ничего', async () => {
    const app = await buildApp({ ...base, sentryDsn: null }, [
      async (instance) => {
        instance.get('/падение', async () => {
          throw new Error('внутренняя поломка')
        })
      },
    ])
    await app.ready()
    try {
      const res = await app.inject({ method: 'GET', url: '/падение' })
      expect(res.statusCode).toBe(500)
      // Молчаливо «включённый» сбор ошибок хуже выключенного: на него надеются.
      expect(sent()).toHaveLength(0)
    } finally {
      await app.close()
    }
  })

  it('с DSN уходит только неожиданная ошибка, а не ответ приложения', async () => {
    const app = await buildApp({ ...base, sentryDsn: 'https://key@sentry.example/1' }, [
      async (instance) => {
        instance.get('/падение', async () => {
          throw new Error('внутренняя поломка')
        })
      },
    ])
    await app.ready()
    try {
      // 404 — это ответ приложения. Если слать такие, в панели будут
      // опечатки пользователей, и настоящее падение в них потеряется.
      await app.inject({ method: 'GET', url: '/нет-такого-адреса' })
      expect(sent()).toHaveLength(0)

      const res = await app.inject({ method: 'GET', url: '/падение' })
      expect(res.statusCode).toBe(500)
      expect(sent()).toHaveLength(1)
      expect((sent()[0] as Error).message).toBe('внутренняя поломка')

      // Тело ответа несёт идентификатор запроса — тот же, что в отчёте
      // и в логе: жалоба пользователя находится за один поиск.
      expect(res.json().error.message).toContain('Идентификатор запроса')
    } finally {
      await app.close()
    }
  })

  it('адрес в отчёте маскируется так же, как в логе', () => {
    // Проверяется та же функция, что стоит в beforeSend: две разные
    // маскировки разошлись бы на первой правке.
    expect(maskUrl('/gifts/AbCd-1234/g1/reserve')).toBe('/gifts/***/g1/reserve')
    expect(maskUrl('/chats/c1/ws?token=eyJhbGciOi')).toBe('/chats/c1/ws?token=***')
    expect(maskUrl('/admin/weddings/w1/deals?caseId=c1&reason=synthetic-private')).toBe('/admin/weddings/w1/deals?caseId=***&reason=***')
    expect(maskUrl('https://example.test/api/admin/weddings/w1?%72eason=synthetic-private&caseId=c1')).toBe('https://example.test/api/admin/weddings/w1?%72eason=***&caseId=***')
  })

  it('не включает телеграм-секреты в исходящие телеметрические события', async () => {
    const app = await buildApp({ ...base, sentryDsn: 'https://key@sentry.example/1' })
    await app.ready()
    try {
      const options = vi.mocked(Sentry.init).mock.lastCall![0]!
      const fakeToken = '123:synthetic-bot-token'
      const url = 'https://api.telegram.org/bot' + fakeToken + '/sendMessage'
      const breadcrumb = { category: 'http', data: { url } }
      const innocent = { category: 'http', data: { url: 'https://example.com/status' } }
      expect(options.beforeBreadcrumb?.(breadcrumb, {})).toBeNull()
      expect(options.beforeBreadcrumb?.(innocent, {})).toEqual(innocent)
      const resolved = typeof options.integrations === 'function' ? options.integrations([{ name: 'NodeFetch' }]) : []
      expect(resolved.map(integration => integration.name)).toEqual(['NodeFetch'])
      const ignored = vi.mocked(Sentry.nativeNodeFetchIntegration).mock.lastCall![0]!.ignoreOutgoingRequests!
      expect(ignored(url)).toBe(true)
      expect(ignored('https://api.telegram.org.example.com/' + fakeToken)).toBe(false)
      const event = await options.beforeSend?.({
        request: { headers: { 'X-Telegram-Bot-Api-Secret-Token': 'synthetic-secret', other: 'keep' } },
        breadcrumbs: [breadcrumb, { message: '/bot' + fakeToken + '/sendMessage' }, innocent],
      }, {})
      expect(event?.request?.headers).toEqual({ other: 'keep' })
      expect(event?.breadcrumbs).toEqual([innocent])
    } finally {
      await app.close()
    }
  })

  it('не отправляет Referer, push endpoint и секреты HTTP breadcrumbs', async () => {
    const app = await buildApp({ ...base, sentryDsn: 'https://key@sentry.example/1' })
    await app.ready()
    try {
      const options = vi.mocked(Sentry.init).mock.lastCall![0]!
      const push = { category: 'http', data: { url: 'https://fcm.googleapis.com/fcm/send/synthetic-secret' } }
      const local = { category: 'http', data: { url: '/users/me/push-subscriptions?%65ndpoint=synthetic-secret' } }
      expect(options.beforeBreadcrumb?.(push, {})).toBeNull()
      expect(options.beforeBreadcrumb?.(local, {})).toEqual({ category: 'http', data: { url: '/users/me/push-subscriptions?%65ndpoint=***' } })
      const event = await options.beforeSend?.({
        request: { url: 'https://app.example/i/synthetic-secret',
          headers: { Referer: 'https://app.example/join/synthetic-secret', Referrer: 'synthetic-secret', other: 'keep' } },
        breadcrumbs: [push, local],
      }, {})
      expect(event?.request?.url).toBe('https://app.example/i/***')
      expect(event?.request?.headers).toEqual({ other: 'keep' })
      expect(JSON.stringify(event)).not.toContain('synthetic-secret')
    } finally { await app.close() }
  })

})
