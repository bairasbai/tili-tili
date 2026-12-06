// @vitest-environment jsdom
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SESSION_EXPIRED } from '@/lib/api/client'
import { setI18nLang } from '@/lib/i18n'
import { VendorQuickStartCard } from './VendorQuickStartCard'

type Query = ComponentProps<typeof VendorQuickStartCard>['profile']

const draft: NonNullable<Query['data']> = {
  id: 'vendor-1',
  blocked: false,
  published: false,
  mediaRights: false,
  verified: false,
  completeness: { pct: 50, missing: ['phone', 'packages'] },
}
const published = { ...draft, published: true, mediaRights: true, verified: true }
const legacyKey = `tt_vendor_quickstart_${draft.id}`

function query(data: Query['data'], changes: Partial<Query> = {}): Query {
  return { data, loading: false, refreshing: false, error: null, forbidden: false, reload: vi.fn(), ...changes }
}

function card(profile: Query, online = true) {
  return (
    <MemoryRouter initialEntries={['/vendor-app']}>
      <Routes>
        <Route path="/vendor-app" element={<VendorQuickStartCard profile={profile} online={online} />} />
        <Route path="/vendor-app/profile" element={<h1>Мастер анкеты</h1>} />
        <Route path="/vendor-app/verification" element={<h1>Сведения о верификации</h1>} />
        <Route path="/auth" element={<h1>Вход</h1>} />
      </Routes>
    </MemoryRouter>
  )
}

beforeEach(() => setI18nLang('ru'))
afterEach(() => {
  cleanup()
  localStorage.removeItem(legacyKey)
})

it('uses the server completeness and takes the draft to the existing profile editor', () => {
  render(card(query(draft)))

  expect(screen.getByText('50%')).toBeTruthy()
  expect(screen.getByText('Не хватает: рабочего телефона, пакетов услуг')).toBeTruthy()
  expect(screen.getByText('Анкета не опубликована — пары её не видят')).toBeTruthy()
  expect(screen.getByText('Подтвердите права на фото и видео — без этого анкету не опубликовать')).toBeTruthy()
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.queryByRole('button', { name: /опубликовать/i })).toBeNull()

  fireEvent.click(screen.getByRole('link', { name: 'Продолжить заполнение анкеты' }))
  expect(screen.getByRole('heading', { name: 'Мастер анкеты' })).toBeTruthy()
})

it('changes publication and verification only when the owner response changes', () => {
  const localFlags = JSON.stringify({ published: true, photosReady: true, innSubmitted: true, telegramConnected: true })
  localStorage.setItem(legacyKey, localFlags)
  const view = render(card(query(draft)))

  expect(screen.queryByText('Анкета опубликована — вы в каталоге')).toBeNull()
  expect(screen.queryByText('Вы проверены')).toBeNull()
  expect(screen.getByRole('link', { name: 'Статус верификации' })).toBeTruthy()

  view.rerender(card(query({ ...published, completeness: { pct: 100, missing: [] } })))
  expect(screen.getByText('Анкета опубликована — вы в каталоге')).toBeTruthy()
  expect(screen.getByText('100%')).toBeTruthy()
  expect(screen.queryByText('Не хватает:', { exact: false })).toBeNull()
  expect(localStorage.getItem(legacyKey)).toBe(localFlags)

  fireEvent.click(screen.getByRole('link', { name: 'Вы проверены' }))
  expect(screen.getByRole('heading', { name: 'Сведения о верификации' })).toBeTruthy()
})

it('states the block even when the response has a publication flag and leaves the editing route available', () => {
  render(card(query({ ...published, blocked: true })))

  expect(screen.getByRole('alert').textContent).toBe('Анкета заблокирована модератором — в каталоге её нет, публикация закрыта')
  expect(screen.queryByText('Анкета опубликована — вы в каталоге')).toBeNull()
  expect(screen.queryByRole('link', { name: 'Продолжить заполнение анкеты' })).toBeNull()
  expect(screen.queryByRole('button', { name: /опубликовать/i })).toBeNull()
  expect(screen.getByRole('link', { name: 'Редактировать анкету' }).getAttribute('href')).toBe('/vendor-app/profile')
})

it('uses the moderation reason and offers the editor for a profile removed from the catalogue', () => {
  render(card(query({ ...draft, moderationReason: 'Уточните описание услуги' })))

  expect(screen.getByText('Анкета снята с публикации')).toBeTruthy()
  expect(screen.getByText('Уточните описание услуги')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Продолжить заполнение анкеты' })).toBeTruthy()
})

it('suppresses old status and shortcuts while refreshing, offline, or after an error', () => {
  const view = render(card(query(published)))
  expect(screen.getByText('Анкета опубликована — вы в каталоге')).toBeTruthy()

  view.rerender(card(query(published, { refreshing: true })))
  expect(screen.getByRole('status').textContent).toBe('Обновляем…')
  expect(screen.queryByText('50%')).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()

  view.rerender(card(query(published), false))
  expect(screen.getByRole('status').textContent).toBe('Нет связи с сервером')
  expect(screen.queryByText('Анкета опубликована — вы в каталоге')).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()

  const failed = query(published, { error: 'Не удалось загрузить анкету' })
  view.rerender(card(failed))
  expect(screen.getByRole('alert').textContent).toBe('Не удалось загрузить анкету')
  expect(screen.queryByText('50%')).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  expect(failed.reload).toHaveBeenCalledOnce()

  view.rerender(card(query({ ...draft, blocked: true })))
  expect(screen.getByRole('alert').textContent).toContain('публикация закрыта')
  expect(screen.queryByText('Анкета опубликована — вы в каталоге')).toBeNull()
})

it('suppresses the previous owner snapshot when the session expires', () => {
  render(card(query(published, { error: SESSION_EXPIRED })))

  expect(screen.getByRole('alert').textContent).toBe(SESSION_EXPIRED)
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.queryByText('Анкета опубликована — вы в каталоге')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Войти' }))
  expect(screen.getByRole('heading', { name: 'Вход' })).toBeTruthy()
})

it('does not infer a publication state from omitted owner fields or missing profile data', () => {
  const view = render(card(query({ id: 'vendor-1', published: true })))
  expect(screen.getByText('Статус публикации недоступен')).toBeTruthy()
  expect(screen.getByText('—')).toBeTruthy()
  expect(screen.queryByText('Анкета опубликована — вы в каталоге')).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()

  view.rerender(card(query(null)))
  expect(screen.getByText('Анкета подрядчика недоступна')).toBeTruthy()
  expect(screen.queryByText('0%')).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()
})
