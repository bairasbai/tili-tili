import { useId, useRef, useState } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { BanquetMenuAgreement } from '@/components/BanquetMenuAgreement'
import { OwnedPdfButton } from '@/components/OwnedPdfButton'
import { ApiError } from '@/lib/api/client'
import { useApi } from '@/lib/api/useApi'
import { listMyWeddings } from '@/lib/api/wedding'
import { getBanquetMenuSummary, getGuests } from '@/lib/api/weddingData'
import { getTables } from '@/lib/api/weddingWrite'
import { banquetCounts, banquetPdfSections, buildBanquetSummary } from '@/lib/banquetSummary'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { seatingAssignmentsAgree } from '@/lib/seatingAssignments'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

type BanquetScope = { weddingId: string; requireCurrentSelection: boolean }

export function BanquetSummaryCard({ weddingId, requireCurrentSelection = true, accessDenied = false }: {
  weddingId: string; requireCurrentSelection?: boolean; accessDenied?: boolean
}) {
  const session = useLegacySessionKey(weddingId)
  return <SummaryDisclosure key={session} weddingId={weddingId} requireCurrentSelection={requireCurrentSelection}
    accessDenied={accessDenied} />
}

function SummaryDisclosure({ accessDenied, ...scope }: BanquetScope & { accessDenied: boolean }) {
  const menuRequestKeys = useRef(new Map<string, string>())
  const [open, setOpen] = useState(false)
  const id = useId()
  if (accessDenied) return null
  return <section className="card p-4" aria-labelledby={`${id}-heading`}>
    <h2 id={`${id}-heading`}>
      <button type="button" aria-expanded={open} aria-controls={`${id}-report`} onClick={() => setOpen(value => !value)}
        className="press w-full min-h-11 text-left text-[13.5px] font-semibold">{t('Сводка для ресторана')}</button>
    </h2>
    <div id={`${id}-report`} hidden={!open}>
      {open && <>
        <BanquetPortions {...scope} />
        <BanquetMenuAgreement {...scope} requestKeys={menuRequestKeys} />
        <BanquetReport {...scope} />
      </>}
    </div>
  </section>
}

async function readBanquet(weddingId: string, assertCurrent: () => void) {
  const denied = () => new ApiError('http', 403, 'forbidden', t('Сводка для ресторана доступна паре.'))
  const verifyRole = async () => {
    const weddings = await listMyWeddings({ assertCurrent })
    if (weddings.find(entry => entry.id === weddingId)?.role !== 'couple') throw denied()
  }
  await verifyRole()
  const [guests, tables] = await Promise.all([getGuests(weddingId, { assertCurrent }), getTables(weddingId, { assertCurrent })])
  await verifyRole()
  assertCurrent()
  if (guests.some(guest => !('dietNote' in guest))) throw denied()
  if (!seatingAssignmentsAgree(guests, tables)) {
    throw new ApiError('http', 409, 'seating_inconsistent', t('Гости и столы не согласованы — перечитайте рассадку'))
  }
  return buildBanquetSummary(guests, tables)
}

function BanquetReport({ weddingId, requireCurrentSelection }: BanquetScope) {
  const capture = useLegacyActionScope(weddingId, requireCurrentSelection ? weddingId : undefined)
  const q = useApi(() => readBanquet(weddingId, capture().assertCurrent), [weddingId, capture])
  const online = useLiveAccess(q.reload, true)
  const [changed, setChanged] = useState(false)
  if (!online) return <p role="status" className="text-[12px] text-[var(--soft)] py-3">
    {t('Подключитесь к сети, чтобы увидеть сводку для ресторана.')}
  </p>
  if (!q.data || q.refreshing) return q.refreshing
    ? <p role="status" className="text-[12px] text-[var(--soft)] py-3">{t('Загружаем…')}</p>
    : <AsyncState q={q} forbiddenText={q.forbiddenText} />
  const summary = q.data

  async function verifyAccess() {
    try {
      const fresh = await readBanquet(weddingId, capture().assertCurrent)
      if (JSON.stringify(fresh) === JSON.stringify(summary)) { setChanged(false); return }
      setChanged(true)
    } catch (error) {
      if (!(error instanceof ApiError) || (![401, 403, 404, 410].includes(error.status) && error.code !== 'seating_inconsistent')) throw error
    }
    q.reload()
    throw new Error('Banquet summary changed or access was revoked')
  }

  const estimates = banquetCounts(summary).slice(2)
  return <div className="space-y-3">
    {changed && <p role="status" className="text-[12px] text-[var(--soft)]">
      {t('Данные изменились. Проверьте сводку и скачайте PDF снова.')}
    </p>}
    <dl className="grid grid-cols-2 gap-2">
      {estimates.map(({ label, value }) => <div key={label} className="rounded-xl bg-[var(--bg)] p-2.5">
        <dt className="text-[11.5px] break-words text-[var(--soft)]">{label}</dt>
        <dd className="text-[12.5px] font-semibold">{value}</dd>
      </div>)}
    </dl>
    <p className="text-[11px] text-[var(--soft)]">{t('Торт и напитки — ориентиры для заказа по числу подтвердивших гостей.')}</p>
    <OwnedPdfButton weddingId={weddingId} snapshot={summary} label={t('Скачать PDF для ресторана')}
      canExport={() => navigator.onLine} verifyAccess={verifyAccess} requireCurrentSelection={requireCurrentSelection}
      createDocument={() => ({ title: t('Сводка для ресторана'), body: banquetPdfSections(summary), filename: 'tili-banquet.pdf' })}
      className="press w-full min-h-11 card-s text-[12px] font-semibold flex items-center justify-center gap-2" />
    <p className="text-[11px] text-[var(--soft)]">{t('В PDF входят имена, столы и отметки о питании. Передайте его ответственному за меню.')}</p>
  </div>
}

function BanquetPortions({ weddingId, requireCurrentSelection }: BanquetScope) {
  const capture = useLegacyActionScope(weddingId, requireCurrentSelection ? weddingId : undefined)
  const q = useApi(() => getBanquetMenuSummary(weddingId, capture()), [weddingId, capture])
  const online = useLiveAccess(q.reload, true)
  if (!online || q.forbidden) return null
  return <section className="mb-3 space-y-2 text-sm">
    <h3 className="font-semibold">{t('Порции по блюдам')}</h3>
    <AsyncState q={q} />
    {ready(q) && q.data && !q.refreshing && <>
      <dl className="grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-[var(--bg)] p-2.5">
          <dt className="text-[var(--soft)]">{t('Подтвердили участие')}</dt>
          <dd className="font-semibold tabular-nums">{q.data.confirmedGuests}</dd>
        </div>
        <div className="rounded-xl bg-[var(--bg)] p-2.5">
          <dt className="text-[var(--soft)]">{t('Есть отметки о питании')}</dt>
          <dd className="font-semibold tabular-nums">{q.data.guestsWithDietaryNotes}</dd>
        </div>
      </dl>
      {q.data.dishes.length ? <dl className="space-y-1">
        {q.data.dishes.map(dish => <div key={dish.id} className="flex justify-between gap-3">
          <dt className="min-w-0 break-words">{dish.name}</dt>
          <dd className="tabular-nums">{dish.portions}</dd>
        </div>)}
      </dl> : <p>{t('Блюда пока не добавлены')}</p>}
      <p className="text-[var(--soft)]">
        {`${t('Гостей без выбранного блюда')} · ${q.data.unselectedGuests}`}
      </p>
    </>}
  </section>
}
