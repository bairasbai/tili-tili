import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError } from '@/lib/api/client'
import { explainError } from '@/lib/api/useApi'
import { getI18nLang, key, t } from '@/lib/i18n'

export type ChatMessageEditInput = { text: string; expectedRevision: number; editKey: string }

export type ChatMessageEditResult = {
  id: string
  text: string
  revision: number
  editedAt: string | null
  editableUntil: string | null
}

type Props = {
  message: ChatMessageEditResult
  maxLength: number
  onSave?: (input: ChatMessageEditInput) => Promise<ChatMessageEditResult>
  onRefresh?: () => void | Promise<void>
  recovery?: ChatMessageEditInput
  onRecoveryChange?: (input: ChatMessageEditInput | null, finishedAttempt?: ChatMessageEditInput) => void
}

type Draft = { text: string; expectedRevision: number }
const revisionChanged = key('Сообщение уже изменилось. Откройте актуальный текст')
const editWindowClosed = key('Сообщение можно изменить в течение 24 часов после отправки')
const control = 'min-h-8 rounded-lg px-2 text-xs font-medium hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[currentColor] disabled:opacity-50 disabled:no-underline'

export function ChatMessageEditedMark({ editedAt }: { editedAt: string | null | undefined }) {
  if (!editedAt) return null
  const time = new Date(editedAt).toLocaleTimeString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', {
    hour: '2-digit', minute: '2-digit',
  })
  return <span>{t('Изменено:')} <time dateTime={editedAt}>{time}</time></span>
}

export function ChatMessageEdit(props: Props) {
  return <MessageEditor key={props.message.id} {...props} />
}

