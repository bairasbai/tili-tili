import { useCallback, useEffect, useRef, useState } from 'react'
import { PrivateReturnLink } from '@/components/PrivateReturnLink'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { AsyncState, ready } from '@/components/AsyncState'
import { TopBar } from '@/components/chrome'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { accessTokenForWs, ApiError, isAuthorized, newIdempotencyKey } from '@/lib/api/client'
import { commandSupportCase, createSupportCase, getStaffSupportCase, getStaffSupportQueue,
  getSupportCase, getSupportCases, type SupportCommand, type SupportDetail } from '@/lib/api/support'
import { explainError, useApi, type AsyncData } from '@/lib/api/useApi'
import { listMyWeddings } from '@/lib/api/wedding'
import { getI18nLang, t } from '@/lib/i18n'
import { usePrivateRead, usePrivateReadSession } from '@/lib/usePrivateRead'
import { useLegacyActionScope, type LegacyAction } from '@/lib/useLegacyActionScope'
import { forgetSupportAnswer, readSupportAnswer, saveSupportAnswer } from '@/lib/supportAnswerDraft'
import { offlineScope } from '@/lib/offlineAccess'
import { privateReturnState, readPrivateReturn } from '@/lib/privateReturn'

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]'
const primary = `press min-h-[52px] rounded-[6px] border border-[#AD656E] bg-[var(--burgundy-action)] px-5 font-semibold text-[var(--burgundy-action-paper-ink)] enabled:hover:bg-[var(--burgundy-action-hover)] disabled:border-[var(--line)] disabled:bg-[var(--track)] disabled:text-[var(--track-ink)] ${focus}`
const secondary = `press min-h-12 rounded-md card-s px-4 font-semibold disabled:opacity-50 ${focus}`
const inputClass = `block w-full mt-1 rounded-[10px] border border-[var(--soft)] bg-[var(--card)] p-2 font-normal ${focus}`
const ownerUrl = '/support/cases', staffUrl = '/admin/support'
const statusLabels = { open: 'Ожидает сотрудника', in_progress: 'В работе', resolved: 'Обращение закрыто' } as const
const eventLabels = { opened: 'Обращение отправлено', assigned: 'Сотрудник взял обращение',
  released: 'Обращение возвращено в очередь', resolved: 'Ответ поддержки' } as const
