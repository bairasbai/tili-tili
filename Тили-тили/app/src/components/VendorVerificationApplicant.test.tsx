// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { VendorVerification } from '@/pages/VendorApp'
import { saveTokens } from '@/lib/api/client'
import { setI18nLang } from '@/lib/i18n'

const root = '/vendor/verification'
const uploads = root + '/uploads'
const submission = root + '/submissions'
const uploadId = '0d72567a-cf6d-4343-9274-a04670651d4e'
const storageUrl = 'https://uploads.example.invalid/private-verification'
const button = 'Отправить заявку на верификацию'
const retry = 'Повторить отправку заявки'
const empty = { status: 'none', managedUploadEnabled: true }
const media = { uploadId, state: 'ready', fileUrl: null, retryable: false }

type Call = { route: string; method: string; body: unknown; headers: Headers }
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function serve(override?: (call: Call) => Response | Promise<Response> | undefined) {
  const calls: Call[] = []
  let submitted = false
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const route = String(input).replace(/^\/api/, '')
    const { body } = init ?? {}
    const call = { route, method: init?.method ?? 'GET',
      body: typeof body === 'string' ? JSON.parse(body) as unknown : body, headers: new Headers(init?.headers) }
    calls.push(call)
    const answer = override?.(call)
    if (answer) return Promise.resolve(answer)
    if (route === '/vendor/profile') return Promise.resolve(json({ id: 'self-vendor', verified: false }))
    if (route === root && call.method === 'GET') return Promise.resolve(json(submitted ? {
      status: 'pending', kind: 'passport', submittedAt: '2026-12-10T12:00:00Z', managedUploadEnabled: true,
    } : empty))
    if (route === uploads) return Promise.resolve(json({ uploadId, method: 'POST', uploadUrl: storageUrl,
      fields: { key: 'quarantine/verification' }, expiresAt: '2027-01-01T12:00:00Z' }, 201))
    if (route === storageUrl) return Promise.resolve(new Response(null, { status: 204 }))
    if (route === uploads + '/' + uploadId + '/complete') return Promise.resolve(json(media))
    if (route === submission && call.method === 'POST') {
      submitted = true
      return Promise.resolve(json({ status: 'pending' }, 201))
    }
    return Promise.reject(new Error('Unexpected request'))
  }))
  return calls
}

function open() {
  render(<MemoryRouter><VendorVerification /></MemoryRouter>)
}

function attach(label = 'Документ для верификации', type = 'application/pdf', name = 'sensitive-source-name.pdf') {
  fireEvent.change(screen.getByLabelText(label), { target: { files: [new File(['synthetic'], name, { type })] } })
}

function fireSubmit(control: HTMLElement) {
  const form = (control as HTMLButtonElement).form
  if (!form) throw new Error('Expected a submit button')
  fireEvent.submit(form)
}

beforeEach(() => {
  setI18nLang('ru')
  saveTokens({ accessToken: 'applicant-fixture', refreshToken: 'applicant-refresh-fixture' })
})
afterEach(() => { cleanup(); saveTokens(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); setI18nLang('ru') })

