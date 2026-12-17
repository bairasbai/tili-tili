import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/client'
import { setI18nLang } from '@/lib/i18n'
import { ChatMessageEdit, type ChatMessageEditInput, type ChatMessageEditResult } from './ChatMessageEdit'

const original = (): ChatMessageEditResult => ({
  id: 'message-1',
  text: 'Встречаемся у входа',
  revision: 0,
  editedAt: null,
  editableUntil: new Date(Date.now() + 60_000).toISOString(),
})

const editButton = () => screen.getByRole('button', { name: 'Редактировать сообщение' })
const saveButton = () => screen.getByRole('button', { name: 'Сохранить' })
const checkSaveButton = () => screen.getByRole('button', { name: 'Проверить сохранение' })
const editor = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Сообщение' })

describe('ChatMessageEdit', () => {
  beforeEach(() => setI18nLang('ru'))
  afterEach(() => cleanup())

  it('returns focus after canceling and hides the entry once permission or time runs out', () => {
    vi.useFakeTimers()
    try {
      const onSave = vi.fn<(input: ChatMessageEditInput) => Promise<ChatMessageEditResult>>()
      const message = original()
      const { rerender } = render(<ChatMessageEdit message={message} maxLength={2000} />)
      expect(screen.queryByRole('button')).toBeNull()

      rerender(<ChatMessageEdit message={message} maxLength={2000} onSave={onSave} />)
      fireEvent.click(editButton())
      expect(editor()).toBe(document.activeElement)
      expect(editor().maxLength).toBe(2000)

      fireEvent.keyDown(editor(), { key: 'Escape' })
      expect(editButton()).toBe(document.activeElement)
      expect(onSave).not.toHaveBeenCalled()

      act(() => { vi.advanceTimersByTime(60_001) })
      expect(screen.queryByRole('button')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the draft after a lost response and reuses the key only for the same write', async () => {
    const message = original()
    const lost = new ApiError('network', 0, 'network', 'Ответ потерян')
    const onSave = vi.fn<(input: ChatMessageEditInput) => Promise<ChatMessageEditResult>>()
      .mockRejectedValueOnce(lost)
      .mockRejectedValueOnce(lost)
      .mockResolvedValueOnce({ ...message, text: 'Новый адрес', revision: 1, editedAt: new Date().toISOString() })
    render(<ChatMessageEdit message={message} maxLength={4000} onSave={onSave} />)

    fireEvent.click(editButton())
    fireEvent.change(editor(), { target: { value: 'Новая точка' } })
    fireEvent.click(saveButton())
    await screen.findByRole('alert')
    expect(editor().value).toBe('Новая точка')
    expect(onSave.mock.calls[0][0].editKey).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i)

    fireEvent.click(saveButton())
    await screen.findByRole('alert')
    expect(onSave.mock.calls[1][0]).toEqual(onSave.mock.calls[0][0])

    fireEvent.change(editor(), { target: { value: 'Новый адрес' } })
    expect(screen.queryByRole('button', { name: 'Проверить сохранение' })).toBeNull()
    fireEvent.click(saveButton())
    await waitFor(() => expect(editButton()).toBe(document.activeElement))
    expect(onSave.mock.calls[2][0]).toMatchObject({ text: 'Новый адрес', expectedRevision: 0 })
    expect(onSave.mock.calls[2][0].editKey).not.toBe(onSave.mock.calls[0][0].editKey)
  })

  it.each([
    { text: 'Новая точка', revision: 1 },
    { text: 'Ещё более свежий адрес', revision: 2 },
  ])('checks a lost receipt after the feed has already shown revision $revision', async latest => {
    const message = original()
    const current = { ...message, ...latest, editedAt: new Date().toISOString() }
    let rejectFirst!: (error: ApiError) => void
    const first = new Promise<ChatMessageEditResult>((_, reject) => { rejectFirst = reject })
    const onSave = vi.fn<(input: ChatMessageEditInput) => Promise<ChatMessageEditResult>>()
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce(current)
    const { rerender } = render(<ChatMessageEdit message={message} maxLength={4000} onSave={onSave} />)

    fireEvent.click(editButton())
    fireEvent.change(editor(), { target: { value: 'Новая точка' } })
    fireEvent.click(saveButton())
    const submitted = onSave.mock.calls[0][0]
    rerender(<ChatMessageEdit message={current} maxLength={4000} onSave={onSave} />)
    await act(async () => { rejectFirst(new ApiError('network', 0, 'network', 'Ответ потерян')) })
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true)
    expect(editor().value).toBe('Новая точка')

    fireEvent.click(checkSaveButton())
    await waitFor(() => expect(editButton()).toBe(document.activeElement))
    expect(onSave.mock.calls).toEqual([[submitted], [submitted]])
    expect(screen.queryByRole('textbox', { name: 'Сообщение' })).toBeNull()
  })

  it('does not offer receipt verification after a definitive access refusal', async () => {
    const onSave = vi.fn<(input: ChatMessageEditInput) => Promise<ChatMessageEditResult>>()
      .mockRejectedValueOnce(new ApiError('network', 0, 'network', 'Ответ потерян'))
      .mockRejectedValueOnce(new ApiError('http', 403, 'forbidden', 'Доступ закрыт'))
    render(<ChatMessageEdit message={original()} maxLength={4000} onSave={onSave} />)
    fireEvent.click(editButton())
    fireEvent.change(editor(), { target: { value: 'Новая точка' } })
    fireEvent.click(saveButton())
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить сохранение' }))
    await screen.findByText('Доступ закрыт')
    expect(screen.queryByRole('button', { name: 'Проверить сохранение' })).toBeNull()
    expect(onSave).toHaveBeenCalledTimes(2)
  })

  it('never submits on a stale revision until the author sees and accepts the refreshed base', async () => {
    const message = original()
    const newer = { ...message, text: 'Встречаемся в холле', revision: 1 }
    const onSave = vi.fn<(input: ChatMessageEditInput) => Promise<ChatMessageEditResult>>()
      .mockRejectedValueOnce(new ApiError('http', 409, 'message_revision_changed', 'Сообщение уже изменилось'))
      .mockResolvedValueOnce({ ...newer, text: 'Проверю время', revision: 2 })
    const onRefresh = vi.fn()
    function Harness() {
      const [current, setCurrent] = useState(message)
      return <ChatMessageEdit message={current} maxLength={4000} onSave={onSave}
        onRefresh={() => { onRefresh(); setCurrent(newer) }} />
    }
    render(<Harness />)

    fireEvent.click(editButton())
    fireEvent.change(editor(), { target: { value: 'Проверю время' } })
    fireEvent.click(saveButton())
    await screen.findByRole('alert')
    expect(screen.queryByRole('button', { name: 'Проверить сохранение' })).toBeNull()
    expect(editor().value).toBe('Проверю время')
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }))
    expect(onRefresh).toHaveBeenCalledTimes(1)
    await screen.findByText('Встречаемся в холле')
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true)
    expect(onSave).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Продолжить редактирование' }))
    expect(editor().value).toBe('Проверю время')
    fireEvent.click(saveButton())
    await waitFor(() => expect(editButton()).toBe(document.activeElement))
    expect(onSave.mock.calls[1][0]).toMatchObject({ text: 'Проверю время', expectedRevision: 1 })
    expect(onSave.mock.calls[1][0].editKey).not.toBe(onSave.mock.calls[0][0].editKey)
  })
})
