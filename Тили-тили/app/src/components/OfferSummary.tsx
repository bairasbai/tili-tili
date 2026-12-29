import { useOfferDay } from '@/lib/useOfferDay'
import type { OfferPublic, OfferRequest } from '@/lib/api/offers'
import { fmt } from '@/lib/money'
import { formatWeddingDate } from '@/lib/weddingDate'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { OfferComparisonTerms } from './OfferComparisonTerms'
import { OfferPriceBreakdownView } from './OfferPriceBreakdown'

function isFullOfferRequest(request: OfferRequest | OfferPublic): request is OfferRequest {
  return 'id' in request
}

function closeReason(reason: OfferRequest['closeReason']): string {
  if (reason === 'removed') return t('Запрос отозван')
  if (reason === 'booked_other') return t('Выбран другой исполнитель')
  if (reason === 'booked') return t('Предложение выбрано')
  if (reason === 'resource_agreement') return t('Предложение выбрано — согласуйте время и ресурсы')
  if (reason === 'wedding_cancelled') return t('Свадьба отменена')
  if (reason === 'date_changed') return t('Дата свадьбы изменилась')
  if (reason === 'vendor_erased') return t('Анкета подрядчика удалена')
  return t('Запрос закрыт')
}

/** Один и тот же честный показ ответа на месте, в анкете и в сравнении. */
export function OfferSummary({
  request,
  currentWeddingDate,
  weddingTz,
  timeZoneKnown = true,
  compact = false,
  showComparisonTerms = true,
  showRequestContext = true,
}: {
  request?: OfferRequest | OfferPublic
  /** `undefined` — экран не знает нынешнюю дату; `null` — дата снята. */
  currentWeddingDate?: string | null
  weddingTz?: string | null
  /** Explicit unknown event time zones do not inherit the legacy fallback. */
  timeZoneKnown?: boolean
  compact?: boolean
  showComparisonTerms?: boolean
  showRequestContext?: boolean
}) {
  const snapshot = request && isFullOfferRequest(request) ? request.programEvent : undefined
  const today = useOfferDay(snapshot ? snapshot.timeZone : weddingTz)
  const expiryKnown = snapshot ? snapshot.timeZone !== null : timeZoneKnown
  if (!request) return <span className="text-[var(--soft)]">—</span>

  if (!isFullOfferRequest(request)) return (
    <span className="text-[var(--soft)]">
      {request.status === 'responded' ? t('Подрядчик ответил') : t('Ждём ответ')}
    </span>
  )

  const oldDate = currentWeddingDate !== undefined && request.weddingDate !== currentWeddingDate
  const offer = request.offer
  return (
    <div className={cn('min-w-0 text-left', compact ? 'space-y-1' : 'space-y-1.5')}>
      {showRequestContext && snapshot && <p className="font-normal break-words [overflow-wrap:anywhere] text-[var(--soft)]">{t('Условия мероприятия')}: {[snapshot.name,
        snapshot.date ? formatWeddingDate(snapshot.date) : t('дата не назначена'), snapshot.timeZone, snapshot.location].filter(Boolean).join(' · ')}</p>}
      {oldDate && <p className="font-semibold text-[var(--rose-ink)]">{t('На прежнюю дату — запросите заново')}</p>}
      {showRequestContext && request.status === 'closed' && !oldDate && (
        <p className="font-semibold text-[var(--soft)]">{closeReason(request.closeReason)}</p>
      )}
      {!offer ? (
        <p className="text-[var(--soft)]">{request.status === 'open' ? t('Ждём ответ') : t('Ответа не было')}</p>
      ) : offer.kind === 'decline' ? (
        <>
          <p className="font-semibold text-[var(--rose-ink)]">{t('Подрядчик отказался')}</p>
          <p className="font-normal text-[var(--ink2)] whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{offer.message}</p>
        </>
      ) : (
        <>
          {expiryKnown && request.closeReason !== 'booked' && request.closeReason !== 'resource_agreement' && offer.validUntil < today && <p className="font-semibold text-[var(--rose-ink)]">{t('Срок предложения истёк')}</p>}
          <p className="font-semibold break-words [overflow-wrap:anywhere]">{offer.title}</p>
          <p className="font-semibold tabular text-[var(--rose-ink)]">{fmt(offer.price.amount)}</p>
          <OfferPriceBreakdownView breakdown={offer.priceBreakdown} historicalWarning showUnknownKinds={compact} />
          {offer.includes.length > 0 ? (
            <ul className="list-disc pl-4 font-normal text-[var(--ink2)]">
              {offer.includes.map((part, index) => <li key={`${index}-${part}`} className="break-words [overflow-wrap:anywhere]">{part}</li>)}
            </ul>
          ) : <p className="text-[var(--soft)]">{t('Состав услуги неизвестен')}</p>}
          {showComparisonTerms && <OfferComparisonTerms terms={offer.comparisonTerms} />}
          {offer.message && <p className="font-normal text-[var(--ink2)] whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{offer.message}</p>}
          <p className="text-[var(--soft)] font-normal">{t('Действует до')} {formatWeddingDate(offer.validUntil)}</p>
        </>
      )}
    </div>
  )
}
