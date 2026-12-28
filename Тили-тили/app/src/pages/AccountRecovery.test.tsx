import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AccountRecovery from './AccountRecovery'
import { api, ApiError } from '@/lib/api/client'
import { captureRecoveryLink, clearRecoveryLink, recoveryLink } from '@/lib/recoveryLink'

const attemptId = '11111111-1111-4111-8111-111111111111'
const emailProof = '1'.repeat(64)
const recoveryKey = 'A'.repeat(43)

function renderRecovery(enabled = true) {
  const get = vi.spyOn(api, 'get').mockResolvedValue({ enabled })
  const post = vi.spyOn(api, 'post').mockResolvedValue({ expiresIn: 300, resendAfter: 60 })
  render(<MemoryRouter><AccountRecovery /></MemoryRouter>)
  return { get, post }
}

afterEach(() => {
  cleanup()
  clearRecoveryLink()
  vi.restoreAllMocks()
})

describe('public account recovery', () => {
  it('checks availability and requests a link without an account token', async () => {
    const { get, post } = renderRecovery()
    const email = await screen.findByRole('textbox', { name: 'Резервная почта' })
    fireEvent.change(email, { target: { value: 'person@example.invalid' } })
    fireEvent.click(screen.getByRole('button', { name: 'Запросить письмо' }))
    expect(await screen.findByText(/Если резервная почта привязана/)).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/auth/recovery/availability', { auth: false })
    expect(post).toHaveBeenCalledWith('/auth/recovery/request', { email: 'person@example.invalid' },
      expect.objectContaining({ auth: false }))
  })

  it('waits for consent to submit the factors, then confirms the new number and erases the proof', async () => {
    expect(captureRecoveryLink(`#recovery=${attemptId}&proof=${emailProof}`)).toBe('restore')
    const { post } = renderRecovery()
    const key = await screen.findByLabelText('Сохранённый код восстановления')
    expect(post).not.toHaveBeenCalled()
    fireEvent.change(key, { target: { value: recoveryKey } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Новый номер телефона' }), { target: { value: '+79001234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Получить SMS' }))
    const code = await screen.findByLabelText('Код из SMS')
    const factors = { emailProof, recoveryKey, phone: '+79001234567' }
    expect(post).toHaveBeenNthCalledWith(1, `/auth/recovery/${attemptId}/send-sms`, factors,
      expect.objectContaining({ auth: false }))
    fireEvent.change(code, { target: { value: '804172' } })
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить смену номера' }))
    expect(await screen.findByRole('heading', { name: 'Номер изменён' })).toBeTruthy()
    expect(post).toHaveBeenNthCalledWith(2, `/auth/recovery/${attemptId}/verify-sms`, { ...factors, code: '804172' },
      expect.objectContaining({ auth: false }))
    expect(recoveryLink()).toBeUndefined()
    expect(screen.getByRole('link', { name: 'Войти по SMS' }).getAttribute('href')).toBe('/auth')
  })

  it('rejects duplicate proof fragments and leaves the normal login visible when disabled', async () => {
    expect(captureRecoveryLink(`#recovery=${attemptId}&proof=${emailProof}&proof=${emailProof}`)).toBe('restore')
    expect(recoveryLink()).toBeNull()
    const { post } = renderRecovery(false)
    await waitFor(() => expect(screen.getByText('Резервное восстановление пока недоступно')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Запросить письмо' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Войти по SMS' })).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
  })

  it('requests a fresh link after a malformed email link without sending recovery factors', async () => {
    captureRecoveryLink('#recovery=malformed&proof=invalid')
    const { post } = renderRecovery()
    const email = await screen.findByRole('textbox', { name: 'Резервная почта' })
    expect(document.activeElement).toBe(email)
    expect(screen.getByRole('alert').textContent).toBe('Ссылка восстановления неверна. Запросите новое письмо.')
    expect(screen.queryByLabelText('Сохранённый код восстановления')).toBeNull()
    fireEvent.change(email, { target: { value: 'person@example.invalid' } })
    fireEvent.click(screen.getByRole('button', { name: 'Запросить письмо' }))
    const notice = await screen.findByText(/Если резервная почта привязана/)
    expect(document.activeElement).toBe(notice)
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/auth/recovery/request', { email: 'person@example.invalid' }, expect.anything())
  })

  it('keeps the phone on step change, clears both codes and gives the saved-key field focus', async () => {
    captureRecoveryLink(`#recovery=${attemptId}&proof=${emailProof}`)
    const { post } = renderRecovery()
    post.mockResolvedValueOnce({ expiresIn: 300, resendAfter: 60 })
      .mockRejectedValueOnce(new ApiError('http', 401, 'unauthorized', 'Invalid synthetic code 804172'))
    const key = await screen.findByLabelText<HTMLInputElement>('Сохранённый код восстановления')
    const phone = screen.getByLabelText<HTMLInputElement>('Новый номер телефона')
    fireEvent.change(key, { target: { value: recoveryKey } })
    fireEvent.change(phone, { target: { value: '+79000000001' } })
    fireEvent.click(screen.getByRole('button', { name: 'Получить SMS' }))
    const code = await screen.findByLabelText<HTMLInputElement>('Код из SMS')
    fireEvent.change(code, { target: { value: '804172' } })
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить смену номера' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Подтверждение недействительно или истекло. Проверьте данные или начните восстановление заново.')
    fireEvent.click(screen.getByRole('button', { name: 'Изменить номер или повторить SMS' }))
    const newKey = await screen.findByLabelText<HTMLInputElement>('Сохранённый код восстановления')
    expect(newKey.value).toBe('')
    expect(document.activeElement).toBe(newKey)
    expect(screen.getByLabelText<HTMLInputElement>('Новый номер телефона').value).toBe('+79000000001')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Уже получили код?' }).disabled).toBe(true)
    fireEvent.change(newKey, { target: { value: recoveryKey } })
    fireEvent.click(screen.getByRole('button', { name: 'Уже получили код?' }))
    expect(screen.getByLabelText<HTMLInputElement>('Код из SMS').value).toBe('')
    expect(post).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Запросить новую ссылку' }))
    const email = await screen.findByRole('textbox', { name: 'Резервная почта' })
    expect(document.activeElement).toBe(email)
    expect(recoveryLink()).toBeUndefined()
    expect(screen.queryByLabelText('Новый номер телефона')).toBeNull()
  })

  it('accepts an SMS already received after the send response is lost', async () => {
    captureRecoveryLink(`#recovery=${attemptId}&proof=${emailProof}`)
    const { post } = renderRecovery()
    post.mockRejectedValueOnce(new ApiError('timeout', 0, 'timeout', 'Время ожидания истекло'))
    fireEvent.change(await screen.findByLabelText('Сохранённый код восстановления'), { target: { value: recoveryKey } })
    fireEvent.change(screen.getByLabelText('Новый номер телефона'), { target: { value: '+79000000001' } })
    fireEvent.click(screen.getByRole('button', { name: 'Получить SMS' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Уже получили код?' }))
    const code = screen.getByLabelText('Код из SMS')
    expect(document.activeElement).toBe(code)
    fireEvent.change(code, { target: { value: '804172' } })
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить смену номера' }))
    expect(await screen.findByRole('heading', { name: 'Номер изменён' })).toBeTruthy()
    expect(post.mock.calls.map(([path]) => path)).toEqual([
      `/auth/recovery/${attemptId}/send-sms`, `/auth/recovery/${attemptId}/verify-sms`,
    ])
  })
})
