import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { ready } from './AsyncState'
import { TopBar } from './chrome'
import { OrderDraft } from './OrderDraft'
import { OrderResourceCommitments } from './OrderResourceCommitments'
import { OrderResourcePlan } from './OrderResourcePlan'
import { OrderTerms } from './OrderTerms'
import { ApiError } from '@/lib/api/client'
import { cancelResourceVendorReplacement, getOrderCatalog, type OrderCatalog } from '@/lib/api/orders'
import { useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { uncertainLegacyCommand } from '@/lib/legacyCommandAttempt'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

const control = 'inline-flex min-h-11 items-center px-3 underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)] disabled:opacity-50'
const isDealId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const isPending = (catalog: OrderCatalog) => ['candidate', 'contacted', 'negotiating'].includes(catalog.dealState ?? '')

function useReplacementCatalog(dealId: string) {
  const capture = useLegacyActionScope(dealId)
  const q = useApi(async () => {
    const { assertCurrent } = capture()
    const catalog = await getOrderCatalog(dealId, { assertCurrent })
    assertCurrent()
    return catalog
  }, [capture, dealId])
  const online = useLiveAccess(q.reload, true)
  const catalog = online && ready(q) && !q.refreshing && q.data?.actorRole === 'couple' ? q.data : null
  const denied = q.forbidden || [401, 404, 410].includes(q.failure?.status ?? 0)
  return { catalog, capture, denied, online, q }
}

export function ResumeResourceReplacement({ dealId, initiallyOpen = false }: { dealId: string; initiallyOpen?: boolean }) {
  const key = useLegacySessionKey(dealId)
  const [opened, setOpened] = useState(initiallyOpen)
  return <details open={opened} onToggle={event => setOpened(event.currentTarget.open)} className="card p-4">
    <summary className="min-h-11 cursor-pointer rounded-sm py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">{t('Согласование замены')}</summary>
    {opened && <ResumeReader key={key} dealId={dealId} />}
  </details>
}

function ResumeReader({ dealId }: { dealId: string }) {
  const { catalog, denied, online, q } = useReplacementCatalog(dealId)
  const pending = catalog?.resourceReplacement?.pendingDealId
  if (!online) return <p role="status">{t('Нет связи с сервером')}</p>
  if (q.loading || q.refreshing) return <p role="status">{t('Проверяем согласование замены…')}</p>
  if (denied) return <p role="alert">{t('Согласование замены недоступно')}</p>
  if (q.error) return <button className={control} type="button" onClick={q.reload}>{t('Проверить согласование замены')}</button>
  return isDealId(pending) && pending !== dealId
    ? <Link className={control} to={`/deal/${pending}?replacement=1`}>{t('Продолжить согласование замены')}</Link>
    : <p>{t('Замена сейчас не согласовывается')}</p>
}

type DraftProps = { dealId: string; selected: boolean; onChanged: (weddingId: string) => void }

export function ResourceReplacementDeal(props: DraftProps) {
  const key = useLegacySessionKey(props.dealId)
  return <div className="pb-28">
    <TopBar back fallback="/wedding" title={t('Согласование замены')} />
    <ReplacementReader key={key} {...props} />
  </div>
}

function ReplacementReader({ dealId, selected, onChanged }: DraftProps) {
  const { catalog, capture, denied, online, q } = useReplacementCatalog(dealId)
  const previous = catalog?.resourceReplacement?.replacesDealId
  const previousDealId = isDealId(previous) && previous !== dealId ? previous : null
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<{ message: string; uncertain: boolean } | null>(null)
  const flight = useRef(false)

  const cancel = async () => {
    if (!catalog || !previousDealId || !isPending(catalog) || !navigator.onLine || flight.current) return
    let origin: ReturnType<typeof capture>
    try { origin = capture(); origin.assertCurrent() } catch { return }
    flight.current = true
    setBusy(true)
    setProblem(null)
    let sent = false
    try {
      const fresh = await getOrderCatalog(dealId, origin)
      origin.assertCurrent()
      if (fresh?.actorRole !== 'couple' || fresh.weddingId !== catalog.weddingId
        || fresh.resourceReplacement?.replacesDealId !== previousDealId || !isPending(fresh)) return
      sent = true
      await cancelResourceVendorReplacement(dealId, origin)
      origin.assertCurrent()
      setConfirm(false)
    } catch (error) {
      if (!origin.isCurrent()) return
      const uncertain = sent && uncertainLegacyCommand(error)
      const privateRefusal = error instanceof ApiError && [401, 403, 404, 410].includes(error.status)
      setProblem({ uncertain, message: t(uncertain ? 'Ответ об отмене не получен. Проверьте состояние замены.' : privateRefusal
        ? 'Согласование замены недоступно' : 'Не удалось подтвердить отмену замены') })
    } finally {
      flight.current = false
      if (origin.isCurrent()) {
        setBusy(false)
        q.reload()
        if (sent) onChanged(catalog.weddingId)
      }
    }
  }

  const stale = catalog?.resourceReplacement?.stale === true
  const canCancelPending = catalog && previousDealId && !busy && isPending(catalog)
  const shownDraft = canCancelPending && catalog?.draftEditable && !stale
  const retained = q.data?.actorRole === 'couple' && q.data.draftEditable && isPending(q.data) && !q.data.resourceReplacement?.stale
    && isDealId(q.data.resourceReplacement?.replacesDealId) && q.data.resourceReplacement.replacesDealId !== dealId
    ? q.data : null
  let content
  if (!online) content = <p role="status">{t('Нет связи с сервером')}</p>
  else if (q.loading || q.refreshing || busy) content = <p role="status">{t('Проверяем согласование замены…')}</p>
  else if (denied) content = <p role="alert">{t('Согласование замены недоступно')}</p>
  else if (q.error) content = <button className={control} type="button" onClick={q.reload}>{t('Проверить согласование замены')}</button>
  else if (!catalog || !previousDealId) content = <p role="alert">{t('Согласование замены недоступно')}</p>
  else if (catalog.dealState === 'cancelled') content = <p role="status">{t('Согласование замены отменено')}</p>
  else if (['booked', 'paid_deposit', 'done'].includes(catalog.dealState ?? '')) content = <>
    <p role="status">{t('Подрядчик заменён в свадьбе')}</p>
    {selected && <Link className={control} to={`/deal/${dealId}`}>{t('Открыть текущую сделку')}</Link>}
  </>
  else if (canCancelPending) content = <>
    {stale ? <p role="status">{t('Прежняя бронь изменилась. Закройте согласование и начните новое.')}</p>
      : <p>{t('Прежняя бронь действует до подтверждения замены.')}</p>}
    {problem && <p role="alert">{problem.message}</p>}
  </>
  else content = <p role="alert">{t('Согласование замены недоступно')}</p>

  return <div className="mx-5 mt-4 space-y-3">
    {content}
    {retained && <div hidden={!shownDraft} className="space-y-3">
      <OrderDraft dealId={dealId} />
      <OrderResourcePlan dealId={dealId} />
      <OrderTerms dealId={dealId} />
      <OrderResourceCommitments dealId={dealId} onChanged={() => { q.reload(); onChanged(retained.weddingId) }} />
    </div>}
    {canCancelPending && <div className="space-y-1">
      {confirm && <p>{t(stale ? 'Будет закрыто только это согласование замены.' : 'Будет закрыто только согласование замены. Прежняя бронь продолжит действовать.')}</p>}
      {confirm ? <button className={control} type="button" onClick={() => void cancel()}>{t(problem?.uncertain ? 'Проверить отмену замены' : 'Подтвердить отмену замены')}</button>
        : <button className={control} type="button" onClick={() => setConfirm(true)}>{t('Отменить согласование замены')}</button>}
      {confirm && <button className={control} type="button" onClick={() => setConfirm(false)}>{t(stale ? 'Оставить согласование открытым' : 'Продолжить согласование замены')}</button>}
    </div>}
    {previousDealId && !busy && !stale && <Link className={control} to={`/deal/${previousDealId}?replacement=resume`}>{t('Вернуться к прежней сделке')}</Link>}
  </div>
}
