import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DayXMasterPdfCard } from './DayXMasterPdfCard'
import { ToolTabs } from './ToolTabs'
import { setI18nLang } from '@/lib/i18n'
import type { BriefParts } from '@/lib/dayXBrief'

const state = vi.hoisted(() => ({
  hooks: [] as Array<{ isCurrent: () => boolean; beforeDownload: () => Promise<unknown>; body: readonly string[] }>,
  finish: null as (() => void) | null,
  downloads: 0,
}))
vi.mock('@/lib/useLegacyActionScope', () => ({
  useLegacySessionKey: (scope: string) => scope,
  useLegacyActionScope: () => () => ({ isCurrent: () => true }),
}))
vi.mock('@/lib/localPdf', () => ({
  downloadTextPdf: async (job: (typeof state.hooks)[number]) => {
    state.hooks.push(job)
    await new Promise<void>(resolve => { state.finish = resolve })
    if (!job.isCurrent()) return false
    await job.beforeDownload()
    if (!job.isCurrent()) return false
    state.downloads++
    return true
  },
}))

const material = { timeline: [{ name: 'Сбор', location: 'Зал +1 202-555-0101' }], contexts: [], team: [{ label: 'Зал', phone: '+1 202-555-0199' }] }
const read = async (parts: BriefParts) => ({ revision: parts.timeline ? 'v1' : null, material })
const section = (session: string, ready: BriefParts, readFresh = read, readable = ready) =>
  <DayXMasterPdfCard key={session} weddingId="w1" material={material} revision="v1" ready={ready}
    readable={readable} readFresh={readFresh} invalidate={vi.fn()} />
const ready = { timeline: true, contacts: true }

describe('Day X PDF tab and permission fencing', () => {
  beforeEach(() => { state.hooks = []; state.finish = null; state.downloads = 0; setI18nLang('ru') })
  afterEach(cleanup)

  it('finishes an in-flight export through a background read of the same snapshot', async () => {
    const fresh = vi.fn(read)
    const view = render(section('a', ready, fresh))
    fireEvent.click(screen.getByRole('button', { name: 'Скачать PDF Дня X' }))
    await waitFor(() => expect(state.hooks).toHaveLength(1))
    view.rerender(section('a', { timeline: false, contacts: false }, fresh, ready))
    expect(state.hooks[0]?.isCurrent()).toBe(true)
    await act(async () => { state.finish?.() })
    expect(state.downloads).toBe(1)
    expect(fresh).toHaveBeenCalledTimes(2)
    expect((screen.getByRole('button', { name: 'Скачать PDF Дня X' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('still cancels a pending export when the selected sources become unavailable', async () => {
    const view = render(section('a', ready))
    fireEvent.click(screen.getByRole('button', { name: 'Скачать PDF Дня X' }))
    await waitFor(() => expect(state.hooks).toHaveLength(1))
    view.rerender(section('a', { timeline: false, contacts: true }))
    expect(state.hooks[0]?.isCurrent()).toBe(false)
    await act(async () => { state.finish?.() })
    expect(state.downloads).toBe(0)
  })

  it('irreversibly retires a pending export on PDF → other tool → PDF', async () => {
    const fresh = vi.fn(read)
    render(<ToolTabs title="Инструменты" tabs={[
      { id: 'calc', label: 'Свет', content: <span>Свет</span> },
      { id: 'brief', label: 'Папка Дня X', retireOnHide: true, content: section('a', ready, fresh) },
    ]} />)
    const briefTab = () => screen.getByRole('tab', { name: 'Папка Дня X' })
    fireEvent.click(briefTab())
    fireEvent.click(screen.getByRole('button', { name: 'Скачать PDF Дня X' }))
    await waitFor(() => expect(state.hooks).toHaveLength(1))
    const original = state.hooks[0]!
    fireEvent.click(screen.getByRole('tab', { name: 'Свет' }))
    fireEvent.click(briefTab())
    expect(original.isCurrent()).toBe(false)
    await act(async () => { state.finish?.() })
    expect(state.downloads).toBe(0)

    fireEvent.click(screen.getByRole('button', { name: 'Скачать PDF Дня X' }))
    await waitFor(() => expect(state.hooks).toHaveLength(2))
    await act(async () => { state.finish?.() })
    await waitFor(() => expect(state.downloads).toBe(1))
    expect(fresh).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['ru', 'Скачать PDF Дня X', /контакты, введённые вручную.+остаются в PDF/],
    ['en', 'Download wedding day PDF', /contact details entered in a title or address stay in the PDF/],
  ] as const)('describes the contact section and preserves timeline free text (%s)', async (language, label, hint) => {
    setI18nLang(language)
    const fresh = vi.fn(read)
    render(section('session-a', ready, fresh))
    expect(screen.getByText(hint)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: label }))
    await waitFor(() => expect(state.hooks).toHaveLength(1))

    const text = state.hooks[0]!.body.join(' ')
    expect(text).toContain('+1 202-555-0101')
    expect(text).not.toContain('+1 202-555-0199')

    await act(async () => { state.finish?.() })
    await waitFor(() => expect(state.downloads).toBe(1))
    expect(fresh.mock.calls).toEqual([
      [{ timeline: true, contacts: false }],
      [{ timeline: true, contacts: false }],
    ])
  })

  it('submits only the selected available section and does not preserve contact opt-in across session', async () => {
    const fresh = vi.fn(read)
    const view = render(section('session-a', { timeline: false, contacts: true }, fresh))
    const button = () => screen.getByRole('button', { name: 'Скачать PDF Дня X' }) as HTMLButtonElement
    expect(button().disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Тайминг' }))
    const contacts = () => screen.getByRole('checkbox', { name: 'Контакты команды и подрядчиков' }) as HTMLInputElement
    fireEvent.click(contacts())
    expect(button().disabled).toBe(false)
    fireEvent.click(button())
    await waitFor(() => expect(state.hooks).toHaveLength(1))
    expect(fresh).toHaveBeenCalledWith({ timeline: false, contacts: true })
    expect(state.hooks[0]?.body.join(' ')).toContain('+1 202-555-0199')

    view.rerender(section('session-b', ready, fresh))
    expect(contacts().checked).toBe(false)
    await act(async () => { state.finish?.() })
    expect(state.downloads).toBe(0)
  })
})
