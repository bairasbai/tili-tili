import { useEffect, useId, useState } from 'react'
import { accessTokenForWs } from '@/lib/api/client'
import { t } from '@/lib/i18n'
import { parseWholeRubles } from '@/lib/money'
import { offlineScope } from '@/lib/offlineAccess'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { safeGet } from '@/lib/usePersist'
import { isRealIso } from '@/lib/weddingDate'

const packing = {
  documents: 'Документы и проверка правил поездки',
  reservations: 'Билеты, бронь и страховка',
  money: 'Карты и деньги на дорогу',
  medication: 'Личные лекарства и аптечка',
  adapters: 'Зарядки и переходники',
  clothes: 'Одежда и удобная обувь',
  weather: 'Вещи по погоде',
  copies: 'Копии важных документов',
} as const
type PackingItem = keyof typeof packing
const items = Object.keys(packing) as PackingItem[]
const destinationLimit = 120
const budgetLimit = 22
const input = 'mt-1 min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 text-sm'

type Draft = { destination: string; departure: string; budget: string; packed: PackingItem[] }

function readDraft(storageKey: string): Draft {
  const empty: Draft = { destination: '', departure: '', budget: '', packed: [] }
  try {
    const value = JSON.parse(safeGet(storageKey) ?? 'null') as Partial<Draft> | null
    const marks = Array.isArray(value?.packed) ? value.packed : []
    return {
      destination: typeof value?.destination === 'string' ? value.destination.slice(0, destinationLimit) : '',
      departure: typeof value?.departure === 'string' && isRealIso(value.departure) ? value.departure : '',
      budget: typeof value?.budget === 'string' ? value.budget.slice(0, budgetLimit) : '',
      packed: items.filter(item => marks.includes(item)),
    }
  } catch { return empty }
}

export function HoneymoonPlanner({ weddingId, checking }: { weddingId: string; checking: boolean }) {
  const userId = offlineScope(accessTokenForWs())?.userId
  const storageKey = userId ? `tt_honeymoon_v1:${JSON.stringify([userId, weddingId])}` : null
  const scope = useLegacySessionKey(storageKey ?? weddingId)
  return storageKey && <HoneymoonEditor key={scope} scope={scope} weddingId={weddingId} storageKey={storageKey} checking={checking} />
}

function HoneymoonEditor({ scope, weddingId, storageKey, checking }: {
  scope: string; weddingId: string; storageKey: string; checking: boolean
}) {
  const capture = useLegacyActionScope(scope, weddingId)
  const [draft, setDraft] = useState(() => readDraft(storageKey))
  const [storageFailed, setStorageFailed] = useState(false)
  const budgetInput = useId()
  const budgetIssue = useId()
  const packedCount = useId()
  const invalidBudget = !!draft.budget.trim() && parseWholeRubles(draft.budget) === null

  useEffect(() => {
    function synchronize(event: StorageEvent) {
      if (!storageFailed && event.storageArea === localStorage && (event.key === null || event.key === storageKey)) {
        setDraft(readDraft(storageKey))
      }
    }
    window.addEventListener('storage', synchronize)
    return () => window.removeEventListener('storage', synchronize)
  }, [storageFailed, storageKey])

  function edit(update: (previous: Draft) => Draft) {
    if (checking || !navigator.onLine || !capture().isCurrent()) return
    const next = update(storageFailed ? draft : readDraft(storageKey))
    setDraft(next)
    try { localStorage.setItem(storageKey, JSON.stringify(next)); setStorageFailed(false) }
    catch { setStorageFailed(true) }
  }

  return <details className="card mt-4 p-4">
    <summary className="min-h-11 cursor-pointer pt-2 text-sm font-semibold">{t('Медовый месяц')}</summary>
    <p className="text-xs text-[var(--soft)]">{t('Черновик поездки хранится в этом браузере.')}</p>
    {storageFailed && <p role="status" className="mt-1 text-xs text-[var(--rose-ink)]">{t('Последние изменения сохраняются только пока открыта страница.')}</p>}
    <fieldset disabled={checking} className="mt-3 grid gap-3 sm:grid-cols-3">
      <legend className="sr-only">{t('План поездки')}</legend>
      <label className="min-w-0 text-xs">{t('Куда поедете')}
        <input className={input} value={draft.destination} maxLength={destinationLimit}
          onChange={event => { const destination = event.target.value; edit(previous => ({ ...previous, destination })) }} />
      </label>
      <label className="min-w-0 text-xs">{t('Дата отъезда')}
        <input className={input} type="date" value={draft.departure}
          onChange={event => { const departure = event.target.value; if (!departure || isRealIso(departure)) edit(previous => ({ ...previous, departure })) }} />
      </label>
      <div className="min-w-0 text-xs">
        <label htmlFor={budgetInput}>{t('Бюджет поездки, ₽')}</label>
        <input id={budgetInput} className={input} value={draft.budget} inputMode="numeric" maxLength={budgetLimit}
          aria-invalid={invalidBudget} aria-describedby={invalidBudget ? budgetIssue : undefined}
          onChange={event => { const budget = event.target.value; edit(previous => ({ ...previous, budget })) }} />
        {invalidBudget && <span id={budgetIssue} className="mt-1 block text-[var(--rose-ink)]">{t('Введите бюджет целым числом рублей, например 150 000')}</span>}
      </div>
    </fieldset>
    <fieldset disabled={checking} aria-describedby={packedCount} className="mt-4 grid gap-1">
      <legend className="text-sm font-semibold">{t('Список вещей в дорогу')}</legend>
      <p id={packedCount} aria-live="polite" className="text-xs text-[var(--soft)]">{t('Вещей собрано')} {draft.packed.length} / {items.length}</p>
      {items.map(item => <label key={item} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-[var(--bg)] px-3 text-sm">
        <input type="checkbox" checked={draft.packed.includes(item)} onChange={event => {
          const checked = event.target.checked
          edit(previous => ({ ...previous, packed: checked ? [...new Set([...previous.packed, item])] : previous.packed.filter(mark => mark !== item) }))
        }} />
        {t(packing[item])}
      </label>)}
    </fieldset>
  </details>
}
