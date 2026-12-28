import { useId, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { OfferPriceEditor } from '@/components/OfferPriceBreakdown'
import { ApiError, newIdempotencyKey } from '@/lib/api/client'
import type { components } from '@/lib/api/schema'
import { explainError } from '@/lib/api/useApi'
import { sendVendorOffer, type VendorOfferInput, type VendorOfferRequest } from '@/lib/api/vendor'
import { t } from '@/lib/i18n'
import { fmt, parsePaymentRubles, paymentRubles } from '@/lib/money'
import { comparisonTermsDraft, normalizeComparisonTerms, OFFER_COMPARISON_FIELDS } from '@/lib/offerComparisonTerms'
import { normalizePriceComponentDraft, PRICE_COMPONENT_KINDS, PRICE_COMPONENT_LABELS, priceComponentDraft, type PriceComponentDraft } from '@/lib/offerPriceComponents'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'
import { useLegacyActionScope } from '@/lib/useLegacyActionScope'
import { cn } from '@/lib/utils'
import { formatWeddingDate } from '@/lib/weddingDate'

type VendorPackage = components['schemas']['VendorPackage']
type SentAnswer = NonNullable<VendorOfferRequest['offer']>
type OfferChanges = Extract<VendorOfferInput, { changes: object }>['changes']
type OfferDraft = {
  mode: 'package' | 'custom' | 'decline'
  packageId: string
  title: string
  includes: string | string[]
  packagePrice: string
  customPrice: string | null
  message: string
  validUntil: string
  quotedTerms: ReturnType<typeof comparisonTermsDraft>
  quotedPricing: PriceComponentDraft
}
type Submission = { ok: true; body: VendorOfferInput } | { ok: false; error: string }

const snapshotPackage = 'snapshot'
const replyFocusStyle = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]'
const includesFieldStyle = 'w-full min-h-20 rounded-[14px] bg-[var(--bg)] px-3 py-2.5 text-[12px] resize-y'

function restoreDraft(request: VendorOfferRequest, firstPackage?: VendorPackage): OfferDraft {
  const answer = request.offer
  const offer = answer?.kind === 'offer' ? answer : undefined
  const hasSnapshot = offer && (request.offerHasPackageSnapshot ?? (offer.packageId !== null))
  const mode = answer?.kind === 'decline' ? 'decline'
    : hasSnapshot || (!answer && firstPackage) ? 'package' : 'custom'
  const catalogPrice = firstPackage?.price ? paymentRubles(firstPackage.price.amount) : ''
  const sentPrice = offer ? paymentRubles(offer.price.amount) : null
  const items = offer?.includes ?? []
  const includes = items.some(item => /[\r\n]/.test(item)) ? items : items.join('\n')
  return {
    mode,
    packageId: hasSnapshot ? snapshotPackage : firstPackage?.id ?? '',
    title: offer?.title ?? '',
    includes,
    packagePrice: hasSnapshot ? sentPrice ?? catalogPrice : catalogPrice,
    customPrice: sentPrice,
    message: answer?.message ?? '',
    validUntil: offer?.validUntil ?? '',
    quotedTerms: comparisonTermsDraft(offer?.comparisonTerms),
    quotedPricing: priceComponentDraft(offer?.priceBreakdown?.components),
  }
}

