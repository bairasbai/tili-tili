import { useId, useState } from 'react'
import { Link } from 'react-router'
import { t } from '@/lib/i18n'
import { detectWeddingStage, WEDDING_STAGES, type WeddingStageId } from '@/lib/weddingStage'

export function WeddingStageNavigator({ date, timeZone }: { date: string | null; timeZone: string | null }) {
  const [now] = useState(() => Date.now())
  const recommended = detectWeddingStage(date, now, timeZone)
  const [stage, setStage] = useState<WeddingStageId>(() => recommended ?? 'all')
  const heading = useId()
  const current = WEDDING_STAGES.find(item => item.id === recommended)
  const visible = stage === 'all' ? WEDDING_STAGES : WEDDING_STAGES.filter(item => item.id === stage)

  return <section aria-labelledby={heading} className="card p-4 space-y-3">
    <h2 id={heading} className="font-semibold text-[13px]">{t('Инструменты по этапам подготовки')}</h2>
    <p className="text-[11.5px] text-[var(--soft)]">
      {current ? t('По дате свадьбы подходит этап «{stage}».').replace('{stage}', t(current.title)) : t('Этап можно выбрать вручную.')}
      {' '}{t('Все разделы остаются доступны.')}
    </p>
    <div role="group" aria-label={t('Этап подготовки')} className="grid grid-cols-2 gap-2">
      {WEDDING_STAGES.map(item => <button key={item.id} type="button" aria-pressed={stage === item.id}
        onClick={() => setStage(item.id)}
        className={`press min-h-11 rounded-xl border px-3 py-2 text-left ${stage === item.id ? 'border-[var(--rose-deep)] bg-[var(--rose-soft)]' : 'border-[var(--line)]'}`}>
        <span className="block text-[10px] text-[var(--soft)]">{t(item.range)}</span>
        <span className="text-[12px] font-semibold">{t(item.title)}</span>
      </button>)}
      <button type="button" aria-pressed={stage === 'all'} onClick={() => setStage('all')}
        className={`press min-h-11 rounded-xl border px-3 py-2 text-[12px] font-semibold ${stage === 'all' ? 'border-[var(--rose-deep)] bg-[var(--rose-soft)]' : 'border-[var(--line)]'}`}>
        {t('Все этапы')}
      </button>
    </div>
    <div className="space-y-2">
      {visible.map(item => <nav key={item.id} aria-label={t(item.title)} className="flex flex-wrap gap-2">
        {item.links.map(link => <Link key={link.to} to={link.to} className="press inline-flex items-center min-h-11 rounded-lg bg-[var(--bg)] px-3 text-[12px] underline underline-offset-2">{t(link.label)}</Link>)}
      </nav>)}
    </div>
  </section>
}
