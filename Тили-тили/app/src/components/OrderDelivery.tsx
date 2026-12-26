import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { SafeDealPanel } from '@/components/SafeDealPanel'
import { ApiError, newIdempotencyKey } from '@/lib/api/client'
import { appendOrderDelivery, getOrderDelivery, type OrderDeliveryWrite } from '@/lib/api/orders'
import { checkDeliveryFile, downloadDeliveryFile, removeDeliveryFile, uploadDeliveryFile } from '@/lib/api/orderDeliveryFiles'
import type { MediaActionOptions, MediaProgress } from '@/lib/api/media'
import { explainError, useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { formatWeddingDate } from '@/lib/weddingDate'
import { deliveryMaterialHref } from '@/lib/deliveryMaterialHref'

const labels = {
  submitted: 'Результат сдан',
  changes_requested: 'Запрошены правки',
  accepted: 'Результат принят',
} as const
const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]'
const fileAction = `press card-s min-h-11 max-w-full whitespace-normal break-words [overflow-wrap:anywhere] px-3 py-2 disabled:opacity-50 ${focus}`
const field = `block w-full min-w-0 rounded-xl border p-2 ${focus}`
const action = `press grad min-h-11 max-w-full whitespace-normal break-words [overflow-wrap:anywhere] px-4 py-2 rounded-full text-[var(--on-grad)] disabled:opacity-50 aria-disabled:opacity-50 ${focus}`

function DeliveryMaterialLink({ value }: { value: string | null | undefined }) {
  const href = deliveryMaterialHref(value)
  return href ? <a className={`underline ${focus}`} href={href} target="_blank" rel="noreferrer noopener">
    {t('Открыть материалы')}</a> : null
}

type DeliveryProps = {
  dealId: string
  initiallyOpen?: boolean
  onChanged?: (() => void) | undefined
  claimPaymentReturn?: (() => boolean) | undefined
}

export function OrderDelivery(props: DeliveryProps) {
  const key = useLegacySessionKey(props.dealId)
  return <OrderDeliveryDisclosure key={key} {...props} />
}

function OrderDeliveryDisclosure({ dealId, initiallyOpen, onChanged, claimPaymentReturn }: DeliveryProps) {
  const [open, setOpen] = useState(!!initiallyOpen || !!claimPaymentReturn)
  const sectionId = useId()
  return (
    <section className="card-s p-4 mt-3">
      <button type="button" className={`press w-full text-left font-semibold text-sm ${focus}`} aria-expanded={open}
        aria-controls={sectionId} onClick={() => setOpen(value => !value)}>{t('Материалы по сделке')}</button>
      <div id={sectionId}>{open && <OrderDeliveryDetails dealId={dealId} onChanged={onChanged} claimPaymentReturn={claimPaymentReturn} />}</div>
    </section>
  )
}