it('отправляет приватный файл под нейтральным именем и после подтверждения показывает статус', async () => {
  setI18nLang('en')
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const calls = serve()
  open()
  const submit = await screen.findByRole('button', { name: 'Submit verification application' })
  const file = screen.getByLabelText('Verification document') as HTMLInputElement
  expect(file.required).toBe(true)
  const descriptionId = file.getAttribute('aria-describedby')
  expect(descriptionId).toBeTruthy()
  expect(document.getElementById(descriptionId!)?.textContent).toBe('PDF, JPEG, PNG or WebP up to 10 MiB')
  attach('Verification document')
  fireEvent.change(screen.getByLabelText('Business type (optional)'), { target: { value: 'self_employed' } })
  fireEvent.change(screen.getByLabelText('Legal name (optional)'), { target: { value: '  Example Studio  ' } })
  fireEvent.change(screen.getByLabelText('Tax ID (optional)'), { target: { value: '0123456789' } })
  submit.focus()
  fireSubmit(submit)
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Submit verification application' })).toBeNull())
  const receipt = await screen.findByText(/under review/)
  expect(receipt.getAttribute('role')).toBe('status')
  expect(document.activeElement).toBe(receipt)
  const writes = calls.filter(call => call.method === 'POST')
  expect(writes.map(call => call.route)).toEqual([uploads, storageUrl, uploads + '/' + uploadId + '/complete', submission])
  expect(writes[0]?.body).toEqual({ contentType: 'application/pdf', sizeBytes: 9 })
  const storage = writes[1]?.body as FormData
  expect((storage.get('file') as File).name).toBe('material')
  expect(writes[1]?.headers.get('Authorization')).toBeNull()
  expect(writes[3]?.body).toEqual({ kind: 'passport', inn: '0123456789', declaredEntityType: 'self_employed',
    declaredLegalName: 'Example Studio', uploadId })
  expect(writes[0]?.headers.get('Idempotency-Key')).toBeTruthy()
  expect(writes[3]?.headers.get('Idempotency-Key')).not.toBe(writes[0]?.headers.get('Idempotency-Key'))
})

it.each([
  ['approved', 'Вы проверены'],
  ['rejected', 'Документы не подтверждены'],
])('показывает решение %s в той же квитанции и сохраняет его при перечитывании', async (status, title) => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  let decided = false
  let holdRefresh = false
  let releaseRead!: (value: Response) => void
  const heldRead = new Promise<Response>(resolve => { releaseRead = resolve })
  const beganRefresh = vi.fn()
  const resultPayload = { status, submittedAt: '2026-12-10T12:00:00Z', managedUploadEnabled: status === 'rejected' }
  serve(call => {
    if (!decided || call.route !== root || call.method !== 'GET') return
    if (holdRefresh) {
      beganRefresh()
      return heldRead
    }
    return json(resultPayload)
  })
  open()
  const submit = await screen.findByRole('button', { name: button })
  attach()
  submit.focus()
  fireSubmit(submit)
  const receipt = await screen.findByText(/Заявка на проверке/)
  expect(document.activeElement).toBe(receipt)
  decided = true
  fireEvent.focus(window)
  const result = await screen.findByText(title)
  expect(result).toBe(receipt)
  expect(result.getAttribute('role')).toBe('status')
  expect(document.activeElement).toBe(result)

  holdRefresh = true
  fireEvent.focus(window)
  await waitFor(() => expect(beganRefresh).toHaveBeenCalledTimes(1))
  expect(result.textContent).toBe(title)
  expect(document.activeElement).toBe(result)
  await act(async () => releaseRead(json(resultPayload)))
})

it('после подтверждения новой отправки поздний ответ со старым отказом не возвращает форму', async () => {
  let read = 0
  const oldRequest = { status: 'rejected', submittedAt: '2026-12-09T12:00:00Z', managedUploadEnabled: true }
  const newRequest = { ...oldRequest, submittedAt: '2026-12-10T12:00:00Z' }
  const calls = serve(call => {
    if (call.route === root && call.method === 'GET') return json(++read < 3 ? oldRequest : newRequest)
  })
  open()
  const submit = await screen.findByRole('button', { name: button })
  attach()
  fireSubmit(submit)
  await waitFor(() => expect(read).toBe(2))
  await screen.findByText('Заявка на проверке')
  expect(screen.queryByRole('button', { name: button })).toBeNull()
  fireEvent.focus(window)
  await screen.findByRole('button', { name: button })
  expect(screen.getByText('Документы не подтверждены')).toBeTruthy()
  expect(calls.filter(call => call.route === submission)).toHaveLength(1)
})

