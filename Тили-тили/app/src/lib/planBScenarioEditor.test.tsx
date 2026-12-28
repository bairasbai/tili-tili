// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlanB } from '@/pages/Smart'
import { planBPreviewFixture } from '@/test/planBPreviewFixture'
import { saveTokens } from './api/client'
import type { PlanBPreview, PlanBSettings, PlanBSettingsInput } from './api/weddingWrite'
import { StoreProvider } from './store'

const settings = '/weddings/w1/planb/scenarios/rain'
const preview = '/weddings/w1/planb/preview'
const activate = '/weddings/w1/planb/activate'
const guestAddress = '/weddings/w1/planb/guest-address'
const open = () => render(<MemoryRouter><StoreProvider><PlanB /></StoreProvider></MemoryRouter>)
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const expand = async () => {
  await screen.findByRole('heading', { name: 'План Б' })
  click(/Дождь или непогода на выездной церемонии/)
}
const openEditor = async () => {
  await expand()
  fireEvent.click(await screen.findByRole('button', { name: 'Настроить сценарий' }))
  return screen.findByLabelText('Причина')
}
const session = (id: string) => saveTokens({
  accessToken: `e30.${btoa(JSON.stringify({ sub: id, sid: 'session-' + id }))}.test`, refreshToken: 'refresh-' + id,
})
const connection = (online: boolean) => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: online })
  window.dispatchEvent(new Event(online ? 'online' : 'offline'))
}

const targeted = [{ id: 'u2', name: 'Координатор', kind: 'team' as const }, { id: 'u3', name: 'Фотограф', kind: 'vendor' as const }]

