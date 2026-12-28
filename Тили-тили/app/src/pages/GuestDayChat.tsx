import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { Link } from 'react-router'
import { ArrowDown, ChevronLeft, Send } from 'lucide-react'
import { AsyncState } from '@/components/AsyncState'
import { ChatMessageEdit, ChatMessageEditedMark, type ChatMessageEditInput } from '@/components/ChatMessageEdit'
import { ApiError } from '@/lib/api/client'
import { editGuestDayMessage, getGuestDayMessageRevisions, getGuestDayMessages, guestToken, postGuestDayMessage } from '@/lib/api/guest'
import { mergeChatMessageRevisions } from '@/lib/chatMessageRevision'
import { explainError, useApi } from '@/lib/api/useApi'
import { guestDayGeneration, guestDayIsCurrent, guestDayRefusal, refuseGuestDay, subscribeGuestDayChanges } from '@/lib/guestDayOffline'
import { getI18nLang, t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { cn } from '@/lib/utils'

type DayMessage = NonNullable<NonNullable<Awaited<ReturnType<typeof getGuestDayMessages>>>['items']>[number]
type ChatRead = ({ items: DayMessage[] } | { locked: string }) & { sequence: number }
type WriteBlock = { after: number; kind: 'locked' | 'denied'; message: string; unsent?: boolean }

const bySentAt = (a: DayMessage, b: DayMessage) =>
  (a.sentAt ?? '').localeCompare(b.sentAt ?? '') || (a.id ?? '').localeCompare(b.id ?? '')

function linkExpired(error: unknown): error is ApiError {
  return error instanceof ApiError && [401, 410].includes(error.status)
}

function accessRefused(error: unknown) {
  return error instanceof ApiError && [401, 403, 404, 410].includes(error.status)
}

export default function GuestDayChat() {
  const generation = useSyncExternalStore(subscribeGuestDayChanges, guestDayGeneration)
  const token = guestToken()
  const region = useRef<HTMLDivElement>(null)
  const keepFocus = useCallback(() => {
    const target = region.current
    if (target && document.activeElement !== target && target.contains(document.activeElement)) {
      target.focus({ preventScroll: true })
    }
  }, [])

  if (!token) return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      <p className="font-serif-d text-[22px]">{t('Нужна ссылка из приглашения')}</p>
    </div>
  )

  return (
    <div className="h-dvh flex flex-col">
      <div className="glass-tab border-t-0 border-b px-4 pt-4 pb-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 z-10">
        <Link to="/invite" replace className="press min-h-11 flex items-center gap-1 text-sm font-semibold">
          <ChevronLeft size={17} aria-hidden="true" />{t('К приглашению')}
        </Link>
        <h1 className="text-base font-semibold">{t('Чат дня свадьбы')}</h1>
        <span className="w-full text-xs text-[var(--soft)]">{t('обновление раз в 30 секунд')}</span>
      </div>
      <div ref={region} role="region" aria-label={t('Чат дня свадьбы')} tabIndex={-1} className="flex-1 min-h-0 flex flex-col">
        {linkExpired(guestDayRefusal(token))
          ? <p role="alert" className="text-center text-[12.5px] text-[var(--soft)] px-6 mt-6">{t('Ссылка недействительна')}</p>
          : <GuestConversation key={generation} token={token} generation={generation} keepFocus={keepFocus} />}
      </div>
    </div>
  )
}

