import { useEffect, useId, useState } from 'react'
import { accessTokenForWs } from '@/lib/api/client'
import { t } from '@/lib/i18n'
import { offlineScope } from '@/lib/offlineAccess'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { safeGet } from '@/lib/usePersist'

const documents = [
  ['passport', 'Паспорт РФ'],
  ['international', 'Загранпаспорт'],
  ['driver', 'Водительское удостоверение'],
  ['health', 'Полис ОМС'],
  ['social', 'СНИЛС и профиль на Госуслугах'],
  ['tax', 'Данные в ФНС'],
  ['accounts', 'Работодатель и банки'],
  ['vehicle', 'Документы на автомобиль и полис ОСАГО'],
] as const

type DocumentId = typeof documents[number][0]
type Status = 'done' | 'skipped'
type Marks = Partial<Record<DocumentId, Status>>

function readMarks(key: string): Marks {
  try {
    const saved: unknown = JSON.parse(safeGet(key) ?? 'null')
    if (saved === null || typeof saved !== 'object' || Array.isArray(saved)) return {}
    const marks: Marks = {}
    for (const [id] of documents) {
      const status = (saved as Record<string, unknown>)[id]
      if (status === 'done' || status === 'skipped') marks[id] = status
    }
    return marks
  } catch { return {} }
}

export function PostWeddingDocsChecklist({ weddingId, checking }: { weddingId: string; checking: boolean }) {
  const userId = offlineScope(accessTokenForWs())?.userId
  const storageKey = userId ? `tt_postwedding_docs_v1:${JSON.stringify([userId, weddingId])}` : null
  const scope = useLegacySessionKey(storageKey ?? weddingId)
  return storageKey && <Checklist key={scope} scope={scope} weddingId={weddingId} storageKey={storageKey} checking={checking} />
}

function Checklist({ scope, weddingId, storageKey, checking }: {
  scope: string; weddingId: string; storageKey: string; checking: boolean
}) {
  const capture = useLegacyActionScope(scope, weddingId)
  const [marks, setMarks] = useState(() => readMarks(storageKey))
  const [storageFailed, setStorageFailed] = useState(false)
  const progressId = useId()
  const done = Object.values(marks).filter(status => status === 'done').length
  const applicable = documents.length - Object.values(marks).filter(status => status === 'skipped').length

  useEffect(() => {
    function synchronize(event: StorageEvent) {
      if (!storageFailed && (event.key === storageKey || event.key === null)) setMarks(readMarks(storageKey))
    }
    window.addEventListener('storage', synchronize)
    return () => window.removeEventListener('storage', synchronize)
  }, [storageKey, storageFailed])

  function update(id: DocumentId, status: Status | '') {
    if (checking || !navigator.onLine || !capture().isCurrent()) return
    const next = storageFailed ? { ...marks } : readMarks(storageKey)
    if (status) next[id] = status
    else delete next[id]
    setMarks(next)
    try { localStorage.setItem(storageKey, JSON.stringify(next)); setStorageFailed(false) }
    catch { setStorageFailed(true) }
  }

  return <details className="card mt-4 p-4">
    <summary className="min-h-11 cursor-pointer pt-2 text-sm font-semibold">{t('Документы при смене фамилии')}</summary>
    <p className="text-xs text-[var(--soft)]">{t('Если меняете фамилию, отметьте, какие документы и данные хотите обновить. Отметки хранятся в этом браузере.')}</p>
    {storageFailed && <p role="status" className="mt-1 text-xs text-[var(--rose-ink)]">{t('Хранилище браузера недоступно. Отметки могут сброситься.')}</p>}
    <fieldset disabled={checking} aria-describedby={progressId} className="mt-3 grid gap-2">
      <legend className="sr-only">{t('Список документов для обновления')}</legend>
      <p id={progressId} aria-live="polite" className="text-xs text-[var(--soft)]">
        {applicable ? `${t('Готово')} ${done} / ${applicable}` : t('Все пункты отмечены как неприменимые.')}
      </p>
      {documents.map(([id, title]) => <label key={id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--bg)] px-3 py-2 text-sm">
        <span>{t(title)}</span>
        <select className="min-h-11 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 text-sm" value={marks[id] ?? ''}
          onChange={event => {
            const status = event.target.value
            if (status === '' || status === 'done' || status === 'skipped') update(id, status)
          }}>
          <option value="">{t('В планах')}</option>
          <option value="done">{t('Готово')}</option>
          <option value="skipped">{t('Не требуется')}</option>
        </select>
      </label>)}
    </fieldset>
  </details>
}
