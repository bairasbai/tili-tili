// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BrowserRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { DelegatedTasks, WeddingTaskDelegations } from './TaskDelegations'
import { StaffDuties, VendorTeam } from './VendorStaff'
import { getDelegatedTasks, getWeddingTaskDelegations, issueTaskDelegation, leaveDelegatedWedding, setDelegatedTaskDone } from '@/lib/api/taskDelegations'
import * as clipboard from '@/lib/utils'
import { answerVendorStaffInvitation, getOwnStaffDuties, getVendorStaff, inviteVendorStaff, revokeVendorStaff,
  type VendorStaffInvitation, type VendorStaffMember } from '@/lib/api/vendorStaff'

vi.mock('@/lib/api/client', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api/client')>(),
  isAuthorized: () => true,
}))
vi.mock('@/lib/api/taskDelegations', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api/taskDelegations')>(),
  getDelegatedTasks: vi.fn(async () => []),
  getWeddingTaskDelegations: vi.fn(),
  issueTaskDelegation: vi.fn(),
  leaveDelegatedWedding: vi.fn(),
  setDelegatedTaskDone: vi.fn(),
}))
vi.mock('@/lib/api/vendorStaff', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api/vendorStaff')>(),
  answerVendorStaffInvitation: vi.fn(),
  getOwnStaffDuties: vi.fn(),
  getVendorStaff: vi.fn(),
  inviteVendorStaff: vi.fn(),
  revokeVendorStaff: vi.fn(),
}))
vi.mock('@/lib/api/vendor', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api/vendor')>(),
  getVendorProfile: vi.fn(async () => ({ id: 'vendor' })),
}))

vi.mock('@/lib/store', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/store')>(),
  useStore: () => ({ weddingId: 'coordinator-wedding', setWeddingId: vi.fn() }),
}))
vi.mock('@/lib/api/wedding', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api/wedding')>(),
  listMyWeddings: vi.fn(async () => []),
}))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.mocked(getDelegatedTasks).mockReset().mockResolvedValue([])
  vi.mocked(getOwnStaffDuties).mockReset()
  vi.mocked(answerVendorStaffInvitation).mockReset()
  vi.mocked(getVendorStaff).mockReset()
  vi.mocked(inviteVendorStaff).mockReset()
  vi.mocked(revokeVendorStaff).mockReset()
  vi.mocked(getWeddingTaskDelegations).mockReset()
  vi.mocked(issueTaskDelegation).mockReset()
  vi.mocked(leaveDelegatedWedding).mockReset()
  vi.mocked(setDelegatedTaskDone).mockReset()
  localStorage.removeItem('tt_wedding_id')
  window.history.replaceState(null, '', '/')
})

