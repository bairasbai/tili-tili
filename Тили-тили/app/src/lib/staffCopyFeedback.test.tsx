// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { StaffCopyButton } from '@/components/StaffCopyButton'
import { setI18nLang } from './i18n'

const copyText = vi.hoisted(() => vi.fn())
vi.mock('./utils', () => ({ copyText: (...args: unknown[]) => copyText(...args) }))
afterEach(() => { cleanup(); copyText.mockReset(); setI18nLang('ru') })

const button = (value = 'test-only') => <StaffCopyButton key={value} value={value} label="Copy" className="" />
it('keeps feedback tied to the actual result and blocks a second pending click', async () => {
  let finish!: (value: boolean) => void
  copyText.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve }))
  render(button())
  const control = screen.getByRole<HTMLButtonElement>('button', { name: 'Copy' })
  fireEvent.click(control)
  expect(control.disabled).toBe(true)
  expect(screen.getByRole('status').textContent).toBe('')
  fireEvent.click(control)
  expect(copyText).toHaveBeenCalledTimes(1)
  await act(async () => finish(false))
  expect(control.disabled).toBe(false)
  expect(screen.getByRole('status').textContent).toContain('Копирование недоступно')
  copyText.mockResolvedValueOnce(true)
  fireEvent.click(control)
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Скопировано'))
})
it('handles rejection and translates the error', async () => {
  setI18nLang('en')
  copyText.mockRejectedValueOnce(new Error('fixture'))
  render(button())
  fireEvent.click(screen.getByRole('button'))
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Copy did not work'))
})
it('does not transfer an old completion to a replacement value', async () => {
  let finish!: (value: boolean) => void
  copyText.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve }))
  const { rerender } = render(button('test-A'))
  fireEvent.click(screen.getByRole('button'))
  const oldIsCurrent = copyText.mock.calls[0]![1] as () => boolean
  rerender(button('test-B'))
  expect(oldIsCurrent()).toBe(false)
  await act(async () => finish(true))
  expect(screen.getByRole('status').textContent).toBe('')
  copyText.mockResolvedValueOnce(true)
  fireEvent.click(screen.getByRole('button'))
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Скопировано'))
  expect(copyText.mock.calls[1]![0]).toBe('test-B')
})
