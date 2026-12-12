import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useInlineFormFocus } from './useInlineFormFocus'

function Form({ open, fieldReady = true, triggerReady = true }: {
  open: boolean
  fieldReady?: boolean
  triggerReady?: boolean
}) {
  const { triggerRef, fieldRef } = useInlineFormFocus(open)
  return (
    <>
      {open ? <div>{fieldReady && <input ref={fieldRef} aria-label="Имя" />}</div>
        : <button ref={triggerRef} disabled={!triggerReady}>Добавить</button>}
      <button>Оставить фокус здесь</button>
    </>
  )
}

function ArchivedForm({ open, expanded }: { open: boolean; expanded: boolean }) {
  const { triggerRef, fieldRef, fallbackRef } = useInlineFormFocus(open)
  return (
    <>
      {open && <input ref={fieldRef} aria-label="Имя" />}
      <details open={expanded}>
        <summary ref={fallbackRef} tabIndex={0}>Архив</summary>
        <button ref={triggerRef}>Редактировать</button>
      </details>
    </>
  )
}

afterEach(cleanup)

describe('Фокус встроенной формы', () => {
  it('фокусирует поле при появлении и возвращает фокус к заново созданной кнопке', () => {
    const view = render(<Form open={false} />)
    screen.getByRole('button', { name: 'Добавить' }).focus()
    view.rerender(<Form open fieldReady={false} />)
    view.rerender(<Form open />)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Имя' }))
    view.rerender(<Form open={false} />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Добавить' }))
  })

  it('ждёт, пока кнопка снова станет доступна', () => {
    const view = render(<Form open />)
    view.rerender(<Form open={false} triggerReady={false} />)
    expect(document.activeElement).toBe(document.body)
    view.rerender(<Form open={false} />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Добавить' }))
  })

  it('оставляет фокус там, куда его увёл пользователь', () => {
    const view = render(<Form open fieldReady={false} />)
    const other = screen.getByRole('button', { name: 'Оставить фокус здесь' })
    other.focus()
    other.blur()
    view.rerender(<Form open />)
    expect(document.activeElement).toBe(document.body)
    other.focus()
    view.rerender(<Form open={false} />)
    expect(document.activeElement).toBe(other)
  })

  it('возвращает фокус к заголовку, если исходная кнопка скрыта в свёрнутом архиве', () => {
    const view = render(<ArchivedForm open={false} expanded />)
    screen.getByRole('button', { name: 'Редактировать' }).focus()
    view.rerender(<ArchivedForm open expanded />)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Имя' }))
    view.rerender(<ArchivedForm open={false} expanded={false} />)
    expect(document.activeElement).toBe(screen.getByText('Архив'))
  })
})
