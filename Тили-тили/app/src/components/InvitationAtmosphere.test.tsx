import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { InvitationAudio, InvitationCountdown, InvitationMonogram } from './InvitationAtmosphere'
import { setI18nLang } from '@/lib/i18n'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('displays Cyrillic initials as a decorative monogram', () => {
  const { rerender } = render(<InvitationMonogram title="Әлиә и Тимур" />)
  expect(screen.getByText('Ә & Т').closest('[aria-hidden="true"]')).toBeTruthy()
  rerender(<InvitationMonogram title="Анна&Борис" />)
  expect(screen.getByText('А & Б')).toBeTruthy()
  rerender(<InvitationMonogram title="Анна и Борис и Галина" />)
  expect(screen.getByText('♥')).toBeTruthy()
  rerender(<InvitationMonogram title="Весна" />)
  expect(screen.getByText('♥')).toBeTruthy()
})

it('counts down to midnight in the wedding zone and stops at the boundary', () => {
  setI18nLang('ru')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-06-19T20:59:58.000Z'))
  render(<InvitationCountdown date="2027-06-20" timeZone="Europe/Moscow" headingRef={createRef<HTMLHeadingElement>()} />)
  expect(screen.getByText('сек.').nextElementSibling?.textContent).toBe('02')
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getByText('сек.').nextElementSibling?.textContent).toBe('01')
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.queryByRole('region', { name: 'До свадебного дня' })).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it('falls back to calendar days and allows disabling the clock', () => {
  setI18nLang('ru')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-06-18T12:00:00Z'))
  render(<InvitationCountdown date="2027-06-20" headingRef={createRef<HTMLHeadingElement>()} />)
  expect(screen.getByText('дн.').nextElementSibling?.textContent).toBe('2')
  expect(screen.queryByText('сек.')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Скрыть отсчёт' }))
  expect(screen.queryByText('дн.')).toBeNull()
  expect(vi.getTimerCount()).toBe(1)
  fireEvent.click(screen.getByRole('button', { name: 'Показать отсчёт' }))
  expect(screen.getByText('дн.').nextElementSibling?.textContent).toBe('2')
})

it.each([undefined, 'Unknown/Zone'])('updates calendar days at an intermediate UTC midnight when the wedding time zone is %s', timeZone => {
  setI18nLang('ru')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-06-18T23:59:58Z'))
  render(<InvitationCountdown date="2027-06-20" timeZone={timeZone} headingRef={createRef<HTMLHeadingElement>()} />)
  expect(screen.getByText('дн.').nextElementSibling?.textContent).toBe('2')
  expect(screen.queryByText('сек.')).toBeNull()
  act(() => vi.advanceTimersByTime(1999))
  expect(screen.getByText('дн.').nextElementSibling?.textContent).toBe('2')
  act(() => vi.advanceTimersByTime(1))
  expect(screen.getByText('дн.').nextElementSibling?.textContent).toBe('1')
  expect(vi.getTimerCount()).toBe(1)
})

it.each([undefined, 'Unknown/Zone'])('expires at UTC midnight when the wedding time zone is %s', timeZone => {
  setI18nLang('ru')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-06-19T23:59:58Z'))
  render(<InvitationCountdown date="2027-06-20" timeZone={timeZone} headingRef={createRef<HTMLHeadingElement>()} />)
  expect(screen.getByText('дн.').nextElementSibling?.textContent).toBe('1')
  expect(screen.queryByText('сек.')).toBeNull()
  act(() => vi.advanceTimersByTime(2000))
  expect(screen.queryByRole('region', { name: 'До свадебного дня' })).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it.each([false, true])('expires at midnight and restores focus when hidden is %s', hidden => {
  setI18nLang('ru')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-06-19T20:59:58.000Z'))
  const headingRef = createRef<HTMLHeadingElement>()
  render(<>
    <h1 tabIndex={-1} ref={headingRef}>Анна и Борис</h1>
    <InvitationCountdown date="2027-06-20" timeZone="Europe/Moscow" headingRef={headingRef} />
  </>)
  const toggle = screen.getByRole('button', { name: 'Скрыть отсчёт' })
  toggle.focus()
  if (hidden) fireEvent.click(toggle)
  act(() => vi.advanceTimersByTime(2000))
  expect(screen.queryByRole('region', { name: 'До свадебного дня' })).toBeNull()
  expect(document.activeElement).toBe(headingRef.current)
})

it('keeps focus elsewhere when a hidden calendar countdown expires', () => {
  setI18nLang('ru')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-06-19T23:59:58Z'))
  const headingRef = createRef<HTMLHeadingElement>()
  render(<>
    <h1 tabIndex={-1} ref={headingRef}>Анна и Борис</h1>
    <InvitationCountdown date="2027-06-20" headingRef={headingRef} />
    <button>Ответить</button>
  </>)
  fireEvent.click(screen.getByRole('button', { name: 'Скрыть отсчёт' }))
  const answer = screen.getByRole('button', { name: 'Ответить' })
  answer.focus()
  act(() => vi.advanceTimersByTime(2000))
  expect(screen.queryByRole('region', { name: 'До свадебного дня' })).toBeNull()
  expect(document.activeElement).toBe(answer)
  expect(vi.getTimerCount()).toBe(0)
})

it('reaches the first valid moment when local midnight is skipped', () => {
  setI18nLang('ru')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-04-29T21:59:58.000Z'))
  render(<InvitationCountdown date="2027-04-30" timeZone="Africa/Cairo" headingRef={createRef<HTMLHeadingElement>()} />)
  expect(screen.getByText('сек.').nextElementSibling?.textContent).toBe('02')
  act(() => vi.advanceTimersByTime(2000))
  expect(screen.queryByRole('region', { name: 'До свадебного дня' })).toBeNull()
})

function mockSound(resume = vi.fn(async () => {})) {
  const start = vi.fn()
  const close = vi.fn(async () => {})
  const opened = vi.fn()
  class Audio {
    constructor() { opened() }
    currentTime = 0
    destination = {}
    resume = resume
    close = close
    createGain() { return { gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() }, connect: vi.fn() } }
    createOscillator() { return { frequency: { value: 0 }, connect: vi.fn(), start } }
  }
  vi.stubGlobal('AudioContext', Audio)
  return { opened, start, close }
}

it('plays only after a click, then stops on a hidden tab and on unmount', async () => {
  const { opened, start, close } = mockSound()
  const view = render(<InvitationAudio />)
  expect(opened).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Включить звук' }))
  await screen.findByRole('button', { name: 'Выключить звук' })
  expect(start).toHaveBeenCalledTimes(4)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(screen.getByRole('button', { name: 'Включить звук' })).toBeTruthy()
  expect(close).toHaveBeenCalledTimes(1)

  hidden.mockReturnValue(false)
  fireEvent.click(screen.getByRole('button', { name: 'Включить звук' }))
  await screen.findByRole('button', { name: 'Выключить звук' })
  view.unmount()
  expect(close).toHaveBeenCalledTimes(2)
})

it.each(['click', 'hidden', 'unmount'] as const)('cannot start a pending audio context after %s', async reason => {
  let resume!: () => void
  const pending = vi.fn(() => new Promise<void>(resolve => { resume = resolve }))
  const { start, close } = mockSound(pending)
  const view = render(<InvitationAudio />)
  const toggle = screen.getByRole('button', { name: 'Включить звук' })
  fireEvent.click(toggle)
  if (reason === 'click') fireEvent.click(toggle)
  if (reason === 'hidden') {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
  }
  if (reason === 'unmount') view.unmount()
  await act(async () => { resume() })
  expect(start).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Выключить звук' })).toBeNull()
})
