// @vitest-environment jsdom
import { Suspense } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { Support } from '@/pages/Account'
import { getI18nLang, setI18nLang } from '@/lib/i18n'

const deferred = vi.hoisted(() => {
  let release!: () => void
  const promise = new Promise<void>(resolve => { release = resolve })
  return { promise, release }
})
vi.mock('@/pages/SupportCases', async () => {
  await deferred.promise
  return { SupportCases: () => <p>Тестовый блок поддержки</p> }
})

const initialLanguage = getI18nLang()
afterEach(() => { cleanup(); deferred.release(); setI18nLang(initialLanguage) })

it('медленная загрузка блока обращений оставляет FAQ и контакты на экране', async () => {
  setI18nLang('ru')
  render(<MemoryRouter><Suspense fallback={<p>Глобальная загрузка</p>}><Support /></Suspense></MemoryRouter>)
  expect((await screen.findByRole('status')).textContent).toContain('Загружаем…')
  expect(screen.queryByText('Глобальная загрузка')).toBeNull()
  expect(screen.getByRole('link', { name: 'Написать на почту' })).toBeTruthy()
  const question = screen.getByRole('button', { name: 'Как гость отвечает на приглашение?' })
  fireEvent.click(question)
  expect(question.getAttribute('aria-expanded')).toBe('true')

  await act(async () => { deferred.release(); await deferred.promise })
  expect(await screen.findByText('Тестовый блок поддержки')).toBeTruthy()
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByRole('button', { name: 'Как гость отвечает на приглашение?' }).getAttribute('aria-expanded')).toBe('true')
  expect(screen.queryByText('Глобальная загрузка')).toBeNull()
})