function vendorOfferSubmission(draft: OfferDraft, initial: OfferDraft, base?: SentAnswer): Submission {
  const { mode, packageId, title, includes, packagePrice, customPrice, message, validUntil, quotedTerms, quotedPricing } = draft
  const version = { baseOfferId: base?.id ?? null }
  const noChanges = { ok: false, error: t('В ответе нет изменений') } as const
  if (mode === 'decline') {
    if (!message.trim()) return { ok: false, error: t('Напишите причину отказа') }
    if (base?.kind === 'decline' && (message === initial.message || message.trim() === initial.message)) return noChanges
    return { ok: true, body: { kind: 'decline', message: message.trim(), ...version } }
  }

  const amount = parsePaymentRubles(mode === 'package' ? packagePrice : customPrice ?? packagePrice)
  if (amount === null) return { ok: false, error: t('Введите цену больше нуля') }
  const money = { amount, currency: 'RUB' } as const
  const original = base?.kind === 'offer' && mode === initial.mode && (mode === 'custom' || packageId === snapshotPackage)
    ? base : undefined
  const priceChanged = !original || amount !== original.price.amount
  const pricingChanged = !original || JSON.stringify(quotedPricing) !== JSON.stringify(initial.quotedPricing)
  const termsChanged = !original || OFFER_COMPARISON_FIELDS.some(({ name }) => quotedTerms[name] !== initial.quotedTerms[name])
  const changes: OfferChanges = {}
  if (priceChanged) changes.price = money
  if (priceChanged || pricingChanged) {
    const pricing = normalizePriceComponentDraft(amount, quotedPricing)
    if (!pricing.ok) return pricing
    if (pricingChanged && (original || pricing.components.length)) changes.priceComponents = pricing.components
  }
  if (termsChanged) {
    const normalized = normalizeComparisonTerms(quotedTerms)
    if (!normalized.ok) {
      const field = OFFER_COMPARISON_FIELDS.find(item => item.name === normalized.field)!
      return { ok: false, error: `${t(field.label)}: ${t(normalized.message)}` }
    }
    if (original || normalized.terms !== null) changes.comparisonTerms = normalized.terms
  }

  if (original) {
    if (message !== initial.message && message.trim() !== initial.message) changes.message = message.trim()
    if (validUntil !== initial.validUntil) changes.validUntil = validUntil || null
    if (mode === 'custom' && (title !== initial.title || includes !== initial.includes)) {
      const parts = includes === initial.includes ? original.includes : offerItems(includes)
      if (!title.trim() || !parts.length) return { ok: false, error: t('Заполните название и состав предложения') }
      if (title !== initial.title && title.trim() !== initial.title) changes.title = title.trim()
      if (includes !== initial.includes && JSON.stringify(parts) !== JSON.stringify(original.includes)) changes.includes = parts
    }
    return Object.keys(changes).length ? { ok: true, body: { kind: 'offer', baseOfferId: original.id, changes } } : noChanges
  }

  const body = {
    kind: 'offer' as const, price: money, ...version,
    ...(changes.priceComponents && { priceComponents: changes.priceComponents }),
    ...(changes.comparisonTerms && { comparisonTerms: changes.comparisonTerms }),
    ...(message.trim() && { message: message.trim() }),
    ...(validUntil && { validUntil }),
  }
  if (mode === 'package') {
    if (!packageId) return { ok: false, error: t('Выберите пакет') }
    return { ok: true, body: { ...body, packageId } }
  }
  const parts = offerItems(includes)
  if (!title.trim() || !parts.length) return { ok: false, error: t('Заполните название и состав предложения') }
  return { ok: true, body: { ...body, title: title.trim(), includes: parts } }
}

function offerItems(includes: OfferDraft['includes']) {
  const items = typeof includes === 'string' ? includes.split('\n') : includes
  return items.map(item => item.trim()).filter(Boolean)
}

function OfferItemsEditor({ items, onChange }: { items: string[]; onChange: (items: string[]) => void }) {
  const fields = useRef<HTMLFieldSetElement>(null)
  const nextFocus = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (nextFocus.current === null) return
    fields.current?.querySelectorAll('textarea')[nextFocus.current]?.focus()
    nextFocus.current = null
  }, [items])
  return (
    <fieldset ref={fields} className="space-y-2 text-[11px] min-w-0">
      <legend className="font-semibold">{t('Состав предложения')}</legend>
      {items.map((item, index) => (
        <div key={index}>
          <label className="block">
            <span className="block mb-1">{t('Пункт состава {number}').replace('{number}', String(index + 1))}</span>
            <textarea value={item} className={includesFieldStyle}
              onChange={event => onChange(items.map((part, at) => index === at ? event.target.value : part))} />
          </label>
          {items.length > 1 && <button type="button" className={cn('press text-[var(--rose-deep)] underline', replyFocusStyle)}
            aria-label={t('Удалить пункт {number}').replace('{number}', String(index + 1))} onClick={() => {
              nextFocus.current = Math.min(index, items.length - 2)
              onChange(items.filter((_, at) => at !== index))
            }}>{t('Удалить')}</button>}
        </div>
      ))}
      <button type="button" disabled={items.length >= 40} className={cn('press font-semibold text-[var(--rose-deep)] disabled:opacity-40', replyFocusStyle)}
        onClick={() => { nextFocus.current = items.length; onChange([...items, '']) }}>{t('Добавить пункт')}</button>
    </fieldset>
  )
}

