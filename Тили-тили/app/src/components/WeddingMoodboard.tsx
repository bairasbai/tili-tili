import { useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { ExternalLink, Image, Plus, Trash2 } from 'lucide-react'
import { AsyncState, ready } from '@/components/AsyncState'
import { accessTokenForWs } from '@/lib/api/client'
import { useApi } from '@/lib/api/useApi'
import { getWedding } from '@/lib/api/weddingData'
import { key, t } from '@/lib/i18n'
import { offlineScope, registeredProgramNamespace } from '@/lib/offlineAccess'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { REFERENCE_LIMIT, REFERENCE_NOTE_LIMIT, forgetReferenceDraft, readReferences, referenceCategories, referenceCategory, referenceStorageKey, referenceUrl, type ReferenceCategory, type WeddingReference } from '@/lib/weddingMoodboard'

const categoryLabels = { decor: key('Декор'), bouquet: key('Букет'), look: key('Образ'), cake: key('Торт') }
const field = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm'
const button = 'press inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-3 text-xs font-semibold disabled:opacity-50'

export function WeddingMoodboard({ weddingId }: { weddingId: string }) {
  const origin = useLegacySessionKey(weddingId)
  return <MoodboardDisclosure key={origin} weddingId={weddingId} />
}

function MoodboardDisclosure({ weddingId }: { weddingId: string }) {
  const [expanded, setExpanded] = useState(false)
  const summary = useRef<HTMLElement>(null)
  const scope = offlineScope(accessTokenForWs())
  const namespace = registeredProgramNamespace(scope)
  return <details className="card-s mt-4 px-4 py-2" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary ref={summary} className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold">{t('Доска референсов')}</summary>
    {expanded && scope && namespace && <MoodboardAccess weddingId={weddingId} userId={scope.userId}
      storageKey={referenceStorageKey(namespace, weddingId)} summary={summary} />}
  </details>
}

function MoodboardAccess({ weddingId, userId, storageKey, summary }: { weddingId: string; userId: string; storageKey: string; summary: RefObject<HTMLElement | null> }) {
  const capture = useLegacyActionScope(storageKey)
  const q = useApi(() => navigator.onLine ? getWedding(weddingId, { assertCurrent: capture().assertCurrent }) : Promise.resolve(null), [weddingId, capture])
  const online = useLiveAccess(q.reload)
  const role = q.data?.members?.find(member => member.user?.id === userId)?.role
  const allowed = role === 'couple' || role === 'helper' || role === 'coordinator'
  const live = online && ready(q) && !q.refreshing && q.data?.id === weddingId && allowed
  const refused = q.failure && q.failure.code !== 'consent_outdated' && q.failure.code !== 'service_plan_required'
    && [401, 403, 404, 410].includes(q.failure.status)
  const wrongRole = q.data && (q.data.id !== weddingId || !allowed)

  useLayoutEffect(() => {
    if (refused || wrongRole) forgetReferenceDraft(storageKey)
  }, [refused, wrongRole, storageKey])

  return <>
    <AsyncState q={q} />
    {online && q.refreshing && <p role="status" className="text-xs">{t('Проверяем доступ…')}</p>}
    {!online && <p role="status" className="text-xs">{t('Подключитесь к сети, чтобы открыть доску.')}</p>}
    {online && ready(q) && !q.refreshing && wrongRole && <p role="status" className="text-xs">{t('Доска доступна команде свадьбы.')}</p>}
    {!refused && !wrongRole && <ReferenceEditor storageKey={storageKey} live={live} summary={summary} />}
  </>
}

function ReferenceEditor({ storageKey, live, summary }: { storageKey: string; live: boolean; summary: RefObject<HTMLElement | null> }) {
  const capture = useLegacyActionScope(storageKey)
  const formId = useId()
  const input = useRef<HTMLInputElement>(null)
  const editor = useRef<HTMLDivElement>(null)
  const lastFocus = useRef<HTMLElement | null>(null)
  const restoreFocus = useRef<HTMLElement | null>(null)
  const [draft, setDraft] = useState(() => {
    try { return { items: readReferences(sessionStorage.getItem(storageKey)), saved: true } }
    catch { return { items: [], saved: false } }
  })
  const [category, setCategory] = useState<ReferenceCategory>('decor')
  const [address, setAddress] = useState('')
  const [note, setNote] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const link = referenceUrl(address)
  const duplicate = !!link && draft.items.some(item => item.category === category && item.url === link)
  const error = submitted && (!link ? t('Введите общедоступную HTTPS-ссылку на изображение.') : duplicate ? t('Эта ссылка уже есть в разделе.') : null)
  const canUse = () => {
    if (!live) return false
    try { return capture().isCurrent() } catch { return false }
  }

  useLayoutEffect(() => {
    const active = document.activeElement
    if (!live && lastFocus.current && (editor.current?.contains(active) || active === document.body)) {
      restoreFocus.current = lastFocus.current
      summary.current?.focus({ preventScroll: true })
    } else if (live) {
      if (active === summary.current) {
        const target = restoreFocus.current
        if (target) (target.isConnected ? target : input.current)?.focus({ preventScroll: true })
      }
      restoreFocus.current = null
    }
  }, [live, summary])

  const save = (items: WeddingReference[]) => {
    if (!canUse()) return false
    try { sessionStorage.setItem(storageKey, JSON.stringify(items)); setDraft({ items, saved: true }) }
    catch { setDraft({ items, saved: false }) }
    return true
  }

  const add = (event: FormEvent) => {
    event.preventDefault()
    setSubmitted(true)
    if (!link || duplicate || draft.items.length >= REFERENCE_LIMIT) return
    if (!save([...draft.items, { id: crypto.randomUUID(), category, url: link, note: note.trim() }])) return
    setAddress('')
    setNote('')
    setSubmitted(false)
    input.current?.focus()
  }

  return <div ref={editor} hidden={!live} inert={!live} className="mt-2 space-y-3"
    onFocusCapture={e => { lastFocus.current = e.target }}
    onBlurCapture={e => {
      if (e.relatedTarget && e.relatedTarget !== summary.current && !e.currentTarget.contains(e.relatedTarget)) lastFocus.current = null
    }}>
    <p className="text-xs text-[var(--soft)]">{t(draft.saved ? 'Доска сохраняется в этой вкладке.' : 'Хранилище недоступно. Доска сохраняется, пока открыта.')}</p>
    <form noValidate className="space-y-2.5" onSubmit={add}>
      <label className="block text-xs">{t('Раздел референса')}
        <select className={field} value={category} onChange={e => { const next = referenceCategory(e.target.value); if (next) setCategory(next) }}>
          {referenceCategories.map(item => <option key={item} value={item}>{t(categoryLabels[item])}</option>)}
        </select>
      </label>
      <label className="block text-xs">{t('Ссылка на изображение')}
        <input type="url" maxLength={1000} className={field} ref={input} value={address}
          aria-invalid={!!error} aria-describedby={error ? `${formId}-issue` : undefined}
          onChange={e => { setAddress(e.target.value); setSubmitted(false) }} />
      </label>
      {error && <p id={`${formId}-issue`} role="alert" className="text-xs text-[var(--rose-ink)]">{error}</p>}
      <label className="block text-xs">{t('Подпись к референсу')}
        <textarea rows={2} maxLength={REFERENCE_NOTE_LIMIT} className={field} value={note} onChange={e => setNote(e.target.value)} />
      </label>
      <button type="submit" className={button} disabled={draft.items.length >= REFERENCE_LIMIT}>
        <Plus size={15} aria-hidden="true" />{t('Добавить референс')}
      </button>
      {draft.items.length >= REFERENCE_LIMIT && <p className="text-xs">{t('На доске может быть до 24 референсов.')}</p>}
    </form>
    {live && referenceCategories.map(categoryKey => {
      const items = draft.items.filter(item => item.category === categoryKey)
      return items.length > 0 && <section key={categoryKey} className="mt-4 space-y-2" aria-label={t(categoryLabels[categoryKey])}>
        <h3 className="font-semibold text-sm">{t(categoryLabels[categoryKey])}</h3>
        <ul className="grid gap-2 sm:grid-cols-2">
          {items.map(item => <ReferenceCard key={item.id} item={item} canUse={canUse} remove={() => {
            if (save(draft.items.filter(row => row.id !== item.id))) input.current?.focus()
          }} />)}
        </ul>
      </section>
    })}
  </div>
}

function ReferenceCard({ item, canUse, remove }: { item: WeddingReference; canUse: () => boolean; remove: () => void }) {
  const image = useId()
  const [preview, setPreview] = useState<'closed' | 'shown' | 'error'>('closed')
  const domain = new URL(item.url).hostname
  const title = item.note || domain
  return <li className="min-w-0 space-y-2 rounded-lg border border-[var(--line)] p-2.5 text-xs">
    {item.note && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.note}</p>}
    <div id={image}>
      {preview === 'shown' && canUse() && <img src={item.url} alt={item.note || t(categoryLabels[item.category])} referrerPolicy="no-referrer"
        loading="lazy" onError={() => setPreview('error')} className="max-h-56 w-full rounded-md bg-[var(--bg)] object-contain" />}
      {preview === 'error' && <p role="status">{t('Изображение не загрузилось. Можно открыть исходную ссылку.')}</p>}
    </div>
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" className={button} aria-expanded={preview === 'shown'} aria-controls={image}
        onClick={() => { if (canUse()) setPreview(value => value === 'shown' ? 'closed' : 'shown') }}>
        <Image size={14} aria-hidden="true" />{t(preview === 'shown' ? 'Скрыть изображение' : 'Показать изображение')}
      </button>
      <a href={item.url} target="_blank" rel="noopener noreferrer" className={button}
        onClick={e => { if (!canUse()) e.preventDefault() }} onAuxClick={e => { if (!canUse()) e.preventDefault() }}>
        <ExternalLink size={14} aria-hidden="true" /><span className="break-all">{domain}</span>
      </a>
      <button type="button" className={button} aria-label={`${t('Удалить референс')} · ${title}`} onClick={remove}>
        <Trash2 size={14} aria-hidden="true" />
      </button>
    </div>
  </li>
}
