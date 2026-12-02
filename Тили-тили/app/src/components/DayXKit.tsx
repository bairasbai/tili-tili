import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { key, t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { safeGet, safeSet } from '@/lib/usePersist'

const items = {
  documents: key('Документы и кольца'),
  charger: key('Пауэрбанк и кабели зарядки'),
  medicine: key('Личные лекарства и аптечка'),
  repair: key('Булавки, нитки и иголка'),
  clothing: key('Ролик для одежды или отпариватель'),
  shoes: key('Запасная удобная обувь'),
  wipes: key('Влажные салфетки'),
  snack: key('Вода и перекус'),
  payments: key('Средства для согласованных доплат'),
} as const
type ItemId = keyof typeof items
const itemIds = Object.keys(items) as ItemId[]

const guides = {
  coordinator: { title: key('Координатор'), tips: [
    key('Сверьте готовность площадки, декора, звука и торта.'),
    key('Подтвердите время прибытия подрядчиков и действия на случай изменений.'),
  ] },
  photographer: { title: key('Фотограф'), tips: [
    key('Уточните время сборов и встречи пары, места для съёмки деталей и прогулки.'),
    key('Согласуйте список групповых фотографий и ключевые моменты банкета.'),
  ] },
  host: { title: key('Ведущий'), tips: [
    key('Сверьте имена, произношение и темы, которых нужно избегать.'),
    key('Согласуйте с площадкой подачу блюд, первый танец и торт.'),
  ] },
  driver: { title: key('Водитель'), tips: [
    key('Подтвердите адрес, время подачи и контакт встречающего.'),
    key('Сверьте остановки, места посадки и изменения маршрута.'),
  ] },
} as const
type GuideId = keyof typeof guides
const guideIds = Object.keys(guides) as GuideId[]
const button = 'press min-h-11 rounded-lg bg-[var(--card)] px-3 text-[12px] font-semibold disabled:opacity-50'

export function DayXKit({ weddingId, userId, online, checking = false }: {
  weddingId: string; userId: string; online: boolean; checking?: boolean
}) {
  const storage = 'tt_dayx_kit:' + JSON.stringify([userId, weddingId]) + ':'
  const scope = useLegacySessionKey(storage)
  return <KitContent key={scope} scope={scope} storage={storage} online={online} checking={checking} />
}

function readMarks(storage: string): Set<ItemId> {
  return new Set(itemIds.filter(id => safeGet(storage + id) === '1'))
}

function KitContent({ scope, storage, online, checking }: {
  scope: string; storage: string; online: boolean; checking: boolean
}) {
  const capture = useLegacyActionScope(scope)
  const [marks, setMarks] = useState(() => readMarks(storage))
  const [guideId, setGuideId] = useState<GuideId>('coordinator')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [storageWarning, setStorageWarning] = useState(false)
  const pending = useRef(false)
  const revision = useRef(0)
  const unsaved = useRef(new Map<ItemId, boolean>())
  const guide = guides[guideId]

  useLayoutEffect(() => { revision.current++ }, [online, checking])

  useEffect(() => {
    function update(event: StorageEvent) {
      if (event.storageArea !== localStorage || (event.key !== null && !event.key.startsWith(storage))) return
      revision.current++
      const next = readMarks(storage)
      for (const [id, checked] of unsaved.current) {
        if (next.has(id) === checked) unsaved.current.delete(id)
        else if (checked) next.add(id)
        else next.delete(id)
      }
      setMarks(next)
      setStorageWarning(unsaved.current.size > 0)
    }
    window.addEventListener('storage', update)
    return () => window.removeEventListener('storage', update)
  }, [storage])

  function toggle(id: ItemId, checked: boolean) {
    if (checking || !capture().isCurrent()) return
    revision.current++
    setError(false)
    safeSet(storage + id, checked ? '1' : '0')
    if ((safeGet(storage + id) === '1') === checked) unsaved.current.delete(id)
    else unsaved.current.set(id, checked)
    setStorageWarning(unsaved.current.size > 0)
    setMarks(current => {
      const next = new Set(current)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  async function save() {
    if (checking || !online || !navigator.onLine || pending.current) return
    const action = capture()
    const current = revision.current
    const stored = itemIds.map(id => safeGet(storage + id))
    const isCurrent = () => action.isCurrent() && revision.current === current && navigator.onLine
      && itemIds.every((id, index) => safeGet(storage + id) === stored[index])
    if (!isCurrent()) return
    pending.current = true
    setBusy(true)
    setError(false)
    const body = [t(guide.title), ...guide.tips.map(t), '', t('Список сборов'),
      ...itemIds.map((id, index) => {
        const checked = unsaved.current.get(id) ?? (stored[index] === '1')
        return `[${checked ? 'x' : ' '}] ${t(items[id])}`
      })].join('\n')
    try {
      const { downloadTextPdf } = await import('@/lib/localPdf')
      await downloadTextPdf({ title: t('Сумка дня X и памятки'), body, filename: 'tili-day-kit.pdf', isCurrent })
    } catch {
      if (isCurrent()) setError(true)
    } finally {
      pending.current = false
      if (action.isCurrent()) setBusy(false)
    }
  }

  return (
    <details className="mt-4 rounded-2xl bg-[var(--card)] p-4">
      <summary className="cursor-pointer font-semibold text-[13px]">{t('Сумка дня X и памятки')}</summary>
      <div className="mt-3 space-y-3 text-[12px]">
        {checking && <p role="status">{t('Проверяем доступ…')}</p>}
        <fieldset disabled={checking}>
          <legend className="font-semibold">{t('Список сборов')}</legend>
          <p className="mt-1 opacity-60">{t('Отметки хранятся на этом устройстве.')}</p>
          {storageWarning && <p role="status" className="mt-1">{t('Часть отметок осталась только на открытой странице.')}</p>}
          <div className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2">
            {itemIds.map(id => <label key={id} className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={marks.has(id)} onChange={event => toggle(id, event.target.checked)} />
              {t(items[id])}
            </label>)}
          </div>
        </fieldset>
        <label className="block font-semibold">{t('Памятка для')}
          <select disabled={checking} value={guideId} onChange={event => { revision.current++; setGuideId(event.target.value as GuideId); setError(false) }}
            className="mt-1 block min-h-11 w-full rounded-lg bg-[var(--bg)] px-2">
            {guideIds.map(id => <option key={id} value={id}>{t(guides[id].title)}</option>)}
          </select>
        </label>
        <ul className="list-disc space-y-1 pl-4">{guide.tips.map(tip => <li key={tip}>{t(tip)}</li>)}</ul>
        <button type="button" disabled={checking || !online || busy} aria-busy={busy} onClick={() => void save()} className={button}>
          {t(busy ? 'Готовим PDF…' : 'Скачать памятку дня X')}
        </button>
        {!online && <p>{t('Подключитесь к сети, чтобы скачать памятку.')}</p>}
        {error && <p role="alert" className="text-[var(--rose-ink)]">{t('Не удалось сохранить PDF. Повторите.')}</p>}
      </div>
    </details>
  )
}