type OfferRevision = {
  key: string
  request: VendorOfferRequest
  packages: VendorPackage[]
}
type RetainedOfferDraft = { origin: OfferRevision; value: OfferDraft }
type EditorActions = {
  refreshing: boolean
  onReload: () => void
  onReplyFocus: () => void
}

export function VendorOfferEditor({ request, packages, ...actions }: EditorActions & Omit<OfferRevision, 'key'>) {
  const [retained, setRetained] = useState<RetainedOfferDraft | null>(null)
  const latest = { key: JSON.stringify([request, packages]), request, packages }
  return <OfferRevisionEditor key={retained?.origin.key ?? latest.key} latest={latest} retained={retained} setRetained={setRetained} {...actions} />
}

function OfferRevisionEditor({ latest, retained, setRetained, refreshing, onReload, onReplyFocus }: EditorActions & {
  latest: OfferRevision
  retained: RetainedOfferDraft | null
  setRetained: Dispatch<SetStateAction<RetainedOfferDraft | null>>
}) {
  const origin = retained?.origin ?? latest
  const { request, packages } = origin
  const initial = restoreDraft(request, packages[0])
  const draft = retained?.value ?? initial
  const { mode, packageId, title, includes, message, validUntil, quotedTerms, quotedPricing } = draft
  const price = mode === 'package' ? draft.packagePrice : draft.customPrice ?? draft.packagePrice
  const snapshot = initial.packageId === snapshotPackage && request.offer?.kind === 'offer' ? request.offer : null
  const [open, setOpen] = useState(retained !== null)
  const [openedByUser, setOpenedByUser] = useState(false)
  const replyFocus = useInlineFormFocus<HTMLButtonElement>(open && openedByUser)
  const conditionsHintId = useId()
  const [submitting, setSubmitting] = useState(false)
  const busyRef = useRef(false)
  const sendButton = useRef<HTMLButtonElement>(null)
  const reloadButton = useRef<HTMLButtonElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState({ observed: latest.key, conflict: false })
  if (revision.observed !== latest.key) setRevision({ observed: latest.key, conflict: true })
  const superseded = revision.conflict || origin.key !== latest.key
  const busy = submitting && !superseded
  const visibleError = superseded ? t('Ответ уже изменён. Перечитайте последнюю версию перед сохранением.') : error
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null)
  const submission = vendorOfferSubmission(draft, initial, request.offer)
  const offerBody = submission.ok && submission.body.kind === 'offer' && !superseded ? submission.body : null
  const previousOffer = request.offer?.kind === 'offer' ? request.offer : undefined
  const previewPrice = offerBody && ('changes' in offerBody ? offerBody.changes.price ?? previousOffer?.price : offerBody.price)
  const eventDate = request.programEvent ? request.programEvent.date : request.weddingDate
  const unknownCharges = PRICE_COMPONENT_KINDS.filter(kind => {
    const component = quotedPricing[kind]
    return component?.status === 'unknown' || (component?.status === 'separate' &&
      (component.formula ? !component.formula.quantity.trim() || !component.formula.rate.trim() : !component.amount.trim()))
  }).map(kind => t(PRICE_COMPONENT_LABELS[kind]))
  const fingerprint = submission.ok ? JSON.stringify(submission.body) : null
  useLayoutEffect(() => {
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = null
  }, [fingerprint])
  const capture = useLegacyActionScope(JSON.stringify([latest.key, draft]))

  const update = (changes: Partial<OfferDraft>) => {
    busyRef.current = false
    setSubmitting(false)
    if (!superseded) setError(null)
    setRetained(current => {
      const value = { ...(current?.value ?? initial), ...changes }
      return !superseded && JSON.stringify(value) === JSON.stringify(initial) ? null : { origin, value }
    })
  }

  const choosePackage = (id: string) => {
    const selected = id === snapshotPackage ? snapshot : packages.find(item => item.id === id)
    update({ packageId: id, packagePrice: selected?.price ? paymentRubles(selected.price.amount) : '' })
  }

  const close = () => {
    attempt.current = null
    busyRef.current = false
    setSubmitting(false)
    setRetained(null)
    setError(null)
    setRevision({ observed: latest.key, conflict: false })
    setOpen(false)
  }

  const reload = () => {
    if (document.activeElement === reloadButton.current) onReplyFocus()
    close()
    onReload()
  }

  const submit = async () => {
    if (busyRef.current || refreshing || superseded) return
    if (!submission.ok) { setError(submission.error); return }
    const body = submission.body
    const bodyFingerprint = JSON.stringify(body)
    const action = capture()
    if (!action.isCurrent()) return
    if (!attempt.current || attempt.current.fingerprint !== bodyFingerprint) {
      attempt.current = { fingerprint: bodyFingerprint, key: newIdempotencyKey() }
    }
    busyRef.current = true
    setSubmitting(true)
    setError(null)
    try {
      await sendVendorOffer(request.id, body, attempt.current.key, { assertCurrent: action.assertCurrent })
      if (!action.isCurrent()) return
      if (document.activeElement === sendButton.current) onReplyFocus()
      close()
      onReload()
    } catch (cause) {
      if (!action.isCurrent()) return
      const conflict = cause instanceof ApiError && cause.status === 409 && cause.code === 'offer_superseded'
      setRevision({ observed: latest.key, conflict })
      setError(conflict ? null : explainError(cause))
    } finally {
      if (action.isCurrent()) { busyRef.current = false; setSubmitting(false) }
    }
  }

  if (!open) return (
    <button ref={replyFocus.triggerRef} type="button" onClick={() => { setOpenedByUser(true); setOpen(true) }} className={cn('press mt-3 text-[11px] font-bold text-[var(--rose-deep)]', replyFocusStyle)}>
      {request.offer ? t('Изменить ответ') : t('Ответить')}
    </button>
  )

  return (
    <div className="card-s rounded-[18px] p-3 mt-3 space-y-2.5">
      <div className="grid grid-cols-3 gap-1.5">
        {(['package', 'custom', 'decline'] as const).map(item => (
          <button
            ref={mode === item ? replyFocus.fieldRef : undefined}
            type="button"
            key={item}
            disabled={item === 'package' && !snapshot && packages.length === 0}
            aria-pressed={mode === item}
            onClick={() => { if (mode !== item) update({ mode: item }) }}
            className={cn('press min-h-11 min-w-0 px-1 py-2 rounded-full text-[11.5px] font-semibold break-words [overflow-wrap:anywhere] disabled:opacity-40', replyFocusStyle, mode === item ? 'grad text-[var(--on-grad)]' : 'bg-[var(--bg)] text-[var(--soft)]')}
          >{item === 'package' ? t('Пакет') : item === 'custom' ? t('Своё предложение') : t('Отказ')}</button>
        ))}
      </div>

      {mode === 'package' && <>
        <select value={packageId} onChange={event => choosePackage(event.target.value)} aria-label={t('Пакет')} className="w-full h-11 rounded-[14px] bg-[var(--bg)] px-3 text-[12px]">
          {snapshot && <option value={snapshotPackage}>{t('Отправленный пакет: {name}').replace('{name}', () => snapshot.title)}</option>}
          {packages.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        {snapshot && packageId === snapshotPackage && snapshot.includes.length > 0 && (
          <ul aria-label={t('Состав отправленного пакета')} className="list-disc ps-5 text-[11px] text-[var(--ink2)]">
            {snapshot.includes.map((item, index) => <li className="whitespace-pre-wrap break-words" key={index}>{item}</li>)}
          </ul>
        )}
      </>}
      {mode === 'custom' && (
        <>
          <input value={title} onChange={event => update({ title: event.target.value })} aria-label={t('Название предложения')} placeholder={t('Название предложения')} className="w-full h-11 rounded-[14px] bg-[var(--bg)] px-3 text-[12px]" />
          {typeof includes === 'string'
            ? <textarea value={includes} onChange={event => update({ includes: event.target.value })} aria-label={t('Что входит — по пункту в строке')} placeholder={t('Что входит — по пункту в строке')} className={includesFieldStyle} />
            : <OfferItemsEditor items={includes} onChange={items => update({ includes: items })} />}
        </>
      )}
      {mode !== 'decline' && (
        <div className="grid grid-cols-2 gap-2">
          <input value={price}
            onChange={event => update(mode === 'package' ? { packagePrice: event.target.value } : { customPrice: event.target.value })}
            inputMode="decimal" aria-label={t('Цена предложения, ₽')} placeholder={t('Цена, ₽')} className="min-w-0 w-full h-11 rounded-[14px] bg-[var(--bg)] px-3 text-[12px]" />
          <input type="date" value={validUntil} onChange={event => update({ validUntil: event.target.value })} aria-label={t('Действует до')} className="min-w-0 w-full h-11 rounded-[14px] bg-[var(--bg)] px-3 text-[11px]" />
        </div>
      )}
      {mode !== 'decline' && <OfferPriceEditor value={quotedPricing} onChange={value => update({ quotedPricing: value })} />}
      {mode !== 'decline' && <fieldset className="space-y-2.5 min-w-0">
        <legend className="text-[11px] font-semibold">{t('Условия предложения')}</legend>
        <p id={conditionsHintId} className="text-[11.5px] text-[var(--soft)]">{t('До 2000 символов на условие. Пустое поле означает, что условие неизвестно.')}</p>
        {OFFER_COMPARISON_FIELDS.map(({ name, label }) => <label key={name} className="block text-[11px] min-w-0">
          <span className="block mb-1 font-medium">{t(label)}</span>
          <textarea value={quotedTerms[name]} aria-describedby={conditionsHintId}
            onChange={event => update({ quotedTerms: { ...quotedTerms, [name]: event.target.value } })}
            className="w-full min-h-16 rounded-[14px] bg-[var(--bg)] px-3 py-2.5 text-[12px] resize-y" />
        </label>)}
      </fieldset>}
      <textarea
        value={message}
        onChange={event => update({ message: event.target.value })}
        aria-label={t(mode === 'decline' ? 'Причина отказа' : 'Сообщение паре (необязательно)')}
        placeholder={t(mode === 'decline' ? 'Причина отказа' : 'Сообщение паре (необязательно)')}
        className={cn('w-full min-h-20 rounded-[14px] bg-[var(--bg)] px-3 py-2.5 text-[12px] resize-y', replyFocusStyle)}
      />
      {mode !== 'decline' && <div className="space-y-1 text-xs text-[var(--soft)]">
        {previewPrice && <p className="break-words font-semibold [overflow-wrap:anywhere]">
          {[request.programEvent?.name, eventDate ? formatWeddingDate(eventDate) : t('Дата ещё не выбрана'),
            `${t('Цена предложения')}: ${fmt(previewPrice.amount)}`, validUntil ? `${t('Действует до')} ${formatWeddingDate(validUntil)}` : null]
            .filter(Boolean).join(' · ')}
        </p>}
        {!validUntil && <p>{t('Если срок не выбрать, предложение действует семь дней')}</p>}
        {unknownCharges.length > 0 && <p className="break-words">{t('Доплаты по составляющим пока не уточнены')}: {unknownCharges.join(' · ')}</p>}
      </div>}
      {visibleError && <p role="alert" className="text-[11px] text-[var(--rose-ink)]">{visibleError}</p>}
      {superseded && <button ref={reloadButton} type="button" disabled={refreshing} onClick={reload}
        className={cn('press text-left text-[11px] font-semibold text-[var(--rose-deep)] underline', replyFocusStyle)}>{t('Перечитать — несохранённые правки заменятся')}</button>}
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={event => {
          if (origin.key !== latest.key && document.activeElement === event.currentTarget) onReplyFocus()
          close()
        }} className="press flex-1 min-w-0 min-h-11 px-2 py-2 rounded-full bg-[var(--track)] text-[11.5px] font-semibold break-words [overflow-wrap:anywhere] disabled:opacity-50">{t('Отмена')}</button>
        <button ref={sendButton} type="button" aria-disabled={busy || superseded || refreshing} onClick={() => void submit()}
          className={cn('press flex-1 min-w-0 min-h-11 px-2 py-2 rounded-full bg-[var(--primary-action)] text-[var(--primary-action-ink)] text-[11.5px] font-semibold break-words [overflow-wrap:anywhere] aria-disabled:opacity-50', replyFocusStyle)}>{busy ? t('Отправляем…') : mode === 'decline' ? t('Отправить отказ') : t('Отправить предложение')}</button>
      </div>
    </div>
  )
}