const number = (id: string) => '#' + id.slice(-8)
const dateLabel = (date: string) => new Intl.DateTimeFormat(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU',
  { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(date))

function useCaseWrite(capture: () => LegacyAction, refresh: () => void, keepFocus: () => void) {
  const receipt = useRef<{ intent: string; key: string } | null>(null)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function run(intent: unknown, request: (options: { assertCurrent: () => void; idempotencyKey: string }) => Promise<{ id: string }>,
    saved: (id: string) => void) {
    if (pending.current) return
    const scope = capture()
    if (!scope.isCurrent()) return
    const digest = JSON.stringify(intent)
    if (receipt.current?.intent !== digest) receipt.current = { intent: digest, key: newIdempotencyKey() }
    const idempotencyKey = receipt.current.key
    pending.current = true
    keepFocus()
    setBusy(true)
    setError(null)
    try {
      const result = await request({ assertCurrent: scope.assertCurrent, idempotencyKey })
      scope.assertCurrent()
      receipt.current = null
      saved(result.id)
    } catch (reason) {
      if (scope.isCurrent()) {
        setError(explainError(reason))
        if (reason instanceof ApiError && [401, 403, 404, 409].includes(reason.status)) refresh()
      }
    } finally {
      pending.current = false
      if (scope.isCurrent()) setBusy(false)
    }
  }
  return { run, busy, error }
}

function PageButtons({ cursor, next, go }: { cursor: string | null; next: string | null; go: (cursor: string | null) => void }) {
  if (!cursor && !next) return null
  return <div className="flex flex-wrap gap-2">
    {cursor && <button type="button" className={secondary} onClick={() => go(null)}>{t('К началу списка')}</button>}
    {next && <button type="button" className={secondary} onClick={() => go(next)}>{t('Следующая страница')}</button>}
  </div>
}

function ReadState({ q, keepFocus }: { q: AsyncData<unknown>; keepFocus: () => void }) {
  return <AsyncState q={{ ...q, reload: () => { keepFocus(); q.reload() } }} forbiddenText={q.forbiddenText} />
}

function ReadStatus({ q, online, checking, keepFocus }: {
  q: AsyncData<unknown>; online: boolean; checking: boolean; keepFocus: () => void
}) {
  if (!online) return <p role="status" className="text-sm text-[var(--soft)]">{t('Подключитесь к интернету, чтобы открыть обращения')}</p>
  if (checking) return <p role="status" className="text-sm text-[var(--soft)]">{t('Проверяем доступ…')}</p>
  return <ReadState q={q} keepFocus={keepFocus} />
}

function SupportSignIn({ title, fallback, focusRef, supportMessageId }: {
  title: string; fallback: string; focusRef: (link: HTMLAnchorElement | null) => void; supportMessageId?: string
}) {
  return <div className="pb-24">
    <TopBar back title={t(title)} fallback={fallback} />
    <div className="px-5 mt-3">
      <PrivateReturnLink ref={focusRef} supportMessageId={supportMessageId} className={secondary + ' inline-flex items-center'}>{t('Войти')}</PrivateReturnLink>
    </div>
  </div>
}

export function SupportCases() {
  const { key, page, signIn } = usePrivateReadSession('own-support-list')
  return <div ref={page}>
    {isAuthorized() ? <OwnerCases key={key} /> :
      <PrivateReturnLink ref={signIn} className="press card-s block px-4 py-3 font-semibold">
        {t('Войти, чтобы написать в поддержку')}
      </PrivateReturnLink>}
  </div>
}

function OwnerCases() {
  const nav = useNavigate(), capture = useLegacyActionScope('own-support-list')
  const [cursor, setCursor] = useState<string | null>(null)
  const [subject, setSubject] = useState(''), [message, setMessage] = useState('')
  const [weddingId, setWeddingId] = useState('')
  const q = useApi(() => getSupportCases(cursor, capture()), [cursor, capture])
  const weddings = useApi(() => listMyWeddings(capture()), [capture])
  const { region, online, checking, data, keepFocus, refresh } = usePrivateRead(q, weddings.reload)
  const write = useCaseWrite(capture, refresh, keepFocus)
  const editable = data !== null && !write.busy
  const checkingWeddings = weddings.loading || weddings.refreshing
  const choices = data && !checkingWeddings && ready(weddings)
    ? weddings.data?.filter(wedding => wedding.role === 'couple') ?? []
    : []
  const invalidWedding = Boolean(weddingId) && !choices.some(wedding => wedding.id === weddingId)
  const weddingReadFailed = weddings.error !== null || weddings.forbidden
  const weddingPlaceholder = checkingWeddings ? 'Проверяем доступ…'
    : weddingReadFailed ? 'Не удалось проверить свадьбу' : 'Выбранная свадьба недоступна'
  const draft = { subject: subject.trim(), message: message.trim(), ...(weddingId ? { weddingId } : {}) }
  const canSubmit = editable && !invalidWedding && Boolean(draft.subject && draft.message)

  return <div ref={region} role="region" tabIndex={-1} aria-label={t('Мои обращения')} className={`space-y-3 text-sm ${focus}`}>
    <h2 className="font-semibold">{t('Мои обращения')}</h2>
    <ReadStatus q={q} online={online} checking={checking} keepFocus={keepFocus} />
    {data && <form className="card-s space-y-3 p-4" onSubmit={event => {
      event.preventDefault()
      if (canSubmit) void write.run(draft,
        options => createSupportCase(draft, options), id => nav(`${ownerUrl}/${id}`))
    }}>
      <label className="block font-semibold">{t('Тема обращения')}
        <input className={inputClass} maxLength={160} required disabled={!editable} value={subject} onChange={event => setSubject(event.target.value)} />
      </label>
      <label className="block font-semibold">{t('Опишите вопрос')}
        <textarea className={inputClass} rows={4} maxLength={4000} required disabled={!editable} value={message} onChange={event => setMessage(event.target.value)} />
      </label>
      {(weddingId || choices.length > 0) && <label className="block font-semibold">{t('Свадьба по обращению')}
        <select className={inputClass} disabled={!editable} value={invalidWedding ? 'unavailable' : weddingId} onChange={event => {
          const value = event.target.value
          if (!value && choices.length === 0) keepFocus()
          setWeddingId(value)
        }}>
          {invalidWedding && <option value="unavailable" disabled>
            {t(weddingPlaceholder)}
          </option>}
          <option value="">{t('Общий вопрос')}</option>
          {choices.map(wedding => <option key={wedding.id} value={wedding.id}>{wedding.title}</option>)}
        </select>
      </label>}
      {invalidWedding && !checkingWeddings && <p role="status" className="text-[var(--soft)]">
        {t('Выберите доступную свадьбу или отправьте общий вопрос.')}
      </p>}
      <button type="submit" className={primary} disabled={!canSubmit}>
        {write.busy ? t('Отправляем…') : t('Отправить обращение')}
      </button>
    </form>}
    {data && weddingReadFailed && <ReadState q={weddings} keepFocus={keepFocus} />}
    {data && write.error && <p role="alert" className="text-[var(--rose-ink)]">{write.error}</p>}
    {data && <>
      {data.items.length === 0 && !cursor && <p className="text-[var(--soft)]">{t('Обращений пока нет')}</p>}
      <ul className="space-y-2">
        {data.items.map(item => <li key={item.id}>
          <Link to={`${ownerUrl}/${item.id}`} className="press card-s block p-3">
            <span className="block break-words font-semibold">{item.subject}</span>
            <span className="text-xs text-[var(--soft)]">{number(item.id)} · {t(statusLabels[item.status])}</span>
          </Link>
        </li>)}
      </ul>
      <PageButtons cursor={cursor} next={data.nextCursor} go={setCursor} />
    </>}
  </div>
}

export function StaffSupport() {
  const { caseId } = useParams<{ caseId: string }>()
  const { key, page, signIn } = usePrivateReadSession(caseId ?? 'staff-support-list')
  const screen = caseId ? <CaseDetail key={key} caseId={caseId} staff /> : <StaffQueue key={key} />
  return <div ref={page}>
    {isAuthorized() ? screen : <SupportSignIn fallback={caseId ? staffUrl : '/admin'}
      title={caseId ? 'Обращение в поддержку' : 'Очередь поддержки'} focusRef={signIn} />}
  </div>
}

function StaffQueue() {
  const nav = useNavigate(), capture = useLegacyActionScope('staff-support-list')
  const location = useLocation()
  const cursor = typeof location.state?.supportCursor === 'string' ? location.state.supportCursor : null
  const previousRow = typeof location.state?.supportRow === 'string' ? location.state.supportRow : null
  const focusedEntry = useRef<string | null>(null)
  const q = useApi(() => getStaffSupportQueue(cursor, capture()), [cursor, capture])
  const { region, online, checking, data, keepFocus, refresh } = usePrivateRead(q)
  const write = useCaseWrite(capture, refresh, keepFocus)

  useEffect(() => {
    if (!data || !previousRow || focusedEntry.current === location.key || !region.current) return
    focusedEntry.current = location.key
    const action = Array.from(region.current.querySelectorAll<HTMLElement>('[data-support-queue-action]'))
      .find(node => node.dataset.supportQueueAction === previousRow)
    const target = action ?? region.current
    target.focus()
  }, [data, location.key, previousRow, region])

  function rememberRow(caseId: string) {
    nav(staffUrl, { replace: true, state: { supportCursor: cursor, supportRow: caseId } })
  }

  return <div className="pb-24">
    <TopBar back title={t('Очередь поддержки')} fallback="/admin" />
    <div ref={region} role="region" aria-label={t('Очередь поддержки')} tabIndex={-1}
      className={`px-5 mt-3 space-y-3 text-sm ${focus}`}>
      <ReadStatus q={q} online={online} checking={checking} keepFocus={keepFocus} />
      {data && write.error && <p role="alert" className="text-[var(--rose-ink)]">{write.error}</p>}
      {data && <>
        {data.items.length === 0 && <p className="text-[var(--soft)]">
          {t(cursor ? 'На этой странице больше нет обращений' : 'В очереди пока нет обращений')}
        </p>}
        <ul className="space-y-2">
          {data.items.map(item => <li key={item.id} className="card-s p-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <strong>{number(item.id)}</strong>
              <p className="text-xs text-[var(--soft)]">{dateLabel(item.createdAt)} · {t(statusLabels[item.status === 'open' && item.assignedToMe ? 'in_progress' : item.status])}</p>
            </div>
            {item.assignedToMe ? <Link className={`${secondary} inline-flex items-center`} to={`${staffUrl}/${item.id}`}
              state={{ fromSupportQueue: item.id }} data-support-queue-action={item.id}
              onClick={event => {
                if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) rememberRow(item.id)
              }} aria-label={`${t('Открыть обращение')} ${number(item.id)}`}>{t('Открыть обращение')}</Link>
              : <button type="button" className={primary} disabled={write.busy} data-support-queue-action={item.id}
                aria-label={`${t('Взять обращение')} ${number(item.id)}`}
                onClick={() => void write.run([item.id, 'claim'], options => commandSupportCase(item.id, { action: 'claim' }, options),
                  id => {
                    rememberRow(id)
                    nav(`${staffUrl}/${id}`, { state: { fromSupportQueue: id } })
                  })}>{t('Взять обращение')}</button>}
          </li>)}
        </ul>
        <PageButtons cursor={cursor} next={data.nextCursor}
          go={supportCursor => nav(staffUrl, { replace: true, state: { supportCursor } })} />
      </>}
    </div>
  </div>
}

