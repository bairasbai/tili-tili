import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AntiGiftRemoveButton } from './AntiGiftRemoveButton'

afterEach(cleanup)

const base = ['A', 'B']
const shown = {}
const defaults = { label: 'A', weddingId: 'synthetic', base, shown, locked: false }
const props = () => ({ ...defaults, onConfirm: vi.fn(), focusFallback: vi.fn() })

describe('anti-list removal confirmation', () => {
  it('does not invoke the callback until explicitly confirmed', () => {
    const p = props()
    render(<AntiGiftRemoveButton {...p} />)
    fireEvent.click(screen.getByRole('button', { name: 'Удалить: A' }))
    expect(p.onConfirm).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Отмена' }))
    expect(p.onConfirm).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Удалить: A' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Удалить' }))
    expect(p.onConfirm).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['unavailable wedding', { weddingId: null }],
    ['different wedding', { weddingId: 'other' }],
    ['different item', { label: 'B' }],
    ['replaced base list', { base: [...base] }],
    ['replaced shown snapshot', { shown: {} }],
    ['locked list', { locked: true }],
  ])('cannot confirm after a change to the %s', (_, changes) => {
    const p = props()
    const view = render(<AntiGiftRemoveButton {...p} />)
    fireEvent.click(screen.getByRole('button', { name: 'Удалить: A' }))
    view.rerender(<AntiGiftRemoveButton {...p} {...changes} />)
    expect((within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Удалить' }) as HTMLButtonElement).disabled).toBe(true)
    expect(p.onConfirm).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Отмена' }))
    expect(p.onConfirm).not.toHaveBeenCalled()
  })
})