type PlanBAccess = boolean | 503
function serve(options: { allowed?: boolean; plan?: PlanBSettings; active?: boolean; recipients?: typeof targeted;
  publication?: boolean; publishedAddress?: string; urgentEvent?: PlanBPreview['urgentEvent']; pushChannel?: PlanBPreview['pushChannel'];
  checklist?: () => Promise<Response>; markTask?: (body: string) => Promise<Response>;
  readAccess?: () => PlanBAccess | Promise<PlanBAccess>; refusePublication?: boolean; losePublication?: boolean } = {}) {
  let plan = options.plan ?? null
  let conflict = false
  let applied = options.active === true
  let scenarioActive = applied
  let allowed = options.allowed !== false
  let recipients = options.recipients
  let refuseActivation = false
  let loseActivationReply = false
  let losePreviewReply = false
  let publishedAddress = options.publishedAddress ?? null
  const writes: PlanBSettingsInput[] = [], requests: { method: string; path: string }[] = []
  const attempts: { body: unknown; key: string | null }[] = []
  const publications: { activationId: string; visible: boolean }[] = []
  const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
    status, headers: { 'content-type': 'application/json' },
  })
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^\/api/, '').split('?')[0]!
    const method = init?.method ?? 'GET'
    requests.push({ path, method })
    if (path === '/weddings/w1/tasks/task' && method === 'PATCH' && options.markTask) return options.markTask(String(init?.body))
    if (path === settings && method === 'GET') return reply({ plan })
    if (path === settings && method === 'PUT') {
      const body = JSON.parse(String(init?.body)) as PlanBSettingsInput
      writes.push(body)
      if (conflict) {
        conflict = false
        return reply({ error: { code: 'planb_scenario_changed', message: 'Сценарий изменился' } }, 409)
      }
      const { expectedRevision, ...fields } = body
      plan = { ...fields, revision: expectedRevision === 'revision-1' ? 'revision-2' : 'revision-1' }
      applied = false
      return reply({ plan })
    }
    if (path === preview) {
      if (losePreviewReply) {
        losePreviewReply = false
        throw new TypeError('Failed to fetch')
      }
      return reply(planBPreviewFixture({ currentScenario: scenarioActive ? 'rain' : null,
        alreadyActive: applied, reserveAddress: plan?.reserveAddress ?? null, urgentEvent: options.urgentEvent,
        ...(options.pushChannel ? { pushChannel: options.pushChannel } : {}),
        ...(options.publication ? { guestPublication: { activationId: 'active', published: publishedAddress !== null,
          publishedAddress, canPublish: applied } } : {}),
        ...(recipients ? { inAppRecipients: recipients } : {}),
        planDetails: plan ? { reason: plan.reason, triggerCondition: plan.triggerCondition,
          actions: plan.actions.map(action => ({ title: action.title, responsibleName: 'Аня' })) } : null,
      }))
    }
    if (path === guestAddress) {
      const body = JSON.parse(String(init?.body)) as { activationId: string; visible: boolean }
      publications.push(body)
      if (options.refusePublication) {
        allowed = false
        return reply({ error: { code: 'forbidden', message: 'Доступ к публикации отозван' } }, 403)
      }
      publishedAddress = body.visible ? plan?.reserveAddress ?? null : null
      if (options.losePublication) throw new TypeError('Failed to fetch')
      return reply({ published: publishedAddress !== null })
    }
    if (path === activate) {
      attempts.push({ body: JSON.parse(String(init?.body)), key: new Headers(init?.headers).get('idempotency-key') })
      if (refuseActivation) {
        refuseActivation = false
        return reply({ error: { code: 'planb_preview_changed', message: 'Состав изменился' } }, 409)
      }
      if (loseActivationReply) {
        loseActivationReply = false
        throw new TypeError('Failed to fetch')
      }
      applied = true
      scenarioActive = true
      return reply({ activationId: 'active', scenario: 'rain', guestsAffected: 1 })
    }
    if (path === '/weddings/w1/planb') {
      if (options.checklist) return options.checklist()
      const access = await (options.readAccess?.() ?? allowed)
      if (access === 503) return reply({ error: { code: 'service_unavailable', message: 'Технический перерыв' } }, 503)
      return reply({ checklist: [], canActivate: access,
        scenario: scenarioActive ? 'rain' : null, activatedAt: scenarioActive ? '2027-06-14T08:00:00Z' : null,
        publishedGuestAddress: publishedAddress })
    }
    if (path === '/weddings/w1/members') return reply([{ user: { id: 'u1', name: 'Аня' }, role: 'couple' }])
    if (path === '/weddings') return reply([{ id: 'w1', title: 'Свадьба', date: '2027-06-14', role: options.allowed === false ? 'helper' : 'couple' }])
    return reply([])
  })
  vi.stubGlobal('fetch', fetcher)
  return { writes, requests, attempts, publications, changeOnServer: (next: PlanBSettings) => { plan = next; conflict = true },
    changeRecipients: (next: typeof targeted) => { recipients = next; refuseActivation = true },
    loseReply: () => { loseActivationReply = true },
    loseRefresh: () => { losePreviewReply = true },
  }
}

const existing = {
  revision: 'revision-1', reason: 'Дождь', triggerCondition: 'Сильный дождь',
  reserveAddress: null, actions: [{ title: 'Встретить гостей', responsibleUserId: 'u1' }], contacts: [],
}

