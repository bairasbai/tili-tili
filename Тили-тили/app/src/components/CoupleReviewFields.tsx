import { Star } from 'lucide-react'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export function CoupleReviewFields({ stars, text, busy, setStars, setText, firstStar }: {
  stars: number; text: string; busy: boolean; setStars: (stars: number) => void; setText: (text: string) => void
  firstStar?: (node: HTMLButtonElement | null) => void
}) {
  return <div className="space-y-3">
    <fieldset>
      <legend className="text-sm font-semibold">{t('Оценка')}</legend>
      <div className="mt-1 grid grid-cols-5 gap-1">
        {[1, 2, 3, 4, 5].map(score => <button key={score} type="button" disabled={busy} ref={score === 1 ? firstStar : undefined}
          aria-pressed={stars === score} aria-label={`${score} ${t('из 5')}`} onClick={() => setStars(score)}
          className="press flex min-h-11 items-center justify-center rounded-[6px] border border-[var(--line)] text-[var(--rose-ink)] focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)]">
          <Star size={21} aria-hidden="true" className={cn(score <= stars && 'fill-current')} />
        </button>)}
      </div>
    </fieldset>
    <label className="block text-sm font-semibold">{t('Что получилось, а что нет')}
      <textarea value={text} onChange={event => setText(event.target.value)} rows={3} maxLength={4000} disabled={busy}
        className="mt-1 w-full rounded-[10px] border border-[var(--soft)] bg-[var(--card)] px-3 py-2 font-normal focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)]" />
    </label>
  </div>
}
