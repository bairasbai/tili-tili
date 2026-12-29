import { useId, useRef, useState } from 'react'
import { AsyncState } from '@/components/AsyncState'
import { CoupleReviewFields } from '@/components/CoupleReviewFields'
import { getDealReviewEligibility, sendCoupleReview } from '@/lib/api/reviews'
import { explainError, useApi } from '@/lib/api/useApi'
import { getI18nLang, t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { usePrivateRead } from '@/lib/usePrivateRead'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'

type Props = { weddingId: string; dealId: string; vendorId: string; vendorName: string }

const primary = 'press min-h-[52px] rounded-[6px] border border-[#AD656E] bg-[var(--burgundy-action)] px-5 font-semibold text-[var(--burgundy-action-paper-ink)] enabled:hover:bg-[var(--burgundy-action-hover)] disabled:border-[var(--line)] disabled:bg-[var(--track)] disabled:text-[var(--track-ink)]'
const secondary = 'press card-s min-h-11 rounded-[6px] px-4 text-sm font-semibold disabled:opacity-50'

export function DealReview(props: Props) {
  const scope = useLegacySessionKey(JSON.stringify([props.weddingId, props.dealId, props.vendorId]))
  return <DealReviewView key={scope} {...props} />
}

function DealReviewView({ weddingId, dealId, vendorId, vendorName }: Props) {
  const capture = useLegacyActionScope(dealId, weddingId)
  const q = useApi(() => getDealReviewEligibility(dealId, capture().assertCurrent), [dealId, capture])
  const { data, online, checking, refresh } = usePrivateRead(q)
  const [open, setOpen] = useState(false)
  const [stars, setStars] = useState(0)
  const [text, setText] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sending = useRef(false)
  const { triggerRef, fieldRef, fallbackRef } = useInlineFormFocus<HTMLButtonElement>(open, dealId)
  const headingId = useId()
  const available = data?.status === 'available'
  const reviewed = sent || data?.status === 'already_reviewed'
  const deadline = data?.deadline ? new Date(data.deadline).toLocaleString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU',
    { dateStyle: 'medium', timeStyle: 'short' }) : null

  async function submit() {
    if (!available || sending.current || !stars || !text.trim()) return
    const action = capture()
    if (!action.isCurrent()) return
    sending.current = true
    setBusy(true)
    setError(null)
    try {
      await sendCoupleReview(vendorId, stars, text.trim(), { dealId, assertCurrent: action.assertCurrent })
      action.assertCurrent()
      setSent(true)
      setOpen(false)
    } catch (failure) {
      if (action.isCurrent()) {
        setError(explainError(failure))
        setOpen(false)
        refresh()
      }
    } finally {
      sending.current = false
      if (action.isCurrent()) setBusy(false)
    }
  }

  if (q.forbidden || (q.failure && [401, 403, 404].includes(q.failure.status))) return null
  return <section ref={fallbackRef} tabIndex={-1} aria-labelledby={headingId} className="card p-4 space-y-3">
    <h2 id={headingId} className="font-serif-d text-xl">{t('Отзыв об исполнителе')}</h2>
    {!online ? <p role="status" className="text-sm text-[var(--soft)]">{t('Нет связи с сервером')}</p>
      : checking ? <p role="status" className="text-sm text-[var(--soft)]">{t('Проверяем доступ…')}</p>
        : <AsyncState q={{ ...q, reload: refresh }} />}
    {error && !reviewed && <p role="alert" className="text-sm text-[var(--rose-ink)]">{error}</p>}
    {reviewed && <p role="status" className="text-sm">{t(sent ? 'Отзыв отправлен' : 'По этому заказу уже оставлен отзыв.')}</p>}
    {data?.status === 'expired' && <p className="text-sm text-[var(--soft)]">
      {t('Окно для отзыва закрылось') + (deadline ? ' · ' + deadline : '')}
    </p>}
    {data?.status === 'unavailable' && !error && <p className="text-sm text-[var(--soft)]">
      {t('По этому заказу сейчас нельзя оставить отзыв.')}
    </p>}
    {available && !reviewed && deadline && <p className="text-sm text-[var(--soft)]">{t('Отзыв принимается до')} {deadline}</p>}
    <button type="button" ref={triggerRef} hidden={open || !available || reviewed}
      className={primary} onClick={() => setOpen(true)}>{t('Оставить отзыв')}</button>
    {open && <form aria-labelledby={headingId} className="space-y-4" onSubmit={event => {
      event.preventDefault()
      void submit()
    }} onKeyDown={event => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        setOpen(false)
      }
    }}>
      <p className="text-sm text-[var(--soft)]">{vendorName}</p>
      {available ? <CoupleReviewFields firstStar={fieldRef} stars={stars} text={text} busy={busy}
        setStars={setStars} setText={setText} />
        : <p role="status" className="text-sm text-[var(--soft)]">
          {t(checking || q.loading ? 'Проверяем доступ…' : 'По этому заказу сейчас нельзя оставить отзыв.')}
        </p>}
      <div className="flex flex-col gap-2 sm:flex-row">
        <button type="submit" className={primary} disabled={!available || busy || !stars || !text.trim()}>
          {t(busy ? 'Отправляем…' : 'Отправить отзыв')}
        </button>
        <button type="button" className={secondary} disabled={busy} onClick={() => setOpen(false)}>{t('Отмена')}</button>
      </div>
    </form>}
  </section>
}