it('переводит фокус к ошибке неподдерживаемого файла без сетевого запроса', async () => {
  const calls = serve()
  open()
  const submit = await screen.findByRole('button', { name: button })
  attach(undefined, 'text/plain', 'fixture.txt')
  submit.focus()
  fireSubmit(submit)
  const error = await screen.findByRole('alert')
  expect(document.activeElement).toBe(error)
  submit.focus()
  fireSubmit(submit)
  expect(document.activeElement).toBe(error)
  expect(calls.filter(call => call.method === 'POST')).toHaveLength(0)
})

it.each([
  [0, 'Выберите документ для верификации'],
  [10 * 1024 * 1024 + 1, 'Нужен PDF размером до 10 МиБ'],
])('блокирует PDF размером %s байт до запроса загрузки', async (size, message) => {
  const calls = serve()
  open()
  const submit = await screen.findByRole('button', { name: button })
  const file = new File([new Uint8Array(size)], 'fixture.pdf', { type: 'application/pdf' })
  fireEvent.change(screen.getByLabelText('Документ для верификации'), { target: { files: [file] } })
  fireSubmit(submit)
  expect((await screen.findByRole('alert')).textContent).toBe(message)
  expect(calls.filter(call => call.method === 'POST')).toHaveLength(0)
})

it('повторяет потерянный ответ grant и финальной заявки с отдельными неизменными ключами', async () => {
  let grants = 0, submits = 0
  const calls = serve(call => {
    if (call.route === uploads && call.method === 'POST' && ++grants === 1) return Promise.reject(new TypeError('Lost grant'))
    if (call.route === submission && call.method === 'POST' && ++submits === 1) return Promise.reject(new TypeError('Lost receipt'))
  })
  open()
  const submit = await screen.findByRole('button', { name: button })
  attach(undefined, 'image/webp', 'document.webp')
  submit.focus()
  fireSubmit(submit)
  const retryButton = await screen.findByRole('button', { name: retry })
  expect(document.activeElement).toBe(retryButton)
  fireEvent.click(retryButton)
  await waitFor(() => expect(submits).toBe(1))
  fireEvent.click(await screen.findByRole('button', { name: retry }))
  await screen.findByText(/Заявка на проверке/)
  const grantsSent = calls.filter(call => call.route === uploads)
  expect(grantsSent).toHaveLength(2)
  expect(grantsSent[0]?.headers.get('Idempotency-Key')).toBe(grantsSent[1]?.headers.get('Idempotency-Key'))
  const submissions = calls.filter(call => call.route === submission && call.method === 'POST')
  expect(submissions).toHaveLength(2)
  expect(submissions[0]?.headers.get('Idempotency-Key')).toBe(submissions[1]?.headers.get('Idempotency-Key'))
  expect(submissions[0]?.body).toEqual({ kind: 'passport', uploadId })
  expect(submissions[1]?.body).toEqual(submissions[0]?.body)
  expect(calls.filter(call => call.route === storageUrl)).toHaveLength(1)
  expect(calls.filter(call => call.route.endsWith('/complete'))).toHaveLength(1)
})

it('после исчерпания попыток проверки разрешает выбрать файл и начать загрузку с новым ключом', async () => {
  let checks = 0
  const calls = serve(call => {
    if (call.route.endsWith('/complete')) {
      checks++
      if (checks <= 3) return json({ error: { code: 'media_storage_unavailable', message: 'Сканер временно недоступен' } }, 503)
      if (checks === 4) return json({ error: { code: 'media_retry_limit', message: 'Слишком много попыток' } }, 409)
    }
  })
  open()
  const submit = await screen.findByRole('button', { name: button })
  attach()
  fireSubmit(submit)
  for (let attempt = 0; attempt < 3; attempt++) fireEvent.click(await screen.findByRole('button', { name: retry }))
  await screen.findByText('Начните новую загрузку документа.')
  expect(screen.queryByRole('button', { name: retry })).toBeNull()
  expect((submit as HTMLButtonElement).matches(':disabled')).toBe(false)
  attach(undefined, 'image/webp', 'another.webp')
  fireSubmit(submit)
  await screen.findByText(/Заявка на проверке/)
  const grants = calls.filter(call => call.route === uploads)
  expect(grants).toHaveLength(2)
  expect(grants[0]?.headers.get('Idempotency-Key')).not.toBe(grants[1]?.headers.get('Idempotency-Key'))
})