it('hides delegated tasks while the returning tab checks current assignments', async () => {
  const tasks = [{ id: 'task', title: 'Приватное поручение', done: false, blocked: false }] as Awaited<ReturnType<typeof getDelegatedTasks>>
  let finish!: (value: typeof tasks) => void
  vi.mocked(getDelegatedTasks).mockResolvedValueOnce(tasks).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  window.history.replaceState(null, '', '/delegated-tasks')
  render(<BrowserRouter><DelegatedTasks /></BrowserRouter>)
  await screen.findByText('Приватное поручение')
  screen.getByRole('button', { name: 'Отметить выполненной' }).focus()
  fireEvent.focus(window)
  expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Мои поручения' }))
  expect(screen.queryByText('Приватное поручение')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Отметить выполненной' })).toBeNull()
  await act(async () => finish([]))
  expect(await screen.findByText('Поручений пока нет')).toBeTruthy()
})

it('restores focus to the same wedding on cancel and keeps focus while leaving', async () => {
  const first = { id: 'first', weddingId: 'wedding-first', weddingTitle: 'Первая свадьба',
    title: 'Первое поручение', due: null, revision: '1', done: false, blocked: false }
  const second = { ...first, id: 'second', weddingId: 'wedding-second', weddingTitle: 'Вторая свадьба', title: 'Второе поручение' }
  vi.mocked(getDelegatedTasks).mockResolvedValueOnce([first, second]).mockResolvedValueOnce([first])
  let finish!: () => void
  vi.mocked(leaveDelegatedWedding).mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
  window.history.replaceState(null, '', '/delegated-tasks')
  render(<BrowserRouter><DelegatedTasks /></BrowserRouter>)

  const trigger = (await screen.findAllByRole('button', { name: 'Выйти из поручений свадьбы' }))[1]!
  trigger.focus()
  fireEvent.click(trigger)
  expect(screen.getByText('Выйти из поручений свадьбы · Вторая свадьба')).toBeTruthy()
  expect(screen.queryByText('Выйти из поручений свадьбы · Первая свадьба')).toBeNull()
  const cancel = screen.getByRole('button', { name: 'Отмена' })
  expect(document.activeElement).toBe(cancel)
  fireEvent.click(cancel)
  const restored = screen.getAllByRole('button', { name: 'Выйти из поручений свадьбы' })[1]!
  expect(document.activeElement).toBe(restored)
  expect(leaveDelegatedWedding).not.toHaveBeenCalled()

  fireEvent.click(restored)
  const confirm = screen.getByRole('button', { name: 'Подтвердить выход из поручений' })
  confirm.focus()
  fireEvent.click(confirm)
  expect(confirm.getAttribute('aria-disabled')).toBe('true')
  expect(document.activeElement).toBe(confirm)
  fireEvent.click(confirm)
  fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
  expect(leaveDelegatedWedding).toHaveBeenCalledTimes(1)
  expect(leaveDelegatedWedding).toHaveBeenCalledWith(second.id, expect.anything())

  await act(async () => finish())
  expect(await screen.findByText(first.title)).toBeTruthy()
  expect(screen.queryByText(second.title)).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Мои поручения' }))
})

it('changes only the completed assignment in the first wedding and never submits the blocked assignment in the second', async () => {
  const first = { id: 'first', weddingId: 'wedding-first', weddingTitle: 'Первая свадьба',
    title: 'Созвон с ведущим', due: null, revision: '1', done: true, blocked: false }
  const second = { ...first, id: 'second', weddingId: 'wedding-second', weddingTitle: 'Вторая свадьба', done: false, blocked: true }
  vi.mocked(getDelegatedTasks).mockResolvedValueOnce([first, second]).mockResolvedValueOnce([{ ...first, done: false }, second])
  window.history.replaceState(null, '', '/delegated-tasks')
  render(<BrowserRouter><DelegatedTasks /></BrowserRouter>)

  const secondWedding = within((await screen.findByRole('heading', { name: second.weddingTitle })).closest('section')!)
  const blocked = secondWedding.getByRole('button', { name: 'Отметить выполненной' })
  expect(blocked.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(blocked)
  expect(setDelegatedTaskDone).not.toHaveBeenCalled()

  const firstWedding = within(screen.getByRole('heading', { name: first.weddingTitle }).closest('section')!)
  expect(firstWedding.getByText('Выполнено')).toBeTruthy()
  fireEvent.click(firstWedding.getByRole('button', { name: 'Вернуть в работу' }))
  expect(setDelegatedTaskDone).toHaveBeenCalledExactlyOnceWith(first, expect.anything())
  await waitFor(() => {
    const updatedWedding = within(screen.getByRole('heading', { name: first.weddingTitle }).closest('section')!)
    expect(updatedWedding.getByText('В работе')).toBeTruthy()
  })
})

it('checks revoked staff assignments when connectivity returns before showing any old card', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const assignment = { id: 'duty', label: 'Приватное назначение', role: 'performer', event: { name: 'Событие' } }
  type Duties = Awaited<ReturnType<typeof getOwnStaffDuties>>
  let finish!: (value: Duties) => void
  vi.mocked(getOwnStaffDuties).mockResolvedValueOnce({ items: [assignment], nextAfter: null } as Duties)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  window.history.replaceState(null, '', '/staff-duties')
  render(<BrowserRouter><StaffDuties /></BrowserRouter>)
  await screen.findByText('Приватное назначение')
  online.mockReturnValue(false)
  fireEvent(window, new Event('offline'))
  expect(screen.queryByText('Приватное назначение')).toBeNull()
  online.mockReturnValue(true)
  fireEvent(window, new Event('online'))
  expect(screen.queryByText('Приватное назначение')).toBeNull()
  await act(async () => finish({ items: [], nextAfter: null }))
  expect(await screen.findByText('Действующих рабочих назначений пока нет')).toBeTruthy()
})

const fakeStaffInvite = (suffix: number, char: string): VendorStaffInvitation => ({
  id: `member-${suffix}`, vendorId: 'vendor', userId: `00000000-0000-4000-8000-00000000000${suffix}`,
  role: suffix === 1 ? 'worker' : 'resource_manager', state: 'invited', version: '1',
  expiresAt: '2027-01-01T00:00:00Z', acceptedAt: null, revokedAt: null, token: char.repeat(43),
})

it('ties two team links to their employees and clears only the revoked link', async () => {
  const first = fakeStaffInvite(1, 'A')
  const second = fakeStaffInvite(2, 'B')
  let members: VendorStaffMember[] = []
  vi.mocked(getVendorStaff).mockImplementation(async () => members)
  vi.mocked(inviteVendorStaff).mockImplementation(async (_, { targetUserId }) => {
    const match = targetUserId === first.userId ? first : second
    const { token, ...member } = match
    members = [...members, member]
    return { ...member, token }
  })
  vi.mocked(revokeVendorStaff).mockImplementation(async member => {
    const revoked = { ...member, state: 'revoked' as const, version: '2' }
    members = members.map(row => row.id === member.id ? revoked : row)
    return revoked
  })
  window.history.replaceState(null, '', '/vendor-app/team')
  render(<BrowserRouter><VendorTeam /></BrowserRouter>)
  for (const entry of [first, second]) {
    fireEvent.change(await screen.findByLabelText('Код сотрудника'), { target: { value: entry.userId } })
    fireEvent.change(screen.getByLabelText('Роль сотрудника'), { target: { value: entry.role } })
    fireEvent.click(screen.getByRole('button', { name: 'Создать приглашение' }))
    const row = within((await screen.findByText(entry.userId!)).closest('article')!)
    const link = await row.findByLabelText<HTMLInputElement>('Ссылка для сотрудника')
    expect(new URL(link.value).hash).toBe('#' + entry.token)
  }
  const row = within(screen.getByText(first.userId!).closest('article')!)
  const revoke = () => row.getByRole('button', { name: 'Отозвать доступ' })
  fireEvent.click(revoke())
  const cancel = row.getByRole('button', { name: 'Отмена' })
  expect(document.activeElement).toBe(cancel)
  fireEvent.click(cancel)
  expect(document.activeElement).toBe(revoke())
  expect(revokeVendorStaff).not.toHaveBeenCalled()
  fireEvent.click(revoke())
  fireEvent.click(row.getByRole('button', { name: 'Подтвердить отзыв доступа' }))
  await row.findByText('Доступ отозван')
  expect(row.queryByLabelText('Ссылка для сотрудника')).toBeNull()
  expect(screen.getByLabelText<HTMLInputElement>('Ссылка для сотрудника').value).toContain(second.token)
})

it.each([
  ['Принять приглашение', 'active', 'Вы приняли приглашение в команду'],
  ['Отклонить приглашение', 'declined', 'Вы отклонили приглашение в команду'],
] as const)('replaces the staff token after %s and focuses the confirmed outcome', async (label, state, message) => {
  const invite = fakeStaffInvite(1, 'A')
  vi.mocked(getOwnStaffDuties).mockResolvedValue({ items: [], nextAfter: null })
  vi.mocked(answerVendorStaffInvitation).mockResolvedValue({ ...invite, state })
  window.history.replaceState(null, '', '/staff-duties#' + invite.token)
  render(<BrowserRouter><StaffDuties /></BrowserRouter>)
  expect(answerVendorStaffInvitation).not.toHaveBeenCalled()
  const action = screen.getByRole('button', { name: label })
  action.focus()
  fireEvent.click(action)
  const receipt = await screen.findByText(message)
  expect(document.activeElement).toBe(receipt)
  expect(window.location.hash).toBe('')
  expect(screen.queryByRole('region', { name: 'Приглашение в команду' })).toBeNull()
  expect(answerVendorStaffInvitation).toHaveBeenCalledExactlyOnceWith(invite.token, state === 'active', expect.anything())
  const emptyAssignments = await screen.findByText('Действующих рабочих назначений пока нет')
  expect(receipt.compareDocumentPosition(emptyAssignments) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
})

type CoordinatorBoard = Awaited<ReturnType<typeof getWeddingTaskDelegations>>
const task = { id: 'task', title: 'Доставка букета' }
const invitation = { id: 'invite', code: 'A'.repeat(32), expiresAt: '2027-06-14T12:00:00Z' }
const empty: CoordinatorBoard = { readOnly: false, requiresEmployeeCode: true, tasks: [task], items: [] }
const active: CoordinatorBoard = { ...empty, items: [{
  id: invitation.id, taskId: task.id, taskTitle: task.title, recipientName: null,
  expiresAt: invitation.expiresAt, accepted: false,
}] }

async function openCoordinator() {
  localStorage.setItem('tt_wedding_id', JSON.stringify('coordinator-wedding'))
  window.history.replaceState(null, '', '/wedding/task-delegations')
  vi.mocked(issueTaskDelegation).mockResolvedValue(invitation)
  render(<BrowserRouter><WeddingTaskDelegations /></BrowserRouter>)
  fireEvent.change(await screen.findByLabelText('Задача для помощника'), { target: { value: task.id } })
  fireEvent.change(screen.getByLabelText('Код сотрудника'), { target: { value: '10000000-0000-4000-8000-000000000001' } })
  const issue = screen.getByRole('button', { name: 'Создать ссылку сотруднику' })
  issue.focus()
  fireEvent.click(issue)
  await waitFor(() => expect(getWeddingTaskDelegations).toHaveBeenCalledTimes(2))
  expect(await screen.findByLabelText<HTMLInputElement>('Ссылка для помощника')).toHaveProperty('value', expect.stringContaining(invitation.code))
  return screen.getByRole('button', { name: 'Скопировать ссылку' })
}

function mockClipboard(writeText: Clipboard['writeText'], fallback: typeof document.execCommand) {
  const nativeDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const fallbackDescriptor = Object.getOwnPropertyDescriptor(document, 'execCommand')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  Object.defineProperty(document, 'execCommand', { configurable: true, value: fallback })
  return () => {
    if (nativeDescriptor) Object.defineProperty(navigator, 'clipboard', nativeDescriptor)
    else Reflect.deleteProperty(navigator, 'clipboard')
    if (fallbackDescriptor) Object.defineProperty(document, 'execCommand', fallbackDescriptor)
    else Reflect.deleteProperty(document, 'execCommand')
  }
}

it('показывает результат копирования ссылки только после ответа и разрешает повтор после ошибки', async () => {
  let finish!: (ok: boolean) => void
  const copyAction = vi.spyOn(clipboard, 'copyText')
    .mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve }))
    .mockResolvedValueOnce(true)
  vi.mocked(getWeddingTaskDelegations).mockResolvedValueOnce(empty).mockResolvedValueOnce(active)
  const copy = await openCoordinator()
  fireEvent.click(copy)
  fireEvent.click(copy)
  expect(copyAction).toHaveBeenCalledTimes(1)
  expect(copy.getAttribute('aria-disabled')).toBe('true')
  expect(screen.queryByText('Скопировано')).toBeNull()
  await act(async () => finish(false))
  expect(await screen.findByText('Копирование недоступно. Выделите текст и скопируйте вручную.')).toBeTruthy()
  expect(copy.getAttribute('aria-disabled')).toBe('false')
  fireEvent.click(copy)
  expect(await screen.findByText('Скопировано')).toBeTruthy()
  expect(copyAction).toHaveBeenCalledTimes(2)
})