function GuestConversation({ token, generation, keepFocus }: { token: string; generation: number; keepFocus: () => void }) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [writeBlock, setWriteBlock] = useState<WriteBlock | null>(null)
  const [posted, setPosted] = useState<DayMessage[]>([])
  const postedRef = useRef<DayMessage[]>([])
  const readRequest = useRef<AbortController | null>(null)
  const messageRequests = useRef(new Set<AbortController>())
  const sendingRef = useRef(false)
  const remember = useCallback((items: DayMessage[]) => {
    if (!items.length) return
    postedRef.current = mergeChatMessageRevisions(postedRef.current, items)
    setPosted(postedRef.current)
  }, [])
  const forgetPosted = useCallback(() => {
    postedRef.current = []
    setPosted([])
  }, [])
  const abortRequests = useCallback(() => {
    readRequest.current?.abort()
    for (const request of messageRequests.current) request.abort()
    messageRequests.current.clear()
  }, [])
  const alive = useRef(false)
  const current = useCallback(() => alive.current && guestDayIsCurrent(token, generation), [token, generation])
  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false; abortRequests() }
  }, [abortRequests])

  const readSequence = useRef(0)
  const q = useApi<ChatRead | null>(async () => {
    if (!navigator.onLine || document.visibilityState === 'hidden') return null
    const sequence = ++readSequence.current
    readRequest.current?.abort()
    const request = new AbortController()
    readRequest.current = request
    try {
      const result = await getGuestDayMessages(token)
      request.signal.throwIfAborted()
      const items = result?.items ?? []
      const tailIds = new Set(items.map(item => item.id))
      const olderIds = postedRef.current.flatMap(item => item.id && !tailIds.has(item.id) ? [item.id] : [])
      const older: DayMessage[] = []
      for (let start = 0; start < olderIds.length; start += 100) {
        const page = await getGuestDayMessageRevisions(token, olderIds.slice(start, start + 100), request.signal)
        older.push(...(page?.items ?? []))
      }
      request.signal.throwIfAborted()
      if (sequence === readSequence.current && current()) {
        const postedIds = new Set(postedRef.current.map(item => item.id))
        remember([...items, ...older].filter(item => postedIds.has(item.id)))
      }
      return { items, sequence }
    } catch (error) {
      if (sequence === readSequence.current && current() && !request.signal.aborted) keepFocus()
      if (error instanceof ApiError && error.status === 423) return { locked: t(error.message), sequence }
      throw error
    } finally {
      if (readRequest.current === request) readRequest.current = null
    }
  }, [current, keepFocus, remember, token])
  const { reload } = q
  const [suspended, setSuspended] = useState(() => document.visibilityState === 'hidden')
  const [checking, setChecking] = useState(false)
  const recheckPending = useRef(false)
  const recheckAccess = useCallback((replacePending = false) => {
    if (!navigator.onLine || document.visibilityState === 'hidden') {
      if (replacePending) reload()
      return
    }
    if (recheckPending.current && !replacePending) return
    recheckPending.current = true
    keepFocus()
    setSuspended(false)
    setChecking(true)
    reload()
  }, [keepFocus, reload])
  const recheck = useCallback(() => recheckAccess(), [recheckAccess])
  const online = useLiveAccess(recheck, true)

  useEffect(() => {
    const suspend = () => {
      keepFocus()
      abortRequests()
      recheckPending.current = false
      // The document may be frozen immediately after pagehide.
      flushSync(() => setSuspended(true))
    }
    const visibility = () => { if (document.visibilityState === 'hidden') suspend() }
    window.addEventListener('offline', suspend)
    window.addEventListener('pagehide', suspend)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('offline', suspend)
      window.removeEventListener('pagehide', suspend)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [abortRequests, keepFocus])

  useLayoutEffect(() => {
    if (q.loading || q.refreshing) return
    recheckPending.current = false
    setChecking(false)
  }, [q.loading, q.refreshing, q.data, q.error, q.failure])

  useEffect(() => {
    if (q.data && !q.refreshing) {
      const { sequence } = q.data
      setWriteBlock(block => block && sequence > block.after ? null : block)
    }
  }, [q.data, q.refreshing])

  useEffect(() => {
    if (!accessRefused(q.failure) || !current()) return
    keepFocus()
    abortRequests()
    setText('')
    forgetPosted()
    if (linkExpired(q.failure)) refuseGuestDay(token, q.failure)
  }, [abortRequests, current, forgetPosted, keepFocus, q.failure, token])

  useEffect(() => {
    if (!online || suspended) return
    const poll = window.setInterval(() => {
      if (navigator.onLine && document.visibilityState !== 'hidden' && !recheckPending.current) reload()
    }, 30_000)
    return () => window.clearInterval(poll)
  }, [online, reload, suspended])

  const tail = q.data && 'items' in q.data ? q.data.items : null
  // A read started before the server refused the write cannot reopen the composer.
  const activeBlock = writeBlock && (!q.data || q.refreshing || q.data.sequence <= writeBlock.after) ? writeBlock : null
  const locked = activeBlock?.kind === 'locked' ? activeBlock.message
    : q.data && 'locked' in q.data ? q.data.locked : null
  const expired = linkExpired(q.failure)
  const visible = online && !suspended && !checking && !q.loading && activeBlock?.kind !== 'denied' && tail !== null
  const writable = visible && !locked
  const messages = visible
    ? mergeChatMessageRevisions(posted, tail).sort(bySentAt)
    : []
  const scrollRef = useRef<HTMLDivElement>(null)
  const lastId = messages.at(-1)?.id
  const [readingEarlier, setReadingEarlier] = useState(false)
  useLayoutEffect(() => {
    const target = scrollRef.current
    if (!lastId) setReadingEarlier(false)
    else if (target && !readingEarlier) target.scrollTop = target.scrollHeight
  }, [lastId, readingEarlier])

  function canWrite() {
    return writable && !recheckPending.current && navigator.onLine && document.visibilityState !== 'hidden' && current()
  }

  function refuseWrite(error: unknown, unsent = false) {
    if (linkExpired(error)) {
      keepFocus()
      abortRequests()
      refuseGuestDay(token, error)
    } else if (accessRefused(error)) {
      keepFocus()
      abortRequests()
      setWriteBlock({ kind: 'denied', after: readSequence.current, message: explainError(error) })
      setText('')
      forgetPosted()
      recheckAccess(true)
    } else if (error instanceof ApiError && error.status === 423) {
      keepFocus()
      abortRequests()
      setWriteBlock({ kind: 'locked', after: readSequence.current, message: t(error.message), unsent })
    } else return false
    return true
  }

  async function runMessageRequest<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (!canWrite()) throw new ApiError('http', 409, 'chat_rechecking', 'Проверяем доступ…')
    const request = new AbortController()
    messageRequests.current.add(request)
    try {
      const result = await action(request.signal)
      request.signal.throwIfAborted()
      if (!canWrite()) throw new DOMException('Chat access changed', 'AbortError')
      return result
    } catch (error) {
      if (current() && !request.signal.aborted) refuseWrite(error)
      throw error
    } finally {
      messageRequests.current.delete(request)
    }
  }

  async function edit(item: DayMessage, id: string, body: ChatMessageEditInput) {
    const result = await runMessageRequest(signal => editGuestDayMessage(token, id, body, signal))
    if (!result || result.id !== id) throw new Error('Invalid chat edit receipt')
    remember([{ ...item, ...result }])
    return result
  }

  async function refreshMessage(id: string) {
    const result = await runMessageRequest(signal => getGuestDayMessageRevisions(token, [id], signal))
    remember(result?.items ?? [])
  }

  async function send() {
    const body = text.trim()
    if (!body || !canWrite() || q.refreshing || sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    setErr(null)
    try {
      const message = await postGuestDayMessage(token, body)
      if (!current()) return
      if (message?.id) {
        setReadingEarlier(false)
        remember([message])
      }
      setText('')
    } catch (error) {
      if (!current()) return
      if (!refuseWrite(error, true)) setErr(explainError(error))
    } finally {
      sendingRef.current = false
      if (current()) setSending(false)
    }
  }

  const locale = getI18nLang() === 'en' ? 'en-GB' : 'ru-RU'
  return (
    <>
      <div ref={scrollRef} role="log" aria-label={t('Чат дня свадьбы')} tabIndex={0}
        onScroll={({ currentTarget: list }) => setReadingEarlier(list.scrollHeight - list.clientHeight - list.scrollTop > 8)}
        className="flex-1 overflow-y-auto px-4 py-4 space-y-2.5">
        {expired ? <p role="alert" className="text-center text-[12.5px] text-[var(--soft)] px-6 mt-6">{t('Ссылка недействительна')}</p>
          : !online ? <p role="status" className="py-6 text-center text-[var(--soft)]">{t('Нет связи с сервером')}</p>
          : suspended || checking || q.loading ? <p role="status" className="py-6 text-center text-[var(--soft)]">{t('Проверяем доступ…')}</p>
          : !locked && <AsyncState q={{ ...q, reload: recheck }} forbiddenText={q.forbiddenText} />}
        {writable && !messages.length && <p className="text-center text-sm text-[var(--soft)] py-6">{t('Сообщений пока нет — напишите первым')}</p>}
        {messages.map(item => {
          const id = item.id
          if (!id) return null
          if (item.system === true) return (
            <div key={id} role="note" className="border-l-2 border-[var(--primary-action)] bg-[var(--card)] px-4 py-3">
              <p className="text-xs font-semibold">{t('Служебное сообщение')}</p>
              <p className="mt-1 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p>
            </div>
          )
          const mine = item.mine === true
          return (
            <div key={id} className={cn('flex fade-up', mine ? 'justify-end' : 'justify-start')}>
              <div className={cn('min-w-0 max-w-[78%] px-4 py-3 text-[13px] leading-relaxed',
                mine ? 'grad text-[var(--on-grad)] rounded-br-[6px]' : 'card rounded-bl-[6px] text-[var(--ink)]')}
                style={{ borderRadius: 18 }}>
                {!mine && <span className="block text-[11.5px] text-[var(--soft)] mb-1 [overflow-wrap:anywhere]">{item.guestName ?? t('Команда')}</span>}
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p>
                <span className={cn('block text-[11.5px] mt-1 text-right break-words [overflow-wrap:anywhere]', mine ? 'text-[var(--on-grad)]' : 'text-[var(--soft)]')}>
                  {item.sentAt ? new Date(item.sentAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : ''}
                  {item.editedAt && <> · <ChatMessageEditedMark editedAt={item.editedAt} /></>}
                </span>
                {mine && writable && (
                  <ChatMessageEdit maxLength={2000}
                    message={{ id, text: item.text ?? '', revision: item.revision ?? 0, editedAt: item.editedAt ?? null, editableUntil: item.editableUntil ?? null }}
                    onSave={body => edit(item, id, body)} onRefresh={() => refreshMessage(id)} />
                )}
              </div>
            </div>
          )
        })}
      </div>

      {lastId && readingEarlier && (
        <button type="button" className="press self-center min-h-11 px-4 flex items-center gap-2 text-sm font-semibold"
          onClick={() => {
            scrollRef.current?.focus({ preventScroll: true })
            setReadingEarlier(false)
          }}>
          <ArrowDown size={16} aria-hidden="true" />{t('К последним')}
        </button>
      )}
      {online && !suspended && !checking && (activeBlock?.kind === 'denied' || err) && (
        <p role="alert" className="px-5 pb-2 text-[12px] text-[var(--rose-ink)]">{activeBlock?.kind === 'denied' ? activeBlock.message : err}</p>
      )}
      {online && !suspended && !checking && locked && (
        <div role={activeBlock?.unsent ? 'alert' : 'status'} className="glass-tab border-t-0 border-b-0 px-5 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] text-center text-sm leading-relaxed">
          <p>{locked}</p>
          {activeBlock?.unsent && <p className="font-semibold">{t('Сообщение не отправлено.')}</p>}
        </div>
      )}
      {writable && (
        <div className="glass-tab border-t-0 border-b-0 px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] flex gap-2.5">
          <input value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void send() }}
            readOnly={sending}
            aria-label={t('Сообщение…')} placeholder={t('Сообщение…')} className="flex-1 min-w-0 bg-[var(--card)] rounded-full px-5 h-[48px] text-[13.5px] placeholder:text-[var(--soft2)]" style={{ boxShadow: 'var(--shadow)' }} />
          <button disabled={sending || !text.trim()} aria-disabled={q.refreshing || undefined} onClick={() => void send()}
            className="press w-[48px] h-[48px] rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] flex items-center justify-center shrink-0 disabled:opacity-40 aria-disabled:opacity-40"
            aria-label={t('Отправить')}><Send size={17} /></button>
        </div>
      )}
    </>
  )
}
