import { useCallback, useEffect, useId, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { ApiError } from '@/lib/api/client'
import { changeBanquetAgreement, getBanquetAgreement, getBanquetPreview, getDealBanquetBookings,
  getEventBanquetMenu, getWeddingBanquetBookings, saveEventBanquetMenu, type BanquetAction,
  type BanquetAgreement, type BanquetBooking, type BanquetSummary } from '@/lib/api/banquetMenus'
import { explainError, useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope, useLegacySessionKey, type LegacyAction } from '@/lib/useLegacyActionScope'
import { formatWeddingDate } from '@/lib/weddingDate'

function BanquetPortionCounts({ summary }: { summary: BanquetSummary }) {
  return <div className="space-y-2">
    <dl className="space-y-1">
      {summary.dishes.map(dish => <div className="flex justify-between gap-3" key={dish.id}>
        <dt className="min-w-0 break-words">{dish.name}</dt><dd className="tabular-nums">{dish.portions}</dd>
      </div>)}
    </dl>
    {!summary.dishes.length && <p>{t('Блюда пока не добавлены')}</p>}
    <dl className="grid gap-1 text-xs text-[var(--soft)]">
      <div className="flex justify-between gap-2"><dt>{t('Подтвердили участие')}</dt><dd>{summary.confirmedGuests}</dd></div>
      <div className="flex justify-between gap-2"><dt>{t('Гостей без выбранного блюда')}</dt><dd>{summary.unselectedGuests}</dd></div>
      <div className="flex justify-between gap-2"><dt>{t('Есть отметки о питании')}</dt><dd>{summary.guestsWithDietaryNotes}</dd></div>
    </dl>
  </div>
}

type Owner = { weddingId: string; dealId?: never } | { dealId: string; weddingId?: never }
type RetryKeys = { current: Map<string, string> }
type AgreementProps = Owner & { requestKeys: RetryKeys; requireCurrentSelection?: boolean }
type MenuOptions = Awaited<ReturnType<typeof getEventBanquetMenu>>
type DishesDraft = { booking: string; revision: MenuOptions['revision']; text: string }
type AttemptedConfirmation = { versionId: string; action: string }
type UpdateFailure = { message: string; confirmation?: AttemptedConfirmation }
const bookingKey = (booking: BanquetBooking) => booking.dealId + '/' + booking.event.id
const press = 'press card-s min-h-11 px-3 py-2 text-xs font-semibold disabled:opacity-50'

function accessRefused(error: unknown) {
  return error instanceof ApiError && [401, 403, 404, 410].includes(error.status)
}

export function BanquetMenuAgreement(props: AgreementProps) {
  const key = useLegacySessionKey(props.weddingId ?? props.dealId!)
  return <BanquetBookings key={key} {...props} />
}

function BanquetBookings({ weddingId, dealId, requestKeys, requireCurrentSelection = true }: AgreementProps) {
  const capture = useLegacyActionScope(weddingId ?? dealId!, requireCurrentSelection ? weddingId : undefined)
  const q = useApi(() => weddingId ? getWeddingBanquetBookings(weddingId, capture())
    : getDealBanquetBookings(dealId!, capture()), [capture, dealId, weddingId])
  const online = useLiveAccess(q.reload, true)
  const [selection, select] = useState('')
  const [draft, setDraft] = useState<DishesDraft | null>(null)
  const label = useId()
  const bookings = q.data?.bookings
  if (draft && (accessRefused(q.failure) || (bookings && !q.refreshing && !bookings.some(booking => bookingKey(booking) === draft.booking)))) {
    setDraft(null)
  }
  if (!online) return <p role="status" className="text-xs text-[var(--soft)]">{t('Нет связи с сервером')}</p>
  if (q.refreshing) return <p role="status" className="text-xs text-[var(--soft)]">{t('Проверяем доступ…')}</p>
  if (!ready(q) || !bookings) return <AsyncState q={q} />
  const active = bookings.find(booking => bookingKey(booking) === selection) ?? bookings[0]
  if (!active && !weddingId) return null
  return <section className="card-s p-3 space-y-3 text-sm" aria-labelledby={label}>
    <h3 id={label} className="font-semibold">{t('Согласование меню')}</h3>
    {!active ? <p className="text-xs text-[var(--soft)]">{t('Для согласования меню нужна действующая бронь площадки.')}</p> : <>
      {bookings.length > 1 && <label className="block text-xs space-y-1">
        <span>{t('Банкет и площадка')}</span>
        <select className="card-s block w-full min-h-11 p-2" value={bookingKey(active)} onChange={e => {
          setDraft(null)
          select(e.target.value)
        }}>
          {bookings.map(booking => <option key={bookingKey(booking)} value={bookingKey(booking)}>
            {booking.event.name} · {booking.recipient.name}
          </option>)}
        </select>
      </label>}
      <BanquetBookingMenu key={bookingKey(active)} booking={active} weddingId={weddingId} requestKeys={requestKeys}
        requireCurrentSelection={requireCurrentSelection} draft={draft} setDraft={setDraft} />
    </>}
  </section>
}

function BanquetBookingMenu({ booking, weddingId, requestKeys, requireCurrentSelection, draft, setDraft }: {
  booking: BanquetBooking; weddingId?: string; requestKeys: RetryKeys; requireCurrentSelection: boolean
  draft: DishesDraft | null; setDraft: Dispatch<SetStateAction<DishesDraft | null>>
}) {
  const { dealId, event: { id: eventId }, isMain } = booking
  const key = bookingKey(booking)
  const capture = useLegacyActionScope(key, requireCurrentSelection ? weddingId : undefined)
  const readSequence = useRef(0)
  const clearOnRefusal = useCallback((error: unknown, access: LegacyAction) => {
    if (accessRefused(error) && access.isCurrent()) {
      setDraft(current => current?.booking === key ? null : current)
    }
  }, [key, setDraft])
  const q = useApi(async () => {
    const access = capture()
    const sequence = ++readSequence.current
    const clearIfCurrentRead = (error: unknown) => {
      if (sequence === readSequence.current) clearOnRefusal(error, access)
    }
    const observe = <T,>(request: Promise<T>) => request.catch(error => {
      clearIfCurrentRead(error)
      throw error
    })
    const [agreement, preview, menu] = await Promise.all([
      observe(getBanquetAgreement(dealId, eventId, access)),
      weddingId ? observe(getBanquetPreview(dealId, eventId, access)) : null,
      weddingId && !isMain ? observe(getEventBanquetMenu(weddingId, eventId, access)) : null,
    ])
    access.assertCurrent()
    if (agreement.role !== (weddingId ? 'couple' : 'vendor')) {
      const error = new ApiError('http', 403, 'forbidden', t('Доступ к меню изменился'))
      clearIfCurrentRead(error)
      throw error
    }
    return { agreement, preview, menu }
  }, [capture, clearOnRefusal, dealId, eventId, isMain, weddingId])
  const acceptedRevision = ready(q) && !q.refreshing ? q.data?.menu?.revision : undefined
  useEffect(() => {
    if (acceptedRevision === undefined) return
    setDraft(current => current?.booking === key && current.revision !== acceptedRevision ? null : current)
  }, [acceptedRevision, key, setDraft])

  const online = useLiveAccess(q.reload, true)
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<UpdateFailure | null>(null)
  const [late, setLate] = useState(false)
  const confirmation = failure?.confirmation
  const recovered = confirmation && online && ready(q) && !q.refreshing
    && q.data?.agreement.confirmed?.id === confirmation.versionId

  useEffect(() => {
    if (!recovered) return
    requestKeys.current.delete(confirmation.action)
    setFailure(current => current?.confirmation === confirmation ? null : current)
  }, [confirmation, recovered, requestKeys])

  async function update(write: (access: ReturnType<typeof capture>) => Promise<unknown>, attempted?: AttemptedConfirmation) {
    if (!online || q.refreshing || inFlight.current || !navigator.onLine) return
    const access = capture()
    inFlight.current = true
    setBusy(true)
    setFailure(null)
    try {
      await write(access)
      if (access.isCurrent()) setLate(false)
    } catch (error) {
      clearOnRefusal(error, access)
      if (access.isCurrent()) setFailure({
        message: explainError(error),
        confirmation: !(error instanceof ApiError) || error.isDown || error.status === 408 ? attempted : undefined,
      })
    } finally {
      inFlight.current = false
      if (access.isCurrent()) { q.reload(); setBusy(false) }
    }
  }

  const act = (body: BanquetAction) => {
    const action = JSON.stringify([dealId, eventId, body])
    void update(async access => {
      const key = requestKeys.current.get(action) ?? crypto.randomUUID()
      requestKeys.current.set(action, key)
      try {
        await changeBanquetAgreement(dealId, eventId, body, key, access)
        requestKeys.current.delete(action)
      } catch (error) {
        if (error instanceof ApiError && error.kind === 'http' && error.status >= 400 && error.status < 500 && error.status !== 408) {
          requestKeys.current.delete(action)
        }
        throw error
      }
    }, body.action === 'confirm' && body.versionId ? { versionId: body.versionId, action } : undefined)
  }

  if (!online) return <p role="status" className="text-xs text-[var(--soft)]">{t('Нет связи с сервером')}</p>
  if (q.refreshing || busy) return <div>{failure && !confirmation && <p role="alert">{failure.message}</p>}
    <p role="status" className="text-xs text-[var(--soft)]">{t(busy ? 'Отправляем…' : 'Проверяем доступ…')}</p>
  </div>
  if (!ready(q) || !q.data) return <AsyncState q={q} />
  const { agreement, preview, menu } = q.data
  const draftText = draft?.booking === key && draft.revision === menu?.revision ? draft.text : undefined
  const { approved, pending, confirmed, sendWindow } = agreement
  const writable = sendWindow === 'regular' || sendWindow === 'late'

  return <div className="space-y-3">
    <p className="text-xs text-[var(--soft)]">{[agreement.event.name, agreement.recipient.name,
      agreement.event.date && formatWeddingDate(agreement.event.date), agreement.event.timeZone].filter(Boolean).join(' · ')}</p>
    {failure && !recovered && <p role="alert">{failure.message}</p>}
    {preview && <>
      {weddingId && menu && <AdditionalDishes menu={menu} draft={draftText}
        onChange={text => setDraft({ booking: key, revision: menu.revision, text })}
        save={options => void update(access => saveEventBanquetMenu(weddingId, eventId, { expectedRevision: menu.revision, options }, access))} />}
      <h4 className="font-semibold">{t('Актуальная сводка')}</h4>
      <BanquetPortionCounts summary={preview.summary} />
      {sendWindow === 'unscheduled' && <p>{t('Укажите дату и часовой пояс банкета')}</p>}
      {writable && (!approved || approved.needsApproval) &&
        <button className={press} type="button" onClick={() => act({ action: 'approve', previewRevision: preview.revision })}>{t('Утвердить сводку')}</button>}
      {approved && !approved.needsApproval && writable && <div className="space-y-2">
        <p>{t('Сводка утверждена')}</p>
        {sendWindow === 'late' && <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={late} onChange={event => setLate(event.target.checked)} />
          {t('Подтверждаю позднюю отправку')}
        </label>}
        <button className={press} type="button" disabled={sendWindow === 'late' && !late}
          onClick={() => act({ action: 'send', versionId: approved.id, acceptLate: late })}>{t('Отправить площадке')}</button>
      </div>}
    </>}
    {pending && <SentBanquetVersion version={pending} title={t('Ожидает подтверждения')}>
      {writable && (weddingId
        ? <button className={press} type="button" onClick={() => act({ action: 'revoke', versionId: pending.id })}>{t('Отозвать сводку')}</button>
        : !pending.needsApproval && <button className={press} type="button"
          onClick={() => act({ action: 'confirm', versionId: pending.id })}>{t('Подтвердить меню')}</button>)}
    </SentBanquetVersion>}
    {confirmed && <SentBanquetVersion version={confirmed} title={t('Меню подтверждено')} />}
    {!weddingId && !pending && !confirmed && <p>{t('Пара ещё не отправила сводку меню.')}</p>}
  </div>
}

function SentBanquetVersion({ version, title, children }: {
  version: NonNullable<BanquetAgreement['pending']>; title: string; children?: ReactNode
}) {
  return <section className="card p-3 space-y-2">
    <h4 className="font-semibold">{title}</h4>
    <p className="text-xs text-[var(--soft)]">{[version.event.date && formatWeddingDate(version.event.date),
      version.event.timeZone, version.late && t('Поздняя отправка')].filter(Boolean).join(' · ')}</p>
    {version.needsApproval && <p role="status">{t('После переноса нужно согласовать меню заново.')}</p>}
    <BanquetPortionCounts summary={version.summary} />
    {children}
  </section>
}

function AdditionalDishes({ menu, draft, onChange, save }: {
  menu: MenuOptions; draft?: string; onChange: (text: string) => void; save: (options: string[]) => void
}) {
  const baseline = menu.options.map(option => option.name)
  const text = draft ?? baseline.join('\n')
  const names = text.split('\n').map(name => name.trim()).filter(Boolean)
  const valid = names.length <= 20 && new Set(names).size === names.length && names.every(name => [...name].length <= 100)
  const changed = JSON.stringify(names) !== JSON.stringify(baseline)
  return <div className="space-y-2">
    <label className="block space-y-1">
      <span className="block text-xs">{t('Блюда дополнительного банкета, по одному на строку')}</span>
      <textarea value={text} rows={3} maxLength={2020} onChange={event => onChange(event.target.value)}
        className="card-s w-full p-2" aria-invalid={!valid} />
    </label>
    {!valid && <p role="alert">{t('Допустимо до 20 разных блюд, до 100 символов в названии.')}</p>}
    <button className={press} type="button" disabled={!changed || !valid} onClick={() => save(names)}>{t('Сохранить блюда')}</button>
  </div>
}
