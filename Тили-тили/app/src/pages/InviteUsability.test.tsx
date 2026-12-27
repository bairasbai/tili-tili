// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveGuestToken } from '@/lib/api/guest'
import { setI18nLang } from '@/lib/i18n'
import { inviteThemes } from '@/lib/inviteThemes'
import Invite from './Invite'

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  setI18nLang('ru')
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function visit() {
  render(<MemoryRouter initialEntries={['/invite']}>
    <Routes>
      <Route path="/invite" element={<Invite />} />
      <Route path="/" element={<h1>Старт</h1>} />
    </Routes>
  </MemoryRouter>)
}

it('даёт гостю без личной ссылки вернуться к началу при прямом входе', async () => {
  visit()
  expect(screen.getByRole('heading', { name: 'Нужна ссылка из приглашения' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
  expect(await screen.findByRole('heading', { name: 'Старт' })).toBeTruthy()
})

const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })
const members = [
  { guestId: 'first', name: 'Маша', status: 'yes' as const, chosenOptionId: 'fish' },
  { guestId: 'second', name: 'Саша', status: 'yes' as const, chosenOptionId: null },
]
const options = [{ id: 'fish', name: 'Рыба' }, { id: 'rice', name: 'Рис' }]

function serve(menu: Promise<Response>, rsvpMembers?: Array<Omit<typeof members[number], 'status'> & { status: 'yes' | 'no' }>, inviteThemeId?: number) {
  saveGuestToken('invitation')
  const votes: unknown[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split('?')[0]
    if (path.endsWith('/rsvp/invitation')) return json({
      wedding: { title: 'Алёна и Денис', inviteThemeId }, status: 'yes', members: rsvpMembers,
    })
    if (path.endsWith('/menu-vote')) {
      if (init?.method !== 'POST') return (await menu).clone()
      votes.push(JSON.parse(String(init.body)))
      return json({})
    }
    if (path.endsWith('/hotels')) return json([])
    if (path.endsWith('/shuttle')) return json({ routes: [] })
    throw new Error(path)
  })
  return votes
}

it('открывает приглашение без IntersectionObserver и показывает запоздавший ответ меню', async () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  let resolve!: (response: Response) => void
  serve(new Promise<Response>(done => { resolve = done }))
  visit()
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть приглашение' }))
  expect(screen.queryByRole('button', { name: 'Рыба' })).toBeNull()
  resolve(json({ options, chosenOptionId: 'fish' }))
  const selected = await screen.findByRole('button', { name: 'Рыба', pressed: true })
  expect(selected.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Рис', pressed: false })).toBeTruthy()
})

it('различает ответы по имени и отправляет правильный идентификатор гостя', async () => {
  const votes = serve(Promise.resolve(json({ question: 'На горячее', options, members, chosenOptionId: 'fish' })), members)
  visit()
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть приглашение' }))
  const first = within(await screen.findByRole('group', { name: 'На горячее · Маша' }))
  const second = within(screen.getByRole('group', { name: 'На горячее · Саша' }))
  expect(first.getByRole('button', { name: 'Рыба', pressed: true })).toBeTruthy()
  expect(second.getByRole('button', { name: 'Рыба', pressed: false })).toBeTruthy()
  fireEvent.click(second.getByRole('button', { name: 'Рис' }))
  await waitFor(() => expect(votes).toEqual([{ optionId: 'rice', guestId: 'second' }]))
})

it('не переносит общий ответ на единственного допущенного члена семьи', async () => {
  const votes = serve(Promise.resolve(json({ question: 'На горячее', options, members, chosenOptionId: 'fish' })), [
    { ...members[0]!, status: 'no' },
    { ...members[1]!, status: 'yes' },
  ])
  visit()
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть приглашение' }))
  const group = await screen.findByRole('group', { name: 'На горячее · Саша' })
  expect(screen.queryByRole('group', { name: 'На горячее · Маша' })).toBeNull()
  expect(within(group).getByRole('button', { name: 'Рыба' }).getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(within(group).getByRole('button', { name: 'Рис' }))
  await waitFor(() => expect(votes).toEqual([{ optionId: 'rice', guestId: 'second' }]))
})

function luminance(rgb: string) {
  const channels = rgb.match(/\d+/g)
  if (!channels || channels.length !== 3) throw new Error('Ожидался цвет RGB, получено: ' + rgb)
  const [red, green, blue] = channels.map(value => {
    const channel = Number(value) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

it.each(['editorial', 'garden', 'nautical'])('рамка фокуса обоих блюд читается на белой карточке %s', async id => {
  const themeId = inviteThemes.findIndex(theme => theme.id === id)
  expect(themeId).toBeGreaterThanOrEqual(0)
  serve(Promise.resolve(json({ question: 'На горячее', options, chosenOptionId: 'fish' })), undefined, themeId)
  visit()
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть приглашение' }))
  const group = await screen.findByRole('group', { name: 'На горячее' })
  const card = screen.getByText('На горячее').parentElement!
  expect(getComputedStyle(card).backgroundColor).toBe('rgb(255, 255, 255)')
  for (const button of [
    within(group).getByRole('button', { name: 'Рыба', pressed: true }),
    within(group).getByRole('button', { name: 'Рис', pressed: false }),
  ]) {
    button.focus()
    expect(document.activeElement).toBe(button)
    const outline = getComputedStyle(button).outlineColor
    expect(outline).toMatch(/^rgb\(/)
    expect(1.05 / (luminance(outline) + 0.05)).toBeGreaterThanOrEqual(3)
  }
})
