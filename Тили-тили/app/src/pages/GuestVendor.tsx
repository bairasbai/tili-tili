import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { Send } from 'lucide-react'
import { ApiError, newIdempotencyKey } from '@/lib/api/client'
import { useApi, explainError } from '@/lib/api/useApi'
import { ErrorState } from '@/components/AsyncState'
import { ChatMessageEdit, ChatMessageEditedMark, type ChatMessageEditInput } from '@/components/ChatMessageEdit'
import { OfflineProgramView, ProgramReader } from '@/components/ProgramReader'
import { useExternalProgramNamespace, useProgramOnline } from '@/lib/offlineProgramHooks'
import {
  acknowledgeExternalProgram, editGuestVendorMessage, getExternalProgram, getGuestVendor,
  getGuestVendorMessageRevisions, getGuestVendorMessages, postGuestVendorMessage,
} from '@/lib/api/guestVendor'
import { mergeChatMessageRevisions, preferChatMessageRevision } from '@/lib/chatMessageRevision'
import { formatWeddingDate } from '@/lib/weddingDate'
import { t } from '@/lib/i18n'

/*
 * Кабинет гостя-подрядчика (SB-01, ERR-0272, R-272, review-016).
 *
 * Пара приглашает уже знакомого им подрядчика в свой слот отдельной ссылкой
 * (`Wedding.tsx`, карточка «Пригласить в приложение» → `POST …/external/invite`,
 * `slots.ts:534`): «по ссылке он зайдёт как гость-подрядчик — без регистрации
 * в каталоге: увидит дату, тайминг и чат с вами». Экран повторяет паттерн
 * гостевых поверхностей (`Invite.tsx` / `GuestDayChat`): токен только из URL, никогда не
 * сохраняется в `localStorage` — у подрядчика нет аккаунта, и это не его
 * устройство, а рабочий телефон, с которого он мог заходить и как гость на
 * другую свадьбу. Ни гостей, ни бюджета, ни остальной команды, ни денег на
 * этом экране нет (контракт их не отдаёт).
 */

type GuestVendorPage = Awaited<ReturnType<typeof getGuestVendor>>

type PageResult = { token: string; tick: number; page: GuestVendorPage | null; error: unknown }

/** Загрузка кабинета: 410 — ссылка мертва (полный экран, ничего больше), остальное — обычный отказ с «Повторить». */
function useGuestVendorPage(token: string, onRefused: (error: ApiError) => void) {
  const [result, setResult] = useState<PageResult | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    getGuestVendor(token, controller.signal)
      .then(p => { if (!controller.signal.aborted) setResult({ token, tick, page: (p ?? null) as GuestVendorPage | null, error: null }) })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (isLinkRefusal(error)) onRefused(error)
        setResult({ token, tick, page: null, error })
      })
    return () => controller.abort()
  }, [token, tick, onRefused])

  const reload = useCallback(() => setTick(n => n + 1), [])
  /* Ответ устаревшего токена (маршрут сменился без размонтирования — не
     бывает при `:token` в пути, но проверка дешёвая и на месте, как в
     `Invite.tsx`'s `useRsvpPage`) на экран не попадает. */
  const current = result?.token === token && result.tick === tick ? result : null
  const page = current?.page ?? null
  const error: unknown = current?.error ?? null
  return { page, loading: current === null, error, reload }
}

export default function GuestVendor() {
  const { token = '' } = useParams<{ token: string }>()
  return <GuestVendorSession key={token} token={token} />
}

