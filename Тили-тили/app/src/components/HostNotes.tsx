import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { OwnedPdfButton } from '@/components/OwnedPdfButton'
import { ApiError } from '@/lib/api/client'
import { getWedding } from '@/lib/api/weddingData'
import { key, t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

const MAX_ENTRIES = 20
const toastLabels = {
  ask: key('Уточнить перед тостом'),
  ready: key('Можно пригласить к тосту'),
  decline: key('Не приглашать к тосту'),
}
type Toast = keyof typeof toastLabels
type HostEntry = { id: number; name: string; role: string; toast: Toast; note: string; includeNote: boolean }

const input = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm'
const button = 'press inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--line)] px-3 text-sm disabled:opacity-50'

function documentText(entries: readonly HostEntry[]) {
  return entries.map(entry => [
    entry.role ? `${entry.name} · ${entry.role}` : entry.name,
    t(toastLabels[entry.toast]),
    entry.includeNote ? entry.note : '',
  ].filter(Boolean).join('\n')).join('\n\n')
}

type HostNotesProps = { weddingId: string; userId: string; checking: boolean; onAccessRevoked: () => void }

export function HostNotes(props: HostNotesProps) {
  const scope = useLegacySessionKey(JSON.stringify([props.weddingId, props.userId]))
  return <HostNotesEditor key={scope} {...props} />
}

function HostNotesEditor({ weddingId, userId, checking, onAccessRevoked }: HostNotesProps) {
  const title = t('Памятка ведущему')
  const controlId = useId()
  const fallback = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const accessRevoked = useRef(false)
  const firstField = useRef<HTMLInputElement>(null)
  const sequence = useRef(1)
  const [name, setName] = useState('')
  const [role, setRole] = useState('')
  const [toast, setToast] = useState<Toast>('ask')
  const [note, setNote] = useState('')
  const [entries, setEntries] = useState<HostEntry[]>([])
  const capture = useLegacyActionScope('host-notes')
  const canExport = () => !accessRevoked.current

  useLayoutEffect(() => {
    const active = document.activeElement
    if (checking && previousFocus.current && (fallback.current?.contains(active) || active === document.body)) {
      fallback.current?.focus({ preventScroll: true })
    } else if (!checking && active === fallback.current) {
      previousFocus.current?.focus({ preventScroll: true })
    }
  }, [checking])
  const clearEntry = () => {
    setName('')
    setRole('')
    setToast('ask')
    setNote('')
  }
  const add = () => {
    if (checking || !name.trim() || entries.length >= MAX_ENTRIES) return
    const entry: HostEntry = { id: sequence.current++, name: name.trim(), role: role.trim(), toast, note: note.trim(), includeNote: false }
    setEntries(current => current.length < MAX_ENTRIES ? [...current, entry] : current)
    clearEntry()
    firstField.current?.focus()
  }
  const verifyAccess = async () => {
    const access = capture()
    const refuse = () => {
      if (!access.isCurrent()) return
      accessRevoked.current = true
      clearEntry()
      setEntries([])
      onAccessRevoked()
    }
    try {
      const current = await getWedding(weddingId, { assertCurrent: access.assertCurrent })
      access.assertCurrent()
      if (current.id !== weddingId || !current.members?.some(member => member.user?.id === userId && member.role === 'couple')) {
        refuse()
        throw new Error('Wedding couple access changed')
      }
    } catch (failure) {
      if (failure instanceof ApiError && [401, 403, 404, 410].includes(failure.status)) refuse()
      throw failure
    }
  }

  return <div ref={fallback} tabIndex={-1} aria-label={title}>
    <details hidden={checking} inert={checking} className="mt-4 rounded-[26px] bg-[var(--card)] p-4"
      onFocusCapture={e => { previousFocus.current = e.target }}
      onBlurCapture={e => {
        if (e.relatedTarget && e.relatedTarget !== fallback.current && !e.currentTarget.contains(e.relatedTarget)) previousFocus.current = null
      }}>
      <summary className="min-h-11 cursor-pointer rounded-lg py-2.5 text-sm font-bold">{title}</summary>
      <p className="mt-1 text-xs opacity-75">{t('Памятка хранится, пока открыт этот экран. В скачанный файл попадут только отмеченные личные подсказки.')}</p>
      <form className="mt-3 space-y-2.5" onSubmit={e => { e.preventDefault(); add() }}>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-xs">{t('Как представить гостя')}
            <input className={input} type="text" ref={firstField} maxLength={100} value={name} onChange={e => setName(e.target.value)} />
          </label>
          <label className="text-xs">{t('Кто это для пары')}
            <input className={input} type="text" maxLength={80} value={role} onChange={e => setRole(e.target.value)} />
          </label>
        </div>
        <label className="block text-xs">{t('Приглашение к тосту')}
          <select className={input} value={toast} onChange={e => setToast(e.target.value as Toast)}>
            {Object.entries(toastLabels).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </select>
        </label>
        <label className="block text-xs">{t('Личная подсказка')}
          <textarea className={input} rows={2} maxLength={220} value={note} onChange={e => setNote(e.target.value)} />
        </label>
        <button type="submit" className={button} disabled={!name.trim() || entries.length >= MAX_ENTRIES}>
          <Plus size={15} aria-hidden="true" />{t('Добавить гостя в памятку')}
        </button>
        {entries.length >= MAX_ENTRIES && <p className="text-xs">{t('В памятке может быть до 20 гостей.')}</p>}
      </form>
      {entries.length > 0 && <>
        <ul className="my-3 space-y-2">
          {entries.map((entry, index) => <li key={entry.id} className="space-y-2 rounded-lg border border-[var(--line)] p-3 text-xs">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 break-words">
                <b className="text-sm">{entry.name}</b>{entry.role && <span> · {entry.role}</span>}
                <p className="mt-1">{t(toastLabels[entry.toast])}</p>
                {entry.note && <p className="mt-1 whitespace-pre-wrap" id={`${controlId}-note-${entry.id}`}>{entry.note}</p>}
              </div>
              <button className={button} type="button" aria-label={`${t('Убрать из памятки')} ${entry.name} (${index + 1})`}
                onClick={() => { setEntries(current => current.filter(row => row.id !== entry.id)); firstField.current?.focus() }}>
                <Trash2 size={15} aria-hidden="true" />
              </button>
            </div>
            {entry.note && <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" aria-describedby={`${controlId}-note-${entry.id}`} checked={entry.includeNote}
                onChange={e => { const includeNote = e.target.checked; setEntries(current => current.map(row => row.id === entry.id ? { ...row, includeNote } : row)) }} />
              {t('Включить подсказку в скачанный файл')}
            </label>}
          </li>)}
        </ul>
        <div className="flex flex-wrap gap-2">
          <OwnedPdfButton weddingId={weddingId} snapshot={entries} disabled={checking} label={t('Скачать памятку ведущему в PDF')} canExport={canExport}
            className={button} verifyAccess={verifyAccess} requireCurrentSelection={false}
            createDocument={() => ({ title, body: documentText(entries), filename: 'host-notes.pdf' })} />
          <OwnedPdfButton weddingId={weddingId} snapshot={entries} disabled={checking} label={t('Скачать памятку ведущему в TXT')} canExport={canExport}
            busyLabel={t('Готовим TXT…')} className={button} verifyAccess={verifyAccess} requireCurrentSelection={false}
            createDocument={() => ({ text: `${title}\n\n${documentText(entries)}`, filename: 'host-notes.txt' })} />
        </div>
        <p className="mt-2 text-xs opacity-75">{t('TXT сохраняет все символы имён и подсказок, включая эмодзи.')}</p>
      </>}
    </details>
  </div>
}
