import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { AsyncState, ready } from '@/components/AsyncState'
import { api, ApiError, url } from '@/lib/api/client'
import type { components } from '@/lib/api/schema'
import { explainError, useApi } from '@/lib/api/useApi'
import { key, t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { FLOOR_WIDTH, floorHeight, floorTableSize } from '@/lib/seatingFloor'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

type Preset = components['schemas']['VenueHallPreset']
type HallTable = components['schemas']['VenueHallTable']
type HallWrite = components['schemas']['VenueHallPlanWrite']
type Draft = HallWrite & { id: string }

const presetLabels = {
  round: 'Круглые столы',
  u_shape: 'Буквой «П»',
  l_shape: 'Буквой «Г»',
  lines: 'Длинные линии',
  tent: 'Шатёр',
} satisfies Record<Preset, string>
const button = 'press min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm disabled:opacity-50'
const field = 'mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3'

export function VenueHallDiagram({ tables }: { tables: readonly HallTable[] }) {
  const height = floorHeight(tables.length)
  const seats = tables.reduce((total, table) => total + table.seats, 0)
  return <>
    <p className="text-sm text-[var(--ink2)]">{t('Столов в зале')} {tables.length} · {t('Мест в зале')} {seats}</p>
    <div aria-hidden="true" className="relative overflow-hidden rounded-lg border border-[var(--line)] bg-[var(--bg)]"
      style={{ aspectRatio: `${FLOOR_WIDTH} / ${height}` }}>
      {tables.map((table, index) => {
        const { width, height: tableHeight } = floorTableSize(table)
        return <span key={index}
          className={`absolute grid -translate-x-1/2 -translate-y-1/2 place-items-center border border-[var(--line)] text-xs tabular-nums ${table.head ? 'bg-[var(--rose-soft)]' : 'bg-[var(--card)]'}`}
          style={{
            left: `${table.x * 100 / FLOOR_WIDTH}%`, top: `${table.y * 100 / height}%`,
            width: `${width * 100 / FLOOR_WIDTH}%`, height: `${tableHeight * 100 / height}%`,
            borderRadius: table.shape === 'round' ? '50%' : 6,
          }}>
          {table.seats}
        </span>
      })}
    </div>
  </>
}

export function VenueHallEditor({ profileId, published }: { profileId: string; published: boolean }) {
  const scope = useLegacySessionKey(profileId)
  return <HallEditor key={scope} scope={scope} published={published} />
}

function HallEditor({ scope, published }: { scope: string; published: boolean }) {
  const capture = useLegacyActionScope(scope)
  const q = useApi(() => api.get('/vendor/profile/hall-plans', capture()), [capture])
  const online = useLiveAccess(q.reload)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [baseline, setBaseline] = useState<Draft | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  const nameField = useRef<HTMLInputElement>(null)
  const active = online && ready(q) && !q.refreshing && !saving
  const saved = q.data?.plans.find(plan => plan.id === draft?.id)
  const changedOnServer = draft && baseline && saved && saved.version > draft.version
  const missing = draft && draft.version > 0 && !saved
  const needsRefresh = error instanceof ApiError && error.code === 'stale_hall_plan'
  const canSave = active && !changedOnServer && !missing && !needsRefresh
  const tables = saved?.preset === draft?.preset
    ? saved?.tables
    : q.data?.presets.find(preset => preset.id === draft?.preset)?.tables

  function select(plan: Draft | null) {
    setDraft(plan)
    setBaseline(plan)
    setStatus(null)
    setError(null)
  }

  function adoptVersion(latest: Draft, original: Draft, local: Draft) {
    setBaseline(latest)
    setDraft({
      ...latest,
      name: local.name.trim() === original.name.trim() ? latest.name : local.name,
      preset: local.preset === original.preset ? latest.preset : local.preset,
    })
    setError(null)
    setStatus(key('Правки перенесены в актуальный черновик'))
    nameField.current?.focus()
  }

  async function save(plan: Draft, visible: boolean) {
    if (!canSave || inFlight.current || !navigator.onLine || !plan.name.trim()) return
    const action = capture()
    const { id, name, preset, version } = plan
    inFlight.current = true
    setSaving(true)
    setStatus(null)
    setError(null)
    try {
      const result = await api.put(url('/vendor/profile/hall-plans/{hallId}', { hallId: id }),
        { name: name.trim(), preset, version, published: visible }, action)
      action.assertCurrent()
      setDraft(result)
      setBaseline(result)
      setStatus(visible ? key('Схема опубликована')
        : plan.published ? key('Схема снята с публикации') : key('Схема сохранена как черновик'))
      q.reload()
    } catch (cause) {
      if (!action.isCurrent()) return
      setError(cause)
      if (cause instanceof ApiError && cause.code === 'stale_hall_plan') q.reload()
    } finally {
      inFlight.current = false
      if (action.isCurrent()) setSaving(false)
    }
  }

  return <section className="card p-4 space-y-3">
    <h2 className="text-sm font-semibold">{t('Схемы залов')}</h2>
    <AsyncState q={q} />
    {ready(q) && q.data && <>
      <div className="flex flex-wrap gap-2">
        {q.data.plans.map(plan => <button key={plan.id} className={button} type="button"
          aria-pressed={draft?.id === plan.id} disabled={!active} onClick={() => { if (draft?.id !== plan.id) select(plan) }}>
          <span className="break-all">{plan.name}</span> · {t(plan.published ? 'Опубликована' : 'Черновик')}
        </button>)}
        <button className={button} type="button" disabled={!active || q.data.plans.length >= 20}
          onClick={() => select({ id: crypto.randomUUID(), name: '', preset: 'round', published: false, version: 0 })}>
          {t('Добавить схему')}
        </button>
      </div>
      {draft && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save(draft, draft.published) }}>
        <label className="block text-sm">{t('Название зала')}
          <input ref={nameField} className={field} value={draft.name} maxLength={80} required disabled={!active}
            onChange={event => setDraft({ ...draft, name: event.target.value })} />
        </label>
        <label className="block text-sm">{t('Расстановка столов')}
          <select className={field} value={draft.preset} disabled={!active} onChange={event => {
            const preset = q.data?.presets.find(option => option.id === event.target.value)
            if (preset) setDraft({ ...draft, preset: preset.id })
          }}>
            {q.data.presets.map(({ id }) => <option key={id} value={id}>{t(presetLabels[id])}</option>)}
          </select>
        </label>
        {tables && <VenueHallDiagram tables={tables} />}
        {changedOnServer && saved && baseline && <div className="space-y-2">
          <p role="alert" className="text-sm">{t('Схема изменилась. Сверьте актуальную версию перед сохранением.')}</p>
          <p className="text-sm break-words">
            {t('Актуальная схема зала')} · {saved.name} · {t(presetLabels[saved.preset])} · {t(saved.published ? 'Опубликована' : 'Черновик')}
          </p>
          <button type="button" className={button} disabled={!active}
            onClick={() => adoptVersion(saved, baseline, draft)}>{t('Перенести мои правки в новую версию')}</button>
        </div>}
        {missing && <p role="alert" className="text-sm">{t('Схема зала недоступна')}</p>}
        {needsRefresh && !changedOnServer && !missing && <button type="button" className={button}
          disabled={!active} onClick={q.reload}>{t('Проверить актуальную схему')}</button>}
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={!canSave || !draft.name.trim() || (draft.published && !published)}>
            {t(draft.published ? 'Сохранить изменения' : 'Сохранить черновик')}
          </button>
          {!draft.published && <button type="button" className={button} disabled={!canSave || !published || !draft.name.trim()}
            onClick={() => void save(draft, true)}>{t('Опубликовать схему')}</button>}
          {saved?.published && <button type="button" className={button} disabled={!canSave}
            onClick={() => void save({ ...saved, version: draft.version }, false)}>{t('Снять с публикации')}</button>}
        </div>
        {!published && <p className="text-sm">{t('Сначала опубликуйте анкету площадки')}</p>}
      </form>}
      {status && <p role="status" className="text-sm">{t(status)}</p>}
      {error !== null && !changedOnServer && !missing && <p role="alert" className="text-sm">{explainError(error)}</p>}
    </>}
  </section>
}

