import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Quiz from '@/pages/Quiz'
import { clearConsentOutdated, CONSENT_OUTDATED_KEY, consentOutdated, saveTokens } from './api/client'
import { setI18nLang, t } from './i18n'
import { StoreProvider } from './store'
import { dateToIso } from './weddingDate'

const draftKey = 'tt_quiz_draft'
const profileName = 'Имя из профиля'
const ownEdit = 'Имя из черновика'
const partnerName = 'Имя партнёра из черновика'
const venue = 'Тестовый зал'
const wedding = { id: 'test-wedding', role: 'couple', date: null }
const jwtPart = (value: string) => btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const tokens = (sub = 'person-a', sid = 'session-a', revision = 'first') => ({
  accessToken: [JSON.stringify({ alg: 'HS256', typ: 'JWT' }), JSON.stringify({ sub, sid }), revision].map(jwtPart).join('.'),
  refreshToken: `refresh-${sub}-${sid}-${revision}`,
})
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
})

let postBodies: unknown[]
let profileReads: number
let refuseFirstProfile: boolean
let postStatus: 201 | 409 | 503

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  setI18nLang('ru')
  postBodies = []
  profileReads = 0
  refuseFirstProfile = false
  postStatus = 201
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname.replace(/^\/api/, '')
    const method = init?.method ?? 'GET'
    if (path === '/users/me' && method === 'GET') {
      profileReads++
      if (refuseFirstProfile && profileReads === 1) {
        return json({ error: { code: 'consent_outdated', message: 'Consent required' } }, 403)
      }
      return json({ id: 'fixture-user', name: profileName })
    }
    if (path === '/users/me' && method === 'PATCH') return json({ id: 'fixture-user', ...JSON.parse(String(init?.body)) })
    if (path === '/weddings' && method === 'POST') {
      postBodies.push(JSON.parse(String(init?.body)))
      if (postStatus === 503) return json({ error: { code: 'unavailable', message: 'Unavailable' } }, 503)
      if (postStatus === 409) {
        return json({ error: { code: 'wedding_exists', message: 'Exists', details: { weddingId: wedding.id } } }, 409)
      }
      return json(wedding, 201)
    }
    if (path === '/weddings' && method === 'GET') return json(postBodies.length && postStatus !== 503 ? [wedding] : [])
    if (path === '/me/favorites' || path.endsWith('/slots')) return json([])
    if (path === `/weddings/${wedding.id}`) return json(wedding)
    throw new Error(`Unexpected fixture request ${method} ${path}`)
  }))
  saveTokens(tokens())
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  clearConsentOutdated()
  saveTokens(null)
  localStorage.clear()
  sessionStorage.clear()
})

function TestNavigation() {
  const navigate = useNavigate()
  return <nav>
    <button onClick={() => navigate('/away')}>Выйти из формы</button>
    <button onClick={() => navigate('/quiz')}>Снова открыть форму</button>
  </nav>
}

async function mount() {
  const view = render(<MemoryRouter initialEntries={['/quiz']}>
    <StoreProvider>
      <TestNavigation />
      <Routes>
        <Route path="/quiz" element={<Quiz />} />
        <Route path="/away" element={<h1>Форма закрыта</h1>} />
        <Route path="/home" element={<h1>Свадьба открыта</h1>} />
      </Routes>
    </StoreProvider>
  </MemoryRouter>)
  await act(async () => { await Promise.resolve() })
  return view
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name: t(name) })
const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name: t(name) })
const own = () => field('Ваше имя')
const partner = () => field('Имя партнёра')
const create = () => button('Создать мою свадьбу ✨')
const click = (name: string) => fireEvent.click(button(name))
const change = (input: HTMLInputElement, value: string) => fireEvent.change(input, { target: { value } })

function goToNames() {
  click('Ещё не решили')
  click('Далее')
  click('Казань')
  change(field('Название площадки (необязательно)'), venue)
  click('Уточнить детали')
  click('60–100')
  click('Далее')
  for (let step = 3; step < 8; step++) click('Пропустить вопрос')
}

function editNames(name = ownEdit) {
  goToNames()
  expect(own().value).toBe(profileName)
  change(own(), name)
  change(partner(), partnerName)
}

function leave() {
  click('Выйти из формы')
  expect(screen.getByRole('heading', { name: 'Форма закрыта' }).textContent).toBe('Форма закрыта')
}