it('возвращает фокус после отказа запасного копирования и сохраняет новый фокус при повторе', async () => {
  const writeText = vi.fn().mockRejectedValue(new Error('Clipboard permission denied'))
  const fallback = vi.fn().mockReturnValueOnce(false)
  const restoreClipboard = mockClipboard(writeText, fallback)
  try {
    vi.mocked(getWeddingTaskDelegations).mockResolvedValueOnce(empty).mockResolvedValueOnce(active)
    const copy = await openCoordinator()
    const link = screen.getByLabelText<HTMLInputElement>('Ссылка для помощника')

    copy.focus()
    fireEvent.click(copy)
    const status = screen.getByRole('status')
    await waitFor(() => expect(status.textContent).toBe('Копирование недоступно. Выделите текст и скопируйте вручную.'))
    expect(document.activeElement).toBe(copy)
    expect(copy.getAttribute('aria-disabled')).toBe('false')

    fallback.mockImplementationOnce(() => {
      link.focus()
      return true
    })
    fireEvent.click(copy)
    await waitFor(() => expect(status.textContent).toBe('Скопировано'))
    expect(writeText.mock.calls).toEqual([[link.value], [link.value]])
    expect(fallback.mock.calls).toEqual([['copy'], ['copy']])
    expect(document.activeElement).toBe(link)
    expect(document.querySelector('textarea')).toBeNull()
  } finally {
    restoreClipboard()
  }
})