export function SupportCaseScreen() {
  const { caseId = '' } = useParams<{ caseId: string }>()
  return <OwnerCase key={caseId} caseId={caseId} />
}

function OwnerCase({ caseId }: { caseId: string }) {
  const { key, page, signIn } = usePrivateReadSession(caseId)
  const location = useLocation(), nav = useNavigate()
  const owner = offlineScope(accessTokenForWs())?.userId
  const readingPoint = location.state?.supportReadingPoint
  const saved = readPrivateReturn(readingPoint)
  const lastMessage = saved?.section === 'support' && saved.id === caseId ? saved.supportMessageId : undefined
  const destination = readPrivateReturn(location.state)
  const resumeMessage = destination?.section === 'support' && destination.id === caseId ? destination.supportMessageId : undefined
  const remember = useCallback((id: string) => {
    if (!owner || offlineScope(accessTokenForWs())?.userId !== owner || (lastMessage === id && readingPoint?.owner === owner)) return
    const point = privateReturnState(location.pathname, id)
    if (!point?.supportMessageId) return
    // App replaces the authenticated subtree when a session ends. The history
    // entry survives with just the case, local owner key and message position.
    nav({ pathname: location.pathname, search: location.search, hash: location.hash }, {
      replace: true, preventScrollReset: true, state: { ...location.state, supportReadingPoint: { ...point, owner } },
    })
  }, [lastMessage, location, nav, owner, readingPoint?.owner])
  return <div ref={page}>
    {isAuthorized() ? <CaseDetail key={key} caseId={caseId} staff={false} resumeMessage={resumeMessage} onReadMessage={remember} />
      : <SupportSignIn title="Обращение в поддержку" fallback="/support" focusRef={signIn} supportMessageId={lastMessage ?? resumeMessage} />}
  </div>
}