it('при потере связи между grant и загрузкой не передаёт файл и требует свежий статус', async () => {
  let giveGrant!: (response: Response) => void
  const delayed = new Promise<Response>(resolve => { giveGrant = resolve })
  let allowed = true
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const calls = serve(call => {
    if (call.route === uploads) return delayed
    if (call.route === root && call.method === 'GET' && !allowed) return json({}, 403)
  })
  open()
  const submit = await screen.findByRole('button', { name: button })
  attach()
  fireSubmit(submit)
  await waitFor(() => expect(calls.some(call => call.route === uploads)).toBe(true))
  online.mockReturnValue(false)
  fireEvent(window, new Event('offline'))
  await screen.findByText('Нет связи с сервером')
  await act(async () => {
    giveGrant(json({ uploadId, method: 'POST', uploadUrl: storageUrl, fields: {}, expiresAt: '2027-01-01T12:00:00Z' }, 201))
  })
  expect(calls.some(call => call.route === storageUrl)).toBe(false)
  allowed = false
  online.mockReturnValue(true)
  fireEvent(window, new Event('online'))
  await screen.findByText('Загрузка документов пока не подключена')
  expect(screen.queryByRole('button', { name: retry })).toBeNull()
  expect(calls.some(call => call.route === submission && call.method === 'POST')).toBe(false)
})

it('после отключения хранилища перечитывает право подачи и закрывает загрузку', async () => {
  let available = true
  const calls = serve(call => {
    if (call.route === uploads) {
      available = false
      return json({ error: { code: 'storage_not_configured', message: 'Загрузка файлов пока не подключена' } }, 501)
    }
    if (call.route === root && call.method === 'GET' && !available) return json({ ...empty, managedUploadEnabled: false })
  })
  open()
  const submit = await screen.findByRole('button', { name: button })
  attach()
  fireSubmit(submit)
  await screen.findByText('Загрузка документов пока не подключена')
  expect(screen.queryByRole('button', { name: retry })).toBeNull()
  expect(calls.some(call => call.route === storageUrl)).toBe(false)
})

it('не отправляет заявку после необратимого отказа проверки файла', async () => {
  const calls = serve(call => call.route.endsWith('/complete') ? json({ ...media, state: 'failed' }) : undefined)
  open()
  const submit = await screen.findByRole('button', { name: button })
  attach()
  fireSubmit(submit)
  await screen.findByText('Документ не прошёл проверку. Выберите другой файл.')
  expect(calls.some(call => call.route === submission && call.method === 'POST')).toBe(false)
  expect(screen.queryByRole('button', { name: retry })).toBeNull()
})

it.each([
  ['/vendor/profile', 404, {}],
  [root, 403, {}],
  [root, 200, { status: 'none', managedUploadEnabled: false }],
  [root, 200, { status: 'pending', managedUploadEnabled: true }],
] as const)('оставляет только чтение при %s %s', async (route, status, result) => {
  const calls = serve(call => call.route === route ? json(result, status) : undefined)
  open()
  await waitFor(() => expect(calls.filter(call => call.method === 'GET')).toHaveLength(2))
  if (route === '/vendor/profile') {
    expect((await screen.findByRole('link', { name: 'Заполнить анкету' })).getAttribute('href')).toBe('/vendor-app/profile')
  } else {
    await screen.findByText(status === 200 && 'status' in result && result.status === 'pending'
      ? 'Заявка на проверке' : 'Загрузка документов пока не подключена')
  }
  expect(screen.queryByRole('button', { name: button })).toBeNull()
  expect(calls.every(call => call.method === 'GET')).toBe(true)
})
