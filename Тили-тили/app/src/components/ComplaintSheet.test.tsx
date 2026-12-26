import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComplaintSheet } from './ComplaintSheet'
import { sendComplaint } from '@/lib/api/reviews'
import { getI18nLang, setI18nLang, t } from '@/lib/i18n'

vi.mock('@/lib/api/reviews', () => ({ sendComplaint: vi.fn() }))

const previousLang = getI18nLang()
afterEach(() => { cleanup(); setI18nLang(previousLang); vi.clearAllMocks() })

describe('ComplaintSheet accessibility', () => {
  it.each(['ru', 'en'] as const)('names the optional field and provides a safe close button (%s)', language => {
    setI18nLang(language)
    const onClose = vi.fn()
    render(<ComplaintSheet target="vendor" targetId="synthetic" title="Synthetic" onClose={onClose} />)
    const textarea = screen.getByRole('textbox', { name: t('Что случилось — по желанию') })
    expect(textarea.className).toContain('focus-visible:outline-[var(--rose-ink)]')
    fireEvent.change(textarea, { target: { value: 'synthetic' } })
    const close = screen.getByRole('button', { name: t('Закрыть') })
    expect(close.getAttribute('type')).toBe('button')
    expect(close.className.split(' ')).toEqual(expect.arrayContaining(['w-11', 'h-11', 'shrink-0']))
    expect(close.className).toContain('focus-visible:outline-[var(--rose-ink)]')
    fireEvent.click(close)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(sendComplaint).not.toHaveBeenCalled()
  })
})
