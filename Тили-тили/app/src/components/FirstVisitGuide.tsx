import { useState } from 'react'
import { ChevronRight, X } from 'lucide-react'
import { Link } from 'react-router'
import { FIRST_VISIT_GUIDE_KEY } from '@/lib/api/auth'
import { key, t } from '@/lib/i18n'
import { safeGet, safeSet } from '@/lib/usePersist'

const steps = [
  { to: '/wedding/checklist', label: key('Открыть чек-лист подготовки') },
  { to: '/search', label: key('Найти подрядчиков для свадьбы') },
  { to: '/wedding/guests', label: key('Добавить первых гостей') },
] as const

export function FirstVisitGuide({ focusAfterDismiss }: { focusAfterDismiss: () => void }) {
  const [dismissed, setDismissed] = useState(() => safeGet(FIRST_VISIT_GUIDE_KEY) === '1')
  if (dismissed) return null

  function dismiss() {
    safeSet(FIRST_VISIT_GUIDE_KEY, '1')
    setDismissed(true)
    focusAfterDismiss()
  }

  return (
    <section className="px-5 mt-4" aria-labelledby="first-visit-title">
      <div className="card px-4 pb-3 pt-1">
        <div className="flex items-center justify-between gap-2">
          <h2 id="first-visit-title" className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">{t('С чего начать подготовку')}</h2>
          <button type="button" onClick={dismiss} aria-label={t('Скрыть подсказку о первых шагах')}
            className="press flex size-[44px] shrink-0 items-center justify-center rounded-full">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <ul>
          {steps.map(step => (
            <li key={step.to} className="border-t border-[var(--line)]">
              <Link to={step.to} className="press flex min-h-11 items-center justify-between gap-2 py-2 text-[13px]">
                <span className="min-w-0 [overflow-wrap:anywhere]">{t(step.label)}</span> <ChevronRight size={16} className="shrink-0" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
