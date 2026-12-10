import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import RecoverySettings from './RecoverySettings'
import { api, saveTokens } from '@/lib/api/client'
import { captureRecoveryLink, clearRecoveryLink, recoveryLink } from '@/lib/recoveryLink'

const attemptId = '11111111-1111-4111-8111-111111111111'
const issueId = '22222222-2222-4222-8222-222222222222'
const emailProof = '1'.repeat(64)
const recoveryKey = 'A'.repeat(43)
const email = 'person@example.invalid'

function signIn(userId: string) {
  saveTokens({ accessToken: `header.${btoa(JSON.stringify({ sub: userId, sid: userId + '-session' }))}.sig`, refreshToken: userId })
}

function renderSettings() {
  signIn('fixture-a')
  const get = vi.spyOn(api, 'get').mockResolvedValue({ email: null, keyActive: false })
  const post = vi.spyOn(api, 'post')
  render(<MemoryRouter><RecoverySettings /></MemoryRouter>)
  return { get, post }
}

afterEach(() => {
  cleanup()
  clearRecoveryLink()
  saveTokens(null)
  vi.restoreAllMocks()
})

describe('recovery settings', () => {
  it('asks the current session for its SMS and waits for the emailed link', async () => {
    const { post } = renderSettings()
    post.mockResolvedValueOnce({ attemptId, expiresIn: 300, resendAfter: 60 }).mockResolvedValueOnce(undefined)
    const field = await screen.findByLabelText('Резервная почта')
    fireEvent.change(field, { target: { value: email } })
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить текущий номер' }))
    const code = await screen.findByLabelText('Код из SMS')
    await waitFor(() => expect(document.activeElement).toBe(code))
    fireEvent.change(code, { target: { value: '804172' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отправить письмо' }))
    expect(await screen.findByText('Откройте письмо в этом браузере, чтобы подтвердить адрес.')).toBeTruthy()
    expect(post).toHaveBeenNthCalledWith(1, '/users/me/recovery/setup', { email },
      expect.objectContaining({ assertCurrent: expect.any(Function) }))
    expect(post).toHaveBeenNthCalledWith(2, `/users/me/recovery/setup/${attemptId}/verify-phone`, { code: '804172' },
      expect.objectContaining({ assertCurrent: expect.any(Function) }))
  })

  it('reveals the key after action and activates only after confirming it is saved', async () => {
    expect(captureRecoveryLink(`#recoverySetup=${attemptId}&proof=${emailProof}`)).toBe('setup')
    const { get, post } = renderSettings()
    post.mockResolvedValueOnce({ issueId, recoveryKey }).mockResolvedValueOnce(undefined)
    const confirm = await screen.findByRole('button', { name: 'Подтвердить почту и получить код' })
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(confirm)
    const heading = await screen.findByRole('heading', { name: 'Ваш код восстановления' })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(screen.getByText(recoveryKey)).toBeTruthy()
    expect(recoveryLink('setup')).toBeUndefined()
    const submit = screen.getByRole('button', { name: 'Включить резервный доступ' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Я сохранил код восстановления' }))
    fireEvent.click(submit)
    expect(await screen.findByText('Резервный доступ включён.')).toBeTruthy()
    expect(post).toHaveBeenNthCalledWith(1, `/users/me/recovery/setup/${attemptId}/prepare`, { emailProof }, expect.anything())
    expect(post).toHaveBeenNthCalledWith(2, `/users/me/recovery/setup/${attemptId}/activate`, { issueId }, expect.anything())
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(recoveryKey)).toBeNull()
  })

  it.each(['switch account', 'restart setup'])('blocks a late clipboard fallback after %s', async (action) => {
    captureRecoveryLink(`#recoverySetup=${attemptId}&proof=${emailProof}`)
    const { post } = renderSettings()
    post.mockResolvedValueOnce({ issueId, recoveryKey })
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить почту и получить код' }))
    const copy = await screen.findByRole('button', { name: 'Скопировать код' })
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    const operation = Object.getOwnPropertyDescriptor(document, 'execCommand')
    let rejectWriting!: (reason: Error) => void
    const writing = new Promise<void>((_resolve, reject) => { rejectWriting = reject })
    const fallback = vi.fn()
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => writing } })
    Object.defineProperty(document, 'execCommand', { configurable: true, value: fallback })
    try {
      fireEvent.click(copy)
      await act(async () => {
        if (action === 'switch account') signIn('fixture-b')
        else fireEvent.click(screen.getByRole('button', { name: 'Начать заново' }))
        rejectWriting(new Error('synthetic clipboard failure'))
      })
      expect(screen.queryByText(recoveryKey)).toBeNull()
      expect(fallback).not.toHaveBeenCalled()
      if (action === 'switch account') expect(screen.getByText('Откройте настройку из исходной сессии аккаунта.')).toBeTruthy()
      else expect(await screen.findByLabelText('Резервная почта')).toBeTruthy()
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
      else Reflect.deleteProperty(navigator, 'clipboard')
      if (operation) Object.defineProperty(document, 'execCommand', operation)
      else Reflect.deleteProperty(document, 'execCommand')
    }
  })
})
