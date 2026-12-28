import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AppUpdate } from '@/components/AppUpdate'
import { observeController, observeRegistration, pendingUpdate, requestUpdate, UPDATE_WAIT_MS } from './serviceWorkerUpdate'

vi.mock('./i18n', () => ({ t: (s: string) => s, reloadToRoot: vi.fn() }))
import { reloadToRoot } from './i18n'

// Browser-shaped event targets; the actual worker is exercised separately in Chromium.
function registration(worker: ServiceWorker | null = null) {
  return Object.assign(new EventTarget(), { waiting: worker, installing: null }) as unknown as ServiceWorkerRegistration
}
function worker(state: ServiceWorkerState = 'installed') {
  return Object.assign(new EventTarget(), { state, postMessage: vi.fn() }) as unknown as ServiceWorker
}
beforeEach(() => { vi.clearAllMocks(); observeRegistration(registration()) })
afterEach(() => { cleanup(); vi.useRealTimers() })
describe('explicit service worker upgrade', () => {
  it('does not display an update or send a command without a waiting installed worker', () => {
    render(<AppUpdate />)
    expect(screen.queryByRole('button', { name: 'Обновить приложение' })).toBeNull()
    expect(requestUpdate()).toBe(false)
  })
  it('lets the user postpone or use Escape and returns focus before any activation', async () => {
    const waiting = worker(); observeRegistration(registration(waiting)); render(<AppUpdate />)
    const trigger = screen.getByRole('button', { name: 'Обновить приложение' })
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog').textContent).toContain('Открытые вкладки приложения могут перезагрузиться.')
    fireEvent.click(screen.getByRole('button', { name: 'Позже' }))
    await waitFor(() => expect(document.activeElement).toBe(trigger))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(waiting.postMessage).not.toHaveBeenCalled()
    fireEvent.click(trigger)
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(trigger))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(waiting.postMessage).not.toHaveBeenCalled()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }))
    expect(waiting.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' })
  })
  it('sends one activation command during a pending attempt for the same worker', () => {
    const waiting = worker()
    observeRegistration(registration(waiting))
    expect(requestUpdate()).toBe(true)
    expect(requestUpdate()).toBe(false)
    expect(waiting.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' })
  })
  it('keeps the dialog after an unconfirmed timeout and requires an explicit retry', () => {
    vi.useFakeTimers()
    const waiting = worker(); observeRegistration(registration(waiting)); render(<AppUpdate />)
    fireEvent.click(screen.getByRole('button', { name: 'Обновить приложение' }))
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }))
    const pending = screen.getByRole('button', { name: 'Обновляем…' })
    expect(pending.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(pending)
    act(() => { vi.advanceTimersByTime(UPDATE_WAIT_MS) })
    expect(screen.getByRole('alert').textContent).toContain('Обновление пока не подтверждено.')
    expect(waiting.postMessage).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }))
    expect(waiting.postMessage).toHaveBeenCalledTimes(2)
  })
  it('retires an open confirmation when the waiting worker changes', () => {
    const first = worker(), second = worker()
    observeRegistration(registration(first)); render(<AppUpdate />)
    fireEvent.click(screen.getByRole('button', { name: 'Обновить приложение' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    act(() => observeRegistration(registration(second)))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(requestUpdate(first)).toBe(false)
    expect(first.postMessage).not.toHaveBeenCalled()
    expect(second.postMessage).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Обновить приложение' }))
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }))
    expect(second.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' })
  })
  it('observes a newly installed waiting worker and does not activate it automatically', () => {
    const reg = registration(), installing = worker('installing')
    Object.defineProperty(reg, 'installing', { value: installing, configurable: true })
    observeRegistration(reg)
    expect(pendingUpdate()).toBeNull()
    Object.defineProperty(reg, 'waiting', { value: installing })
    Object.defineProperty(installing, 'state', { value: 'installed' })
    installing.dispatchEvent(new Event('statechange'))
    expect(pendingUpdate()).toBe(installing)
    expect(installing.postMessage).not.toHaveBeenCalled()
  })
  it('does not reload on first claim, reloads to app root only once on subsequent upgrade', () => {
    const container = Object.assign(new EventTarget(), { controller: null }) as unknown as ServiceWorkerContainer
    observeController(container)
    Object.defineProperty(container, 'controller', { value: worker() })
    container.dispatchEvent(new Event('controllerchange'))
    expect(reloadToRoot).not.toHaveBeenCalled()
    container.dispatchEvent(new Event('controllerchange')); container.dispatchEvent(new Event('controllerchange'))
    expect(reloadToRoot).toHaveBeenCalledTimes(1)
  })
  it('reports a failed activation command instead of claiming success', () => {
    const waiting = worker(); vi.mocked(waiting.postMessage).mockImplementation(() => { throw new Error('closed worker') })
    observeRegistration(registration(waiting)); render(<AppUpdate />)
    fireEvent.click(screen.getByRole('button', { name: 'Обновить приложение' }))
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }))
    expect(screen.getByRole('alert').textContent).toContain('Не удалось применить обновление.')
  })
})