export function PublishedVenueHalls({ vendorId, weddingId }: { vendorId: string; weddingId?: string | null }) {
  const capture = useLegacyActionScope(vendorId)
  const q = useApi(() => api.get(url('/catalog/vendors/{vendorId}/hall-plans', { vendorId }), capture()),
    [vendorId, capture])
  const online = useLiveAccess(q.reload, true)
  const [open, setOpen] = useState<string | null>(null)
  const { reload } = q
  const plans = ready(q) ? q.data : null
  const hidden = q.forbidden || q.failure?.status === 401 || q.failure?.status === 404
  const shouldRefresh = online && (!!plans?.length || q.failure?.isDown === true)
  useEffect(() => {
    if (!shouldRefresh) return
    const tick = window.setInterval(() => { if (!document.hidden) reload() }, 30_000)
    return () => window.clearInterval(tick)
  }, [shouldRefresh, reload])
  if (!online || hidden || (!q.loading && !q.error && !plans?.length)) return null
  return <section className="card-s mt-3 p-4 space-y-3">
    <h2 className="text-sm font-semibold">{t('Схемы залов')}</h2>
    <AsyncState q={q} />
    {plans?.map(plan => <div key={plan.id} className="space-y-2">
      <button type="button" className={`${button} break-all text-left`} aria-expanded={open === plan.id}
        onClick={() => {
          if (open === plan.id) setOpen(null)
          else { setOpen(plan.id); reload() }
        }}>
        {plan.name}
      </button>
      {open === plan.id && (q.refreshing
        ? <p role="status" className="text-sm">{t('Загружаем…')}</p>
        : <>
          <VenueHallDiagram tables={plan.tables} />
          {weddingId && <Link className={`${button} inline-flex items-center`}
            to={{ pathname: '/wedding/seating', search: '?' + new URLSearchParams({ venue: vendorId, hall: plan.id, wedding: weddingId }) }}>
            {t('Открыть в рассадке')}
          </Link>}
        </>)}
    </div>)}
  </section>
}
