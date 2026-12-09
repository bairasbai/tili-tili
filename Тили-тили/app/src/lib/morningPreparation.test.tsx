// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MorningPreparation } from '@/components/MorningPreparation'
import { setI18nLang } from './i18n'
import { preparationClock, preparationSchedule, type PreparationPerson } from './morningPreparation'

const pdf = vi.hoisted(() => vi.fn())
vi.mock('./localPdf', () => ({ downloadTextPdf: pdf }))

afterEach(() => { cleanup(); setI18nLang('ru'); pdf.mockReset() })

const person = (id: number, duration: string): PreparationPerson => ({ id, name: `Человек ${id}`, duration })

it('plans backward from the departure and gives the longest slot to the first stylist', () => {
  const people = [person(1, '45'), person(2, '120'), person(3, '60')]
  expect(preparationSchedule('11:30', 2, '30', people)).toMatchObject({
    status: 'ready', start: 540, finish: 660,
    slots: [
      { id: 2, artist: 1, start: 540, end: 660 },
      { id: 1, artist: 2, start: 555, end: 600 },
      { id: 3, artist: 2, start: 600, end: 660 },
    ],
  })
  expect(preparationSchedule('11:30', 1, '30', people)).toMatchObject({ status: 'ready', start: 435, finish: 660 })
  expect(people.map(p => p.id)).toEqual([1, 2, 3])
})

it('keeps the previous day in chronological order and rejects extending to a third date', () => {
  expect(preparationSchedule('00:45', 1, '15', [person(1, '60'), person(2, '25')])).toMatchObject({
    status: 'ready', start: -55, finish: 30,
    slots: [{ id: 2, start: -55, end: -30 }, { id: 1, start: -30, end: 30 }],
  })
  expect([preparationClock(-55), preparationClock(-1440), preparationClock(0), preparationClock(30)]).toEqual(['23:05', '00:00', '00:00', '00:30'])
  expect(preparationSchedule('00:00', 1, '0', Array.from({ length: 6 }, (_, i) => person(i, '240'))).status).toBe('ready')
  expect(preparationSchedule('00:00', 1, '0', Array.from({ length: 7 }, (_, i) => person(i, '240'))).status).toBe('too-long')
})

it('finds a valid two-stylist split when placing each slot greedily would exceed the previous day', () => {
  const people = Array.from({ length: 11 }, (_, index) => person(index, index < 8 ? '240' : '160'))
  const schedule = preparationSchedule('00:00', 2, '180', people)
  expect(schedule).toMatchObject({ status: 'ready', start: -1380, finish: -180 })
  if (schedule.status !== 'ready') return
  for (const stylist of [1, 2]) {
    const slots = schedule.slots.filter(slot => slot.artist === stylist)
    expect(slots.reduce((sum, slot) => sum + slot.end - slot.start, 0)).toBe(1200)
    for (const [index, slot] of slots.slice(1).entries()) expect(slot.start).toBe(slots[index]!.end)
  }
})

it.each(['', '25:00', '12:60', '2:30'])('rejects invalid departure %s', departure => {
  expect(preparationSchedule(departure, 1, '30', [person(1, '60')]).status).toBe('settings')
})

it.each(['', '4', '241', '-5', '45.5', '1e2'])('rejects invalid appointment duration %s', duration => {
  expect(preparationSchedule('10:00', 1, '30', [person(1, duration)]).status).toBe('people')
})

it('validates the buffer and the participant list', () => {
  expect(preparationSchedule('10:00', 1, '181', []).status).toBe('settings')
  expect(preparationSchedule('10:00', 1, '30', []).status).toBe('empty')
  expect(preparationSchedule('10:00', 1, '30', [{ ...person(1, '30'), name: '  ' }]).status).toBe('people')
  expect(preparationSchedule('10:00', 2, '0', Array.from({ length: 13 }, (_, i) => person(i, '30'))).status).toBe('people')
})

function open() {
  const mounted = render(<MorningPreparation weddingId="wedding-fixture" />)
  fireEvent.click(screen.getByText('График свадебных сборов', { selector: 'summary' }))
  const add = screen.getByRole('button', { name: 'Добавить участника сборов' })
  fireEvent.click(add)
  return { ...mounted, add }
}

it('moves focus as participants change and clears stale results when input becomes invalid', () => {
  const { add } = open()
  const name = screen.getByRole('textbox', { name: 'Имя участника 1' })
  expect(document.activeElement).toBe(name)
  fireEvent.change(name, { target: { value: 'Анна <3' } })
  expect(screen.getByText('Анна <3')).toBeTruthy()
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Сборы, мин' }), { target: { value: '12.5' } })
  expect(screen.queryByRole('button', { name: 'Скачать график в PDF' })).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('от 5 до 240 минут')
  fireEvent.click(screen.getByRole('button', { name: 'Убрать участника Анна <3' }))
  expect(document.activeElement).toBe(add)
  expect(screen.getByRole('status').textContent).toContain('хотя бы одного')
  expect(pdf).not.toHaveBeenCalled()
})

it('exports the same previous-day time as the screen and invalidates a pending export on unmount', async () => {
  pdf.mockImplementation(() => new Promise<boolean>(() => {}))
  const { unmount } = open()
  fireEvent.change(screen.getByLabelText('Время выезда'), { target: { value: '00:30' } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Имя участника 1' }), { target: { value: 'Анна' } })
  const schedule = screen.getByRole('region', { name: 'Расписание сборов' })
  expect(within(schedule).getByRole('status').textContent).toContain('Накануне 23:00')
  fireEvent.click(within(schedule).getByRole('button', { name: 'Скачать график в PDF' }))
  await waitFor(() => expect(pdf).toHaveBeenCalledOnce())
  const payload = pdf.mock.calls[0]![0]
  expect(payload.body).toContain('Накануне 23:00 – 00:00 · Анна · Мастер 1')
  expect(payload.isCurrent()).toBe(true)
  unmount()
  expect(payload.isCurrent()).toBe(false)
})

it('preserves the draft during a background access check and retires an export started before it', async () => {
  let done: (value: boolean) => void = () => {}
  pdf.mockImplementationOnce(() => new Promise<boolean>(resolve => { done = resolve }))
  const { rerender } = open()
  fireEvent.change(screen.getByRole('textbox', { name: 'Имя участника 1' }), { target: { value: 'Анна' } })
  fireEvent.click(screen.getByRole('button', { name: 'Скачать график в PDF' }))
  await waitFor(() => expect(pdf).toHaveBeenCalledOnce())
  rerender(<MorningPreparation weddingId="wedding-fixture" checking />)
  expect(screen.queryByRole('textbox', { name: 'Имя участника 1' })).toBeNull()
  rerender(<MorningPreparation weddingId="wedding-fixture" />)
  expect((screen.getByRole('textbox', { name: 'Имя участника 1' }) as HTMLInputElement).value).toBe('Анна')
  expect(pdf.mock.calls[0]![0].isCurrent()).toBe(false)
  done(false)
  await screen.findByRole('button', { name: 'Скачать график в PDF' })
})

it('offers an English retry after a failed download', async () => {
  setI18nLang('en')
  pdf.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(true)
  render(<MorningPreparation weddingId="wedding-fixture" />)
  fireEvent.click(screen.getByText('Wedding preparation schedule', { selector: 'summary' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add participant' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Participant name 1' }), { target: { value: 'Anna' } })
  fireEvent.click(screen.getByRole('button', { name: 'Download schedule PDF' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Try again')
  fireEvent.click(screen.getByRole('button', { name: 'Download schedule PDF' }))
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(pdf).toHaveBeenCalledTimes(2)
})
