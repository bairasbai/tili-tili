import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { OwnedPdfButton } from '@/components/OwnedPdfButton'
import { accessTokenForWs } from '@/lib/api/client'
import { getTimeline } from '@/lib/api/weddingData'
import { t } from '@/lib/i18n'
import { hostNoteLength, musicBriefBody, musicBriefKey, musicListLabels, parseMusicBrief, trackLength, trackLimit, type MusicBrief, type MusicList } from '@/lib/musicBrief'
import { offlineScope } from '@/lib/offlineAccess'
import { useProgramOnline } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { safeGet } from '@/lib/usePersist'

export function MusicBriefCard({ weddingId, refreshing }: { weddingId: string; refreshing: boolean }) {
  const userId = offlineScope(accessTokenForWs())?.userId
  const key = userId ? musicBriefKey(userId, weddingId) : null
  const scope = useLegacySessionKey(key ?? weddingId)
  return key && <MusicBriefEditor key={scope} scope={scope} storageKey={key} weddingId={weddingId} refreshing={refreshing} />
}

function MusicBriefEditor({ scope, storageKey, weddingId, refreshing }: {
  scope: string; storageKey: string; weddingId: string; refreshing: boolean
}) {
  const capture = useLegacyActionScope(scope)
  const online = useProgramOnline()
  const [brief, setBrief] = useState(() => parseMusicBrief(safeGet(storageKey)))
  const [storageFailed, setStorageFailed] = useState(false)
  const id = useId()

  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (!storageFailed && event.storageArea === localStorage && (event.key === storageKey || event.key === null)) {
        setBrief(parseMusicBrief(safeGet(storageKey)))
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [storageKey, storageFailed])

  function edit(update: (current: MusicBrief) => MusicBrief) {
    try { capture().assertCurrent() } catch { return false }
    const next = update(storageFailed ? brief : parseMusicBrief(safeGet(storageKey)))
    setBrief(next)
    try { localStorage.setItem(storageKey, JSON.stringify(next)); setStorageFailed(false) }
    catch { setStorageFailed(true) }
    return true
  }

  const title = t('Музыкальный бриф для DJ и ведущего')
  const hasContent = brief.play.length > 0 || brief.skip.length > 0 || !!brief.notes.trim()
  const snapshotIsCurrent = () => storageFailed || JSON.stringify(parseMusicBrief(safeGet(storageKey))) === JSON.stringify(brief)
  async function verifyAccess() {
    await getTimeline(weddingId)
    if (!snapshotIsCurrent()) throw new Error('Music brief changed before download')
  }
  function saveText() {
    try { capture().assertCurrent() } catch { return }
    if (!snapshotIsCurrent()) return
    const href = URL.createObjectURL(new Blob([`${title}\n\n${musicBriefBody(brief)}`], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = href
    link.download = 'tili-music-brief.txt'
    link.hidden = true
    document.body.appendChild(link)
    try { link.click() } finally {
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(href), 1000)
    }
  }
  return <details className="card p-4">
    <summary className="cursor-pointer min-h-11 pt-2 text-[13.5px] font-semibold">{title}</summary>
    <div className="space-y-4">
      {storageFailed ? <p role="status" className="text-[11px] text-[var(--rose-ink)]">
        {t('Хранилище недоступно. Пока страница открыта, черновик можно изменить и скачать.')}
      </p> : <p className="text-[11px] text-[var(--soft)]">{t('Черновик хранится на этом устройстве.')}</p>}
      {(['play', 'skip'] as const).map(list => <TrackList key={list} list={list} title={t(musicListLabels[list])}
        tracks={brief[list]} addTrack={track => edit(current => current[list].includes(track) || current[list].length >= trackLimit
          ? current : { ...current, [list]: [...current[list], track] })}
        removeTrack={track => edit(current => ({ ...current, [list]: current[list].filter(item => item !== track) }))} />)}
      <label htmlFor={id} className="block text-[12px] font-semibold">{t('Пожелания ведущему')}</label>
      <textarea id={id} value={brief.notes} onChange={event => edit(current => ({ ...current, notes: event.target.value }))}
        rows={3} maxLength={hostNoteLength} className="w-full min-h-11 min-w-0 rounded-xl bg-[var(--bg)] px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]" />
      {!online && <p role="status" className="text-[11px] text-[var(--soft)]">{t('Подключитесь к сети, чтобы скачать PDF.')}</p>}
      <OwnedPdfButton weddingId={weddingId} snapshot={brief} disabled={!hasContent || !online || refreshing}
        label={t('Скачать музыкальный бриф в PDF')} canExport={() => navigator.onLine && snapshotIsCurrent()} requireCurrentSelection={false}
        verifyAccess={verifyAccess}
        createDocument={() => ({ title, body: musicBriefBody(brief), filename: 'tili-music-brief.pdf' })}
        className="press w-full min-h-11 card-s text-[12px] font-semibold flex items-center justify-center gap-2 disabled:opacity-50" />
      <button type="button" disabled={!hasContent} onClick={saveText}
        className="press w-full min-h-11 card-s text-[12px] font-semibold disabled:opacity-50">{t('Скачать музыкальный бриф в TXT')}</button>
      <p className="text-[11px] text-[var(--soft)]">{t('Чтобы сохранить все символы и эмодзи, выберите TXT.')}</p>
    </div>
  </details>
}

function TrackList({ list, title, tracks, addTrack, removeTrack }: {
  list: MusicList; title: string; tracks: string[]; addTrack: (track: string) => boolean; removeTrack: (track: string) => void
}) {
  const id = useId()
  const [input, setInput] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  function add(event: FormEvent) {
    event.preventDefault()
    const value = input.trim()
    if (!value || tracks.length >= trackLimit) return
    if (addTrack(value)) setInput('')
  }

  return <section aria-labelledby={`${id}-heading`} className="space-y-2">
    <h3 id={`${id}-heading`} className="text-[12px] font-semibold">{title}</h3>
    <form onSubmit={add} className="flex gap-2">
      <input ref={inputRef} value={input} onChange={event => setInput(event.target.value)} maxLength={trackLength}
        aria-label={t(list === 'play' ? 'Трек для списка «Включить»' : 'Трек для списка «Не включать»')}
        className="min-w-0 min-h-11 flex-1 rounded-xl bg-[var(--bg)] px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]" />
      <button type="submit" disabled={!input.trim() || tracks.length >= trackLimit}
        className="press min-h-11 min-w-11 rounded-xl card-s inline-flex items-center justify-center disabled:opacity-50"
        aria-label={t('Добавить трек')}><Plus size={16} /></button>
    </form>
    {tracks.length >= trackLimit && <p role="status" className="text-[11px] text-[var(--soft)]">{t('Список заполнен. Удалите трек, чтобы добавить другой.')}</p>}
    {!!tracks.length && <ul className="divide-y divide-[var(--line)]">
      {tracks.map(track => <TrackRow key={track} track={track} remove={() => {
        removeTrack(track)
        inputRef.current?.focus()
      }} />)}
    </ul>}
  </section>
}


function TrackRow({ track, remove }: { track: string; remove: () => void }) {
  const id = useId()
  const [confirming, setConfirming] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    if (confirming) cancel.current?.focus()
  }, [confirming])

  function close() {
    setConfirming(false)
    opener.current?.focus()
  }

  return <li className="space-y-1 text-[12px]"
    onKeyDown={event => {
      if (confirming && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }}>
    <div className="flex items-center gap-2">
      <span className="flex-1 min-w-0 break-words">{track}</span>
      <button ref={opener} type="button" onClick={() => confirming ? close() : setConfirming(true)}
        aria-expanded={confirming} aria-controls={confirming ? id : undefined}
        className="press min-h-11 min-w-11 flex items-center justify-center text-[var(--rose-ink)]"
        aria-label={`${t('Удалить трек')}. ${track}`}><Trash2 size={15} /></button>
    </div>
    {confirming && <div id={id} className="flex flex-wrap justify-end gap-2">
      <button ref={cancel} type="button" onClick={close} className="press min-h-11 card-s px-3"
        aria-label={`${t('Отмена')}. ${track}`}>{t('Отмена')}</button>
      <button type="button" onClick={() => { setConfirming(false); remove() }}
        className="press min-h-11 card-s px-3 text-[var(--rose-ink)]"
        aria-label={`${t('Удалить')}. ${track}`}>{t('Удалить')}</button>
    </div>}
  </li>
}
