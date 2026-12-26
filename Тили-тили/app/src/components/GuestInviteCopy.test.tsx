// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveTokens } from '@/lib/api/client'
import { GuestInviteCopy } from './GuestInviteCopy'

const copyText = vi.hoisted(() => vi.fn())
vi.mock('@/lib/utils', () => ({ copyText }))

const url = 'https://tili-tili.ru/i/AAAA-BBBB'
const row = (value = url) => <GuestInviteCopy weddingId="w1" guestId="g1" url={value} />
const button = () => screen.getByRole('button', { name: 'Копировать' })

beforeEach(() => {
  saveTokens({ accessToken: 'a', refreshToken: 'r' })
  copyText.mockReset()
})
afterEach(() => { cleanup(); saveTokens(null) })

function hold() {
  let finish!: (copied: boolean) => void
  copyText.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve }))
  return (copied: boolean) => act(async () => { finish(copied) })
}

it('copies the exact guest URL and waits for actual success', async () => {
  const finish = hold()
  render(row())
  expect(button().classList.contains('min-h-11')).toBe(true)
  expect(button().classList.contains('min-w-11')).toBe(true)
  fireEvent.click(button())
  fireEvent.click(button())
  expect(copyText).toHaveBeenCalledExactlyOnceWith(url, expect.any(Function))
  expect(screen.queryByText('Скопировано')).toBeNull()
  await finish(true)
  expect(screen.getByRole('button', { name: 'Скопировано' })).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['false', 'reject'])('does not claim success when clipboard returns %s', async failure => {
  if (failure === 'false') copyText.mockResolvedValueOnce(false)
  else copyText.mockRejectedValueOnce(new Error('Synthetic clipboard failure'))
  render(row())
  fireEvent.click(button())
  expect((await screen.findByRole('alert')).textContent).toBe('Не получилось скопировать ссылку')
  const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Скопируйте именную ссылку вручную' })
  expect(field.readOnly).toBe(true)
  expect(field.value).toBe(url)
  fireEvent.focus(field)
  expect(field.selectionStart).toBe(0)
  expect(field.selectionEnd).toBe(url.length)
  expect(screen.queryByText('Скопировано')).toBeNull()
  copyText.mockResolvedValueOnce(true)
  fireEvent.click(button())
  await screen.findByRole('button', { name: 'Скопировано' })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
})

it.each(['link', 'guest', 'wedding', 'session'])('ignores old clipboard completion after %s changes', async change => {
  const finish = hold()
  const { rerender } = render(row())
  fireEvent.click(button())
  const wasCurrent = copyText.mock.calls[0]?.[1]
  expect(wasCurrent()).toBe(true)
  if (change === 'link') rerender(row('https://tili-tili.ru/i/AAAA-CCCC'))
  else if (change === 'guest') rerender(<GuestInviteCopy weddingId="w1" guestId="g2" url={url} />)
  else if (change === 'wedding') rerender(<GuestInviteCopy weddingId="w2" guestId="g1" url={url} />)
  else act(() => saveTokens(null))
  expect(wasCurrent()).toBe(false)
  await finish(false)
  expect(button()).toBeTruthy()
  expect(screen.queryByText('Скопировано')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('removes the visible manual URL on a session or URL change', async () => {
  copyText.mockResolvedValueOnce(false)
  const { rerender } = render(row())
  fireEvent.click(button())
  await screen.findByRole('textbox', { name: 'Скопируйте именную ссылку вручную' })
  rerender(row('https://tili-tili.ru/i/AAAA-CCCC'))
  expect(screen.queryByRole('textbox')).toBeNull()
  copyText.mockResolvedValueOnce(false)
  fireEvent.click(button())
  await screen.findByRole('textbox', { name: 'Скопируйте именную ссылку вручную' })
  act(() => saveTokens(null))
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('withholds the manual URL when connection drops before the clipboard completes', async () => {
  const finish = hold()
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  try {
    render(row())
    fireEvent.click(button())
    online.mockReturnValue(false)
    expect(copyText.mock.calls[0]?.[1]()).toBe(false)
    await finish(false)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
  } finally {
    online.mockRestore()
  }
})
