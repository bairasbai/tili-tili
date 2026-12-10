// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AdminSafeDealActivation } from './AdminSafeDealActivation'
import { AdminSafeDeals } from '@/pages/AdminSafeDeals'
import type { SafeDealActivation } from '@/lib/api/adminSafeDealActivation'
import { saveTokens } from '@/lib/api/client'
import { setI18nLang } from '@/lib/i18n'

const queue = '/admin/safe-deals'
const path = queue + '/activation'
const disconnected: SafeDealActivation = {
  mode: 'unconfigured', status: 'unconfigured', acceptingNew: false, canManage: true, revision: 0,
}
const verified: SafeDealActivation = {
  mode: 'sandbox', status: 'verified', acceptingNew: false, canManage: true, revision: 7,
}
const secretLike = 'private_value_from_provider'
const denial = { error: { code: 'denied', message: secretLike } }

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

function serve(get: () => Response, post: (route: string, body: unknown) => Response = () => json(denial, 503)) {
  const writes: { route: string; body: unknown }[] = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const [route = ''] = String(input).replace(/^\/api/, '').split('?')
    if (route === queue) return Promise.resolve(json(denial, 503))
    if (route === path && init?.method === 'GET') return Promise.resolve(get())
    if ([path, path + '/verify'].includes(route) && init?.method === 'POST') {
      const body: unknown = JSON.parse(String(init.body))
      writes.push({ route, body })
      return Promise.resolve(post(route, body))
    }
    return Promise.resolve(json(denial, 404))
  }))
  return writes
}

const toggle = 'Включить приём новых сделок'
const sandboxConfirm = 'Подтвердить приём тестовых сделок'
const liveConfirm = 'Подтвердить приём реальных сделок'
const verify = 'Проверить подключение'
const stop = 'Остановить приём новых сделок'

beforeEach(() => {
  setI18nLang('ru')
  saveTokens({ accessToken: 'activation-fixture', refreshToken: 'activation-refresh-fixture' })
})
afterEach(() => { cleanup(); saveTokens(null); vi.unstubAllGlobals(); setI18nLang('ru') })

it('показывает состояние неподключённого провайдера при недоступной очереди', async () => {
  const calls = serve(() => json(disconnected))
  render(<MemoryRouter initialEntries={[queue]}><AdminSafeDeals /></MemoryRouter>)
  const panel = screen.getByRole('region', { name: 'Приём новых безопасных сделок' })
  await within(panel).findByText('Провайдер не подключён')
  await screen.findByText('Песочница безопасных сделок недоступна')
  expect(within(panel).queryByRole('button', { name: verify })).toBeNull()
  expect(within(panel).queryByRole('button', { name: toggle })).toBeNull()
  expect(calls).toEqual([])
})

it('проверяет подключение отдельно и включает песочницу после подтверждения режима', async () => {
  const calls = serve(
    () => json({ ...verified, status: 'configured', revision: 6 }),
    route => json(route.endsWith('/verify') ? verified : { ...verified, acceptingNew: true, revision: 8 }),
  )
  render(<AdminSafeDealActivation />)
  const check = await screen.findByRole('button', { name: verify })
  expect(screen.queryByRole('button', { name: toggle })).toBeNull()
  fireEvent.click(check)
  fireEvent.click(await screen.findByRole('button', { name: toggle }))
  expect(screen.getByText('Включится приём новых тестовых безопасных сделок в песочнице.')).toBeTruthy()
  expect(calls).toEqual([{ route: path + '/verify', body: {} }])
  fireEvent.click(screen.getByRole('button', { name: sandboxConfirm }))
  await screen.findByText('Принимаются')
  expect(calls[1]).toEqual({ route: path, body: { enabled: true, expectedRevision: 7 } })
})

it('называет реальные расчёты до подтверждения и отправляет команду только после него', async () => {
  const live = { ...verified, mode: 'live' }
  const calls = serve(() => json(live), () => json({ ...live, acceptingNew: true, revision: 8 }))
  render(<AdminSafeDealActivation />)
  fireEvent.click(await screen.findByRole('button', { name: toggle }))
  expect(screen.getByText('Включится приём новых безопасных сделок с реальными расчётами через ЮKassa.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: sandboxConfirm })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: toggle }))
  expect(calls).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: toggle }))
  fireEvent.click(screen.getByRole('button', { name: liveConfirm }))
  await screen.findByText('Принимаются')
  expect(calls).toEqual([{ route: path, body: { enabled: true, expectedRevision: 7 } }])
})

it('разрешает остановить новые сделки при недоступном провайдере', async () => {
  const active = { ...verified, status: 'unreachable', acceptingNew: true }
  const calls = serve(() => json(active), () => json({ ...active, acceptingNew: false, revision: 8 }))
  render(<AdminSafeDealActivation />)
  const button = await screen.findByRole('button', { name: stop })
  expect(screen.getByText('Отключение остановит приём новых сделок. Операции по текущим сделкам останутся доступны.')).toBeTruthy()
  fireEvent.click(button)
  await screen.findByText('Приостановлены')
  expect(calls).toEqual([{ route: path, body: { enabled: false, expectedRevision: 7 } }])
})

it('скрывает команды для сотрудника без права управления', async () => {
  const calls = serve(() => json({ ...verified, acceptingNew: true, canManage: false }))
  render(<AdminSafeDealActivation />)
  await screen.findByText('Принимаются')
  for (const name of [toggle, verify, stop]) expect(screen.queryByRole('button', { name })).toBeNull()
  expect(calls).toEqual([])
})

it('перечитывает 409 без автоматического повтора или переноса подтверждения в реальный режим', async () => {
  let current = verified
  const calls = serve(() => json(current), () => {
    current = { ...verified, mode: 'live', revision: 8 }
    return json(denial, 409)
  })
  render(<AdminSafeDealActivation />)
  fireEvent.click(await screen.findByRole('button', { name: toggle }))
  fireEvent.click(screen.getByRole('button', { name: sandboxConfirm }))
  await screen.findByText('Реальные расчёты')
  expect(screen.getByRole('alert').textContent).toContain('Настройки изменились.')
  expect(screen.queryByRole('button', { name: liveConfirm })).toBeNull()
  expect(screen.queryByText(secretLike)).toBeNull()
  expect(calls).toEqual([{ route: path, body: { enabled: true, expectedRevision: 7 } }])
})

it.each([403, 503])('скрывает состояние и детали ошибки чтения (%s)', async status => {
  const calls = serve(() => json(denial, status))
  render(<AdminSafeDealActivation />)
  expect((await screen.findByRole('alert')).textContent).toContain(status === 403
    ? 'Настройки приёма доступны сотрудникам платформы' : 'Состояние приёма сделок недоступно')
  expect(screen.queryByText('Режим платёжного провайдера')).toBeNull()
  expect(screen.queryByText(secretLike)).toBeNull()
  expect(calls).toEqual([])
})

it.each([403, 503])('убирает ранее полученное состояние при отказе команды (%s)', async status => {
  const calls = serve(() => json(verified), () => json(denial, status))
  render(<AdminSafeDealActivation />)
  fireEvent.click(await screen.findByRole('button', { name: verify }))
  expect((await screen.findByRole('alert')).textContent).toContain(status === 403
    ? 'Настройки приёма доступны сотрудникам платформы' : 'Состояние приёма сделок недоступно')
  expect(screen.queryByText('Песочница')).toBeNull()
  expect(screen.queryByRole('button', { name: toggle })).toBeNull()
  expect(screen.queryByText(secretLike)).toBeNull()
  expect(calls).toEqual([{ route: path + '/verify', body: {} }])
})
