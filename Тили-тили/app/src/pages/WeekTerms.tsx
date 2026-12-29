import { Link, useLocation, useParams, useSearchParams } from 'react-router'
import { OrderTerms } from '@/components/OrderTerms'
import { DealEventMoveLinks } from '@/components/EventMoveReview'
import { DealJournal } from '@/components/DealJournal'
import { TopBar } from '@/components/chrome'
import { t } from '@/lib/i18n'
import { useStore } from '@/lib/store'
import { weddingRowBackState } from './weddingRowReturn'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const vendorDealsPath = '/vendor-app/deals'

export default function WeekTerms({ showMoves = false, vendor = false }: { showMoves?: boolean; vendor?: boolean }) {
  const { dealId } = useParams()
  const { weddingId, weddingsState } = useStore()
  const { state } = useLocation()
  const fromWeek = !vendor && !showMoves
  const weekBackState = fromWeek && weddingsState === 'ready' ? weddingRowBackState('week', weddingId, state) : undefined
  const [params] = useSearchParams()
  const documentId = params.get('document')
  const documentsPath = documentId && uuid.test(documentId) ? '/wedding/documents?' + new URLSearchParams({ document: documentId }).toString() : '/wedding/documents'
  const validId = dealId && uuid.test(dealId) ? dealId : null
  const vendorBack = validId ? `${vendorDealsPath}/${validId}` : vendorDealsPath
  const backTo = vendor ? vendorBack : documentsPath
  return <div className="pb-28">
    <TopBar back wrapTitle title={t('Условия сделки')} fallback={fromWeek ? '/wedding/week' : backTo} />
    <section aria-label={t('Условия сделки')} className="space-y-3 px-5">
      {fromWeek && <Link to="/wedding/week" state={weekBackState} replace
        className="press inline-flex min-h-11 items-center text-sm font-semibold underline">{t('К делам недели')}</Link>}
      {validId
        ? <div key={validId} className="space-y-3">
          <OrderTerms dealId={validId} initiallyOpen paymentScheduleWeddingId={vendor ? null : weddingId} />
          {showMoves && <DealJournal dealId={validId} vendor={vendor} />}
          {showMoves && <DealEventMoveLinks dealId={validId} />}
          {showMoves && vendor && <Link className="press inline-flex min-h-11 items-center text-sm underline" to={backTo}>
            {t('Вернуться к сделке')}
          </Link>}
        </div>
        : <div className="card space-y-3 p-4">
          <p role="alert" className="text-sm">{t('Сделка не найдена')}</p>
          {vendor && <Link className="press grad inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold text-[var(--on-grad)]" to={vendorDealsPath} replace>
            {t('К списку сделок')}
          </Link>}
        </div>}
      {showMoves && !vendor && <Link className="press inline-flex min-h-11 items-center text-sm underline" to={documentsPath}>
        {t('Вернуться к редакциям договора')}
      </Link>}
    </section>
  </div>
}
