import { useEffect, useState, type FormEvent } from 'react'
import { accessTokenForWs, ApiError } from '@/lib/api/client'
import { getWeddingCompletion } from '@/lib/api/weddingData'
import { t } from '@/lib/i18n'
import { offlineScope } from '@/lib/offlineAccess'
import { capsuleAuthorLimit, capsuleBackupSize, capsuleFile, capsuleLimit, capsuleTextLimit, firstAnniversary, parseCapsule, type CapsuleLetter } from '@/lib/timeCapsule'
import { useLegacyActionScope, useLegacySessionKey, type LegacyAction } from '@/lib/useLegacyActionScope'
import { safeGet } from '@/lib/usePersist'
import { formatWeddingDate, isRealIso, todayIn } from '@/lib/weddingDate'

type Props = { weddingId: string; day: string | null; zone: string | null; checking: boolean; onAccessChanged: () => void }
const field = 'mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 text-sm'
const button = 'min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold disabled:opacity-50 aria-disabled:opacity-50'

export function TimeCapsule(props: Props) {
  const userId = offlineScope(accessTokenForWs())?.userId
  const storageKey = userId ? `tt_time_capsule_v1:${JSON.stringify([userId, props.weddingId])}` : null
  const scope = useLegacySessionKey(storageKey ?? props.weddingId)
  return storageKey && <CapsuleEditor {...props} key={scope} scope={scope} storageKey={storageKey} />
}

