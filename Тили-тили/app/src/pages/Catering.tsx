import { useCallback, useEffect, useId, useState } from 'react'
import { Plus, Users, UtensilsCrossed } from 'lucide-react'
import { AiTip, Bar, TopBar } from '@/components/chrome'
import { AsyncState, ready } from '@/components/AsyncState'
import { BanquetSummaryCard } from '@/components/BanquetSummaryCard'
import type { CateringSession } from '@/components/CateringEntry'
import { ApiError } from '@/lib/api/client'
import type { components } from '@/lib/api/schema'
import { useApi, explainError, noWedding } from '@/lib/api/useApi'
import { getGuests, getMenuPoll } from '@/lib/api/weddingData'
import { putMenuPoll, remindMenuPoll } from '@/lib/api/weddingWrite'
import { broadcastSummary } from '@/lib/broadcastSummary'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useStore } from '@/lib/store'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'
import { useLegacyActionScope, useLegacySessionKey, type LegacyAction } from '@/lib/useLegacyActionScope'
import { pct, plural } from '@/lib/utils'

type MenuPoll = components['schemas']['MenuPoll']
type MenuAccess = 'unverified' | 'allowed' | 'denied'

function menuAccessRefused(error: unknown): boolean {
  return error instanceof ApiError && [401, 403, 404, 410].includes(error.status)
}

export default function Catering({ targetWeddingId, verifiedSession }: {
  targetWeddingId?: string
  verifiedSession?: CateringSession
}) {
  const { weddingId } = useStore()
  const menuWeddingId = targetWeddingId ?? weddingId
  const session = useLegacySessionKey(menuWeddingId ?? '')
  // The lazy screen can resume without rendering its route parent first.
  const accessCurrent = verifiedSession?.action.isCurrent() ?? true
  const renewScope = verifiedSession?.renewScope
  useEffect(() => {
    if (!accessCurrent) renewScope?.()
  }, [accessCurrent, renewScope])
  if (!accessCurrent) return <p role="status" className="px-5 py-6">{t('Проверяем доступ…')}</p>
  return <CateringPoll key={session} weddingId={menuWeddingId} session={session}
    requireCurrentSelection={!targetWeddingId} verifiedAction={verifiedSession?.action} />
}