function CaseHistory({ item, onReadMessage }: { item: SupportDetail; onReadMessage?: (id: string) => void }) {
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    if (!onReadMessage || !list.current || typeof IntersectionObserver !== 'function') return
    const observer = new IntersectionObserver(entries => {
      if (document.visibilityState === 'hidden') return
      const last = entries.filter(entry => entry.isIntersecting && list.current?.contains(entry.target))
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top).at(-1)
      const id = (last?.target as HTMLElement | undefined)?.dataset.supportMessage
      if (id) onReadMessage(id)
    })
    list.current.querySelectorAll('[data-support-message]').forEach(node => observer.observe(node))
    return () => observer.disconnect()
  }, [item.history, onReadMessage])
  return <article className="card-s p-4 space-y-3">
    <p className="text-xs text-[var(--soft)]">{number(item.id)} · {t(statusLabels[item.status])}</p>
    <h2 className="break-words text-base font-semibold">{item.subject}</h2>
    <ol ref={list} className="space-y-3">
      {item.history.map(event => <li key={event.id} className={`border-t border-[var(--line)] pt-2 ${focus}`}
        data-support-message={onReadMessage && event.message ? event.id : undefined}
        tabIndex={onReadMessage && event.message ? -1 : undefined}>
        <p className="font-semibold">{t(eventLabels[event.kind])}</p>
        <time dateTime={event.createdAt} className="text-xs text-[var(--soft)]">{dateLabel(event.createdAt)}</time>
        {event.message && <p className="mt-1 whitespace-pre-wrap break-words">{event.message}</p>}
      </li>)}
    </ol>
  </article>
}

