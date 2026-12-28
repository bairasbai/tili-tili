import { ChevronRight } from 'lucide-react'
import { t } from '@/lib/i18n'

export function QuizReview({ rows, details, onDetails, headingRef, disabled }: {
  rows: { label: string; value: string; edit: () => void }[]
  details: { label: string; value: string }[]
  onDetails: () => void
  headingRef: React.Ref<HTMLHeadingElement>
  disabled: boolean
}) {
  return <div className="px-6 pt-8">
    <h1 ref={headingRef} tabIndex={-1} className="font-serif-d text-3xl leading-tight">{t('Проверьте ответы')}</h1>
    <dl className="card mt-5 divide-y divide-[var(--line)]">
      {rows.map(({ label, value, edit }) => <div key={label} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="min-w-0 flex-1">
          <dt className="text-sm text-[var(--ink2)]">{label}</dt>
          <dd className="mt-1 font-semibold [overflow-wrap:anywhere]">{value}</dd>
        </div>
        <button type="button" disabled={disabled} onClick={edit} aria-label={t('Изменить поле «{name}»').replace('{name}', label)}
          className="press min-h-11 shrink-0 rounded-lg px-2 text-sm font-semibold text-[var(--rose-ink)] disabled:opacity-50">
          {t('Изменить')}
        </button>
      </div>)}
    </dl>
    <details className="card mt-3 px-4">
      <summary className="min-h-11 cursor-pointer rounded-lg py-3 text-sm font-semibold">{t('Остальные ответы')}</summary>
      <dl className="space-y-3 pb-4">
        {details.map(({ label, value }) => <div key={label}>
          <dt className="text-sm text-[var(--ink2)]">{label}</dt>
          <dd className="font-medium [overflow-wrap:anywhere]">{value}</dd>
        </div>)}
      </dl>
    </details>
    <button type="button" disabled={disabled} onClick={onDetails} className="press mt-3 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-[var(--rose-ink)] disabled:opacity-50">
      {t('Уточнить детали')} <ChevronRight size={16} aria-hidden="true" />
    </button>
    <p className="mt-1 text-sm text-[var(--ink2)]">{t('Гостей, бюджет и другие детали можно добавить позже.')}</p>
  </div>
}