function GuestVendorSession({ token }: { token: string }) {
  const composer = useGuestVendorComposer(token)
  const { discard } = composer
  const online = useProgramOnline()
  const scope = useExternalProgramNamespace(token)
  const [refusal, setRefusal] = useState<ApiError | null>(null)
  const onRefused = useCallback((error: ApiError) => {
    discard()
    setRefusal(error)
  }, [discard])

  if (refusal?.status === 410) return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      <div role="alert">
        <h1 className="font-serif-d text-[26px]">{t('Ссылка истекла или отозвана')}</h1>
        <p className="text-sm mt-3 text-[var(--ink2)]">{t('Попросите пару прислать новую ссылку.')}</p>
      </div>
    </div>
  )
  if (scope.pending) return <p className="px-5 py-8 text-sm">{t('Загружаем…')}</p>
  if (!online) return (
    <div className="min-h-dvh px-5 pt-8 pb-16 max-w-[640px] mx-auto">
      <p role="alert" className="text-sm mb-3">{refusal ? explainError(refusal) : t('Нет связи с сервером')}</p>
      {!refusal && <OfflineProgramView namespace={scope.namespace} reload={() => {}} />}
    </div>
  )
  return <GuestVendorPageRead token={token} namespace={scope.namespace} composer={composer}
    refusal={refusal} onRefused={onRefused} clearRefusal={() => setRefusal(null)} />
}

function GuestVendorPageRead({ token, namespace, composer, refusal, onRefused, clearRefusal }: {
  token: string; namespace: string | null; composer: GuestVendorComposer;
  refusal: ApiError | null; onRefused: (error: ApiError) => void; clearRefusal: () => void
}) {
  const q = useGuestVendorPage(token, onRefused)
  const retry = () => { clearRefusal(); q.reload() }

  if (q.loading) return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      <p className="text-[13px] text-[var(--soft)]">{t('Загружаем…')}</p>
    </div>
  )


  if (!refusal && q.error instanceof ApiError && q.error.isDown) return <div className="min-h-dvh px-5 pt-8 pb-16 max-w-[640px] mx-auto"><OfflineProgramView namespace={namespace} reload={retry} reloadDisabled={false} /></div>

  if (refusal || q.error || !q.page) return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      <ErrorState error={explainError(refusal ?? q.error)} retry={retry} />
    </div>
  )

  return <GuestVendorView page={q.page} token={token} namespace={namespace} onRefused={onRefused} composer={composer} />
}

function GuestVendorView({ page, token, namespace, onRefused, composer }: {
  page: GuestVendorPage; token: string; namespace: string | null; onRefused: (error: ApiError) => void; composer: GuestVendorComposer
}) {
  const holdHours = page?.holdHours
  const service = page.slot?.label?.trim()
  const [live, setLive] = useState(false)
  const { suspend } = composer
  const changeLive = useCallback((ready: boolean) => {
    setLive(ready)
    if (!ready) suspend()
  }, [suspend])
  const { start: startProgramRead } = useLatestLinkRequest()
  const { start: startAcknowledgment, abort: abortAcknowledgment } = useLatestLinkRequest()

  return (
    <div className="min-h-dvh px-5 pt-8 pb-16 max-w-[640px] mx-auto break-words">
      <div className="text-center">
        {service && <p className="mb-2 text-sm text-[var(--soft)]">{t('Программа исполнителя')}</p>}
        <h1 className="font-serif-d text-[28px] leading-tight">{service || t('Программа исполнителя')}</h1>
        {/* Дата — только словами сервера: пока пара её не выбрала, число
            подрядчику никто не обещал (R-178). */}
        <p className="text-sm text-[var(--soft)] mt-2">
          {page?.weddingDate ? formatWeddingDate(page.weddingDate) : t('Пара ещё не выбрала дату')}
        </p>
        {/* Срок мягкой брони — справочно, как у сделки (план §18.3); показан
            только когда сервер прислал число (R-178), а не как «0 ч». */}
        {holdHours != null && (
          <p className="text-[11px] text-[var(--honey-deep)] mt-2">{t('мягкая бронь')} {holdHours} {t('ч')}</p>
        )}
      </div>

      <div className="mt-8"><ProgramReader namespace={namespace} read={() => {
        abortAcknowledgment()
        return getExternalProgram(token, startProgramRead())
      }}
        acknowledge={(proof, tag) => acknowledgeExternalProgram(token, proof, tag, startAcknowledgment())} onRefused={onRefused} onLiveChange={changeLive} /></div>
      {live && <GuestVendorChat token={token} onRefused={onRefused} composer={composer} />}
    </div>
  )
}