describe('Quiz draft in the current local session', () => {
  it('DES-B1-04: восстановленный город с другим регионом не отмечает быстрый чип одноимённого города', async () => {
    await mount()
    click('Ещё не решили')
    click('Далее')
    click('Уфа')
    expect(button('Уфа').getAttribute('aria-pressed')).toBe('true')
    leave()
    // Созданный в этой фикстуре черновик; меняем только поле региона, не владельца или сессию.
    const raw = sessionStorage.getItem(draftKey)
    expect(raw).not.toBeNull()
    const saved = JSON.parse(raw!)
    expect(saved.draft.step).toBe(1)
    expect(saved.draft.answers[1]).toEqual(['Уфа'])
    expect(saved.draft.city).toEqual({ name: 'Уфа', region: 'Башкортостан' })
    saved.draft.city.region = 'Татарстан'
    sessionStorage.setItem(draftKey, JSON.stringify(saved))
    await act(async () => { click('Снова открыть форму') })
    expect(button('Уфа').getAttribute('aria-pressed')).toBe('false')
    click('Уфа')
    expect(button('Уфа').getAttribute('aria-pressed')).toBe('true')
    expect(postBodies).toHaveLength(0)
  })


  it.each(['route return', 'full remount'] as const)('restores the current step and typed names after %s without submitting', async mode => {
    const view = await mount()
    editNames()
    if (mode === 'route return') {
      leave()
      await act(async () => { click('Снова открыть форму') })
    } else {
      view.unmount()
      await mount()
    }

    expect(own().value).toBe(ownEdit)
    expect(partner().value).toBe(partnerName)
    expect(postBodies).toHaveLength(0)
    expect(localStorage.getItem(draftKey)).toBeNull()
    fireEvent.click(create())
    await screen.findByRole('heading', { name: 'Свадьба открыта' })
    expect(postBodies).toMatchObject([{
      partnerName, city: { name: 'Казань', region: 'Татарстан' }, venue, guestsPlanned: 60,
    }])
    expect(sessionStorage.getItem(draftKey)).toBeNull()
  })

  it('retains an explicitly cleared own name after same-session token renewal and remount', async () => {
    const view = await mount()
    editNames('')
    leave()
    await act(async () => { saveTokens(tokens('person-a', 'session-a', 'renewed')) })
    view.unmount()
    const readsBefore = profileReads
    await mount()

    expect(profileReads).toBeGreaterThan(readsBefore)
    expect(own().value).toBe('')
    expect(partner().value).toBe(partnerName)
    expect(create().disabled).toBe(true)
    expect(postBodies).toHaveLength(0)
  })

  it.each([
    { scope: 'a different account', credentials: tokens('person-b', 'session-a'), external: false },
    { scope: 'a different SID for the same account', credentials: tokens('person-a', 'session-b'), external: true },
  ])('deletes the previous draft outside Quiz when switching to $scope', async ({ credentials, external }) => {
    await mount()
    editNames()
    expect(sessionStorage.getItem(draftKey)).not.toBeNull()
    leave()
    await act(async () => {
      if (!external) {
        saveTokens(credentials)
        return
      }
      const oldValue = localStorage.getItem('tt_auth')
      const newValue = JSON.stringify(credentials)
      localStorage.setItem('tt_auth', newValue)
      window.dispatchEvent(new StorageEvent('storage', { key: 'tt_auth', oldValue, newValue, storageArea: localStorage }))
    })
    expect(sessionStorage.getItem(draftKey)).toBeNull()
    await act(async () => { click('Снова открыть форму') })
    expect(screen.getByRole('heading', { name: t('Когда ваша свадьба?') }).textContent).toBe(t('Когда ваша свадьба?'))
    goToNames()
    expect(own().value).toBe(profileName)
    expect(partner().value).toBe('')
    expect(postBodies).toHaveLength(0)
  })

  it('restores the chosen date, options and notification mode after a remount', async () => {
    const view = await mount()
    const today = new Date()
    click('Выбрать день в календаре')
    click(new Intl.DateTimeFormat('ru-RU', { dateStyle: 'full' }).format(today))
    click('Далее')
    click('Казань')
    click('Уточнить детали')
    for (const choice of ['60–100', '1–2 млн ₽', 'Выездная церемония', '🍋 Средиземноморская', 'Ищем координатора']) {
      fireEvent.click(screen.getByText(t(choice)))
      click('Далее')
    }
    click('Площадка')
    click('Фотограф')
    click('Далее')
    fireEvent.click(screen.getByText(t('Режим уведомлений — необязательно')))
    fireEvent.change(screen.getByLabelText(t('Как получать обновления')), { target: { value: 'detailed' } })
    change(partner(), partnerName)

    view.unmount()
    await mount()
    expect(partner().value).toBe(partnerName)
    expect(screen.getByLabelText<HTMLSelectElement>(t('Как получать обновления')).value).toBe('detailed')
    expect(postBodies).toHaveLength(0)
    fireEvent.click(create())
    await screen.findByRole('heading', { name: 'Свадьба открыта' })
    expect(postBodies).toMatchObject([{
      date: dateToIso(today), partnerName, format: 'outdoor', planner: 'coordinator',
      budgetTotal: { amount: 100_000_000, currency: 'RUB' },
      style: '🍋 Средиземноморская',
      prebooked: ['venue', 'photo'], attentionMode: 'detailed',
    }])
    expect(postBodies[0]).not.toHaveProperty('quizAnswers')
  })

  it('discards a draft across queued A to B to A session events', async () => {
    await mount()
    editNames()
    const original = localStorage.getItem('tt_auth')
    const other = JSON.stringify(tokens('person-b', 'session-b'))
    expect(original).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'tt_auth', oldValue: original, newValue: other, storageArea: localStorage }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'tt_auth', oldValue: other, newValue: original, storageArea: localStorage }))
    })
    expect(sessionStorage.getItem(draftKey)).toBeNull()
    expect(screen.getByRole('heading', { name: t('Когда ваша свадьба?') }).textContent).toBe(t('Когда ваша свадьба?'))
    expect(postBodies).toHaveLength(0)
  })

  it('blocks the previous form before an account storage event arrives', async () => {
    await mount()
    editNames()
    await act(async () => {
      localStorage.setItem('tt_auth', JSON.stringify(tokens('person-b', 'session-b')))
      fireEvent.click(create())
    })
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH' || init?.method === 'POST')).toHaveLength(0)
  })

  it('retires the open form when another tab revokes and then renews consent', async () => {
    await mount()
    editNames()
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', {
        key: CONSENT_OUTDATED_KEY, oldValue: null, newValue: '1', storageArea: localStorage,
      }))
      window.dispatchEvent(new StorageEvent('storage', {
        key: CONSENT_OUTDATED_KEY, oldValue: '1', newValue: null, storageArea: localStorage,
      }))
    })
    expect(sessionStorage.getItem(draftKey)).toBeNull()
    expect(screen.getByRole('heading', { name: t('Когда ваша свадьба?') }).textContent).toBe(t('Когда ваша свадьба?'))
    goToNames()
    expect(partner().value).toBe('')
    expect(postBodies).toHaveLength(0)
  })

  it('does not request the profile again if the browser rejects the consent flag', async () => {
    refuseFirstProfile = true
    const setItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (this === localStorage && key === CONSENT_OUTDATED_KEY) throw new DOMException('Quota exceeded', 'QuotaExceededError')
      setItem.call(this, key, value)
    })
    await mount()
    await waitFor(() => expect(consentOutdated()).toBe(true))
    expect(localStorage.getItem(CONSENT_OUTDATED_KEY)).toBeNull()
    expect(profileReads).toBe(1)
    expect(postBodies).toHaveLength(0)
    expect(sessionStorage.getItem(draftKey)).toBeNull()

    const original = localStorage.getItem('tt_auth')
    const other = JSON.stringify(tokens('person-b', 'session-b'))
    if (!original) throw new Error('Missing initial credentials')
    await act(async () => {
      localStorage.setItem('tt_auth', other)
      expect(consentOutdated()).toBe(false)
      localStorage.setItem('tt_auth', original)
      window.dispatchEvent(new StorageEvent('storage', { key: 'tt_auth', oldValue: original, newValue: other, storageArea: localStorage }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'tt_auth', oldValue: other, newValue: original, storageArea: localStorage }))
    })
    expect(consentOutdated()).toBe(false)
    expect(postBodies).toHaveLength(0)
  })

  it('после потерянного ответа и перезагрузки проверяет свадьбу без повторного POST', async () => {
    const view = await mount()
    editNames()
    postStatus = 503
    fireEvent.click(create())
    await screen.findByRole('button', { name: t('Проверить, создана ли свадьба') })
    expect(postBodies).toHaveLength(1)
    expect(sessionStorage.getItem(draftKey)).not.toBeNull()
    view.unmount()
    await mount()
    expect(partner().value).toBe(partnerName)
    postStatus = 409
    click('Проверить, создана ли свадьба')
    await screen.findByRole('heading', { name: 'Свадьба открыта' })
    expect(postBodies).toHaveLength(1)
    expect(sessionStorage.getItem(draftKey)).toBeNull()
  })

  it('пустой список разрешает отдельную попытку создания, но сам ничего не отправляет', async () => {
    await mount()
    editNames()
    postStatus = 503
    fireEvent.click(create())
    await screen.findByRole('button', { name: t('Проверить, создана ли свадьба') })
    click('Проверить, создана ли свадьба')
    await screen.findByText(t('Свадьба ещё не найдена. Теперь можно повторить создание.'))
    expect(postBodies).toHaveLength(1)
    postStatus = 201
    fireEvent.click(create())
    await screen.findByRole('heading', { name: 'Свадьба открыта' })
    expect(postBodies).toHaveLength(2)
    expect(postBodies[1]).toEqual(postBodies[0])
  })

  it('короткий путь сохраняет сводку после перезагрузки и возвращается к ней после правки города', async () => {
    const view = await mount()
    click('Ещё не решили')
    click('Далее')
    click('Казань')
    click('Продолжить к именам')
    change(own(), ownEdit)
    change(partner(), partnerName)
    click('Проверьте ответы')
    expect(screen.getByRole('heading', { name: 'Проверьте ответы' })).toBeTruthy()
    expect(screen.getByText('Без даты')).toBeTruthy()
    expect(screen.getByText(ownEdit + ' · ' + partnerName)).toBeTruthy()
    expect(postBodies).toHaveLength(0)
    view.unmount()
    await mount()
    click('Изменить поле «Город свадьбы»')
    click('Москва')
    click('Вернуться к сводке')
    expect(screen.getByText('Москва', { exact: true })).toBeTruthy()
    expect(screen.getByText(ownEdit + ' · ' + partnerName)).toBeTruthy()
    expect(postBodies).toHaveLength(0)
    fireEvent.click(create())
    expect(button('Создаём…').disabled).toBe(true)
    expect(button('Изменить поле «Город свадьбы»').disabled).toBe(true)
    expect(button('Уточнить детали').disabled).toBe(true)
    expect(screen.queryByText('Ответ о создании не получен. Сначала проверьте, появилась ли свадьба.')).toBeNull()
    await screen.findByRole('heading', { name: 'Свадьба открыта' })
    expect(postBodies).toMatchObject([{ partnerName, city: { name: 'Москва', region: 'Москва' } }])
    expect(postBodies[0]).not.toHaveProperty('date')
    expect(postBodies[0]).not.toHaveProperty('guestsPlanned')
  })

  it('discards the older snapshot if saving the next edit hits the storage quota', async () => {
    const view = await mount()
    editNames()
    expect(sessionStorage.getItem(draftKey)).not.toBeNull()
    const writer = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage quota exceeded', 'QuotaExceededError')
    })
    change(partner(), 'Новое имя партнёра')
    expect(partner().value).toBe('Новое имя партнёра')
    expect(sessionStorage.getItem(draftKey)).toBeNull()
    writer.mockRestore()
    view.unmount()
    await mount()
    expect(screen.getByRole('heading', { name: t('Когда ваша свадьба?') }).textContent).toBe(t('Когда ваша свадьба?'))
    expect(postBodies).toHaveLength(0)
  })

  it('keeps the form usable when session storage is blocked', async () => {
    const blocked = () => { throw new DOMException('Storage blocked', 'SecurityError') }
    vi.stubGlobal('sessionStorage', { getItem: blocked, setItem: blocked, removeItem: blocked })
    await mount()
    editNames()
    click('Назад')
    click('Пропустить вопрос')
    expect(own().value).toBe(ownEdit)
    expect(partner().value).toBe(partnerName)
    expect(postBodies).toHaveLength(0)
    fireEvent.click(create())
    await screen.findByRole('heading', { name: 'Свадьба открыта' })
    expect(postBodies).toHaveLength(1)
  })
})
