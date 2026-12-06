import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WeddingStageNavigator } from './WeddingStageNavigator'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('preparation navigation', () => {
  it('keeps all stage destinations reachable and selection does not invent progress', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-01-01T12:00:00Z'))
    render(<MemoryRouter><WeddingStageNavigator date="2027-12-01" timeZone="Europe/Moscow" /></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'Бюджет' }).getAttribute('href')).toBe('/wedding/budget')
    fireEvent.click(screen.getByRole('button', { name: 'Все этапы' }))
    expect(screen.getByRole('link', { name: 'Речи и клятвы' }).getAttribute('href')).toBe('/tools/speech')
    expect(screen.getByRole('link', { name: 'День X' }).getAttribute('href')).toBe('/dayx')
    expect(screen.getAllByRole('link')).toHaveLength(9)
    expect(screen.getByRole('button', { name: 'Все этапы' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByText(/%/)).toBeNull()
  })
  it('offers manual selection instead of guessing a stage without a known date and zone', () => {
    render(<MemoryRouter><WeddingStageNavigator date={null} timeZone={null} /></MemoryRouter>)
    expect(screen.getByText(/Этап можно выбрать вручную/)).toBeTruthy()
    expect(screen.getAllByRole('link')).toHaveLength(9)
    fireEvent.click(screen.getByRole('button', { name: /Детали и зал/ }))
    expect(screen.getByRole('link', { name: 'Меню банкета' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Бюджет' })).toBeNull()
  })
})
