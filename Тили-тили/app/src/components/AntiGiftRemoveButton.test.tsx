import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AntiGiftRemoveButton, canConfirmAntiGiftRemoval } from './AntiGiftRemoveButton'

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
  it('invalidates the open confirmation when a refreshed list replaces the viewed snapshot', () => {
    const p = props()
    const view = render(<AntiGiftRemoveButton {...p} />)
    fireEvent.click(screen.getByRole('button', { name: 'Удалить: A' }))
    view.rerender(<AntiGiftRemoveButton {...p} base={['A', 'B', 'C']} shown={{}} />)
    expect((within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Удалить' }) as HTMLButtonElement).disabled).toBe(true)
    expect(p.onConfirm).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Отмена' }))
    expect(p.onConfirm).not.toHaveBeenCalled()
  })
  it('uses current scope, item, reference and lock conditions', () => {
    expect(canConfirmAntiGiftRemoval(defaults, defaults)).toBe(true)
    expect(canConfirmAntiGiftRemoval(null, defaults)).toBe(false)
    expect(canConfirmAntiGiftRemoval(defaults, { ...defaults, weddingId: null })).toBe(false)
    expect(canConfirmAntiGiftRemoval(defaults, { ...defaults, weddingId: 'other' })).toBe(false)
    expect(canConfirmAntiGiftRemoval(defaults, { ...defaults, label: 'B' })).toBe(false)
    expect(canConfirmAntiGiftRemoval(defaults, { ...defaults, base: [...base] })).toBe(false)
    expect(canConfirmAntiGiftRemoval(defaults, { ...defaults, shown: {} })).toBe(false)
    expect(canConfirmAntiGiftRemoval(defaults, { ...defaults, locked: true })).toBe(false)
  })
})
