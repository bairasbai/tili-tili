// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ShortlistReplaceDialog } from '@/components/chrome'
import { getI18nLang, setI18nLang } from '@/lib/i18n'

function Fixture({ busy, onReplace }: { busy: boolean; onReplace: () => void }) {
  const [open, setOpen] = useState(false)
  return <>
    <button onClick={() => setOpen(true)}>Открыть</button>
    {open && <ShortlistReplaceDialog entries={[]} incomingName="Алина" busy={busy} error={null}
      onClose={() => setOpen(false)} onReplace={onReplace} />}
  </>
}

describe('DES-B1-10: клавиатура диалога кандидатов', () => {
  afterEach(cleanup)
  it('явная отмена и цикл фокуса без замены', () => {
    const previous = getI18nLang()
    setI18nLang('ru')
    try {
      const onReplace = vi.fn()
      render(<Fixture busy={false} onReplace={onReplace} />)
      const opener = screen.getByRole('button', { name: 'Открыть' })
      opener.focus()
      fireEvent.click(opener)
      const dialog = screen.getByRole('dialog')
      const close = within(dialog).getByRole('button', { name: 'Закрыть' })
      const cancel = within(dialog).getByRole('button', { name: 'Отмена' })
      expect(document.activeElement).toBe(close)
      expect(fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })).toBe(false)
      expect(document.activeElement).toBe(cancel)
      expect(fireEvent.keyDown(cancel, { key: 'Tab' })).toBe(false)
      expect(document.activeElement).toBe(close)
      fireEvent.click(cancel)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(opener)
      expect(onReplace).not.toHaveBeenCalled()
    } finally { cleanup(); setI18nLang(previous) }
  })

  it('пока кнопки заняты, Tab остаётся в диалоге; после ожидания фокус на закрытии', () => {
    const previous = getI18nLang()
    setI18nLang('ru')
    try {
      const onReplace = vi.fn()
      const view = render(<Fixture busy={false} onReplace={onReplace} />)
      fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
      const dialog = screen.getByRole('dialog')
      view.rerender(<Fixture busy={true} onReplace={onReplace} />)
      const active = document.activeElement as HTMLElement
      expect(dialog.contains(active)).toBe(true)
      expect(active.tabIndex).toBe(-1)
      expect(fireEvent.keyDown(active, { key: 'Tab' })).toBe(false)
      expect(document.activeElement).toBe(active)
      expect(fireEvent.keyDown(active, { key: 'Tab', shiftKey: true })).toBe(false)
      view.rerender(<Fixture busy={false} onReplace={onReplace} />)
      expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Закрыть' }))
      expect(onReplace).not.toHaveBeenCalled()
    } finally { cleanup(); setI18nLang(previous) }
  })
})