const isLinkRefusal = (error: unknown): error is ApiError =>
  error instanceof ApiError && [401, 403, 404, 410].includes(error.status)


function useLatestLinkRequest() {
  const request = useRef<AbortController | null>(null)
  const abort = useCallback(() => request.current?.abort(), [])
  useEffect(() => abort, [abort])
  const start = useCallback(() => {
    abort()
    const controller = new AbortController()
    request.current = controller
    return controller.signal
  }, [abort])
  return { start, abort }
}

const CHAT_RECEIPT_TIMEOUT_MS = 15_000
type ChatAttempt = { idempotencyKey: string; text: string }
type ChatRequest = { controller: AbortController; timer: ReturnType<typeof setTimeout> }

function useGuestVendorComposer(token: string) {
  const [draft, setDraftState] = useState('')
  const draftRef = useRef('')
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [historyVersion, setHistoryVersion] = useState(0)
  const [editAttempts, setEditAttempts] = useState<ReadonlyMap<string, ChatMessageEditInput>>(() => new Map())
  const rememberEdit = useCallback((id: string, input: ChatMessageEditInput | null, finishedAttempt?: ChatMessageEditInput) => {
    setEditAttempts(current => {
      const stored = current.get(id)
      if (stored === input || (!input && (!stored || stored !== finishedAttempt))) return current
      const next = new Map(current)
      if (input) next.set(id, input)
      else next.delete(id)
      return next
    })
  }, [])
  const pending = useRef<ChatAttempt | null>(null)
  const inFlight = useRef<ChatRequest | null>(null)
  const setDraft = useCallback((value: string) => {
    draftRef.current = value
    setDraftState(value)
  }, [])
  const cancelWaiting = useCallback(() => {
    const request = inFlight.current
    inFlight.current = null
    if (!request) return
    clearTimeout(request.timer)
    request.controller.abort()
  }, [])

  // The pending attempt lives only inside this invitation, even when its UI is offline.
  useEffect(() => cancelWaiting, [cancelWaiting])

  const discard = useCallback(() => {
    pending.current = null
    setEditAttempts(current => current.size ? new Map() : current)
    cancelWaiting()
    setDraft('')
    setStatus('idle')
    setError(null)
  }, [cancelWaiting, setDraft])

  const suspend = useCallback(() => {
    // Only an attempted delivery may need reconciliation after reconnect.
    const waiting = inFlight.current !== null
    cancelWaiting()
    if (waiting) {
      setStatus('idle')
      setError(t('Не удалось подтвердить отправку. Повторите попытку.'))
    }
    setDraft(pending.current?.text ?? '')
    if (!pending.current) {
      setStatus('idle')
      setError(null)
    }
  }, [cancelWaiting, setDraft])

  useEffect(() => {
    window.addEventListener('offline', suspend)
    return () => window.removeEventListener('offline', suspend)
  }, [suspend])

  const change = (value: string) => {
    setDraft(value)
    setStatus('idle')
    setError(null)
  }

  const send = (onRefused: (error: ApiError) => void) => void (async () => {
    const text = draftRef.current.trim()
    if (!text || !navigator.onLine || inFlight.current) return

    const attempt = pending.current?.text === text ? pending.current : { idempotencyKey: newIdempotencyKey(), text }
    pending.current = attempt
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CHAT_RECEIPT_TIMEOUT_MS)
    const request = { controller, timer }
    inFlight.current = request
    setStatus('sending')
    setError(null)
    try {
      const receipt = await postGuestVendorMessage(token, attempt.text, attempt.idempotencyKey, controller.signal)
      if (inFlight.current !== request) return
      const confirmsText = receipt?.text === attempt.text || (typeof receipt?.text === 'string' && (receipt?.revision ?? 0) > 0)
      if (!receipt?.id || !receipt.sentAt || receipt.mine !== true || !confirmsText) {
        setStatus('idle')
        setError(t('Не удалось подтвердить отправку. Повторите попытку.'))
        return
      }
      pending.current = null
      setDraft('')
      setStatus('sent')
      setHistoryVersion(version => version + 1)
    } catch (error) {
      if (inFlight.current !== request) return
      if (isLinkRefusal(error)) onRefused(error)
      if (inFlight.current !== request) return
      setStatus('idle')
      setError(error instanceof ApiError && error.isDown
        ? t('Не удалось подтвердить отправку. Повторите попытку.') : explainError(error))
    } finally {
      clearTimeout(timer)
      if (inFlight.current === request) inFlight.current = null
    }
  })()

  return { draft, status, error, historyVersion, change, send, discard, suspend, editAttempts, rememberEdit }
}

