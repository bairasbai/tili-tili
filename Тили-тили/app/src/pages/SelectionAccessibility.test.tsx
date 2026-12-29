// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StoreProvider } from '@/lib/store'
import Quiz from './Quiz'
import { VendorProfileWizard } from './VendorApp'

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('tt_auth', JSON.stringify({ accessToken: 'a', refreshToken: 'r' }))
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input).replace(/^\/api/, '').split('?')[0]
    if (path === '/catalog/categories') return Response.json([
      { id: 'photo', title: 'Фотограф', icon: '📷' },
      { id: 'venue', title: 'Площадка', icon: '🌿' },
    ])
    if (path === '/vendor/profile') return Response.json({ error: { code: 'not_found' } }, { status: 404 })
    if (path === '/users/me') return Response.json({ name: 'Анна' })
    return Response.json([])
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))
const pressed = (name: string) => button(name).getAttribute('aria-pressed')

it('подрядчик видит выбранную категорию и попадает в начало нового шага в обе стороны', async () => {
  render(<MemoryRouter initialEntries={['/vendor-app/profile']}><StoreProvider><VendorProfileWizard /></StoreProvider></MemoryRouter>)
  await screen.findByRole('button', { name: 'Фотограф' })
  await waitFor(() => expect(button('Далее').hasAttribute('disabled')).toBe(false))
  const header = screen.getByRole('group', { name: /Шаг 1 из 5 · Категория/ })
  const scroll = vi.fn()
  header.scrollIntoView = scroll
  expect(document.activeElement).not.toBe(header)
  expect(pressed('Фотограф')).toBe('false')
  const reveal = vi.fn()
  button('Площадка').scrollIntoView = reveal
  click('Площадка')
  expect(reveal).toHaveBeenCalledWith(expect.objectContaining({ block: 'nearest' }))
  click('Фотограф')
  expect(pressed('Площадка')).toBe('false')
  expect(pressed('Фотограф')).toBe('true')
  expect(scroll).not.toHaveBeenCalled()
  click('Далее')
  expect(document.activeElement).toBe(screen.getByRole('group', { name: /Шаг 2 из 5 · О себе/ }))
  expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }))
  fireEvent.click(screen.getByText('Назад'))
  expect(document.activeElement).toBe(screen.getByRole('group', { name: /Шаг 1 из 5 · Категория/ }))
  expect(scroll).toHaveBeenCalledTimes(2)
  expect(pressed('Фотограф')).toBe('true')
})

it('анкета пары сообщает о смене города, единственном и нескольких выбранных ответах', () => {
  render(<MemoryRouter initialEntries={['/quiz']}><StoreProvider><Quiz /></StoreProvider></MemoryRouter>)
  click('Пропустить вопрос')
  click('Уфа')
  click('Москва')
  expect(pressed('Уфа')).toBe('false')
  expect(pressed('Москва')).toBe('true')
  expect(button('Москва').querySelector('svg[aria-hidden="true"]')).not.toBeNull()
  expect(button('Уфа').querySelector('svg')).toBeNull()
  click('Уточнить детали')
  click('До 30')
  click('30–60')
  expect(pressed('До 30')).toBe('false')
  expect(pressed('30–60')).toBe('true')
  click('Далее')
  for (let i = 0; i < 4; i++) click('Пропустить вопрос')
  click('Площадка')
  click('Фотограф')
  expect(pressed('Площадка')).toBe('true')
  expect(pressed('Фотограф')).toBe('true')
  click('Пока ничего')
  expect(pressed('Площадка')).toBe('false')
  expect(pressed('Фотограф')).toBe('false')
  expect(pressed('Пока ничего')).toBe('true')
})
