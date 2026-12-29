import { useCallback, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { compareAsc } from 'date-fns'
import { ArrowRight, Bell, Sparkles, CalendarDays, Mail, BarChart3, Map, Lightbulb } from 'lucide-react'
import { useApi } from '@/lib/api/useApi'
import { ApiError, isAuthorized } from '@/lib/api/client'
import { getBudget, getGuests, getTasks, getTips, getWedding, getWeddingEvents, setHomeTipDecision, type HomeTipDecision } from '@/lib/api/weddingData'
import { getNotifications } from '@/lib/api/notifications'
import { AiTip, Bar, SectionHead, Tile } from '@/components/chrome'
import { PrebookedSlotCard } from '@/components/PrebookedSlot'
import { FirstVisitGuide } from '@/components/FirstVisitGuide'
import { WeddingStageNavigator } from '@/components/WeddingStageNavigator'
import { listMyWeddings } from '@/lib/api/wedding'
import { useSlotsForRole, useStore } from '@/lib/store'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { AsyncState, ready, num } from '@/components/AsyncState'
import { cn } from '@/lib/utils'
import { key, t as tr } from '@/lib/i18n'
import { fmt } from '@/lib/money'
import { countdownTo, daysUntil, formatWeddingDate, shortWeddingDate, zoneLabel } from '@/lib/weddingDate'
import { taskPeriodLabel } from '@/lib/checklistPlan'
import { countdownInWeddingZone, hasWeddingCountdownZone, HOME_COUNTDOWN_TIME, weddingCountdownTarget } from '@/lib/homeWeddingCountdown'
import { useWeddingStageClock } from '@/lib/useWeddingStageClock'
import { recommendWeddingStage, weddingCalendarDaysUntil } from '@/lib/weddingStage'
import homeCoupleArt from '@/assets/home-couple-h01.webp'

const TIP_PRIORITIES = {
  blocks_timeline: { order: 0, explanation: key('Сначала закройте этот слот, чтобы блок тайминга состоялся.') },
  budget_over_limit: { order: 1, explanation: key('Пересмотрите расходы. Лимит категории уже превышен.') },
  limited_candidates: { order: 2, explanation: key('Заложите больше времени на поиск исполнителя.') },
  budget_near_limit: { order: 3, explanation: key('Сверьте оставшиеся покупки, пока категория укладывается в лимит.') },
}
const TIP_ACTIONS = [
  { state: 'resolved', label: key('Уже решено') },
  { state: 'not_applicable', label: key('Не относится') },
] as const

function compareKnownDates(left: string | null | undefined, right: string | null | undefined) {
  if (!left || !right) return Number(!left) - Number(!right)
  return compareAsc(left, right)
}

function NotificationBell() {
  const nav = useNavigate()
  const capture = useLegacyActionScope('notification-bell')
  const q = useApi(() => getNotifications(capture()), [capture])
  const unread = q.data?.some(n => !n.read)
  return (
    <button onClick={() => nav('/notifications')} className="press w-10 h-10 rounded-full bg-[var(--card)] flex items-center justify-center relative max-[359px]:size-[44px]" style={{ boxShadow: 'var(--shadow)' }} aria-label={tr('Уведомления')}>
      <Bell size={17} />
      {unread && <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-[#C98A8A]" />}
    </button>
  )
}

export default function Home() {
  const nav = useNavigate()
  const quickActions = useRef<HTMLElement>(null)
  const { slots: cachedSlots, slotsState, weddingId, weddingsState } = useStore()
  /* «Сейчас» снимается один раз за монтирование: время в теле компонента
   * запрещено (R-04), а отсчёт до свадьбы не обязан тикать посекундно —
   * до неё месяцы. */
  const [now] = useState(() => new Date())
  const tipScope = useLegacySessionKey(weddingId ?? '')
  const captureTips = useLegacyActionScope(tipScope, weddingId)
  const membership = useApi(() => weddingId ? listMyWeddings({ assertCurrent: captureTips().assertCurrent }) : Promise.resolve([]), [weddingId, captureTips])
  const wq = useApi(() => weddingId ? getWedding(weddingId, { assertCurrent: captureTips().assertCurrent }) : Promise.resolve(null), [weddingId, captureTips])
  const reloadMembership = membership.reload
  const reloadWedding = wq.reload
  const refreshWeddingAccess = useCallback(() => {
    if (!weddingId) return
    reloadMembership()
    reloadWedding()
  }, [weddingId, reloadMembership, reloadWedding])
  const online = useLiveAccess(refreshWeddingAccess, true)
  const membershipChecked = online && ready(membership) && !membership.refreshing
  const currentRole = membershipChecked
    ? membership.data?.find(w => w.id === weddingId)?.role ?? null
    : null
  const isCouple = currentRole === null ? null : currentRole === 'couple'
  const hasMembership = currentRole !== null
  const slotsReady = useSlotsForRole(currentRole)
  const slots = slotsReady ? cachedSlots : []
  const booked = slots.filter(s => s.state === 'booked')
  /* «Уже забронировано вне приложения» из квиза (фича 018): для счётчика «команда» это
     бронь, на экране — своя карточка с двумя действиями, которые доступны только паре. */
  const prebooked = slots.filter(s => s.state === 'prebooked')
  /*
   * Без свадьбы главная говорит словами, что именно не так, а не рисует нули:
   * «0% готово · 0 гостей» после отмены или на новом телефоне пара читает как
   * «всё пропало» (R-178). Четыре положения — по сверке списка при запуске.
   */
  const signedOut = !weddingId && !isAuthorized()
  const noWedding = !weddingId && !signedOut && weddingsState === 'ready'
  const listDown = !weddingId && !signedOut && weddingsState === 'error'
  const listPending = !weddingId && !signedOut && !noWedding && !listDown

  /*
   * Главная берёт те же числа, что и разделы, — с сервера.
   *
   * Пока она считала по мокам, а бюджет и гости уже читали сервер, экран
   * противоречил сам себе: здесь «677 000 ₽ из 1 200 000» и «5 гостей», а на
   * своих экранах — ноль и ноль. Пара перестаёт верить обоим числам, и
   * правильнее из них не то, которое красивее.
   */
  const bq = useApi(() => weddingId && isCouple === true ? getBudget(weddingId) : Promise.resolve(null), [weddingId, isCouple])
  const gq = useApi(() => weddingId && currentRole ? getGuests(weddingId, captureTips()) : Promise.resolve([]), [weddingId, currentRole, captureTips])
  const prebookedKey = slots.filter(s => s.state === 'prebooked').map(s => s.id).join(',')
  const tq = useApi(() => weddingId && currentRole ? getTasks(weddingId, false, captureTips()) : Promise.resolve([]), [weddingId, currentRole, prebookedKey, captureTips])
  // A date cached in the store can still belong to the previous wedding during selection.
  const confirmedWedding = currentRole !== null && weddingId && ready(wq) && !wq.refreshing && wq.data?.id === weddingId
    ? wq.data
    : null
  const weddingDate = confirmedWedding?.date ?? null
  const stageWedding = isCouple === true ? confirmedWedding : null
  const stageTz = stageWedding?.tz
  const countdownZone = hasWeddingCountdownZone(stageTz) ? stageTz : null
  const stageNow = useWeddingStageClock(stageWedding?.date, stageTz, weddingCountdownTarget(stageWedding?.date, countdownZone))
  const weddingNow = new Date(stageNow)
  const stageDays = weddingCalendarDaysUntil(stageWedding?.date, stageTz, weddingNow)
  const left = stageWedding
    ? countdownInWeddingZone(stageWedding.date, countdownZone, weddingNow)
    : weddingDate ? countdownTo(weddingDate, now) : null
  const daysToShow = stageWedding
    ? stageDays === null ? '—' : Math.max(0, stageDays)
    : weddingDate ? daysUntil(weddingDate, now) : '—'
  const reviewWeddingId = stageWedding && (stageDays === null || stageDays >= 0) ? stageWedding.id : null
  const events = useApi(() => reviewWeddingId
    ? getWeddingEvents(reviewWeddingId, captureTips()) : Promise.resolve([]), [reviewWeddingId, captureTips])
  const checkingArrival = isCouple === true && (wq.loading || wq.refreshing
    || (!!reviewWeddingId && (events.loading || events.refreshing)))
  const arrivalReview = reviewWeddingId && ready(events) && !events.refreshing
    ? events.data?.filter(event => event.arrivalNeedsReview
      && (weddingCalendarDaysUntil(event.date, event.timeZone, weddingNow) ?? 0) >= 0)
      .sort((a, b) => compareKnownDates(a.date, b.date))[0]
    : undefined
  /* Правила §3.14 считает сервер, главная выбирает наиболее важную подсказку. Суммы доступны только паре:
     сначала узнаём роль, а для остальных оставляем общую подсказку. */
  /* Подсказки считают отметку «уже забронировано» бронью (FR-017): снята — перечитать, а не ждать перезахода. */
  const tipsQ = useApi(() => weddingId && isCouple === true
    ? getTips(weddingId, { view: 'home', assertCurrent: captureTips().assertCurrent }) : Promise.resolve({ items: [] }), [weddingId, isCouple, prebookedKey, captureTips])
  const tips = isCouple === true && !tipsQ.refreshing ? tipsQ.data?.items ?? [] : []
  const [decisionUi, setDecisionUi] = useState<{ scope: string; pending: boolean; error: string } | null>(null)
  const currentDecisionUi = decisionUi?.scope === tipScope ? decisionUi : null
  const hiddenTips = tips.filter(tip => tip.id && tip.decision?.state)
  const decide = async (tip: (typeof tips)[number], state: HomeTipDecision['state']) => {
    if (!weddingId || !isCouple || tipsQ.refreshing || currentDecisionUi?.pending || !tip.id || !tip.decision) return
    const action = captureTips()
    if (!action.isCurrent()) return
    setDecisionUi({ scope: tipScope, pending: true, error: '' })
    try {
      await setHomeTipDecision(weddingId, tip.id, { state, revision: tip.decision.revision }, action.assertCurrent)
      if (action.isCurrent()) {
        tipsQ.reload()
        setDecisionUi(null)
      }
    } catch (error) {
      if (!action.isCurrent()) return
      const changed = error instanceof ApiError && (error.status === 409 || error.status === 404)
      if (changed) tipsQ.reload()
      setDecisionUi({ scope: tipScope, pending: false, error: changed
        ? tr('Подсказка изменилась. Проверьте обновлённый список.') : tr('Не удалось сохранить отметку. Попробуйте ещё раз.') })
    }
  }
  const tipOrder = (priority: (typeof tips)[number]['priority']) =>
    (priority && TIP_PRIORITIES[priority.reason]?.order) ?? Number.MAX_SAFE_INTEGER
  const serverTip = tips.filter(tip => !tip.decision?.state).sort((a, b) =>
    tipOrder(a.priority) - tipOrder(b.priority) || compareKnownDates(a.priority?.referenceDate, b.priority?.referenceDate),
  )[0]
  const priority = serverTip?.priority
  const priorityReason = priority && TIP_PRIORITIES[priority.reason]
  const priorityExplanation = priorityReason ? tr(priorityReason.explanation) : ''
  const blockDate = priority?.reason === 'blocks_timeline' ? formatWeddingDate(priority.referenceDate) : ''
  const priorityDateLabel = blockDate ? tr('Блок запланирован на {date}.').replace('{date}', blockDate) : ''
  const guestsReady = hasMembership && ready(gq) && !gq.refreshing
  const serverGuests = guestsReady ? gq.data ?? [] : []
  const persons = (status: 'yes' | 'no' | 'pending') =>
    serverGuests.filter(g => (g.status ?? 'pending') === status).length

  const tasksReady = hasMembership && ready(tq) && !tq.refreshing
  const serverTasks = tasksReady ? tq.data ?? [] : []
  const nextTask = serverTasks.filter(task => !task.done).sort((a, b) => compareKnownDates(a.due, b.due))[0]
  const doneCount = serverTasks.filter(x => x.done).length
  const totalTasks = serverTasks.length
  const donePct = totalTasks ? Math.round((doneCount / totalTasks) * 100) : 0

  /* Бюджет целиком с сервера: свои статьи расхода он уже учёл. Прибавлять к
     его сумме локальный список `tt_budget_custom` было двойным счётом — та же
     статья попадала в итог дважды, как только доезжала на сервер. */
  const budgetTotal = bq.data?.total?.amount ?? 0
  const spent = bq.data?.spent?.amount ?? 0
  const budgetPct = budgetTotal ? Math.round((spent / budgetTotal) * 100) : 0
  const budgetStatus = !online ? tr('Подключитесь к интернету, чтобы открыть бюджет')
    : membershipChecked && !hasMembership ? tr('Доступ к этой свадьбе закрыт')
    : isCouple === false || bq.forbidden ? tr('Бюджет ведёт пара — у вашей роли к нему доступа нет.')
    : membership.loading || membership.refreshing || bq.loading || bq.refreshing ? tr('Загружаем…')
    : tr('Бюджет не загрузился')
  /*
   * О чём сказать на главной. Берём первое незакрытое из того, что видно по
   * данным, и молчим, когда сказать нечего: подсказка «ни о чём» обесценивает
   * все остальные.
   */
  const homeTip = !weddingDate
    ? tr('Выберите дату свадьбы — от неё считаются сроки в чек-листе и занятость подрядчиков.')
    : totalTasks && doneCount === 0
      ? tr('Чек-лист готов. Начните с первого пункта — остальные подтянутся по срокам.')
      /* «Добавьте гостей» — только когда список пришёл и он пуст. Пустой
         массив до ответа и после отказа — это «неизвестно», а не «никого». */
      : guestsReady && serverGuests.length === 0
        ? tr('Добавьте гостей — от их числа зависят площадка, кейтеринг и рассадка.')
        : tr('Спросите Тиля, если не знаете, с чего продолжить.')
  /* Ни имени, ни города не выдумываем: пустая свадьба выглядит пустой, а не
     чужой. Раньше подставлялись «Алина & Тимур» и «Уфа» из моков. */
  const title = confirmedWedding?.title ?? tr('Ваша свадьба')
  /*
   * Буквы в кружках — первые буквы имён из названия свадьбы («Алина ♥ Тимур»).
   * Пока названия нет, кружок один и пустой: выдумывать инициалы нельзя.
   */
  const letters = (confirmedWedding?.title ?? '')
    .split(/[&♥+]/)
    .map(part => part.trim()[0])
    .filter((ch): ch is string => !!ch)
    .slice(0, 2)
  const cityName = confirmedWedding?.city?.name ?? null
  const guestsPlanned = confirmedWedding?.guestsPlanned ?? null
  const style = confirmedWedding?.style ?? null

  return (
    <div className="pb-28">
      <div className="flex items-center justify-between px-5 pt-7 pb-1 max-[359px]:px-[16px] max-[359px]:pt-[8px] max-[359px]:pb-[4px]">
        <span className="font-serif-d text-[20px]">{tr('Тили-')}<em className="grad-text not-italic font-semibold">{tr('тили')}</em></span>
        <NotificationBell key={tipScope} />
      </div>

      <header className="mx-5 mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-center overflow-hidden rounded-[20px] bg-[var(--velvet-bg)] shadow-[var(--shadow)] max-[359px]:mx-[16px] max-[359px]:mt-[4px]">
        <div className="min-w-0 px-4 py-3 max-[359px]:px-[12px] max-[359px]:py-[8px]">
          <h1 className="font-serif-d text-[clamp(1.5rem,5vw,1.875rem)] leading-tight text-[var(--velvet-title)] [overflow-wrap:anywhere] max-[359px]:leading-[1.1]">{title}</h1>
          <p className="mt-1 text-xs leading-5 text-[var(--velvet-copy)] [overflow-wrap:anywhere] max-[359px]:mt-[4px] max-[359px]:leading-[1.2]">
            {[confirmedWedding ? weddingDate ? formatWeddingDate(weddingDate) : tr('Дата не выбрана') : '—', cityName].filter(Boolean).join(' · ')}
          </p>
        </div>
        {isCouple === true && confirmedWedding && <div aria-hidden="true" data-testid="home-couple-art"
          className="hidden min-h-24 w-[min(34vw,152px)] self-stretch bg-cover bg-right [@media(min-width:390px)_and_(min-height:700px)]:block"
          style={{ backgroundImage: `linear-gradient(90deg, #210303, transparent 46%), url(${homeCoupleArt})` }} />}
      </header>

      {/* Без свадьбы: причина словами и одно действие, которое её меняет. Нули
          в бюджете, RSVP и команде тут не факты, поэтому этих блоков нет. */}
      {!weddingId && (
        <div className="px-5 fade-up" style={{ animationDelay: '.15s' }}>
          <div className="card px-4 py-5 mt-4 text-center">
            {signedOut && (
              <>
                <b className="text-[13px]">{tr('Войдите, чтобы увидеть свою свадьбу')}</b>
                <p className="text-[11.5px] text-[var(--soft)] mt-1.5 leading-relaxed">{tr('Свадьба хранится на сервере — на этом устройстве её нет.')}</p>
                <button onClick={() => nav('/auth')} className="press mt-4 w-full h-[46px] rounded-full grad text-[var(--on-grad)] font-semibold text-[13px]">{tr('Войти')}</button>
              </>
            )}
            {noWedding && (
              <>
                <b className="text-[13px]">{tr('Свадьбы пока нет')}</b>
                <p className="text-[11.5px] text-[var(--soft)] mt-1.5 leading-relaxed">{tr('Ответьте на несколько вопросов, чтобы создать план свадьбы.')}</p>
                <button onClick={() => nav('/quiz')} className="press mt-4 w-full h-[46px] rounded-full grad text-[var(--on-grad)] font-semibold text-[13px]">{tr('Начать свадьбу')}</button>
              </>
            )}
            {listDown && (
              <>
                <b role="alert" className="text-[13px] text-[var(--rose-ink)] block">{tr('Сервер недоступен — свадьба не загрузилась')}</b>
                <p className="text-[11.5px] text-[var(--soft)] mt-1.5 leading-relaxed">{tr('Проверьте связь и откройте приложение снова.')}</p>
              </>
            )}
            {listPending && <p className="text-[12px] text-[var(--soft)]">{tr('Загружаем…')}</p>}
          </div>
        </div>
      )}

      {arrivalReview && <section aria-labelledby="home-arrival-review" className="px-5 mt-4 max-[359px]:px-[16px] max-[359px]:mt-[12px]">
        <h2 id="home-arrival-review" className="font-serif-d text-xl [overflow-wrap:anywhere] max-[359px]:leading-[1.1]">{tr('Проверьте инструкции по приезду')}</h2>
        <Link to="/wedding/events" className="press card mt-2 flex flex-col gap-1.5 p-4 max-[359px]:mt-[6px] max-[359px]:gap-[4px] max-[359px]:p-[12px]">
          <span className="font-medium text-base [overflow-wrap:anywhere] max-[359px]:leading-[1.2]">{arrivalReview.name}</span>
          {arrivalReview.date && <span className="text-sm text-[var(--ink2)] max-[359px]:leading-[1.2]">{shortWeddingDate(arrivalReview.date)}</span>}
          <span className="flex min-h-[44px] items-center gap-2 text-sm font-semibold text-[var(--rose-ink)] max-[359px]:leading-[1.2]">
            {tr('Открыть мероприятия')} <ArrowRight size={16} className="shrink-0" aria-hidden="true" />
          </span>
        </Link>
      </section>}

      {hasMembership && weddingId && <section aria-labelledby="home-next-task" className="px-5 mt-4 max-[359px]:px-[16px] max-[359px]:mt-[8px]">
        <h2 id="home-next-task" className="font-serif-d text-xl max-[359px]:text-base max-[359px]:leading-[1.1]">{tr('Следующее дело')}</h2>
        <div className="card p-4 mt-2 max-[359px]:mt-[4px] max-[359px]:p-[8px]">
          <AsyncState q={tq} forbiddenText={tr('Чек-лист ведёт пара — у вашей роли к нему доступа нет.')} />
          {tasksReady && checkingArrival && <p className="text-sm text-[var(--ink2)]">{tr('Загружаем…')}</p>}
          {tasksReady && !checkingArrival && (nextTask ? (
            <Link to={nextTask.id ? '/wedding/checklist?' + new URLSearchParams({ task: nextTask.id, wedding: weddingId }) : '/wedding/checklist'} className="press flex flex-col gap-1.5 rounded-lg max-[359px]:gap-[4px]">
              <span className="font-medium text-base [overflow-wrap:anywhere] max-[359px]:leading-[1.2]">{nextTask.title}</span>
              {nextTask.due || nextTask.period ? <span className="text-sm text-[var(--ink2)] [overflow-wrap:anywhere] max-[359px]:leading-[1.2]">
                {nextTask.due ? shortWeddingDate(nextTask.due) : nextTask.period ? taskPeriodLabel(nextTask.period) : ''}
              </span> : null}
              <span className="mt-1 min-h-11 flex items-center gap-2 text-sm font-semibold text-[var(--rose-ink)] max-[359px]:mt-0 max-[359px]:min-h-[44px] max-[359px]:leading-[1.2]">
                {nextTask.id ? tr('Открыть дело') : tr('Открыть чек-лист')} <ArrowRight size={16} className="shrink-0" aria-hidden="true" />
              </span>
            </Link>
          ) : (
            <div>
              <p className="text-sm text-[var(--ink2)]">{totalTasks ? tr('Все задачи закрыты ✓') : tr('Чек-лист пуст — добавьте первую задачу')}</p>
              <Link to="/wedding/checklist" className="press inline-flex min-h-11 items-center text-sm font-semibold text-[var(--rose-ink)]">{tr('Открыть чек-лист')}</Link>
            </div>
          ))}
        </div>
        <Link to="/wedding/week" className="press card-s mt-2 flex min-h-11 items-center gap-2.5 px-4 text-[13px] font-semibold">
          <CalendarDays size={16} aria-hidden="true" /> {tr('На этой неделе')}
        </Link>
      </section>}

      {/* Бюджет */}
      {weddingId && <div className="px-5 fade-up" style={{ animationDelay: '.15s' }}>
        <button className="press w-full text-left card p-5 mt-4" disabled={isCouple !== true} onClick={() => nav('/wedding/budget')}>
          <div className="flex justify-between items-baseline">
            <span className="text-[10px] tracking-[.2em] uppercase text-[var(--soft)] font-semibold">{tr('Бюджет')}</span>
            <span className="text-[12px] font-bold text-[var(--rose-deep)]">{isCouple === true && !bq.refreshing ? num(bq, budgetTotal ? `${budgetPct}%` : '—') : '—'}</span>
          </div>
          {/* Суммы — только когда бюджет пришёл. «0 ₽ из 0 ₽» при отказе
              сервера пара читает как «мы ничего не потратили и ничего не
              запланировали». */}
          {isCouple === true && ready(bq) && !bq.refreshing ? (
            <>
              <div className="flex justify-between items-baseline mt-1.5">
                <b className="font-serif-d text-[22px] tabular">{fmt(spent)}</b>
                {/* «из 0 ₽» — не бюджет, а его отсутствие: сумма ещё не задана. */}
                <span className="text-[11px] text-[var(--soft)]">{budgetTotal ? `${tr('из')} ${fmt(budgetTotal)}` : tr('итог не задан')}</span>
              </div>
              {budgetTotal ? <div className="mt-3"><Bar pct={budgetPct} /></div> : null}
            </>
          ) : (
            /* Помощнику и координатору бюджет закрыт матрицей доступа (403) —
                это не сбой загрузки, а правило: говорим, чьё это поле. */
            <p className="text-[11px] text-[var(--soft)] mt-1.5">{budgetStatus}</p>
          )}
        </button>
      </div>}

      {weddingId && <div className="px-5">
          <div className="grid grid-cols-2 min-[375px]:grid-cols-4 gap-2 mt-4">
            {/* Без свадьбы запросы не уходят и отвечают «пусто» сами себе —
                прочерк здесь ставится по факту отсутствия свадьбы, а не по
                ответу, которого не было. */}
            {[
              [daysToShow, tr('дней до')],
              [weddingId && tasksReady ? `${donePct}%` : '—', tr('готово')],
              [weddingId && guestsReady ? persons('yes') : '—', tr('гостей')],
              [confirmedWedding && slotsReady ? `${booked.length + prebooked.length}/${slots.length}` : '—', tr('команда')],
            ].map(([v, l]) => (
              <div key={String(l)} className="min-w-0 bg-[var(--card)] rounded-2xl px-1 py-3 text-center [overflow-wrap:anywhere]">
                <b className="text-[19px] block tabular">{v}</b>
                <span className="block text-[11px] leading-tight opacity-90">{l}</span>
              </div>
            ))}
          </div>
      </div>}

      {/* Обратный отсчёт */}
      <div className="px-5 fade-up" style={{ animationDelay: '.1s' }}>
        <div className="card p-5 mt-4 text-center">
          {/* Буквы — из названия своей свадьбы. Здесь стояли «А» и «Т» —
              инициалы Алины и Тимура из моков, одни и те же у каждой пары. */}
          <div className="flex justify-center -space-x-3.5">
            {letters.map((ch, i) => (
              <div key={i} className="w-14 h-14 rounded-full grad p-[2.5px]">
                <div className={cn('w-full h-full rounded-full text-[var(--on-grad)] font-serif-d text-[22px] flex items-center justify-center border-2 border-white', i === 0 ? 'bg-[#C98A8A]' : 'bg-[#A9BCA0]')}>{ch}</div>
              </div>
            ))}
          </div>
          <b className="font-serif-d text-[16px] block mt-2.5">{title}</b>
          {/* Город, стиль и число гостей — то, что известно о свадьбе. Чего
              нет, того не рисуем: раньше пустые поля подменялись моком. */}
          <p className="text-[11px] text-[var(--soft)] mt-1">
            {[cityName ? `📍 ${cityName}` : null, style ? `🎨 ${style}` : null, guestsPlanned ? `🥂 ${guestsPlanned} ${tr('гостей')}` : null].filter(Boolean).join(' · ') || tr('Город пока не выбран')}
          </p>
          <div className="grid grid-cols-2 min-[375px]:grid-cols-4 gap-2 mt-4">
            {/* «00 МЕС · 00 ДН» без даты — не отсчёт, а его отсутствие. */}
            {[[left?.m, tr('МЕС')], [left?.d, tr('ДН')], [left?.h, tr('ЧАС')], [left?.min, tr('МИН')]].map(([v, l]) => (
              <div key={String(l)} className="min-w-0 bg-[var(--bg)] rounded-2xl px-1 py-3 [overflow-wrap:anywhere]">
                <b className="text-[19px] block tabular">{v === undefined ? '—' : String(v).padStart(2, '0')}</b>
                <span className="block text-[11px] leading-tight tracking-[.14em] text-[var(--soft)]">{l}</span>
              </div>
            ))}
          </div>
          {stageWedding?.date && (
            <p className="text-[11px] text-[var(--soft)] mt-2">
              {countdownZone && left ? `≈ ${HOME_COUNTDOWN_TIME} · ${zoneLabel(countdownZone, stageWedding.date)}` : !countdownZone ? tr('Часовой пояс не задан') : null}
            </p>
          )}
        </div>
      </div>

      {/* Совет ИИ */}
      {weddingId && <div className="px-5 fade-up" style={{ animationDelay: '.2s' }}>
        {/* Подсказка строится из состояния свадьбы, а не выбирается из
            заготовленного списка. Здесь стояло «Топ-фотографы Уфы на июнь
            разбираются за 8 месяцев. Свободных на 14.06 осталось 6» — цифры
            и дата ни с чем не связаны, а «осталось 6» выглядит как результат
            запроса к каталогу, которого не было. */}
        <div className="mt-4">
          {serverTip
            ? <AiTip text={[`${serverTip.title}. ${serverTip.body}`, priorityExplanation, priorityDateLabel].filter(Boolean).join(' ')} onPress={() => nav(serverTip.link ?? '/assistant')} />
            : <AiTip text={homeTip} onPress={() => nav('/assistant')} />}
          {serverTip?.id && serverTip.decision && <div className="mt-2 flex flex-wrap gap-2">
            {TIP_ACTIONS.map(({ state, label }) => <button key={state} type="button" disabled={currentDecisionUi?.pending}
              onClick={() => void decide(serverTip, state)} className="press card-s px-3 py-2 text-[12px] font-semibold disabled:opacity-50">
              {tr(label)}
            </button>)}
          </div>}
          {hiddenTips.length > 0 && <details key={tipScope} className="card mt-2 px-3.5 py-2.5 text-[12px]">
            <summary className="cursor-pointer font-semibold">{tr('Скрытые подсказки')}</summary>
            <ul className="mt-2 space-y-2">
              {hiddenTips.map(tip => <li key={tip.id} className="flex items-center justify-between gap-3">
                <div><p>{tip.title}</p><p className="text-[var(--soft)]">{tr(TIP_ACTIONS.find(action => action.state === tip.decision?.state)?.label ?? '')}</p></div>
                <button type="button" disabled={currentDecisionUi?.pending} onClick={() => void decide(tip, null)}
                  aria-label={tr('Вернуть подсказку «{title}»').replace('{title}', tip.title)}
                  className="press card-s shrink-0 px-3 py-2 font-semibold disabled:opacity-50">{tr('Вернуть')}</button>
              </li>)}
            </ul>
          </details>}
          {currentDecisionUi?.error && <p role="alert" className="mt-2 text-[12px] text-[var(--soft)]">{currentDecisionUi.error}</p>}
        </div>
      </div>}

      {isCouple === true && guestsReady && gq.data?.length === 0 && (
        <FirstVisitGuide focusAfterDismiss={() => quickActions.current?.focus()} />
      )}

      {/* Быстрые действия */}
      <section ref={quickActions} tabIndex={-1} aria-label={tr('Быстрые действия')}
        className="px-5 mt-4 grid grid-cols-3 min-[900px]:grid-cols-6 gap-2.5 fade-up" style={{ animationDelay: '.18s' }}>
        {([
          { Ico: Sparkles, tile: 'bg-[var(--rose-soft)]', l: tr('Спросить'), to: '/assistant' },
          { Ico: CalendarDays, tile: 'bg-[var(--honey)]', l: tr('Тайминг'), to: '/wedding/timeline' },
          { Ico: Mail, tile: 'bg-[var(--lav)]', l: tr('Пригласить'), to: '/wedding/invites' },
          { Ico: BarChart3, tile: 'bg-[var(--sage-soft)]', l: tr('Сравнить'), to: '/compare' },
          { Ico: Map, tile: 'bg-[var(--blue)]', l: tr('Площадки'), to: '/venues' },
          { Ico: Lightbulb, tile: 'bg-[var(--rose-soft)]', l: tr('Идеи'), to: '/inspiration' },
        ]).map(({ Ico, tile, l, to }) => (
          <button key={l} onClick={() => nav(to)} className="press card-s py-3 flex flex-col items-center gap-1.5">
            <span className={`w-9 h-9 rounded-[12px] ${tile} flex items-center justify-center`}><Ico size={16} className="text-[var(--ink2)]" /></span>
            <span className="text-xs font-semibold text-[var(--ink2)] max-w-full [overflow-wrap:anywhere]">{l}</span>
          </button>
        ))}
      </section>

      {stageWedding && <WeddingStageNavigator key={tipScope} stage={recommendWeddingStage(stageDays)}
        missingZone={!!stageWedding.date && !countdownZone} />}

      {/* RSVP сводка */}
      {hasMembership && <div className="px-5 fade-up max-[359px]:px-[16px]" style={{ animationDelay: '.26s' }}>
        <button onClick={() => nav('/wedding/guests')} className="press w-full card p-4 mt-3.5 flex items-center gap-3 text-left max-[359px]:gap-[8px] max-[359px]:p-[12px]">
          <Tile icon="💌" tile="bg-[var(--lav)]" size={44} />
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
            <div className="min-w-0 flex-1 basis-[7rem] [overflow-wrap:anywhere]">
              <b className="text-[13px]">{tr('Приглашения')}</b>
              {/* «0 подтвердили · 0 ждут ответа» без ответа сервера — не факт о
                  гостях, а его отсутствие. Числа только вместе со списком. */}
              <p className="text-[11px] text-[var(--soft)] mt-0.5">
                {guestsReady
                  ? `${persons('yes')}${tr(' подтвердили')} · ${persons('pending')} ${tr('ждут ответа')}`
                  : gq.loading || gq.refreshing ? tr('Загружаем…') : gq.forbidden ? tr('Гостей ведёт пара — у вашей роли к ним доступа нет.') : tr('Ответы гостей не загрузились')}
              </p>
            </div>
            <span className="text-[9px] font-bold px-2.5 py-1.5 rounded-full bg-[var(--rose-soft)] text-[var(--rose-ink)] shrink-0">RSVP →</span>
          </div>
        </button>
      </div>}

      {/* Команда */}
      {hasMembership && <div className="px-5">
        <SectionHead title={tr('Моя команда')} sub={tr('Уже забронировано')} link={tr('Все →')} onLink={() => nav('/wedding')} />
        <div className="space-y-2.5 mt-2 stagger">
          {/* Мозаика приходит через хранилище, у неё свои четыре состояния:
              без них раздел без сервера выглядел просто пустым. */}
          {!slotsReady && slotsState !== 'error' && <p className="text-[12px] text-[var(--soft)] py-3 text-center">{tr('Загружаем…')}</p>}
          {slotsState === 'error' && <p role="alert" className="text-[12px] text-[var(--rose-ink)] py-3 text-center">{tr('Сервер недоступен — команда не загрузилась')}</p>}
          {slotsReady && !booked.length && !prebooked.length && (
            <p className="text-[12px] text-[var(--soft)] py-3 text-center">{tr('Пока никто не забронирован — начните с площадки и фотографа')}</p>
          )}
          {prebooked.map(s => <PrebookedSlotCard key={s.id} slot={s} canAct={isCouple} />)}
          {booked.map(s => (
            <button key={s.id} onClick={() => nav('/wedding')} className="press w-full card-s p-3.5 flex items-center gap-3 text-left fade-up">
              <Tile icon={s.icon} tile={s.tile} cat={s.categoryId} />
              <div className="flex-1 min-w-0">
                <b className="text-[13.5px] block truncate">{s.vendor}</b>
                <span className="text-[10.5px] text-[var(--soft)]">{s.label}</span>
                {isCouple === true && !!s.price && <span className="text-[12px] text-[var(--rose-deep)] font-bold block mt-0.5 tabular">{fmt(s.price)}</span>}
              </div>
              <span className="text-[9px] font-bold px-2.5 py-1.5 rounded-full bg-[var(--sage-soft)] text-[var(--sage-ink)] shrink-0">{tr('✓ Забронирован')}</span>
            </button>
          ))}
        </div>
      </div>}
    </div>
  )
}
