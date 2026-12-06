import { useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { getGuests, getSlots, getTimelineSnapshot, getWedding, getWeddingEventsSnapshot } from '@/lib/api/weddingData'
import { getTables } from '@/lib/api/weddingWrite'
import { dayXContacts } from '@/lib/dayXContacts'
import { dayXMasterPdfBody } from '@/lib/dayXMasterPdf'
import { key, t } from '@/lib/i18n'
import { useProgramOnline } from '@/lib/offlineProgramHooks'
import { seatingAssignmentsAgree } from '@/lib/seatingAssignments'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

type Props = { weddingId: string; actorId: string; role: string; disabled?: boolean }

const sectionLabels = {
  timeline: key('Тайминг'),
  contacts: key('Контакты команды'),
  seating: key('Рассадка с именами гостей'),
} as const
const sectionNames = Object.keys(sectionLabels) as (keyof typeof sectionLabels)[]

async function readTimeline(weddingId: string, options: { assertCurrent: () => void }) {
  const [timeline, events] = await Promise.all([
    getTimelineSnapshot(weddingId, options),
    getWeddingEventsSnapshot(weddingId, options),
  ])
  if (!timeline.etag || timeline.etag !== events.etag) throw new Error('Timeline and event versions differ')
  return { blocks: timeline.data, events: events.data }
}

async function readSeating(weddingId: string, options: { assertCurrent: () => void }) {
  const [guests, tables] = await Promise.all([getGuests(weddingId, options), getTables(weddingId, options)])
  if (!seatingAssignmentsAgree(guests, tables)) throw new Error('Seating assignments changed')
  return { guests, tables }
}

export function DayXMasterPdfCard({ weddingId, actorId, role, disabled = false }: Props) {
  const session = useLegacySessionKey(JSON.stringify([weddingId, actorId, role]))
  if (role !== 'couple') return null
  return <MasterPdfExport key={session} scope={session} weddingId={weddingId} actorId={actorId} disabled={disabled} />
}

function MasterPdfExport({ weddingId, actorId, scope, disabled }: {
  weddingId: string; actorId: string; scope: string; disabled: boolean
}) {
  const online = useProgramOnline()
  const capture = useLegacyActionScope(JSON.stringify([scope, disabled]), weddingId)
  const [selected, setSelected] = useState({ timeline: true, contacts: true, seating: false })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const pending = useRef(false)
  const hasSelection = sectionNames.some(section => selected[section])

  async function save() {
    if (pending.current || disabled || !online || !navigator.onLine || !hasSelection) return
    const action = capture()
    if (!action.isCurrent()) return

    let interrupted = false
    const disconnect = () => { interrupted = true }
    const isCurrent = () => !interrupted && navigator.onLine && action.isCurrent()
    const assertCurrent = () => {
      if (!isCurrent()) throw new Error('Day X export access changed')
    }
    const options = { assertCurrent }
    const verifyAccess = async () => {
      assertCurrent()
      const wedding = await getWedding(weddingId, options)
      assertCurrent()
      if (wedding.id !== weddingId || !wedding.members?.some(member => member.user?.id === actorId && member.role === 'couple')) {
        throw new Error('Day X export requires couple access')
      }
      return wedding
    }

    pending.current = true
    window.addEventListener('offline', disconnect)
    setBusy(true)
    setError(false)
    try {
      const wedding = await verifyAccess()
      const [timeline, contacts, seating] = await Promise.all([
        selected.timeline ? readTimeline(weddingId, options) : null,
        selected.contacts ? getSlots(weddingId, options).then(dayXContacts) : null,
        selected.seating ? readSeating(weddingId, options) : null,
      ])
      assertCurrent()
      const body = dayXMasterPdfBody({ wedding, timeline, contacts, seating })
      const { downloadTextPdf } = await import('@/lib/localPdf')
      assertCurrent()
      await downloadTextPdf({ title: t('Папка Дня X'), body, filename: 'tili-day-x.pdf', isCurrent, beforeDownload: verifyAccess })
    } catch {
      if (isCurrent()) setError(true)
    } finally {
      window.removeEventListener('offline', disconnect)
      pending.current = false
      setBusy(false)
    }
  }

  return <section className="space-y-3 rounded-2xl bg-[var(--card)] p-4">
    <h2 className="font-serif-d text-lg">{t('Папка Дня X')}</h2>
    <p className="text-xs opacity-75">{t('Тайминг и контакты команды. Имена гостей попадут в PDF, если вы выберете рассадку.')}</p>
    <fieldset disabled={busy || disabled} className="flex flex-wrap gap-x-4 text-xs">
      <legend className="sr-only">{t('Разделы PDF')}</legend>
      {sectionNames.map(section => <label key={section} className="inline-flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={selected[section]}
          onChange={event => { const checked = event.target.checked; setSelected(value => ({ ...value, [section]: checked })) }} />
        {t(sectionLabels[section])}
      </label>)}
    </fieldset>
    {!online && <p role="status" className="text-xs">{t('Подключитесь к сети, чтобы скачать Папку Дня X.')}</p>}
    <button type="button" onClick={() => void save()} disabled={busy || disabled || !online || !hasSelection} aria-busy={busy}
      className="press inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-3 text-xs font-semibold disabled:opacity-50">
      <Download size={16} aria-hidden="true" />{t(busy ? 'Готовим PDF…' : 'Скачать Папку Дня X (PDF)')}
    </button>
    {error && <p role="alert" className="text-xs">{t('Не удалось скачать Папку Дня X. Обновите данные и попробуйте ещё раз.')}</p>}
  </section>
}
