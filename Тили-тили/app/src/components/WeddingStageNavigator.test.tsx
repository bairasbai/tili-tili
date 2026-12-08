import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { setI18nLang } from '@/lib/i18n'
import { WeddingStageNavigator } from './WeddingStageNavigator'

afterEach(() => setI18nLang('ru'))

describe('WeddingStageNavigator', () => {
  it('links directly to an existing tool, keeping other stages accessible through disclosure', () => {
    render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<WeddingStageNavigator stage="mid" />} />
          <Route path="/wedding/seating" element={<h1>Страница рассадки</h1>} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { name: 'Детали и зал' })).toBeDefined()
    const summary = screen.getByText('Другие этапы')
    const disclosure = summary.closest('details')
    expect(disclosure?.open).toBe(false)
    expect(disclosure?.querySelector('a[href="/wedding/budget"]')).not.toBeNull()
    expect(disclosure?.querySelector('a[href="/tools/speech"]')).not.toBeNull()
    fireEvent.click(screen.getByRole('link', { name: 'Рассадка' }))
    expect(screen.getByRole('heading', { name: 'Страница рассадки' })).toBeDefined()
  })

  it('does not claim progress or pick a stage without a wedding date', () => {
    render(<MemoryRouter><WeddingStageNavigator stage={null} /></MemoryRouter>)
    expect(screen.getByText('Без даты этап подготовки не определяется.')).toBeDefined()
    expect(screen.queryByText('Рекомендуемый этап')).toBeNull()
    expect(screen.getByText('Все этапы').closest('details')?.querySelectorAll('a')).toHaveLength(8)
  })

  it('localizes the past-date state and keeps the links', () => {
    setI18nLang('en')
    render(<MemoryRouter><WeddingStageNavigator stage="past" /></MemoryRouter>)
    expect(screen.getByText('The wedding date has passed.')).toBeDefined()
    expect(screen.getByText('All stages').closest('details')?.querySelectorAll('a')).toHaveLength(8)
  })
})
