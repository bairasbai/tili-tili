import { useId, useRef, useState } from 'react'
import { Clock, Download, Plus, Trash2 } from 'lucide-react'
import { key, t } from '@/lib/i18n'
import { MAX_PREPARATION_PEOPLE, preparationClock, preparationSchedule, type PreparationPerson } from '@/lib/morningPreparation'
import { useLegacyActionScope } from '@/lib/useLegacyActionScope'

const input = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2.5 text-sm'
const button = 'press inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--line)] px-3 text-sm disabled:opacity-50'
const messages = {
  settings: key('Укажите время выезда и запас от 0 до 180 минут.'),
  empty: key('Добавьте хотя бы одного участника сборов.'),
  people: key('Заполните имена и длительность сборов от 5 до 240 минут.'),
  'too-long': key('Сократите график. Он начинается раньше предыдущего дня.'),
}

function clock(minute: number) {
  const time = preparationClock(minute)
  return minute < 0 ? `${t('Накануне')} ${time}` : time
}

export function MorningPreparation({ weddingId, checking = false }: { weddingId: string; checking?: boolean }) {
  const id = useId()
  const nextPerson = useRef(1)
  const focusPerson = useRef<number | null>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const running = useRef(false)
  const currentAction = useLegacyActionScope(checking ? 'checking-morning-preparation' : 'morning-preparation', weddingId)
  const [departure, setDeparture] = useState('11:30')
  const [artists, setArtists] = useState<1 | 2>(1)
  const [reserve, setReserve] = useState('30')
  const [people, setPeople] = useState<PreparationPerson[]>([])
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState(false)
  const schedule = preparationSchedule(departure, artists, reserve, people)
  const title = t('График свадебных сборов')

  const add = () => {
    const person = { id: nextPerson.current++, name: '', duration: '60' }
    focusPerson.current = person.id
    setPeople(current => current.length >= MAX_PREPARATION_PEOPLE ? current : [...current, person])
  }
  const change = (personId: number, values: Partial<Pick<PreparationPerson, 'name' | 'duration'>>) => {
    setPeople(current => current.map(person => person.id === personId ? { ...person, ...values } : person))
  }
  const exportSchedule = async () => {
    if (checking || schedule.status !== 'ready' || running.current) return
    const action = currentAction()
    if (!action.isCurrent()) return
    running.current = true
    setDownloading(true)
    setError(false)
    const body = [
      `${t('Начало сборов')} · ${clock(schedule.start)}`,
      `${t('Собраться к')} · ${clock(schedule.finish)}`,
      `${t('Время выезда')} · ${departure}`,
      '',
      ...schedule.slots.map(slot => `${clock(slot.start)} – ${clock(slot.end)} · ${slot.name} · ${t('Мастер')} ${slot.artist}`),
    ].join('\n')
    try {
      const { downloadTextPdf } = await import('@/lib/localPdf')
      await downloadTextPdf({ title, body, filename: 'morning-preparation.pdf', isCurrent: action.isCurrent })
    } catch {
      if (action.isCurrent()) setError(true)
    } finally {
      running.current = false
      setDownloading(false)
    }
  }

  return (
    <details hidden={checking} inert={checking} className="mt-4 rounded-[26px] bg-[var(--card)] p-4">
      <summary className="min-h-11 cursor-pointer rounded-lg text-sm font-bold leading-[44px]">
        <Clock size={16} aria-hidden="true" className="mx-1.5 inline-block align-text-bottom text-[var(--dark-gold)]" />{title}
      </summary>
      <p className="mt-1 text-xs opacity-75">{t('График считается на этом экране. Скачайте PDF, чтобы сохранить его.')}</p>
      <fieldset disabled={downloading} aria-label={title} className="mt-3 space-y-3">
        <div className="grid gap-2 sm:grid-cols-3">
          <label className="text-xs">{t('Время выезда')}
            <input type="time" className={input} value={departure} onChange={e => setDeparture(e.target.value)} />
          </label>
          <label className="text-xs">{t('Количество мастеров')}
            <select className={input} value={artists} onChange={e => setArtists(e.target.value === '2' ? 2 : 1)}>
              <option value={1}>1</option><option value={2}>2</option>
            </select>
          </label>
          <label className="text-xs">{t('Запас перед выездом, мин')}
            <input type="number" min={0} max={180} step={1} className={input} value={reserve} onChange={e => setReserve(e.target.value)} />
          </label>
        </div>
        {people.map((person, index) => (
          <div key={person.id} className="grid grid-cols-[minmax(0,1fr)_6rem_2.75rem] items-end gap-2">
            <label className="text-xs">{t('Имя участника')} {index + 1}
              <input type="text" className={input} maxLength={80} value={person.name} onChange={e => change(person.id, { name: e.target.value })}
                ref={node => {
                  if (node && focusPerson.current === person.id) {
                    focusPerson.current = null
                    node.focus()
                  }
                }} />
            </label>
            <label className="text-xs">{t('Сборы, мин')}
              <input type="number" className={input} min={5} max={240} step={1} value={person.duration} onChange={e => change(person.id, { duration: e.target.value })} />
            </label>
            <button type="button" className={button} aria-label={`${t('Убрать участника')} ${person.name.trim() || index + 1}`}
              onClick={() => {
                focusPerson.current = people[index + 1]?.id ?? people[index - 1]?.id ?? null
                if (focusPerson.current === null) addButton.current?.focus()
                setPeople(current => current.filter(item => item.id !== person.id))
              }}>
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </div>
        ))}
        <button type="button" ref={addButton} className={button} onClick={add} disabled={people.length >= MAX_PREPARATION_PEOPLE}>
          <Plus size={15} aria-hidden="true" />{t('Добавить участника сборов')}
        </button>
        {people.length >= MAX_PREPARATION_PEOPLE && <p className="text-xs">{t('В графике может быть до 12 участников.')}</p>}
      </fieldset>
      {schedule.status === 'ready' ? (
        <section className="mt-4 space-y-2" aria-labelledby={id}>
          <h3 id={id} className="text-sm font-bold">{t('Расписание сборов')}</h3>
          <p className="text-xs" role="status">{t('Начало сборов')} · {clock(schedule.start)}<br />{t('Собраться к')} · {clock(schedule.finish)}</p>
          <ul className="space-y-1.5 text-sm">
            {schedule.slots.map(slot => <li key={slot.id} className="rounded-lg border border-[var(--line)] px-3 py-2">
              <div className="break-words font-semibold">{slot.name}</div>
              <div className="tabular-nums text-xs opacity-85">{clock(slot.start)} – {clock(slot.end)} · {t('Мастер')} {slot.artist}</div>
            </li>)}
          </ul>
          <button type="button" className={button} onClick={() => void exportSchedule()} disabled={downloading}>
            <Download size={15} aria-hidden="true" />{downloading ? t('Готовим PDF…') : t('Скачать график в PDF')}
          </button>
          {error && <p role="alert" className="text-xs">{t('График не скачался. Попробуйте ещё раз.')}</p>}
        </section>
      ) : <p className="mt-3 text-xs" role="status">{t(messages[schedule.status])}</p>}
    </details>
  )
}