it('не показывает результат старого копирования после повторного чтения поручения', async () => {
  let finishOld!: (ok: boolean) => void
  let finishNew!: (ok: boolean) => void
  const copyAction = vi.spyOn(clipboard, 'copyText')
    .mockReturnValueOnce(new Promise<boolean>(resolve => { finishOld = resolve }))
    .mockReturnValueOnce(new Promise<boolean>(resolve => { finishNew = resolve }))
  vi.mocked(getWeddingTaskDelegations).mockResolvedValueOnce(empty).mockResolvedValueOnce(active).mockResolvedValueOnce(active)
  const copy = await openCoordinator()
  fireEvent.click(copy)
  fireEvent(window, new Event('focus'))
  await waitFor(() => expect(getWeddingTaskDelegations).toHaveBeenCalledTimes(3))
  const returned = await screen.findByRole('button', { name: 'Скопировать ссылку' })
  fireEvent.click(returned)
  expect(copyAction).toHaveBeenCalledTimes(2)
  await act(async () => finishOld(true))
  expect(screen.queryByText('Скопировано')).toBeNull()
  expect(returned.getAttribute('aria-disabled')).toBe('true')
  await act(async () => finishNew(false))
  expect(await screen.findByText('Копирование недоступно. Выделите текст и скопируйте вручную.')).toBeTruthy()
  expect(returned.getAttribute('aria-disabled')).toBe('false')
})

