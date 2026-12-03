// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ToolTabs } from './ToolTabs'

afterEach(cleanup)

const tabs = [
  { id: 'light', label: 'Light', content: <input aria-label="Photo date" defaultValue="2026-12-03" /> },
  { id: 'kit', label: 'Kit', content: <button type="button">Open kit</button> },
] as const

it('connects the accessible tabs to panels and keeps edits when switching by pointer', () => {
  render(<ToolTabs tabs={tabs} title="Tools" />)
  const list = screen.getByRole('tablist', { name: 'Tools' })
  const light = within(list).getByRole('tab', { name: 'Light' })
  const kit = within(list).getByRole('tab', { name: 'Kit' })
  expect(light.getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel', { name: 'Light' }).id)
  expect(light.getAttribute('aria-selected')).toBe('true')
  expect(kit.tabIndex).toBe(-1)
  expect(screen.queryByRole('button', { name: 'Open kit' })).toBeNull()
  fireEvent.change(screen.getByRole('textbox', { name: 'Photo date' }), { target: { value: '2026-12-04' } })
  fireEvent.click(kit)
  expect(screen.queryByRole('textbox', { name: 'Photo date' })).toBeNull()
  expect(within(screen.getByRole('tabpanel', { name: 'Kit' })).getByRole('button', { name: 'Open kit' })).toBeTruthy()
  fireEvent.click(light)
  expect(screen.getByRole('textbox', { name: 'Photo date' })).toHaveProperty('value', '2026-12-04')
})

it('wraps with arrow keys and moves both focus and selection with Home or End', () => {
  render(<ToolTabs tabs={tabs} title="Tools" />)
  const light = screen.getByRole('tab', { name: 'Light' })
  const kit = screen.getByRole('tab', { name: 'Kit' })
  light.focus()
  fireEvent.keyDown(light, { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(kit)
  expect(kit.tabIndex).toBe(0)
  fireEvent.keyDown(kit, { key: 'ArrowRight' })
  expect(document.activeElement).toBe(light)
  fireEvent.keyDown(light, { key: 'End' })
  expect(kit.getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(kit)
  fireEvent.keyDown(kit, { key: 'Home' })
  expect(light.getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(light)
})

it('keeps the first panel and its focus when access adds or removes a tab', () => {
  const result = render(<ToolTabs tabs={[tabs[0]]} title="Tools" />)
  const date = screen.getByRole('textbox', { name: 'Photo date' })
  date.focus()
  fireEvent.change(date, { target: { value: '2026-12-05' } })
  expect(screen.queryByRole('tablist')).toBeNull()
  result.rerender(<ToolTabs tabs={tabs} title="Tools" />)
  expect(screen.getByRole('tab', { name: 'Light' }).getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(date)
  expect(date).toHaveProperty('value', '2026-12-05')
  result.rerender(<ToolTabs tabs={[tabs[0]]} title="Tools" />)
  expect(document.activeElement).toBe(date)
  expect(screen.getByRole('textbox', { name: 'Photo date' })).toBe(date)
})

it('moves focus out of a removed panel and keeps the current panel open when access returns', () => {
  const result = render(<ToolTabs tabs={tabs} title="Tools" />)
  fireEvent.click(screen.getByRole('tab', { name: 'Kit' }))
  screen.getByRole('button', { name: 'Open kit' }).focus()
  result.rerender(<ToolTabs tabs={[tabs[0]]} title="Tools" />)
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Tools' }))
  const date = screen.getByRole('textbox', { name: 'Photo date' })
  date.focus()
  result.rerender(<ToolTabs tabs={tabs} title="Tools" />)
  expect(document.activeElement).toBe(date)
  expect(screen.getByRole('tab', { name: 'Light' }).getAttribute('aria-selected')).toBe('true')
})