function MessageEditor({ message, maxLength, onSave, onRefresh, recovery, onRecoveryChange }: Props) {
  const fieldId = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const returnFocus = useRef(false)
  const inFlight = useRef(false)
  const attempt = useRef<ChatMessageEditInput | null>(recovery ?? null)
  const [now, setNow] = useState(() => Date.now())
  const [draft, setDraft] = useState<Draft | null>(recovery ?? null)
  const [busy, setBusy] = useState<'saving' | 'refreshing' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState<ChatMessageEditInput | null>(recovery ?? null)
  const [serverWindowClosed, setServerWindowClosed] = useState(false)

  const deadline = message.editableUntil ? Date.parse(message.editableUntil) : NaN
  const windowClosed = serverWindowClosed || !(deadline > now)
  const canEdit = !!onSave && !windowClosed
  const editing = draft !== null && !!onSave
  const newer = draft !== null && message.revision > draft.expectedRevision
  const stale = conflict || newer
  const text = draft?.text.trim() ?? ''
  const canSave = canEdit && !stale && text.length > 0 && text.length <= maxLength && text !== message.text
  const pendingCheck = unconfirmed?.text === text && unconfirmed.expectedRevision === draft?.expectedRevision
    ? unconfirmed : null

  useEffect(() => {
    if (!canEdit) return
    const remaining = Math.max(0, deadline - Date.now())
    const timer = setTimeout(() => setNow(Date.now()), Math.min(remaining, 2_147_483_647))
    return () => clearTimeout(timer)
  }, [canEdit, deadline, now])

  useLayoutEffect(() => {
    if (editing) field.current?.focus({ preventScroll: true })
    else if (returnFocus.current) {
      (trigger.current ?? root.current)?.focus({ preventScroll: true })
      returnFocus.current = false
    }
  }, [editing])

  function open() {
    if (Date.now() >= deadline) {
      setNow(Date.now())
      return
    }
    setError(null)
    setConflict(false)
    setDraft({ text: message.text, expectedRevision: message.revision })
  }

  function close(finishedAttempt = attempt.current ?? undefined) {
    returnFocus.current = true
    setUnconfirmed(null)
    onRecoveryChange?.(null, finishedAttempt)
    setDraft(null)
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || !canSave || inFlight.current) return
    if (Date.now() >= deadline) {
      setNow(Date.now())
      return
    }

    const previous = attempt.current
    const input = previous?.text === text && previous.expectedRevision === draft.expectedRevision
      ? previous
      : { text, expectedRevision: draft.expectedRevision, editKey: globalThis.crypto.randomUUID() }
    void submit(input)
  }

  async function submit(input: ChatMessageEditInput) {
    if (!onSave || inFlight.current) return
    inFlight.current = true
    // Retransmissions share an edit key, but an older response must not clear the newer request.
    const submitted = { ...input }
    attempt.current = submitted
    onRecoveryChange?.(submitted)
    setBusy('saving')
    setError(null)
    try {
      const saved = await onSave(submitted)
      if (saved.id !== message.id || saved.revision <= submitted.expectedRevision) {
        setUnconfirmed(submitted)
        setError(t('Что-то пошло не так'))
        return
      }
      attempt.current = null
      close(submitted)
    } catch (failure) {
      const receiptUnknown = failure instanceof ApiError ? failure.isDown
        : failure instanceof DOMException && failure.name === 'AbortError'
      setUnconfirmed(receiptUnknown ? submitted : null)
      if (!receiptUnknown) onRecoveryChange?.(null, submitted)
      if (failure instanceof ApiError && failure.status === 409 && failure.code === 'message_revision_changed') {
        setConflict(true)
      } else if (failure instanceof ApiError && failure.status === 409 && failure.code === 'message_edit_window_closed') {
        setServerWindowClosed(true)
      } else {
        setError(explainError(failure))
      }
    } finally {
      inFlight.current = false
      setBusy(null)
    }
  }

  async function refresh() {
    if (!onRefresh || inFlight.current) return
    inFlight.current = true
    setBusy('refreshing')
    setError(null)
    try {
      await onRefresh()
    } catch (failure) {
      setError(explainError(failure))
    } finally {
      inFlight.current = false
      setBusy(null)
    }
  }

  function acceptLatest() {
    if (!draft || !newer || inFlight.current) return
    setDraft({ ...draft, expectedRevision: message.revision })
    setUnconfirmed(null)
    onRecoveryChange?.(null, attempt.current ?? undefined)
    setConflict(false)
    setError(null)
    field.current?.focus({ preventScroll: true })
  }

  return (
    <div ref={root} tabIndex={-1}>
      {editing && draft ? (
        <form aria-label={t('Редактировать сообщение')} aria-busy={busy !== null}
          className="mt-2 w-full min-w-0 space-y-2 rounded-xl bg-[var(--card)] p-3 text-[var(--ink)]" onSubmit={save}
          onKeyDown={event => {
            if (event.key !== 'Escape' || inFlight.current) return
            event.stopPropagation()
            close()
          }}>
          <label className="block text-xs font-medium" htmlFor={fieldId}>{t('Сообщение')}</label>
          <textarea ref={field} id={fieldId} rows={3} maxLength={maxLength} readOnly={busy !== null || windowClosed}
            className="block w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] p-2 text-sm focus-visible:outline-2 focus-visible:outline-[var(--rose)]"
            value={draft.text} onChange={event => {
              const value = event.target.value
              if (value.trim() !== text && unconfirmed) {
                setUnconfirmed(null)
                onRecoveryChange?.(null, unconfirmed)
              }
              setDraft({ ...draft, text: value })
            }} />
          {windowClosed && <p role="status" className="text-xs">{t(editWindowClosed)}</p>}
          {stale && !pendingCheck && <p role="alert" className="text-xs text-[var(--rose-ink)]">{t(revisionChanged)}</p>}
          {newer && <p className="whitespace-pre-wrap break-words text-xs"><strong>{t('Текущая версия:')}</strong> {message.text}</p>}
          {error && <p role="alert" className="text-xs text-[var(--rose-ink)]">{error}</p>}
          <div className="flex flex-wrap gap-1">
            <button type="submit" className={control} disabled={!canSave} aria-disabled={busy !== null}>
              {busy === 'saving' ? t('Сохраняем…') : t('Сохранить')}
            </button>
            {pendingCheck && (
              <button type="button" className={control} aria-disabled={busy !== null} onClick={() => void submit(pendingCheck)}>
                {t('Проверить сохранение')}
              </button>
            )}
            {stale && !newer && !pendingCheck && onRefresh && (
              <button type="button" className={control} aria-disabled={busy !== null} onClick={() => void refresh()}>
                {t('Обновить')}
              </button>
            )}
            {newer && canEdit && !pendingCheck && (
              <button type="button" className={control} aria-disabled={busy !== null} onClick={acceptLatest}>
                {t('Продолжить редактирование')}
              </button>
            )}
            <button type="button" className={control} aria-disabled={busy !== null}
              onClick={() => { if (!inFlight.current) close() }}>
              {t('Отмена')}
            </button>
          </div>
        </form>
      ) : canEdit && (
        <button ref={trigger} type="button" className={control} aria-label={t('Редактировать сообщение')} onClick={open}>
          {t('Редактировать')}
        </button>
      )}
    </div>
  )
}