type GuestVendorComposer = ReturnType<typeof useGuestVendorComposer>

type VendorMessage = NonNullable<NonNullable<Awaited<ReturnType<typeof getGuestVendorMessages>>>['items']>[number]

/* Открытая внешняя ссылка обновляет хвост без WebSocket. */
function GuestVendorChat({ token, onRefused, composer }: {
  token: string; onRefused: (error: ApiError) => void; composer: GuestVendorComposer
}) {
  const { start: startRead } = useLatestLinkRequest()
  const q = useApi(() => getGuestVendorMessages(token, undefined, startRead()), [token, startRead])
  const { reload } = q
  const [knownEdits, setKnownEdits] = useState<VendorMessage[]>([])
  const receivedHistory = useRef(composer.historyVersion)
  const messageRequests = useRef(new Set<AbortController>())
  const abortMessages = useCallback(() => {
    for (const request of messageRequests.current) request.abort()
    messageRequests.current.clear()
  }, [])
  useLayoutEffect(() => abortMessages, [abortMessages])

  useEffect(() => {
    if (receivedHistory.current === composer.historyVersion) return
    receivedHistory.current = composer.historyVersion
    reload()
  }, [composer.historyVersion, reload])

  useEffect(() => {
    const refresh = () => { if (navigator.onLine && document.visibilityState !== 'hidden') reload() }
    const visibility = () => {
      if (document.visibilityState === 'hidden') abortMessages()
      else refresh()
    }
    const poll = window.setInterval(refresh, 30_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    window.addEventListener('offline', abortMessages)
    window.addEventListener('pagehide', abortMessages)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.clearInterval(poll)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', abortMessages)
      window.removeEventListener('pagehide', abortMessages)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [abortMessages, reload])

  const refusal = isLinkRefusal(q.failure) ? q.failure : null
  useEffect(() => {
    if (!refusal) return
    abortMessages()
    onRefused(refusal)
  }, [abortMessages, refusal, onRefused])
  if (refusal) return null

  const tail = q.data?.items ?? []
  const byId = new Map(knownEdits.map(item => [item.id, item]))
  const items = tail.map(item => {
    const saved = byId.get(item.id)
    return saved ? preferChatMessageRevision(saved, item) : item
  })
  const sending = composer.status === 'sending'
  const send = () => composer.send(onRefused)

  function remember(updates: VendorMessage[]) {
    const visibleIds = new Set(tail.map(item => item.id))
    setKnownEdits(current => mergeChatMessageRevisions(current.filter(item => visibleIds.has(item.id)), updates))
  }

  async function runMessageRequest<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (!navigator.onLine || document.visibilityState === 'hidden') {
      throw new ApiError('network', 0, 'network', 'Нет связи с сервером')
    }
    const request = new AbortController()
    messageRequests.current.add(request)
    try {
      const result = await action(request.signal)
      request.signal.throwIfAborted()
      return result
    } catch (error) {
      // A missing message does not invalidate an otherwise valid invitation.
      if (!request.signal.aborted && isLinkRefusal(error) && error.status !== 404) {
        abortMessages()
        onRefused(error)
      }
      throw error
    } finally {
      messageRequests.current.delete(request)
    }
  }

  async function edit(item: VendorMessage, id: string, body: ChatMessageEditInput) {
    const result = await runMessageRequest(signal => editGuestVendorMessage(token, id, body, signal))
    if (!result || result.id !== id) throw new Error('Invalid chat edit receipt')
    remember([{ ...item, ...result }])
    return result
  }

  async function refreshMessage(id: string) {
    const result = await runMessageRequest(signal => getGuestVendorMessageRevisions(token, [id], signal))
    remember(result?.items ?? [])
  }

  return (
    <section aria-label={t('Написать паре')} className="border-t border-[var(--line)] pt-5 mt-6">
      <p className="text-[11px] font-semibold">{t('Написать паре')}</p>
      {q.error ? (
        <p role="alert" className="text-[11.5px] mt-2 text-[var(--rose-ink)]">{q.error}</p>
      ) : (
        <div className="mt-3 space-y-2">
          {!q.loading && items.length === 0 && <p className="text-[11.5px] text-[var(--soft)]">{t('Сообщений пока нет')}</p>}
          {items.map(item => {
            const id = item.id
            if (!id) return null
            return (
              <div key={id} className="text-[12.5px]">
                {!item.mine && <span className="block text-[11.5px] text-[var(--soft)]">{item.senderId === null ? t('Подрядчик') : t('Пара')}</span>}
                <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{item.text}</p>
                {item.editedAt && (
                  <p className="text-[11.5px] text-[var(--soft)]"><ChatMessageEditedMark editedAt={item.editedAt} /></p>
                )}
                {item.mine && (
                  <ChatMessageEdit maxLength={4000}
                    message={{ id, text: item.text ?? '', revision: item.revision ?? 0, editedAt: item.editedAt ?? null, editableUntil: item.editableUntil ?? null }}
                    recovery={composer.editAttempts.get(id)}
                    onRecoveryChange={(input, finishedAttempt) => composer.rememberEdit(id, input, finishedAttempt)}
                    onSave={body => edit(item, id, body)} onRefresh={() => refreshMessage(id)} />
                )}
              </div>
            )
          })}
        </div>
      )}
      <p className="text-[11.5px] text-[var(--soft)] mt-3">{t('обновление раз в 30 секунд')}</p>
      <div className="flex gap-2.5 mt-3">
        <input value={composer.draft} readOnly={sending} onChange={e => composer.change(e.target.value)} onKeyDown={e => e.key === 'Enter' && !e.repeat && !sending && send()}
          aria-label={t('Сообщение…')} placeholder={t('Сообщение…')} className="flex-1 min-w-0 bg-[var(--card)] rounded-full px-5 h-[44px] text-[13px] placeholder:text-[var(--soft2)]" style={{ boxShadow: 'var(--shadow)' }} />
        <button disabled={sending || !composer.draft.trim()} onClick={send} aria-label={t('Отправить')}
          className="press w-[44px] h-[44px] rounded-full grad text-[var(--on-grad)] flex items-center justify-center shrink-0 disabled:opacity-40">
          <Send size={16} />
        </button>
      </div>
      <p aria-live="polite" aria-atomic="true" className={composer.status === 'idle' ? 'sr-only' : 'text-[11.5px] mt-2'}>
        {sending ? t('Отправляем…') : composer.status === 'sent' ? t('Сообщение отправлено') : ''}
      </p>
      {composer.error && <p role="alert" className="text-[11.5px] mt-2 text-[var(--rose-ink)]">{composer.error}</p>}
    </section>
  )
}