function CateringPoll({ weddingId, session, requireCurrentSelection, verifiedAction }: {
  weddingId: string | null
  session: string
  requireCurrentSelection: boolean
  verifiedAction?: LegacyAction
}) {
  const captureLocal = useLegacyActionScope(session, requireCurrentSelection ? weddingId : undefined)
  const capture = useCallback((): LegacyAction => {
    const local = captureLocal()
    if (!verifiedAction) return local
    return {
      assertCurrent: () => { verifiedAction.assertCurrent(); local.assertCurrent() },
      isCurrent: () => verifiedAction.isCurrent() && local.isCurrent(),
    }
  }, [captureLocal, verifiedAction])
  const [adding, setAdding] = useState(false)
  const addFocus = useInlineFormFocus(adding)
  const [optName, setOptName] = useState('')
  /* Итог напоминания — словами из ответа сервера (см. `remind`). */
  const reminderHint = useId()
  const [reminded, setReminded] = useState<{ text: string; accessRevision: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  /*
   * Опрос живёт на сервере вместе с голосами гостей.
   *
   * Раньше он лежал в `tt_menu_poll` на телефоне пары с тремя выдуманными
   * блюдами и готовыми голосами (4 / 2 / 1). Гость голосовал у себя, пара
   * видела свои цифры — два разных ответа на один вопрос, и оба неверные.
   */
  const q = useApi(() => weddingId ? getMenuPoll(weddingId, capture()) : noWedding(), [weddingId, capture])
  const poll = q.data
  const options = poll?.options ?? []
  const portions = poll?.expectedPortions
  const pending = poll?.unselectedGuests
  const answered = portions !== undefined && pending !== undefined ? portions - pending : undefined
  const gq = useApi(() => weddingId ? getGuests(weddingId, capture()) : noWedding(), [weddingId, capture])
  const { reload: reloadPoll } = q
  const { reload: reloadGuests } = gq
  const reload = useCallback(() => { reloadPoll(); reloadGuests() }, [reloadPoll, reloadGuests])
  const [access, setAccess] = useState<MenuAccess>(weddingId ? 'unverified' : 'allowed')
  const [accessRevision, setAccessRevision] = useState(0)
  const requireAccessCheck = useCallback((denied = false) => {
    setAccess(current => denied || current === 'denied' ? 'denied' : 'unverified')
    setAccessRevision(revision => revision + 1)
  }, [])
  const recheckAccess = useCallback(() => {
    if (!weddingId) return
    requireAccessCheck()
    reload()
  }, [weddingId, requireAccessCheck, reload])
  const online = useLiveAccess(recheckAccess, true)

  const [receipt, setReceipt] = useState<{ saved: MenuPoll; shown: MenuPoll | null } | null>(null)
  const refusal = [q, gq].find(result => menuAccessRefused(result.failure))
  const accessConfirmed = ready(q) && !q.refreshing && ready(gq) && !gq.refreshing
  if (refusal && access !== 'denied') requireAccessCheck(true)
  if (online && access !== 'allowed' && accessConfirmed) setAccess('allowed')
  const hidePoll = !online || Boolean(refusal) || (access !== 'allowed' && !accessConfirmed)
  const allowReceipt = !hidePoll && (!q.failure || q.failure.status === 0 || q.failure.status >= 500)
  const receiptSuperseded = receipt && (!allowReceipt || (poll !== null && receipt.shown !== poll))
  if (receiptSuperseded) setReceipt(null)
  const editablePoll = receipt && !receiptSuperseded ? receipt.saved : poll

  const write = async (fn: (id: string, action: LegacyAction) => Promise<void>) => {
    if (hidePoll || !navigator.onLine) return
    if (!weddingId) { setErr(t('Сначала создайте свадьбу — опрос живёт в ней')); return }
    const action = capture()
    if (!action.isCurrent()) return
    setBusy(true)
    setErr(null)
    try {
      await fn(weddingId, action)
      action.assertCurrent()
      reload()
    } catch (e) {
      if (!action.isCurrent()) return
      setErr(explainError(e))
      if (menuAccessRefused(e) || (e instanceof ApiError && e.code === 'stale_menu_poll')) {
        if (menuAccessRefused(e)) requireAccessCheck(true)
        setReceipt(null)
        reload()
      }
    } finally {
      if (action.isCurrent()) setBusy(false)
    }
  }

  const addOption = () => void write(async (id, action) => {
    const name = optName.trim()
    if (!name || !editablePoll?.revision || q.refreshing) return
    const kept = editablePoll.options.map(({ id, name, icon }) => ({ id, name, icon }))
    const saved = await putMenuPoll(id, {
      revision: editablePoll.revision,
      question: editablePoll.question,
      options: [...kept, { name }],
    }, action.assertCurrent)
    action.assertCurrent()
    // После сбоя GET следующий PUT может использовать полностью подтверждённый сервером список.
    setReceipt(saved?.revision && saved.options?.length && saved.options.every(option => option.id && option.name)
      ? { saved, shown: poll }
      : null)
    setOptName(''); setAdding(false)
  })

  /*
   * «Напомнить» уведомляет команду в приложении — гостям не уходит ничего:
   * SMS и почты нет, очереди доставки тоже. До ревью D3-06 кнопка отвечала
   * «В очереди ✓», обещая доставку, которой нет. Говорим по ответу сервера.
   */
  const remind = () => void write(async (id, action) => {
    setReminded(null)
    const res = await remindMenuPoll(id, action.assertCurrent)
    action.assertCurrent()
    const text = res?.debounced
      ? t('Команде уже сообщали меньше минуты назад — повторно не пишем.')
      : broadcastSummary(res)
    setReminded({ text, accessRevision })
  })

  const accessCheck = refusal ?? (!ready(q) || q.refreshing ? q : gq)
  const pendingChoices = pending !== undefined && pending > 0
  const reminderText = reminded?.accessRevision === accessRevision ? reminded.text : null
  const writeError = err && <p role="alert" className="px-5 mt-3 text-[12px] text-[var(--rose-ink)]">{err}</p>
  const pollContent = hidePoll ? (
    !online ? (
      <p role="status" className="text-[12px] text-[var(--soft)] py-6 text-center">{t('Подключитесь к сети, чтобы открыть опрос меню.')}</p>
    ) : (
      <>
        <AsyncState q={{ ...accessCheck, reload, loading: accessCheck.loading || accessCheck.refreshing }} forbiddenText={accessCheck.forbiddenText} />
        {writeError}
      </>
    )
  ) : (
    <>
      <AsyncState q={q} />
      {writeError}

      <div className="px-5 mt-3 card p-4">
        <div className="flex items-center gap-3">
          <span className="w-10 h-10 rounded-2xl bg-[var(--honey)] flex items-center justify-center shrink-0"><UtensilsCrossed size={18} className="text-[var(--ink2)]" /></span>
          <div className="flex-1">
            {/* «Опрос ещё не составлен» и «0 из 0 ответили» — утверждения об
                опросе, а без ответа сервера об опросе неизвестно ничего. */}
            <b className="text-[13.5px]">{ready(q) ? (poll?.question || t('Опрос ещё не составлен')) : t('Опрос гостей')}</b>
            <p className="text-[11px] text-[var(--soft)] mt-0.5">{answered !== undefined ? `${answered} ${t('из')} ${portions} ${t('подтвердивших выбрали блюдо')}` : '—'}</p>
          </div>
        </div>
        <div className="mt-4 space-y-2.5">
          {options.map(o => (
            <div key={o.id} className="flex items-center gap-3">
              {o.icon && <span className="text-[18px] w-7 text-center">{o.icon}</span>}
              <div className="flex-1 min-w-0">
                <div className="flex justify-between text-[11.5px] mb-1">
                  <span className="font-medium truncate">{o.name}</span>
                  <b>{o.confirmedVotes ?? '—'}</b>
                </div>
                {o.confirmedVotes !== undefined && answered !== undefined && <Bar pct={pct(o.confirmedVotes, answered)} />}
              </div>
            </div>
          ))}
        </div>
        {adding ? (
          <div className="mt-4 flex flex-col gap-2">
            <label className="block min-w-0 space-y-1">
              <span className="block text-[11px] text-[var(--soft)] font-medium">{t('Название блюда')}</span>
              <input ref={addFocus.fieldRef} value={optName} onChange={e => setOptName(e.target.value)} placeholder={t('Название блюда')} className="block w-full min-w-0 h-11 px-4 rounded-xl bg-[var(--bg)] text-[13px]" />
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => { setOptName(''); setAdding(false) }}
                className="press flex-1 min-h-11 px-3 rounded-full bg-[var(--bg)] text-[var(--ink)] text-[12px] font-semibold disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]">{t('Отмена')}</button>
              {/* Для записи нужна версия опроса из последнего принятого ответа. */}
              <button type="button" disabled={busy || q.refreshing || !editablePoll?.revision} onClick={addOption} className="press flex-1 h-11 px-5 rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold disabled:opacity-50">{t('Добавить')}</button>
            </div>
          </div>
        ) : (
          <button ref={addFocus.triggerRef} onClick={() => setAdding(true)} className="press mt-4 w-full card-s py-3 text-[12px] font-semibold flex items-center justify-center gap-2"><Plus size={14} />{t('Добавить вариант блюда')}</button>
        )}
      </div>

      <div className="px-5 mt-3 space-y-2.5">
        {(pendingChoices || reminderText) && (
          <div className="card-s px-4 py-3">
            {pendingChoices && <>
              <div className="flex items-start gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--peach)]">
                  <Users size={15} aria-hidden="true" className="text-[var(--ink2)]" />
                </span>
                <div className="min-w-0 space-y-1">
                  <p className="text-sm"><b>{pending}</b> {plural(pending, t('гость ещё не выбрал блюдо'), t('гостя ещё не выбрали блюдо'), t('гостей ещё не выбрали блюдо'))}</p>
                  <p id={reminderHint} className="text-xs text-[var(--ink2)]">{t('Гостям нужно написать отдельно.')}</p>
                </div>
              </div>
              <button type="button" aria-describedby={reminderHint} disabled={busy || q.refreshing} onClick={remind}
                className="press mt-3 min-h-11 w-full rounded-full bg-[var(--bg)] px-4 text-sm font-semibold text-[var(--rose-ink)] disabled:opacity-50">
                {t('Напомнить команде')}
              </button>
            </>}
            <p role="status" aria-atomic="true" className="text-xs leading-relaxed text-[var(--ink2)] [&:not(:empty)]:mt-2">{reminderText}</p>
          </div>
        )}
        {options.length > 0 && (
          <div className="card p-4">
            <b className="text-[13px]">{t('Голоса подтвердивших гостей')}</b>
            <div className="mt-2.5 space-y-1.5 text-[12px] text-[var(--soft)]">
              {options.map(o => <p key={o.id}>{o.icon} {o.name} — <b className="text-[var(--ink)]">{o.confirmedVotes ?? '—'}</b></p>)}
              {/* Строка «Аллергии — 2 (орехи, лактоза)» убрана: числа стояли
                  константами. Ограничения по еде гость указывает в своём RSVP,
                  и они видны в списке гостей. */}
            </div>
            {/* Плашка «Автоматически уйдёт кейтерингу 31 мая» убрана: такой
                рассылки нет, а дата в ней не зависела от даты свадьбы. */}
            {/* Порции — то, что нужно кейтерингу: гость с «+1» это две тарелки.
                Считает их сервер, здесь только показ. */}
            {portions !== undefined && <p className="text-[12px] mt-2.5">{t('Готовить на')} <b>{portions}</b> {plural(portions, t('персону'), t('персоны'), t('персон'))}</p>}
            <p className="text-[10.5px] text-[var(--soft2)] mt-3 leading-relaxed">{t('Порции по ответам подтвердивших гостей доступны паре в сводке для ресторана.')}</p>
          </div>
        )}
      </div>
    </>
  )
  return (
    <div className="pb-28">
      <TopBar back title={t('Меню и кейтеринг')} sub={t('Опрос гостей · сводка для площадки')} wrapTitle />
      {pollContent}
      <div className="px-5 mt-3 space-y-2.5">
        {weddingId && <BanquetSummaryCard weddingId={weddingId} requireCurrentSelection={requireCurrentSelection}
          accessDenied={access === 'denied' || Boolean(refusal)} />}
        {!hidePoll && <AiTip text={t('Опрос встроен в приглашения: гость отвечает на RSVP и сразу выбирает горячее — один тап, без регистрации.')} />}
      </div>
    </div>
  )
}
