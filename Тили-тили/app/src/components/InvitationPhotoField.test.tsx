import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PhotoField } from './InvitationPuckEditor'
import { invitationPhoto } from '@/lib/invitationDesign'

vi.mock('@puckeditor/core', () => ({ Puck: () => null }))
vi.mock('@/lib/invitationDesign', () => ({ invitationPhoto: vi.fn() }))
vi.mock('@/lib/i18n', () => ({ t: (key: string) => key, getI18nLang: () => 'ru' }))

const SAMPLE = 'data:image/png;base64,AA=='

describe('PhotoField clears only the current unsaved field', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks() })

  it('clears local photo, keeps caption, focuses chooser, does not load a file', () => {
    const changed = vi.fn(), pending = vi.fn()
    function Draft() {
      const [value, setValue] = useState(SAMPLE)
      return <><p>Учебная подпись</p><PhotoField value={value} onChange={next => { changed(next); setValue(next) }} disabled={false} onPending={pending} /></>
    }
    const { container } = render(<Draft />)
    const chooser = screen.getByLabelText('Выбрать фото')
    expect(container.querySelector('img')?.getAttribute('src')).toBe(SAMPLE)
    fireEvent.click(screen.getByRole('button', { name: 'Убрать фото из приглашения' }))
    expect(changed).toHaveBeenCalledExactlyOnceWith('')
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByText('Учебная подпись')).toBeTruthy()
    expect(document.activeElement).toBe(chooser)
    expect(screen.queryByRole('button', { name: 'Убрать фото из приглашения' })).toBeNull()
    expect(pending).not.toHaveBeenCalled()
    expect(invitationPhoto).not.toHaveBeenCalled()
  })

  it('does not offer clearing an empty draft and disables clearing read-only input', () => {
    const changed = vi.fn(), pending = vi.fn()
    const { rerender } = render(<PhotoField value="" onChange={changed} disabled={false} onPending={pending} />)
    expect(screen.queryByRole('button', { name: 'Убрать фото из приглашения' })).toBeNull()
    rerender(<PhotoField value={SAMPLE} onChange={changed} disabled={true} onPending={pending} />)
    const clear = screen.getByRole('button', { name: 'Убрать фото из приглашения' }) as HTMLButtonElement
    expect(clear.disabled).toBe(true)
    fireEvent.click(clear)
    expect(changed).not.toHaveBeenCalled()
    expect(pending).not.toHaveBeenCalled()
    expect(invitationPhoto).not.toHaveBeenCalled()
  })
})
