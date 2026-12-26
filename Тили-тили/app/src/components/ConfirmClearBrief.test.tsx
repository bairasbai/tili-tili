import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmClearBrief } from './ConfirmClearBrief'

afterEach(cleanup)
const brief = Object.freeze({ a: 'A' })
const defaults = { source: 'synthetic', version: '1', brief, disabled: false, className: '' }
const props = () => ({ ...defaults, onConfirm: vi.fn(), focusFallback: vi.fn() })
const trigger = () => screen.getByRole('button', { name: 'Очистить пожелания' })
const dialog = () => screen.getByRole('alertdialog')
const confirm = () => within(dialog()).getByRole('button', { name: 'Подтвердить очистку' }) as HTMLButtonElement

describe('clear saved preferences confirmation', () => {
  it('opens and cancels with no call; explicit confirmation invokes once', () => {
    const p = props()
    render(<ConfirmClearBrief {...p} />)
    fireEvent.click(trigger())
    expect(p.onConfirm).not.toHaveBeenCalled()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Отмена' }))
    expect(p.onConfirm).not.toHaveBeenCalled()
    fireEvent.click(trigger())
    fireEvent.click(confirm())
    expect(p.onConfirm).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['version', { version: '2' }],
    ['source', { source: 'other' }],
    ['brief identity', { brief: { ...brief } }],
    ['enabled state', { disabled: true }],
  ])('cannot confirm after a change to the %s', (_, changes) => {
    const p = props()
    const view = render(<ConfirmClearBrief {...p} />)
    fireEvent.click(trigger())
    view.rerender(<ConfirmClearBrief {...p} {...changes} />)
    expect(confirm().disabled).toBe(true)
    expect(p.onConfirm).not.toHaveBeenCalled()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Отмена' }))
    expect(p.onConfirm).not.toHaveBeenCalled()
  })
  it('returns focus to the fallback when the trigger becomes disabled while open', async () => {
    const p = props()
    const view = render(<ConfirmClearBrief {...p} />)
    fireEvent.click(trigger())
    view.rerender(<ConfirmClearBrief {...p} disabled />)
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Отмена' }))
    await waitFor(() => expect(p.focusFallback).toHaveBeenCalledTimes(1))
    expect(p.onConfirm).not.toHaveBeenCalled()
  })
})
