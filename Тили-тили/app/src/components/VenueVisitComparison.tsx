import { useLayoutEffect, useRef, useState } from 'react'
import { key, t } from '@/lib/i18n'

const checks = {
  parking: key('Парковка для гостей'),
  climate: key('Отопление или кондиционер'),
  backstage: key('Помещение для команды'),
  drinks: key('Можно принести свои напитки'),
  power: key('Резервное питание и звук'),
  ceremony: key('Место для церемонии и план на непогоду'),
} as const
const states = {
  unknown: key('Нужно уточнить'),
  yes: key('Подтверждено'),
  no: key('Недоступно'),
} as const
type Check = keyof typeof checks
type State = keyof typeof states
type Venue = { id: number; name: string; priceNote: string; marks: Partial<Record<Check, State>> }
type RankedVenue = { venue: Venue; confirmed: number }
const criteria = Object.keys(checks) as Check[]
const stateIds = Object.keys(states) as State[]
const field = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2'
const button = 'press min-h-11 rounded-lg bg-[var(--bg)] px-3 text-[12px] font-semibold disabled:opacity-50'

function blankVenue(id: number): Venue { return { id, name: '', priceNote: '', marks: {} } }

function confirmedText(confirmed: number): string {
  return t('Подтверждено {count} из {total}').replace('{count}', String(confirmed)).replace('{total}', String(criteria.length))
}

function notesText(ranking: readonly RankedVenue[]): string {
  const records = ranking.map(({ venue, confirmed }) => [
    venue.name.trim(),
    ...(venue.priceNote.trim() ? [t('Комментарий к цене') + ': ' + venue.priceNote.trim()] : []),
    ...criteria.map(criterion => `${t(checks[criterion])} — ${t(states[venue.marks[criterion] ?? 'unknown'])}`),
    confirmedText(confirmed),
  ].join('\n'))
  return [t('Осмотр площадок'), ...records].join('\n\n')
}

export function VenueVisitComparison({ disabled, onDraft }: { disabled: boolean; onDraft: (summary: string) => boolean }) {
  const [venues, setVenues] = useState(() => [blankVenue(1), blankVenue(2)])
  const [tooLong, setTooLong] = useState(false)
  const nextId = useRef(3)
  const names = useRef(new Map<number, HTMLInputElement>())
  const focusTarget = useRef<number | null>(null)
  const ranking = venues.filter(venue => venue.name.trim()).map(venue => ({
    venue,
    confirmed: criteria.filter(criterion => venue.marks[criterion] === 'yes').length,
  })).sort((a, b) => b.confirmed - a.confirmed)
  const incomplete = venues.some(venue => !venue.name.trim() && (venue.priceNote.trim() ||
    Object.values(venue.marks).some(mark => mark !== 'unknown')))

  useLayoutEffect(() => {
    if (focusTarget.current === null) return
    names.current.get(focusTarget.current)?.focus()
    focusTarget.current = null
  }, [venues])

  function update(id: number, changes: Partial<Venue>) {
    setVenues(current => current.map(venue => venue.id === id ? { ...venue, ...changes } : venue))
    setTooLong(false)
  }

  function add() {
    if (venues.length >= 4) return
    const id = nextId.current++
    focusTarget.current = id
    setVenues(current => [...current, blankVenue(id)])
  }

  function remove(index: number) {
    focusTarget.current = venues[index === 0 ? 1 : index - 1]?.id ?? null
    setVenues(current => current.filter(venue => venue.id !== venues[index]?.id))
    setTooLong(false)
  }

  return (
    <details className="card mt-3 p-4">
      <summary className="min-h-11 cursor-pointer py-2.5 text-[13px] font-semibold">{t('Осмотр площадок')}</summary>
      <div className="mt-3 space-y-3">
        {ranking.length >= 2 && (
          <div className="space-y-1 rounded-xl border border-[var(--line)] p-3 text-[12px]">
            <h3 className="font-semibold">{t('Рейтинг площадок')}</h3>
            <ol role="list" aria-label={t('Рейтинг площадок')} className="space-y-1">
              {ranking.map(({ venue, confirmed }) => (
                <li key={venue.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{venue.name.trim()}</span>
                  <span className="text-[var(--soft)] tabular-nums">{confirmedText(confirmed)}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {venues.map((venue, index) => (
            <fieldset key={venue.id} disabled={disabled} className="min-w-0 space-y-2 rounded-xl border border-[var(--line)] px-3 pb-3 text-[12px]">
              <legend className="px-1 font-semibold">{t('Вариант')} {index + 1}</legend>
              <label className="block">{t('Название площадки')}
                <input ref={node => { if (node) names.current.set(venue.id, node); else names.current.delete(venue.id) }}
                  className={field} value={venue.name} maxLength={100} onChange={e => update(venue.id, { name: e.target.value })} />
              </label>
              <label className="block">{t('Комментарий к цене')}
                <input className={field} value={venue.priceNote} maxLength={160} onChange={e => update(venue.id, { priceNote: e.target.value })} />
              </label>
              {criteria.map(criterion => <label key={criterion} className="block">
                {t(checks[criterion])}
                <select className={field} value={venue.marks[criterion] ?? 'unknown'}
                  onChange={e => update(venue.id, { marks: { ...venue.marks, [criterion]: e.target.value as State } })}>
                  {stateIds.map(state => <option key={state} value={state}>{t(states[state])}</option>)}
                </select>
              </label>)}
              {venues.length > 2 && <button type="button" className={button} onClick={() => remove(index)}>
                {t('Убрать вариант')}
              </button>}
            </fieldset>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {venues.length < 4 && <button type="button" disabled={disabled} className={button} onClick={add}>{t('Добавить вариант')}</button>}
          <button type="button" disabled={disabled || incomplete || ranking.length < 2} className={button}
            onClick={() => setTooLong(!onDraft(notesText(ranking)))}>{t('Вставить сравнение в заметку')}</button>
        </div>
        {incomplete && <p role="status" className="text-[12px]">{t('Назовите заполненные варианты.')}</p>}
        {tooLong && <p role="alert" className="text-[12px] text-[var(--rose-ink)]">{t('Сократите сравнение или текст заметки.')}</p>}
      </div>
    </details>
  )
}
