// @vitest-environment jsdom
import { Suspense } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Support } from '@/pages/Account'
import { getI18nLang, setI18nLang } from '@/lib/i18n'

vi.mock('@/pages/SupportCases', () => ({ SupportCases: () => null }))

describe('Раскрытие FAQ поддержки', () => {
  const initialLanguage = getI18nLang()
  afterEach(() => { cleanup(); setI18nLang(initialLanguage) })

  it('кнопки сообщают состояние и управляют собственными панелями', async () => {
    setI18nLang('ru')
    render(<MemoryRouter><Suspense fallback={null}><Support /></Suspense></MemoryRouter>)
    const first = await screen.findByRole('button', { name: 'Как работает бронирование даты?' })
    const second = screen.getByRole('button', { name: 'Платформа берёт комиссию?' })
    const panel = (button: HTMLElement) => {
      const id = button.getAttribute('aria-controls')
      expect(id).toBeTruthy()
      const answer = document.getElementById(id!)
      expect(answer).toBeInstanceOf(HTMLParagraphElement)
      expect(button.contains(answer)).toBe(false)
      return answer as HTMLParagraphElement
    }
    const a = panel(first), b = panel(second)
    expect(a.id).not.toBe(b.id)
    expect(a.textContent).toContain('Мягкая бронь (hold) держит дату 72 часа.')
    expect(b.textContent).toContain('Сейчас «Тили-тили» полностью бесплатна')
    expect(first.getAttribute('aria-expanded')).toBe('true')
    expect(second.getAttribute('aria-expanded')).toBe('false')
    expect(a.hidden).toBe(false)
    expect(b.hidden).toBe(true)
    fireEvent.click(second)
    expect(first.getAttribute('aria-expanded')).toBe('false')
    expect(second.getAttribute('aria-expanded')).toBe('true')
    expect(a.hidden).toBe(true)
    expect(b.hidden).toBe(false)
    fireEvent.click(b)
    expect(second.getAttribute('aria-expanded')).toBe('true')
    expect(b.hidden).toBe(false)
    fireEvent.click(second)
    expect(second.getAttribute('aria-expanded')).toBe('false')
    expect(b.hidden).toBe(true)
  })
})
