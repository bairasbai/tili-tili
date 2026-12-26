// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ReferralCopyButton } from '@/components/ReferralCopyButton'
import { setI18nLang } from './i18n'

const copyText = vi.hoisted(() => vi.fn())
vi.mock('./utils', () => ({ copyText: (...args: unknown[]) => copyText(...args) }))
afterEach(() => { cleanup(); copyText.mockReset(); vi.useRealTimers(); setI18nLang('ru') })
const current = () => true
const control = () => screen.getByRole<HTMLButtonElement>('button')
const status = () => screen.getByRole('status').textContent
const button = (value = 'fixture-a') => <ReferralCopyButton key={value} value={value} isOriginCurrent={current} />

it('shows success only after completion and retries a failed attempt', async () => {
  let finish!: (ok: boolean) => void
  copyText.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve }))
  render(button())
  fireEvent.click(control())
  expect(control().disabled).toBe(true)
  expect(status()).toBe('')
  fireEvent.click(control())
  expect(copyText).toHaveBeenCalledTimes(1)
  await act(async () => finish(false))
  expect(control().disabled).toBe(false)
  expect(status()).toContain('Копирование недоступно')
  copyText.mockResolvedValueOnce(true)
  await act(async () => fireEvent.click(control()))
  expect(status()).toBe('Скопировано')
})

it('does not let an earlier success timer clear a later pending result', async () => {
  vi.useFakeTimers()
  copyText.mockResolvedValueOnce(true)
  let finish!: (ok: boolean) => void
  copyText.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve }))
  render(button())
  await act(async () => fireEvent.click(control()))
  expect(status()).toBe('Скопировано')
  fireEvent.click(control())
  act(() => vi.advanceTimersByTime(1500))
  expect(control().disabled).toBe(true)
  expect(status()).toBe('')
  await act(async () => finish(true))
  expect(status()).toBe('Скопировано')
  act(() => vi.advanceTimersByTime(1500))
  expect(status()).toBe('')
})

it('keeps a late result off the replacement control and translates failure', async () => {
  setI18nLang('en')
  let finish!: (ok: boolean) => void
  copyText.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve }))
  const view = render(button())
  fireEvent.click(control())
  view.rerender(button('fixture-b'))
  await act(async () => finish(true))
  expect(status()).toBe('')
  expect(control().disabled).toBe(false)
  copyText.mockRejectedValueOnce(new Error('fixture'))
  await act(async () => fireEvent.click(control()))
  expect(status()).toContain('Copy did not work')
  expect(copyText.mock.calls[1]![0]).toBe('fixture-b')
})