function OrderDeliveryDetails({ dealId, onChanged, claimPaymentReturn }: DeliveryProps) {
  const capture = useLegacyActionScope(`order-delivery:${dealId}`)
  const q = useApi(() => getOrderDelivery(dealId, { assertCurrent: capture().assertCurrent }), [dealId, capture])
  const { reload } = q
  const [summary, setSummary] = useState('')
  const [link, setLink] = useState('')
  const [dueOn, setDueOn] = useState('')
  const [comment, setComment] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<MediaProgress | null>(null)
  const operation = useRef<{ controller: AbortController; download: boolean } | null>(null)
  const region = useRef<HTMLDivElement>(null)
  const details = useRef<HTMLDivElement>(null)
  const retainFocus = useCallback(() => {
    if (details.current?.contains(document.activeElement)) region.current?.focus()
  }, [])
  const stopDownload = useCallback(() => {
    if (!operation.current?.download) return
    operation.current.controller.abort()
    operation.current = null
    setBusy(false)
  }, [])
  useEffect(() => {
    const offline = () => { retainFocus(); stopDownload() }
    window.addEventListener('offline', offline)
    return () => { window.removeEventListener('offline', offline); operation.current?.controller.abort() }
  }, [retainFocus, stopDownload])
  const refresh = useCallback(() => { retainFocus(); reload() }, [reload, retainFocus])
  const recheck = useCallback(() => {
    stopDownload()
    if (navigator.onLine) refresh()
  }, [refresh, stopDownload])
  const online = useLiveAccess(recheck)
  const intent = useRef<{ payload: string; key: string } | null>(null)
  const delivery: NonNullable<typeof q.data> | null =
    online && ready(q) && !q.refreshing ? q.data : null
  const canSubmit = delivery?.available && delivery.safeDealActions?.canSubmit !== false
  const canReview = delivery?.available && delivery.safeDealActions?.canReview !== false
  const head = delivery?.steps[0]
  const disabled = busy || delivery === null

  async function run(action: (options: MediaActionOptions) => Promise<void>, mode?: 'refresh' | 'download') {
    if (!navigator.onLine || disabled || operation.current) return
    const session = capture(), controller = new AbortController()
    const assertCurrent = () => { session.assertCurrent(); controller.signal.throwIfAborted() }
    const current = () => session.isCurrent() && !controller.signal.aborted
    if (!current()) return
    operation.current = { controller, download: mode === 'download' }
    setBusy(true)
    setError(null)
    try {
      await action({ assertCurrent, signal: controller.signal })
    } catch (reason) {
      if (!current()) return
      setError(explainError(reason))
      if (mode !== 'refresh' && reason instanceof ApiError && [403, 404, 409, 410].includes(reason.status)) refresh()
    } finally {
      if (operation.current?.controller === controller) operation.current = null
      if (current()) {
        if (mode === 'refresh') refresh()
        setBusy(false)
        setProgress(null)
      }
    }
  }

  function send(body: OrderDeliveryWrite) {
    if (body.kind === 'submitted' ? !canSubmit : !canReview) return
    void run(async options => {
      const payload = JSON.stringify(body)
      if (intent.current?.payload !== payload) intent.current = { payload, key: newIdempotencyKey() }
      await appendOrderDelivery(dealId, body, intent.current.key, options)
      options.assertCurrent()
      intent.current = null
      if (body.kind === 'submitted') { setSummary(''); setLink(''); setDueOn('') }
      if (body.kind === 'changes_requested') setComment('')
      refresh()
      onChanged?.()
    })
  }

  const readyFileIds = delivery?.drafts.filter(file => file.state === 'ready').map(file => file.uploadId) ?? []
  const unchecked = (delivery?.drafts.length ?? 0) > readyFileIds.length

  return (
    <div ref={region} role="region" aria-label={t('Материалы по сделке')} tabIndex={-1}
      className={`mt-3 space-y-3 text-sm ${focus}`}>
      {online ? <AsyncState q={q} forbiddenText={q.forbiddenText} />
        : <p role="status">{t('Нет связи с сервером')}</p>}
      {online && q.refreshing && <p role="status">{t('Обновляем…')}</p>}
      <p role="status" className="sr-only">{busy && !progress ? t('Обновляем…') : head && t(labels[head.kind])}</p>
      {delivery && <div ref={details} className="space-y-3">
        {delivery.safeDealEnabled === true && (
          <SafeDealPanel dealId={dealId} claimPaymentReturn={claimPaymentReturn} onPhaseChanged={refresh} />
        )}
        {delivery.steps.length === 0 && <p>{t('Результат ещё не сдан.')}</p>}
        {delivery.steps.length > 0 && <ol className="space-y-2">
          {delivery.steps.map(step => <li key={step.revision} className="rounded-xl border border-[var(--line)] p-3">
            <p className="font-semibold">{t(labels[step.kind])}</p>
            {step.summary && <p className="break-words whitespace-pre-wrap">{step.summary}</p>}
            {step.dueOn && <p>{t('Срок сдачи')} · {formatWeddingDate(step.dueOn)}</p>}
            <DeliveryMaterialLink value={step.materialUrl} />
            {step.files.length > 0 && <ul className="mt-2 flex flex-wrap gap-2">
              {step.files.map((file, index) => <li key={file.uploadId}>
                <button type="button" className={fileAction} disabled={disabled}
                  onClick={() => void run(async options => {
                    const blob = await downloadDeliveryFile({ dealId, uploadId: file.uploadId }, options)
                    options.assertCurrent()
                    const href = URL.createObjectURL(blob)
                    const anchor = document.createElement('a')
                    anchor.href = href
                    anchor.download = `material-${index + 1}.${file.contentType === 'application/pdf' ? 'pdf' : 'webp'}`
                    document.body.appendChild(anchor)
                    try { anchor.click() } finally { anchor.remove(); setTimeout(() => URL.revokeObjectURL(href), 1000) }
                  }, 'download')}>{t('Скачать файл')} {index + 1} · {file.contentType === 'application/pdf' ? 'PDF' : 'WebP'}</button>
              </li>)}
            </ul>}
            {step.comment && <p className="break-words whitespace-pre-wrap">{step.comment}</p>}
            <time className="block text-xs text-[var(--soft)]" dateTime={step.createdAt}>{formatWeddingDate(step.createdAt.slice(0, 10))}</time>
          </li>)}
        </ol>}
        {canSubmit && delivery.actorRole === 'vendor' && (!head || head.kind === 'changes_requested') && (
          <form className="space-y-2" onSubmit={event => {
            event.preventDefault()
            if (!unchecked) send({ kind: 'submitted', expectedRevision: delivery.revision, summary,
              ...(link.trim() ? { materialUrl: link.trim() } : {}), dueOn, fileIds: readyFileIds })
          }}>
            <fieldset disabled={disabled} className="space-y-2">
              <label className="block">{t('Описание результата')}
                <textarea className={field} required maxLength={1000} value={summary} onChange={event => setSummary(event.target.value)} />
              </label>
              <label className="block">{t('Ссылка на материалы')}
                <input className={field} type="url" required={readyFileIds.length === 0}
                  maxLength={2048} value={link} onChange={event => setLink(event.target.value)} />
              </label>
              <label className="block">{t('Срок сдачи')}
                <input className={field} type="date" required value={dueOn} onChange={event => setDueOn(event.target.value)} />
              </label>
              {delivery.drafts.length > 0 && <ul className="space-y-2">
                {delivery.drafts.map((file, index) => <li className="flex flex-wrap items-center gap-2" key={file.uploadId}>
                  <span>{file.contentType === 'application/pdf' ? 'PDF' : t('Изображение')} {index + 1} · {t(file.state === 'ready'
                    ? 'Файл проверен' : file.state === 'failed' ? 'Файл не прошёл проверку' : 'Файл ожидает проверки')}</span>
                  {file.retryable && <button type="button" className={fileAction} disabled={!delivery.uploadEnabled}
                    onClick={() => void run(async options => {
                      setProgress('scanning')
                      await checkDeliveryFile({ dealId, uploadId: file.uploadId }, options)
                    }, 'refresh')}>{t('Повторить проверку')}</button>}
                  <button type="button" className={fileAction} onClick={() => void run(async options => {
                    await removeDeliveryFile({ dealId, uploadId: file.uploadId }, options)
                  }, 'refresh')}>{t('Убрать файл из черновика')}</button>
                </li>)}
              </ul>}
              {readyFileIds.length > 0 && <p className="text-xs text-[var(--soft)]">{t('Проверенные файлы хранятся в черновике 24 часа.')}</p>}
              {delivery.uploadEnabled && delivery.drafts.length < 5 && <label className="block">
                {t('Добавить PDF или изображение до 10 МиБ')}
                <input className={`block w-full min-w-0 min-h-11 file:min-h-11 ${focus}`} type="file" accept="application/pdf,.pdf,image/jpeg,image/png,image/webp"
                  onChange={event => {
                    const file = event.currentTarget.files?.[0]
                    event.currentTarget.value = ''
                    if (file) void run(options => uploadDeliveryFile(dealId, delivery.revision + 1, file,
                      newIdempotencyKey(), { ...options, onProgress: setProgress }), 'refresh')
                  }} />
              </label>}
              {!delivery.uploadEnabled && <p>{t('Загрузка файлов пока не подключена')}</p>}
            </fieldset>
            <button className={action} type="submit" disabled={unchecked} aria-disabled={busy}>{t('Сдать результат')}</button>
          </form>
        )}
        {canReview && delivery.actorRole === 'couple' && head?.kind === 'submitted' && (
          <div className="space-y-2">
            <p>{t('Открытие ссылки не означает приёмку.')}</p>
            <button className={action} type="button" aria-disabled={busy}
              onClick={() => send({ kind: 'accepted', expectedRevision: head.revision })}>{t('Принять результат')}</button>
            <form className="space-y-2" onSubmit={event => {
              event.preventDefault()
              send({ kind: 'changes_requested', expectedRevision: head.revision, comment })
            }}>
              <label className="block">{t('Что нужно исправить')}
                <textarea className={field} required maxLength={1000} value={comment} disabled={disabled}
                  onChange={event => setComment(event.target.value)} />
              </label>
              <button className={`${fileAction} aria-disabled:opacity-50`} type="submit" aria-disabled={busy}>{t('Запросить правки')}</button>
            </form>
          </div>
        )}
      </div>}
      {delivery && progress && <p role="status">{t(progress === 'uploading' ? 'Загружаем файл…' : 'Проверяем файл…')}</p>}
      {delivery && error && <p role="alert" className="text-[var(--rose-ink)]">{error}</p>}
    </div>
  )
}
