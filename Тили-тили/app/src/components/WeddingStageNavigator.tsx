import { useId } from 'react'
import { Link } from 'react-router'
import { key, t } from '@/lib/i18n'
import type { WeddingStage, WeddingStageRecommendation } from '@/lib/weddingStage'

const STAGES = [
  {
    id: 'early',
    title: key('Старт подготовки'),
    range: key('Больше 90 дней'),
    links: [
      { label: key('Бюджет'), to: '/wedding/budget' },
      { label: key('Площадки'), to: '/venues' },
      { label: key('Гости'), to: '/wedding/guests' },
    ],
  },
  {
    id: 'mid',
    title: key('Детали и зал'),
    range: key('31–90 дней'),
    links: [
      { label: key('Рассадка'), to: '/wedding/seating' },
      { label: key('Приглашения'), to: '/wedding/invites' },
    ],
  },
  {
    id: 'final',
    title: key('Финиш и День X'),
    range: key('0–30 дней'),
    links: [
      { label: key('Тайминг'), to: '/wedding/timeline' },
      { label: key('Клятвы и тосты'), to: '/tools/speech' },
      { label: key('Чек-лист'), to: '/wedding/checklist' },
    ],
  },
] as const satisfies readonly {
  id: WeddingStage
  title: string
  range: string
  links: readonly { label: string; to: string }[]
}[]

function StageLinks({ stage, recommended }: { stage: typeof STAGES[number]; recommended: boolean }) {
  return (
    <div className="border-t border-[var(--line)] py-2">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 className="text-[13px] font-semibold">{t(stage.title)}</h3>
        <span className="text-[11px] text-[var(--ink2)]">{t(stage.range)}</span>
        {recommended && <span className="text-[11px] font-semibold text-[var(--rose-ink)]">{t('Рекомендуемый этап')}</span>}
      </div>
      <ul className="mt-1 flex flex-wrap gap-x-2">
        {stage.links.map(({ label, to }) => (
          <li key={to}>
            <Link to={to} className="press inline-flex min-h-11 items-center rounded-lg px-2 text-[13px] font-semibold text-[var(--rose-ink)] underline">
              {t(label)}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Suggestions, not permissions or progress. Every other tool remains where it was. */
export function WeddingStageNavigator({ stage, missingZone = false }: { stage: WeddingStageRecommendation; missingZone?: boolean }) {
  const headingId = useId()
  const recommended = STAGES.find(item => item.id === stage)
  const unavailable = missingZone ? t('Без часового пояса этап подготовки не определяется.') : t('Без даты этап подготовки не определяется.')
  return (
    <section aria-labelledby={headingId} className="card mx-5 mt-4 px-4 py-3">
      <h2 id={headingId} className="text-[14px] font-semibold">{t('Инструменты по этапам подготовки')}</h2>
      {recommended ? (
        <div className="mt-2"><StageLinks stage={recommended} recommended /></div>
      ) : (
        <p className="mt-1 text-[12px] text-[var(--ink2)]">
          {stage === 'past' ? t('Дата свадьбы уже прошла.') : unavailable}
        </p>
      )}
      <details>
        <summary className="cursor-pointer py-3 text-[13px] font-semibold">
          {recommended ? t('Другие этапы') : t('Все этапы')}
        </summary>
        {STAGES.filter(item => item !== recommended).map(item => <StageLinks key={item.id} stage={item} recommended={false} />)}
      </details>
    </section>
  )
}