describe('Plan B scenario editor', () => {
  beforeEach(() => {
    localStorage.clear()
    session('u1')
    localStorage.setItem('tt_wedding_id', JSON.stringify('w1'))
    connection(true)
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); connection(true) })

  it('hides checklist and activation status while rechecking access and after refusal', async () => {
    const summary = { checklist: [{ id: 'task', title: 'Проверить запасной вход', done: false }],
      canActivate: true, scenario: 'rain', activatedAt: '2027-06-14T08:00:00Z' }
    let resolveRead!: (response: Response) => void
    const checklist = vi.fn().mockResolvedValueOnce(Response.json(summary))
      .mockImplementation(() => new Promise<Response>(resolve => { resolveRead = resolve }))
    const api = serve({ checklist })
    open()
    await screen.findByRole('button', { name: 'Проверить запасной вход' })
    expect(screen.getByRole('heading', { name: 'План Б активирован' })).toBeTruthy()

    fireEvent.focus(window)
    await waitFor(() => expect(checklist).toHaveBeenCalledTimes(2))
    expect(screen.queryByText('Проверить запасной вход')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'План Б активирован' })).toBeNull()
    expect(screen.getByText('Проверяем доступ…')).toBeTruthy()
    await act(async () => resolveRead(Response.json(summary)))
    const task = await screen.findByRole('button', { name: 'Проверить запасной вход' })
    act(() => connection(false))
    fireEvent.click(task)
    expect(screen.queryByText('Проверить запасной вход')).toBeNull()
    act(() => connection(true))
    await waitFor(() => expect(checklist).toHaveBeenCalledTimes(3))
    await act(async () => resolveRead(Response.json({ error: { code: 'forbidden', message: 'Доступ к плану Б отозван' } }, { status: 403 })))
    expect(await screen.findByText('Доступ к плану Б отозван')).toBeTruthy()
    expect(screen.queryByText('Проверить запасной вход')).toBeNull()
    expect(api.requests.filter(request => request.method === 'PATCH')).toHaveLength(0)
  })

  it('records a checklist mark once and displays the confirmed state', async () => {
    let done = false
    let resolveMark!: (response: Response) => void
    const markTask = vi.fn(() => new Promise<Response>(resolve => { resolveMark = resolve }))
    serve({ markTask, checklist: async () => Response.json({
      checklist: [{ id: 'task', title: 'Проверить запасной вход', done }],
      canActivate: true, scenario: null, activatedAt: null,
    }) })
    open()
    const task = await screen.findByRole('button', { name: 'Проверить запасной вход' })
    fireEvent.click(task)
    fireEvent.click(task)
    await waitFor(() => expect(markTask).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ done: true })))
    expect(task.getAttribute('aria-pressed')).toBe('false')
    expect(task).toHaveProperty('disabled', true)

    done = true
    await act(async () => resolveMark(Response.json({ id: 'task', done: true })))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Проверить запасной вход' }).getAttribute('aria-pressed')).toBe('true'))
  })

  it('saves the complete plan and reads it back without storing private fields locally', async () => {
    const { writes } = serve()
    open()
    await openEditor()
    fill('Причина', '  Гроза  ')
    fill('Когда включать', 'Гроза у площадки')
    fill('Резервный адрес или точка сбора', 'Зал 2')
    fill('Что сделать', 'Встретить гостей')
    fill('Ответственный', 'u1')
    click('Добавить действие')
    fireEvent.click(within(screen.getByRole('group', { name: 'Действие 2' })).getByRole('button', { name: 'Убрать действие' }))
    click('Добавить контакт')
    fill('К кому обратиться', 'Администратор')
    fill('Телефон или другой контакт', 'private@example.test')
    click('Сохранить сценарий')
    await screen.findByText('Сценарий сохранён.')
    expect(writes).toEqual([{ expectedRevision: null, reason: 'Гроза', triggerCondition: 'Гроза у площадки',
      reserveAddress: 'Зал 2', actions: [{ title: 'Встретить гостей', responsibleUserId: 'u1' }],
      contacts: [{ label: 'Администратор', value: 'private@example.test' }] }])
    click('Закрыть')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Настроить сценарий' }))
    click('Настроить сценарий')
    expect(await screen.findByDisplayValue('private@example.test')).toBeTruthy()
    expect(JSON.stringify(localStorage)).not.toContain('private@example.test')
  })

  it('preserves the draft on conflict and uses the latest revision only after explicit reload', async () => {
    const api = serve({ plan: existing })
    open()
    await openEditor()
    api.changeOnServer({ ...existing, revision: 'parallel-revision', reason: 'Правка координатора' })
    fill('Причина', 'Мой черновик')
    click('Сохранить сценарий')
    await screen.findByText(/Загрузка актуальной версии заменит/)
    expect(screen.getByDisplayValue('Мой черновик')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Сохранить сценарий' })).toHaveProperty('disabled', true)
    click('Загрузить актуальную версию')
    await screen.findByDisplayValue('Правка координатора')
    click('Сохранить сценарий')
    await screen.findByText('Сценарий сохранён.')
    expect(api.writes.map(write => write.expectedRevision)).toEqual(['revision-1', 'parallel-revision'])
    expect(api.writes[1]?.reserveAddress).toBeNull()
  })

  it('opens the active version read-only and requires a fresh confirmation after editing', async () => {
    const api = serve({ plan: existing, active: true })
    open()
    await expand()
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить версию сценария' }))
    const snapshot = await screen.findByRole('region', { name: 'Предпросмотр Плана Б' })
    expect(within(snapshot).getByText(/Эта версия уже включена/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Подтвердить' })).toBeNull()
    click('Настроить сценарий')
    await screen.findByLabelText('Причина')
    fill('Резервный адрес или точка сбора', 'Новая точка')
    click('Сохранить сценарий')
    await screen.findByText('Сценарий сохранён.')
    click('Закрыть')
    click('Проверить версию сценария')
    await screen.findByText('Новая точка')
    expect(api.requests.filter(request => request.path === activate)).toHaveLength(0)
    click('Подтвердить')
    await waitFor(() => expect(api.requests.filter(request => request.path === activate)).toHaveLength(1))
  })

  it('does not request scenario data for a helper', async () => {
    const api = serve({ allowed: false })
    open()
    await expand()
    await waitFor(() => expect(api.requests.some(request => request.path === '/weddings/w1/planb')).toBe(true))
    expect(screen.queryByRole('button', { name: 'Настроить сценарий' })).toBeNull()
    expect(api.requests.filter(request => request.path === settings)).toHaveLength(0)
  })

  it('requires a fresh explicit urgency choice after a Plan B preview conflict', async () => {
    const urgentEvent = { id: 'event-1', name: 'Основная программа', date: '2027-06-14' }
    const api = serve({ recipients: targeted, urgentEvent })
    open()
    await expand()
    fireEvent.click(await screen.findByRole('button', { name: 'Предпросмотр Плана Б' }))
    const checkbox = await screen.findByRole('checkbox', { name: /Срочное уведомление · Основная программа/ })
    expect(checkbox.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(checkbox)
    expect(checkbox.getAttribute('aria-checked')).toBe('true')
    api.changeRecipients([targeted[0]!])
    click('Подтвердить')
    await screen.findByText('Предпросмотр обновлён. Проверьте список и подтвердите ещё раз.')
    expect(api.attempts[0]?.body).toMatchObject({ urgentEventId: urgentEvent.id })
    expect(screen.getByRole('checkbox', { name: /Срочное уведомление/ }).getAttribute('aria-checked')).toBe('false')
    click('Подтвердить')
    await waitFor(() => expect(api.attempts).toHaveLength(2))
    expect(api.attempts[1]?.body).not.toHaveProperty('urgentEventId')
  })

  it('closes private fields offline and on a session change', async () => {
    const api = serve({ plan: { ...existing, contacts: [{ label: 'Координатор', value: 'private@example.test' }] } })
    open()
    await openEditor()
    expect(screen.getByDisplayValue('private@example.test')).toBeTruthy()
    act(() => connection(false))
    expect(screen.queryByDisplayValue('private@example.test')).toBeNull()
    act(() => connection(true))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Настроить сценарий' })).toHaveProperty('disabled', false))
    expect(screen.queryByDisplayValue('private@example.test')).toBeNull()
    click('Настроить сценарий')
    await screen.findByDisplayValue('private@example.test')
    act(() => session('u2'))
    expect(screen.queryByDisplayValue('private@example.test')).toBeNull()
    expect(api.writes).toHaveLength(0)
  })

  it('sends only checked recipients and shows the guest text after confirmed activation', async () => {
    const api = serve({ plan: { ...existing, reserveAddress: 'Зал 3',
      contacts: [{ label: 'Организатор', value: 'private@example.test' }] }, recipients: targeted })
    const copy = vi.fn(async () => undefined)
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
    try {
      open()
      await expand()
      fireEvent.click(await screen.findByRole('button', { name: 'Предпросмотр Плана Б' }))
      const region = await screen.findByRole('region', { name: 'Предпросмотр Плана Б' })
      expect(within(region).getByText(/Встретить гостей · Аня/)).toBeTruthy()
      expect(within(region).getByText('Автоматическое оповещение гостей недоступно.')).toBeTruthy()
      expect(within(region).queryByLabelText('Текст для гостей')).toBeNull()
      fireEvent.click(within(region).getByRole('checkbox', { name: 'Фотограф · Подрядчик' }))
      click('Подтвердить')
      await waitFor(() => expect(api.attempts[0]?.body).toMatchObject({ inAppRecipientIds: ['u2'] }))
      fireEvent.click(await screen.findByRole('button', { name: 'Проверить версию сценария' }))
      const text = await screen.findByLabelText('Текст для гостей') as HTMLTextAreaElement
      expect(text.value).toBe('План Б включён. Новая точка сбора: Зал 3')
      const copyButton = screen.getByRole('button', { name: 'Скопировать текст для гостей' })
      expect(copyButton.classList.contains('min-h-11')).toBe(true)
      expect(copyButton.classList.contains('focus-visible:outline-[var(--rose-ink)]')).toBe(true)
      click('Скопировать текст для гостей')
      expect(copy).toHaveBeenCalledWith(text.value)
      expect((await screen.findByText('Скопировано')).getAttribute('role')).toBe('status')
      expect(screen.queryByText('private@example.test')).toBeNull()
      expect(api.attempts).toHaveLength(1)
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it.each([
    ['not_configured', 'Web Push не подключён. Уведомления доступны в приложении.'],
    ['invalid_configuration', 'Настройки Web Push требуют исправления. Уведомления доступны в приложении.'],
  ] as const)('shows the in-app alternative before confirmation when push is %s', async (pushChannel, warning) => {
    const api = serve({ recipients: targeted, pushChannel })
    open()
    await expand()
    fireEvent.click(await screen.findByRole('button', { name: 'Предпросмотр Плана Б' }))
    const region = await screen.findByRole('region', { name: 'Предпросмотр Плана Б' })
    expect(within(region).getByRole('status').textContent).toBe(warning)
    expect(api.attempts).toHaveLength(0)
    const clearSelection = within(region).getByRole('button', { name: 'Снять выбор' })
    expect(clearSelection.classList.contains('min-h-11')).toBe(true)
    expect(clearSelection.classList.contains('focus-visible:outline-[var(--rose-ink)]')).toBe(true)
    fireEvent.click(clearSelection)
    expect(within(region).queryByRole('status')).toBeNull()
    expect(screen.getByRole('button', { name: 'Включить без уведомлений' })).toBeTruthy()
  })

  it('selects the guest message for manual copying when the browser refuses both clipboard methods', async () => {
    const api = serve({ plan: { ...existing, reserveAddress: null }, recipients: targeted })
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    const command = Object.getOwnPropertyDescriptor(document, 'execCommand')
    const write = vi.fn(async () => { throw new DOMException('Denied', 'NotAllowedError') })
    const legacy = vi.fn(() => false)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } })
    Object.defineProperty(document, 'execCommand', { configurable: true, value: legacy })
    try {
      open()
      await expand()
      fireEvent.click(await screen.findByRole('button', { name: 'Предпросмотр Плана Б' }))
      await screen.findByRole('region', { name: 'Предпросмотр Плана Б' })
      click('Подтвердить')
      fireEvent.click(await screen.findByRole('button', { name: 'Проверить версию сценария' }))
      const text = await screen.findByLabelText('Текст для гостей') as HTMLTextAreaElement
      expect(text.value).toBe('План Б включён. Уточните детали у организаторов.')
      click('Скопировать текст для гостей')
      const status = await screen.findByText('Буфер обмена недоступен. Скопируйте выделенный текст вручную.')
      expect(status.getAttribute('role')).toBe('status')
      expect(write).toHaveBeenCalledWith(text.value)
      expect(legacy).toHaveBeenCalledWith('copy')
      expect(document.activeElement).toBe(text)
      expect([text.selectionStart, text.selectionEnd]).toEqual([0, text.value.length])
      expect(screen.queryByText('Скопировано')).toBeNull()
      expect(api.attempts).toHaveLength(1)
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
      else Reflect.deleteProperty(navigator, 'clipboard')
      if (command) Object.defineProperty(document, 'execCommand', command)
      else Reflect.deleteProperty(document, 'execCommand')
    }
  })

  it('does not add new recipients on refresh and keeps one choice and key on an uncertain response', async () => {
    const api = serve({ recipients: targeted })
    open()
    await expand()
    fireEvent.click(await screen.findByRole('button', { name: 'Предпросмотр Плана Б' }))
    const photographer = await screen.findByRole('checkbox', { name: 'Фотограф · Подрядчик' })
    fireEvent.click(photographer)
    api.changeRecipients([...targeted, { id: 'u4', name: 'Ведущий', kind: 'vendor' }])
    api.loseRefresh()
    click('Подтвердить')
    await screen.findByText('Сервер недоступен. Попробуйте позже')
    click('Предпросмотр Плана Б')
    const newRecipient = await screen.findByRole('checkbox', { name: 'Ведущий · Подрядчик' })
    expect(newRecipient.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('checkbox', { name: 'Фотограф · Подрядчик' }).getAttribute('aria-checked')).toBe('false')
    api.loseReply()
    click('Подтвердить')
    await screen.findByText('Сервер недоступен. Попробуйте позже')
    expect(newRecipient).toHaveProperty('disabled', true)
    click('Подтвердить')
    await waitFor(() => expect(api.attempts).toHaveLength(3))
    expect(api.attempts[1]).toEqual(api.attempts[2])
    expect(api.attempts[1]?.body).toMatchObject({ inAppRecipientIds: ['u2'] })
    expect(api.attempts[0]?.key).not.toBe(api.attempts[1]?.key)
  })

  it('provides manual wording without inventing an address', async () => {
    serve({ active: true, recipients: targeted, plan: existing })
    open()
    await expand()
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить версию сценария' }))
    const text = await screen.findByLabelText('Текст для гостей') as HTMLTextAreaElement
    expect(text.value).toBe('План Б включён. Уточните детали у организаторов.')
  })

  it('publishes and hides the confirmed address separately from activation', async () => {
    const api = serve({ active: true, plan: { ...existing, reserveAddress: 'Зал 3' }, publication: true })
    open()
    await expand()
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить версию сценария' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Показать адрес подтвердившим гостям' }))
    await screen.findByText('Адрес открыт подтвердившим гостям основного дня.')
    const published = await screen.findByRole('region', { name: 'Опубликованная точка сбора' })
    expect(published.textContent).toContain('Зал 3')
    click('Скрыть адрес в приглашениях')
    await screen.findByText('Адрес пока скрыт в приглашениях.')
    expect(screen.queryByRole('region', { name: 'Опубликованная точка сбора' })).toBeNull()
    const latestPublication = api.requests.map(request => request.path).lastIndexOf(guestAddress)
    expect(api.requests.slice(latestPublication + 1)).toContainEqual({ path: '/weddings/w1/planb', method: 'GET' })
    expect(api.publications).toEqual([{ activationId: 'active', visible: true }, { activationId: 'active', visible: false }])
    expect(api.attempts).toHaveLength(0)
  })

  it('после потери ответа на публикацию перечитывает состояние без второй команды', async () => {
    const api = serve({ active: true, plan: { ...existing, reserveAddress: 'Согласованный зал' }, publication: true, losePublication: true })
    open()
    await expand()
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить версию сценария' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Показать адрес подтвердившим гостям' }))
    const published = await screen.findByRole('region', { name: 'Опубликованная точка сбора' })
    expect(published.textContent).toContain('Согласованный зал')
    expect(api.publications).toEqual([{ activationId: 'active', visible: true }])
    expect(api.attempts).toHaveLength(0)
  })
  it('keeps the active guest message while an edited address awaits confirmation', async () => {
    const api = serve({ active: true, plan: { ...existing, reserveAddress: 'Действующий зал' },
      publication: true, publishedAddress: 'Действующий зал' })
    open()
    await openEditor()
    fill('Резервный адрес или точка сбора', 'Новый черновик')
    click('Сохранить сценарий')
    await screen.findByText('Сценарий сохранён.')
    click('Закрыть')
    click('Проверить версию сценария')
    const text = await screen.findByLabelText('Текст для гостей по действующему Плану Б') as HTMLTextAreaElement
    expect(text.value).toBe('План Б включён. Новая точка сбора: Действующий зал')
    expect(screen.getByText('Новый черновик', { exact: true })).toBeTruthy()
    click('Скрыть адрес в приглашениях')
    await waitFor(() => expect(screen.getByLabelText<HTMLTextAreaElement>('Текст для гостей по действующему Плану Б').value)
      .toBe('План Б включён. Уточните детали у организаторов.'))
    expect(screen.queryByRole('button', { name: 'Показать адрес подтвердившим гостям' })).toBeNull()
    expect(api.attempts).toHaveLength(0)
  })

  it('hides private fields while rechecking access and discards the draft after revocation', async () => {
    let answer: ((allowed: PlanBAccess) => void) | undefined
    let waiting: Promise<PlanBAccess> | undefined
    const beginRecheck = () => {
      waiting = new Promise<PlanBAccess>(resolve => { answer = resolve })
      fireEvent.focus(window)
    }
    const api = serve({
      plan: { ...existing, contacts: [{ label: 'Координатор', value: 'private@example.test' }] },
      readAccess: () => waiting ?? true,
    })
    open()
    await openEditor()
    fill('Причина', 'Черновик')
    const contact = screen.getByDisplayValue('private@example.test')
    act(() => contact.focus())
    expect(screen.getByDisplayValue('private@example.test')).toBeTruthy()

    beginRecheck()
    await screen.findByText('Проверяем доступ…')
    expect(screen.queryByDisplayValue('private@example.test')).toBeNull()
    answer?.(true)
    await screen.findByDisplayValue('Черновик')
    expect(document.activeElement).toBe(screen.getByDisplayValue('private@example.test'))

    beginRecheck()
    await screen.findByText('Проверяем доступ…')
    answer?.(503)
    await screen.findByText('Сервер недоступен. Попробуйте позже')
    expect(screen.queryByDisplayValue('private@example.test')).toBeNull()
    waiting = undefined
    click('Повторить')
    await screen.findByDisplayValue('Черновик')

    beginRecheck()
    await screen.findByText('Проверяем доступ…')
    answer?.(false)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Настроить сценарий' })).toBeNull())
    expect(screen.queryByDisplayValue('private@example.test')).toBeNull()

    waiting = undefined
    fireEvent.focus(window)
    await screen.findByRole('button', { name: 'Настроить сценарий' })
    expect(screen.queryByLabelText('Причина')).toBeNull()
    expect(api.writes).toHaveLength(0)
  })

  it('clears the published address preview and keeps the access refusal visible', async () => {
    const api = serve({ active: true, plan: { ...existing, reserveAddress: 'Зал 3' },
      publication: true, publishedAddress: 'Зал 3', refusePublication: true })
    open()
    await expand()
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить версию сценария' }))
    expect(await screen.findByLabelText('Текст для гостей')).toHaveProperty('value', 'План Б включён. Новая точка сбора: Зал 3')
    click('Скрыть адрес в приглашениях')
    expect((await screen.findByText('Доступ к публикации отозван')).getAttribute('role')).toBe('alert')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Проверить версию сценария' })).toBeNull())
    expect(screen.queryByLabelText('Текст для гостей')).toBeNull()
    expect(api.publications).toEqual([{ activationId: 'active', visible: false }])
  })
})