function CapsuleEditor({ weddingId, day, zone, checking, onAccessChanged, scope, storageKey }: Props & { scope: string; storageKey: string }) {
  const capture = useLegacyActionScope(scope, weddingId)
  const [letters, setLetters] = useState(() => parseCapsule(safeGet(storageKey)) ?? [])
  const [author, setAuthor] = useState('')
  const [text, setText] = useState('')
  const [date, setDate] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const [revoked, setRevoked] = useState(false)
  const today = todayIn(zone, now)
  const anniversary = firstAnniversary(day)
  const unlockDate = date ?? (anniversary >= today ? anniversary : today)

  useEffect(() => {
    const updateClock = () => setNow(Date.now())
    const timer = window.setInterval(updateClock, 60_000)
    window.addEventListener('focus', updateClock)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', updateClock) }
  }, [])

  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.storageArea === localStorage && (event.key === null || event.key === storageKey)) {
        setLetters(parseCapsule(safeGet(storageKey)) ?? [])
        setOpened({})
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [storageKey])

  function save(next: CapsuleLetter[]) {
    if (next.length > capsuleLimit) { setError('В капсуле может быть до 20 писем.'); return false }
    try { localStorage.setItem(storageKey, capsuleFile(next)) }
    catch { setError('Не удалось сохранить письма в этом браузере.'); return false }
    setLetters(next)
    return true
  }

  function seal(event: FormEvent) {
    event.preventDefault()
    if (checking || busy || !navigator.onLine || !capture().isCurrent()) return
    setError(null)
    if (!author.trim() || !text.trim() || !isRealIso(unlockDate) || unlockDate < todayIn(zone, Date.now())) {
      setError('Укажите автора, текст письма и дату открытия.'); return
    }
    const previous = parseCapsule(safeGet(storageKey)) ?? []
    const next = [...previous, { id: crypto.randomUUID(), author: author.trim(), text: text.trim(), unlockDate }]
    if (save(next)) { setAuthor(''); setText(''); setDate(null) }
  }

  async function verifyAccess(action: LegacyAction) {
    function revoke() { setRevoked(true); onAccessChanged() }
    try {
      const permission = await getWeddingCompletion(weddingId, { assertCurrent: action.assertCurrent })
      action.assertCurrent()
      if (permission.canManage && permission.state === 'ready') return true
      revoke()
      return false
    } catch (reason) {
      if (action.isCurrent() && reason instanceof ApiError && [401, 403, 404, 410].includes(reason.status)) {
        revoke()
        return false
      }
      throw reason
    }
  }

  async function readBackup(file: File) {
    if (checking || busy || !navigator.onLine) return
    const action = capture()
    if (!action.isCurrent()) return
    setBusy(true); setError(null)
    try {
      const restored = file.size <= capsuleBackupSize ? parseCapsule(await file.text()) : null
      action.assertCurrent()
      if (!restored?.length) { setError('Файл капсулы пуст или не подходит.'); return }
      if (!await verifyAccess(action)) return
      action.assertCurrent()
      const previous = parseCapsule(safeGet(storageKey)) ?? []
      const ids = new Set(previous.map(item => item.id))
      save([...previous, ...restored.filter(letter => !ids.has(letter.id))])
    } catch { if (action.isCurrent()) setError('Не удалось восстановить письма.'); }
    finally { if (action.isCurrent()) setBusy(false) }
  }

  async function download() {
    if (checking || busy || !navigator.onLine) return
    const action = capture()
    if (!action.isCurrent()) return
    setBusy(true); setError(null)
    try {
      if (!await verifyAccess(action)) return
      action.assertCurrent()
      const current = parseCapsule(safeGet(storageKey)) ?? []
      if (current.length === 0) return
      const href = URL.createObjectURL(new Blob([capsuleFile(current)], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = href
      link.download = 'tili-anniversary-letters.json'
      link.hidden = true
      document.body.appendChild(link)
      try { link.click() } finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(href), 1000) }
    } catch { if (action.isCurrent()) setError('Не удалось скачать копию писем.'); }
    finally { if (action.isCurrent()) setBusy(false) }
  }

  if (revoked) return <p role="alert" className="mt-3 text-sm">{t('Капсула доступна паре после свадьбы.')}</p>

  return <details className="card mt-4 p-4" onToggle={event => { if (!event.currentTarget.open) setOpened({}) }}>
    <summary className="min-h-11 cursor-pointer pt-2 text-sm font-semibold">{t('Капсула времени')}</summary>
    <p className="text-xs text-[var(--soft)]">{t('Письма хранятся в этом браузере. Скачайте копию перед выходом из аккаунта.')}</p>
    <form onSubmit={seal} noValidate>
      <fieldset disabled={checking} className="mt-3 grid gap-3 sm:grid-cols-2">
        <legend className="sr-only">{t('Новое письмо')}</legend>
        <label className="min-w-0 text-xs">{t('От кого письмо')}
          <input className={field} value={author} maxLength={capsuleAuthorLimit} onChange={event => setAuthor(event.target.value)} />
        </label>
        <label className="min-w-0 text-xs">{t('Дата открытия письма')}
          <input className={field} type="date" value={unlockDate} min={today} onChange={event => setDate(event.target.value)} />
        </label>
        <label className="min-w-0 text-xs sm:col-span-2">{t('Текст письма')}
          <textarea className={field} rows={4} value={text} maxLength={capsuleTextLimit} onChange={event => setText(event.target.value)} />
        </label>
        <button type="submit" className={button} disabled={letters.length >= capsuleLimit} aria-disabled={busy}>{t('Запечатать письмо')}</button>
      </fieldset>
    </form>
    {error && <p role="alert" className="mt-2 text-xs text-[var(--rose-ink)]">{t(error)}</p>}
    {letters.length > 0 && <ul className="mt-4 space-y-2">
      {letters.map(letter => {
        const due = letter.unlockDate <= today
        const open = opened[letter.id] ?? due
        const reading = open ? 'Скрыть письмо' : due ? 'Прочитать письмо' : 'Прочитать досрочно'
        return <li key={letter.id} className="space-y-2 rounded-lg bg-[var(--bg)] p-3 text-sm">
          <p className="break-words font-semibold">{letter.author}</p>
          <p className="text-xs">{t('Дата открытия письма')} · {formatWeddingDate(letter.unlockDate)}</p>
          {open && !checking && <p className="whitespace-pre-wrap break-words">{letter.text}</p>}
          <button type="button" className={button} disabled={checking} aria-expanded={open}
            aria-label={`${t(reading)} · ${letter.author}`}
            onClick={() => { if (capture().isCurrent()) setOpened(values => ({ ...values, [letter.id]: !open })) }}>
            {t(reading)}
          </button>
        </li>
      })}
    </ul>}
    <fieldset disabled={checking} className="mt-4 space-y-2 border-t border-[var(--line)] pt-3">
      <legend className="sr-only">{t('Резервная копия капсулы')}</legend>
      {busy && <p role="status" className="text-xs">{t('Проверяем доступ к копии…')}</p>}
      {letters.length > 0 && <>
        <p className="text-xs text-[var(--soft)]">{t('Копия содержит полный текст всех писем.')}</p>
        <button type="button" className={button} aria-disabled={busy} onClick={() => void download()}>{t('Скачать копию писем')}</button>
      </>}
      <label className="block min-w-0 text-xs">{t('Восстановить письма из копии')}
        <input type="file" className="mt-1 block w-full text-xs file:min-h-11 aria-disabled:opacity-50" accept="application/json,.json"
          aria-disabled={busy} onClick={event => { if (busy) event.preventDefault() }}
          onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void readBackup(file) }} />
      </label>
    </fieldset>
  </details>
}