function CaseDetail({ caseId, staff, resumeMessage, onReadMessage }: {
  caseId: string; staff: boolean; resumeMessage?: string; onReadMessage?: (id: string) => void
}) {
  const nav = useNavigate(), capture = useLegacyActionScope(JSON.stringify([staff, caseId]))
  const location = useLocation()
  const q = useApi(() => (staff ? getStaffSupportCase : getSupportCase)(caseId, capture()), [staff, caseId, capture])
  const { region, online, checking, data: item, keepFocus, refresh } = usePrivateRead(q)
  const write = useCaseWrite(capture, refresh, keepFocus)
  const assigned = staff && item?.status === 'in_progress' ? item : null
  const assignmentId = assigned?.history.filter(event => event.kind === 'assigned').at(-1)?.id
  const resumed = useRef<string | undefined>(undefined)
  const readMessage = useCallback((id: string) => {
    if (!resumeMessage || resumed.current === resumeMessage) onReadMessage?.(id)
  }, [onReadMessage, resumeMessage])

  useEffect(() => {
    if (!resumeMessage || item?.id !== caseId || resumed.current === resumeMessage) return
    const frame = requestAnimationFrame(() => {
      resumed.current = resumeMessage
      if (document.activeElement !== document.body) return
      const target = region.current?.querySelector<HTMLElement>(`[data-support-message="${resumeMessage}"]`)
      target?.focus({ preventScroll: true })
      target?.scrollIntoView?.({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [caseId, item, region, resumeMessage])

  useEffect(() => {
    if (!staff) return
    if (q.failure && [401, 403, 404].includes(q.failure.status)) forgetSupportAnswer(caseId)
    else if (item) forgetSupportAnswer(caseId, assignmentId)
  }, [staff, caseId, item, assignmentId, q.failure])

  function command(input: SupportCommand) {
    void write.run(input, options => commandSupportCase(caseId, input, options), () => {
      forgetSupportAnswer(caseId)
      if (input.action !== 'release') refresh()
      else if (location.state?.fromSupportQueue === caseId) nav(-1)
      else nav(staffUrl, { replace: true })
    })
  }

  return <div className="pb-24">
    <TopBar back wrapTitle title={t('Обращение в поддержку')} fallback={staff ? staffUrl : '/support'} />
    <div ref={region} role="region" aria-label={t('Обращение в поддержку')} tabIndex={-1}
      className={`px-5 mt-3 space-y-3 text-sm ${focus}`}>
      <ReadStatus q={q} online={online} checking={checking} keepFocus={keepFocus} />
      <div className="space-y-3 empty:hidden">
        {item && <CaseHistory item={item} onReadMessage={onReadMessage ? readMessage : undefined} />}
        {assigned?.weddingId && <Link className={secondary + ' inline-flex items-center'}
          to={`/admin/wedding?${new URLSearchParams({ caseId, weddingId: assigned.weddingId })}`}>
          {t('Открыть карточку свадьбы')}
        </Link>}
        {assigned && <SupportAnswer key={assignmentId ?? caseId} caseId={caseId}
          assignmentId={assignmentId} busy={write.busy} command={command} />}
      </div>
      {item && write.error && <p role="alert" className="text-[var(--rose-ink)]">{write.error}</p>}
    </div>
  </div>
}

function SupportAnswer({ caseId, assignmentId, busy, command }: {
  caseId: string; assignmentId?: string; busy: boolean; command: (input: SupportCommand) => void
}) {
  const [answer, setAnswer] = useState(() => assignmentId ? readSupportAnswer(caseId, assignmentId) : '')
  const hasDraft = answer.trim().length > 0
  const release = () => command({ action: 'release' })

  return <form className="card-s p-4 space-y-3" onSubmit={event => {
    event.preventDefault()
    if (!busy && hasDraft) command({ action: 'resolve', message: answer.trim() })
  }}>
    <label className="block font-semibold">{t('Ответ пользователю')}
      <textarea rows={4} className={inputClass} maxLength={4000} required disabled={busy}
        value={answer} onChange={event => {
          const value = event.target.value
          setAnswer(value)
          if (assignmentId) saveSupportAnswer(caseId, assignmentId, value)
        }} />
    </label>
    {hasDraft && assignmentId && <p className="text-xs text-[var(--soft)]">{t('Черновик сохранён в открытой вкладке.')}</p>}
    <div className="flex flex-col gap-2 sm:flex-row">
      <button type="submit" className={primary} disabled={busy || !hasDraft}>{t('Закрыть с ответом')}</button>
      {hasDraft ? <AlertDialog>
        <AlertDialogTrigger asChild>
          <button type="button" className={secondary} disabled={busy}>{t('Вернуть в очередь')}</button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogTitle>{t('Вернуть обращение в очередь?')}</AlertDialogTitle>
          <AlertDialogDescription>{t('Черновик ответа будет удалён, когда обращение вернётся в очередь.')}</AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('Отмена')}</AlertDialogCancel>
            <AlertDialogAction className={primary} onClick={release}>{t('Вернуть и удалить черновик')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog> : <button type="button" className={secondary} disabled={busy} onClick={release}>{t('Вернуть в очередь')}</button>}
    </div>
  </form>
}
