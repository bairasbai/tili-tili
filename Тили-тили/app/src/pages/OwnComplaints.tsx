import { useState } from 'react'
import { PrivateReturnLink } from '@/components/PrivateReturnLink'
import { Link } from 'react-router'
import { AsyncState } from '@/components/AsyncState'
import { TopBar } from '@/components/chrome'
import { isAuthorized } from '@/lib/api/client'
import { getOwnComplaints } from '@/lib/api/reviews'
import { complaintReasonDetailLabels } from '@/lib/complaintReasonDetails'
import { useApi } from '@/lib/api/useApi'
import { getI18nLang, t } from '@/lib/i18n'
import { usePrivateRead, usePrivateReadSession } from '@/lib/usePrivateRead'
import { useLegacyActionScope } from '@/lib/useLegacyActionScope'

const targets = { vendor: 'Анкета подрядчика', review: 'Отзыв', message: 'Сообщение', deal: 'Сделка' } as const
const outcomes = { dismissed: 'Жалоба отклонена', measures_taken: 'Меры приняты', closed: 'Жалоба рассмотрена' } as const
const button = 'press min-h-11 rounded-full card-s px-4 font-semibold'

export default function OwnComplaints() {
  const { key, page, signIn } = usePrivateReadSession('own-complaints')
  return <div className="pb-24" ref={page}>
    <TopBar back fallback="/support" title={t('Мои жалобы')} />
    <div className="px-5 mt-3">
      {isAuthorized() ? <ComplaintHistory key={key} /> : <PrivateReturnLink ref={signIn} className={button + ' inline-flex items-center'}>{t('Войти')}</PrivateReturnLink>}
    </div>
  </div>
}

function ComplaintHistory() {
  const capture = useLegacyActionScope('own-complaints')
  const [cursor, setCursor] = useState<string | null>(null)
  const q = useApi(() => getOwnComplaints(cursor, capture()), [cursor, capture])
  const { data, online, checking, region } = usePrivateRead(q)
  const next = data?.nextCursor ?? null
  const date = new Intl.DateTimeFormat(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', {
    dateStyle: 'medium', timeStyle: 'short',
  })

  return <div ref={region} role="region" aria-label={t('Мои жалобы')} tabIndex={-1} className="space-y-3 text-sm">
    {!online ? <p role="status" className="text-[var(--soft)]">{t('Подключитесь к интернету, чтобы открыть жалобы')}</p>
      : checking ? <p role="status" className="text-[var(--soft)]">{t('Проверяем доступ…')}</p>
        : <AsyncState q={q} forbiddenText={q.forbiddenText} />}
    {data && <>
      {data.items.length === 0 && !cursor && <p className="text-[var(--soft)]">{t('Жалоб пока нет')}</p>}
      <ul className="space-y-2">
        {data.items.map(complaint => <li className="card-s space-y-2 p-4" key={complaint.id}>
          <div className="flex flex-wrap justify-between gap-2">
            <strong>{t(targets[complaint.targetKind])}</strong>
            <time className="text-xs text-[var(--soft)]" dateTime={complaint.createdAt}>
              {date.format(new Date(complaint.createdAt))}
            </time>
          </div>
          {complaint.reasonDetail && <p>{t(complaintReasonDetailLabels[complaint.reasonDetail])}</p>}
          {complaint.text && <p className="whitespace-pre-wrap break-words">{complaint.text}</p>}
          <p className="font-semibold">{complaint.decision ? t(outcomes[complaint.decision.outcome]) : t('На рассмотрении')}</p>
          {complaint.decision && <>
            <p className="whitespace-pre-wrap break-words">{complaint.decision.reason ?? t('Пояснение не было сохранено')}</p>
            {complaint.decision.resolvedAt && <time className="text-xs text-[var(--soft)]" dateTime={complaint.decision.resolvedAt}>
              {date.format(new Date(complaint.decision.resolvedAt))}
            </time>}
          </>}
          {complaint.reviewedOutcome && <p className="font-semibold">
            {t('После пересмотра')} · {t(outcomes[complaint.reviewedOutcome])}
          </p>}
          {complaint.canAppeal && <Link className={button + ' inline-flex items-center'} to={`/support/complaints/${complaint.id}/appeal`}>
            {t('Открыть апелляцию')}
          </Link>}
        </li>)}
      </ul>
      {(cursor || next) && <div className="flex flex-wrap gap-2">
        {cursor && <button className={button} type="button" onClick={() => setCursor(null)}>{t('К началу списка')}</button>}
        {next && <button className={button} type="button" onClick={() => setCursor(next)}>
          {t('Следующая страница')}
        </button>}
      </div>}
    </>}
  </div>
}
