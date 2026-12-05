import { useEffect } from 'react'
import { Link, useSearchParams } from 'react-router'
import { AsyncState, ready } from '@/components/AsyncState'
import { VenueHallDiagram } from '@/components/VenueHallPlans'
import { api, ApiError, url } from '@/lib/api/client'
import { explainError, useApi } from '@/lib/api/useApi'
import { importSeatingHall } from '@/lib/api/weddingWrite'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import type { LegacyAction } from '@/lib/useLegacyActionScope'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const emptyMessage = 'Импорт доступен только в рассадку без столов'

export type HallImportFeedback = { kind: 'error' | 'success'; text: string }

type Props = {
  weddingId: string
  tableCount: number
  busy: boolean
  captureAction: () => LegacyAction
  write: (apply: (assertCurrent: () => void) => Promise<unknown>, onFailure: (error: unknown) => void) => Promise<void>
  getAttemptKey: (stamp: string) => string
  onFeedback: (message: HallImportFeedback | null) => void
}

export function SeatingHallImport({ weddingId, tableCount, busy, captureAction, write, getAttemptKey, onFeedback }: Props) {
  const [search, setSearch] = useSearchParams()
  const vendor = (search.get('venue') ?? '').toLowerCase()
  const hall = (search.get('hall') ?? '').toLowerCase()
  const requested = uuid.test(vendor) && uuid.test(hall) && search.get('wedding')?.toLowerCase() === weddingId.toLowerCase()
  const q = useApi(() => requested
    ? api.get(url('/catalog/vendors/{vendorId}/hall-plans', { vendorId: vendor }), captureAction())
    : Promise.resolve([]), [requested, vendor, hall, weddingId, captureAction])
  const { reload } = q
  const online = useLiveAccess(reload)
  const selection = ready(q) ? q.data?.find(item => item.id === hall) : undefined
  const plan = online && !q.refreshing ? selection : undefined
  const shouldRefresh = requested && online && (!!selection || q.failure?.isDown === true)
  useEffect(() => {
    if (!shouldRefresh) return
    const whenVisible = () => { if (!document.hidden) reload() }
    document.addEventListener('visibilitychange', whenVisible)
    const interval = window.setInterval(whenVisible, 30_000)
    return () => {
      document.removeEventListener('visibilitychange', whenVisible)
      window.clearInterval(interval)
    }
  }, [shouldRefresh, reload])

  if (!requested) return null

  function apply() {
    if (!plan || busy || tableCount || !navigator.onLine) return
    const body = { vendorId: vendor, hallId: hall, version: plan.version }
    const idempotencyKey = getAttemptKey(JSON.stringify([weddingId, body]))
    onFeedback(null)
    void write(async assertCurrent => {
      await importSeatingHall(weddingId, body, { assertCurrent, idempotencyKey })
      assertCurrent()
      setSearch(previous => {
        const next = new URLSearchParams(previous)
        for (const key of ['wedding', 'venue', 'hall']) next.delete(key)
        return next
      }, { replace: true })
      onFeedback({ kind: 'success', text: t('Столы перенесены в рассадку') })
    }, error => {
      const code = error instanceof ApiError ? error.code : undefined
      onFeedback({ kind: 'error', text: code === 'seating_not_empty'
        ? t('В рассадке появились столы. Схема не перенесена.')
        : explainError(error) })
      if (code === 'stale_hall_plan' || code === 'hall_plan_unavailable') q.reload()
    })
  }

  return <section className="card-s mt-3 p-4 space-y-2">
    <h2 className="text-sm font-semibold">{t('Перенос схемы площадки')}</h2>
    {online && q.failure?.status !== 404 && <AsyncState q={q} forbiddenText={t('Схема зала недоступна')} />}
    {tableCount > 0 && <p className="text-sm">{t(emptyMessage)}</p>}
    {!online && <p role="status" className="text-sm">{t('Подключитесь к интернету, чтобы проверить схему зала')}</p>}
    {online && q.refreshing && <p role="status" className="text-sm">{t('Загружаем…')}</p>}
    {plan && <>
      <p className="text-sm font-medium break-words">{plan.name}</p>
      <VenueHallDiagram tables={plan.tables} />
      {tableCount === 0 && <button type="button" onClick={apply} disabled={busy}
        className="press min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold disabled:opacity-50">
        {t('Перенести столы')}
      </button>}
    </>}
    {online && (q.failure?.status === 404 || (!plan && ready(q) && !q.refreshing)) &&
      <p className="text-sm">{t('Схема зала недоступна')}</p>}
    <Link className="inline-flex min-h-11 items-center text-sm underline" to={`/vendor/${vendor}`}>{t('Вернуться к анкете площадки')}</Link>
  </section>
}
