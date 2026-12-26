// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RouteLoading } from './RouteLoading'
import { getI18nLang, setI18nLang } from '@/lib/i18n'

describe('Ожидание загрузки экрана', () => {
  const initialLanguage = getI18nLang()
  beforeEach(() => { setI18nLang('ru'); vi.useFakeTimers() })
  afterEach(() => { cleanup(); vi.useRealTimers(); setI18nLang(initialLanguage) })

  it('не мигает на быстром переходе и сообщает о длительном ожидании', () => {
    render(<RouteLoading />)
    const fallback = screen.getByTestId('route-loading')
    expect(fallback.classList.contains('min-h-dvh')).toBe(true)
    expect(fallback.textContent).toBe('')
    expect(screen.getByRole('status').textContent).toBe('')
    act(() => { vi.advanceTimersByTime(199) })
    expect(fallback.textContent).toBe('')
    expect(screen.getByRole('status').textContent).toBe('')
    act(() => { vi.advanceTimersByTime(1) })
    expect(fallback.textContent).toBe('Загружаем…')
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('Загружаем…')
    expect(fallback.querySelector('p')?.getAttribute('aria-hidden')).toBe('true')
    expect(status.closest('[aria-busy="true"]')).toBeNull()
    expect(screen.getAllByRole('status')).toHaveLength(1)
  })

  it('снимает отложенный индикатор при уходе и начинает заново при новом ожидании', () => {
    const initialTimers = vi.getTimerCount()
    const first = render(<RouteLoading />)
    act(() => { vi.advanceTimersByTime(100) })
    first.unmount()
    expect(vi.getTimerCount()).toBe(initialTimers)
    render(<RouteLoading />)
    act(() => { vi.advanceTimersByTime(100) })
    expect(screen.getByTestId('route-loading').textContent).toBe('')
    act(() => { vi.advanceTimersByTime(100) })
    expect(screen.getByTestId('route-loading').textContent).toBe('Загружаем…')
  })
})
