import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigationType } from 'react-router'
import { ChevronRight } from 'lucide-react'
import { AsyncState, ready } from '@/components/AsyncState'
import { TopBar } from '@/components/chrome'
import type { components } from '@/lib/api/schema'
import { noWedding, useApi } from '@/lib/api/useApi'
import { getWeddingWeek } from '@/lib/api/weddingData'
import { key, t } from '@/lib/i18n'
import { fmt } from '@/lib/money'
import { useStore } from '@/lib/store'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { formatWeddingDate } from '@/lib/weddingDate'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { rememberWeddingRow, takeWeddingRow, weddingRowState } from './weddingRowReturn'

type WeekItem = components['schemas']['WeddingWeekItem']

const kinds: Record<WeekItem['kind'], string> = {
  task: key('Задача'),
  payment: key('Платёж'),
  guest_reply: key('Ответы гостей'),
  offer_reply: key('Ответ исполнителя'),
  terms: key('Неподтверждённые условия'),
}

const responsibility: Record<WeekItem['responsible'], string> = {
  unassigned: key('Ответственный не назначен'),
  member: key('Участник команды'),
  couple: key('Пара'),
  guest: key('Гости'),
  performer: key('Исполнитель'),
  both: key('Пара и исполнитель'),
}

const rowId = (item: WeekItem) => `week-${item.kind}-${item.id}`

function WeekItems({ items, weddingId, locationKey, rowOwner, offset = 0 }: {
  items: WeekItem[]; weddingId: string | null; locationKey: string; rowOwner: symbol; offset?: number
}) {
  return <ul className="space-y-2">
    {items.map((item, index) => <li key={`${item.kind}:${item.id}`}>
      <Link id={rowId(item)} to={item.href} state={weddingRowState('week', locationKey)}
        onClick={event => rememberWeddingRow(event, 'week', weddingId, locationKey, rowOwner, rowId(item), index + offset)}
        className="press card flex min-h-14 items-center gap-3 p-3.5 focus-visible:ring-2 focus-visible:ring-[var(--rose)]">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold text-[var(--soft)]">{t(kinds[item.kind])}</p>
          <p className="break-words text-[14px] font-bold">{item.title}</p>
          <p className="text-[12px] text-[var(--soft)]">
            {t('Кто отвечает — {name}').replace('{name}', item.responsibleName || t(responsibility[item.responsible]))}
          </p>
          {item.pendingCount !== undefined && <p className="text-[12px] text-[var(--soft)]">{t('Без ответа — {count}').replace('{count}', String(item.pendingCount))}</p>}
          {item.kind === 'payment' && <p className="text-[12px] font-semibold">{item.amount ? fmt(item.amount.amount) : t('Сумма уточняется')}</p>}
        </div>
        {item.due && <time dateTime={item.due} className="max-w-[30%] text-right text-[11px] font-semibold">{formatWeddingDate(item.due)}</time>}
        <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-[var(--soft)]" />
      </Link>
    </li>)}
  </ul>
}

export default function WeddingWeek() {
  const { weddingId } = useStore()
  const scope = useLegacySessionKey(weddingId ?? '')
  const capture = useLegacyActionScope(scope, weddingId)
  const q = useApi(() => weddingId ? getWeddingWeek(weddingId, capture().assertCurrent) : noWedding(), [weddingId, capture])
  const online = useLiveAccess(q.reload, true)
  const data = online && ready(q) && !q.refreshing ? q.data : null
  const { key: locationKey, state } = useLocation()
  const navigation = useNavigationType()
  const [rowOwner] = useState(() => Symbol())
  const region = useRef<HTMLDivElement>(null)
  const [missingReturn, setMissingReturn] = useState<{ weddingId: string | null; locationKey: string } | null>(null)
  useEffect(() => {
    if (!data) return
    const point = takeWeddingRow('week', weddingId, state, rowOwner, navigation === 'POP' ? locationKey : undefined)
    if (!point) return
    const sameRow = document.getElementById(point.id)
    const nextItem = data.items[Math.min(point.position, data.items.length - 1)]
    if (!sameRow) void Promise.resolve().then(() => setMissingReturn({ weddingId, locationKey }))
    if (document.activeElement !== document.body) return
    const target = sameRow ?? (nextItem && document.getElementById(rowId(nextItem))) ?? region.current
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'nearest' })
  }, [data, weddingId, state, navigation, locationKey, rowOwner])
  const dated = data?.items.filter(item => item.due !== null) ?? []
  const undated = data?.items.filter(item => item.due === null) ?? []
  return <div className="pb-28">
    <TopBar back fallback="/home" title={t('На этой неделе')} />
    <div ref={region} tabIndex={-1} className="px-5 space-y-4">
      {!online ? <p role="status">{t('Нет связи с сервером')}</p> : <AsyncState q={q} />}
      {data && <>
        <p className="text-[13px] font-semibold text-[var(--soft)]">
          {`${formatWeddingDate(data.range.startsOn)} — ${formatWeddingDate(data.range.endsOn)}`}
        </p>
        {data.readOnly ? <p className="card p-4 text-sm">{t('Свадьба отменена')}</p> : <>
          {data.items.length === 0 && <p className="card p-4 text-sm">{t('На эту неделю нет открытых дел')}</p>}
          {missingReturn?.locationKey === locationKey && missingReturn.weddingId === weddingId &&
            <p role="status" className="text-sm">{t('Этого дела больше нет в недельном списке.')}</p>}
        {dated.length > 0 && <WeekItems items={dated} weddingId={weddingId} locationKey={locationKey} rowOwner={rowOwner} />}
          {undated.length > 0 && <section className="space-y-2">
            <h2 className="text-sm font-bold">{t('Без срока')}</h2>
          <WeekItems items={undated} weddingId={weddingId} locationKey={locationKey} rowOwner={rowOwner} offset={dated.length} />
          </section>}
        </>}
      </>}
    </div>
  </div>
}