it('не копирует ссылку поручения из старого кадра и убирает её после отзыва', async () => {
  const copyAction = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true)
  let finish!: (board: CoordinatorBoard) => void
  const pending = new Promise<CoordinatorBoard>(resolve => { finish = resolve })
  vi.mocked(getWeddingTaskDelegations).mockResolvedValueOnce(empty).mockResolvedValueOnce(active).mockReturnValueOnce(pending)
  const copy = await openCoordinator()
  act(() => {
    window.dispatchEvent(new Event('focus'))
    copy.click()
  })
  expect(copyAction).not.toHaveBeenCalled()
  expect(screen.queryByLabelText('Ссылка для помощника')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Скопировать ссылку' })).toBeNull()
  await act(async () => finish(empty))
  expect(await screen.findByText('Поручений пока нет')).toBeTruthy()
  expect(screen.queryByLabelText('Ссылка для помощника')).toBeNull()
})

it('не допускает запасное копирование после отзыва ссылки во время попытки записи', async () => {
  let failNative!: (reason: Error) => void
  const writeText = vi.fn(() => new Promise<void>((_, reject) => { failNative = reject }))
  const fallback = vi.fn(() => true)
  const restoreClipboard = mockClipboard(writeText, fallback)
  try {
    vi.mocked(getWeddingTaskDelegations).mockResolvedValueOnce(empty).mockResolvedValueOnce(active).mockResolvedValueOnce(empty)
    const copy = await openCoordinator()
    fireEvent.click(copy)
    expect(writeText).toHaveBeenCalledTimes(1)
    fireEvent(window, new Event('focus'))
    await screen.findByText('Поручений пока нет')
    await act(async () => failNative(new Error('Clipboard permission denied')))
    expect(fallback).not.toHaveBeenCalled()
  } finally {
    restoreClipboard()
  }
})

it('скрывает ссылку перед сохранением страницы и возвращает только подтверждённую ссылку', async () => {
  let finish!: (board: CoordinatorBoard) => void
  const pending = new Promise<CoordinatorBoard>(resolve => { finish = resolve })
  vi.mocked(getWeddingTaskDelegations).mockResolvedValueOnce(empty).mockResolvedValueOnce(active).mockReturnValueOnce(pending)
  await openCoordinator()
  fireEvent(window, new Event('pagehide'))
  expect(screen.queryByLabelText('Ссылка для помощника')).toBeNull()
  const restored = new Event('pageshow')
  Object.defineProperty(restored, 'persisted', { value: true })
  fireEvent(window, restored)
  await waitFor(() => expect(getWeddingTaskDelegations).toHaveBeenCalledTimes(3))
  expect(screen.queryByLabelText('Ссылка для помощника')).toBeNull()
  await act(async () => finish(active))
  expect(await screen.findByLabelText<HTMLInputElement>('Ссылка для помощника')).toHaveProperty('value', expect.stringContaining(invitation.code))
  fireEvent(window, new Event('offline'))
  expect(screen.queryByRole('button', { name: 'Скопировать ссылку' })).toBeNull()
})

it('loads the invitation code after a fragment-only navigation with the same location key', async () => {
  const entry = { idx: 0, key: 'same-entry' }
  window.history.replaceState(entry, '', '/delegated-tasks')
  render(<BrowserRouter><DelegatedTasks /></BrowserRouter>)
  const input = await screen.findByLabelText<HTMLInputElement>('Код поручения')
  expect(input.value).toBe('')

  const code = 'A'.repeat(32)
  act(() => {
    window.history.replaceState(entry, '', '/delegated-tasks#' + code)
    window.dispatchEvent(new PopStateEvent('popstate', { state: entry }))
  })
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('Код поручения').value).toBe(code))
})
