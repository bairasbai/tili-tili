import { useEffect, useState } from 'react'
import { t } from '@/lib/i18n'

/** Быстрые переходы остаются без мигания; длительное ожидание не выглядит зависанием. */
export function RouteLoading() {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 200)
    return () => window.clearTimeout(timer)
  }, [])

  const message = visible ? t('Загружаем…') : ''
  return (
    <>
      <div data-testid="route-loading" className="min-h-dvh flex items-center justify-center" aria-busy="true" aria-label={t('Загрузка')}>
        {visible && <p aria-hidden="true" className="text-[13px] text-[var(--soft)]">{message}</p>}
      </div>
      <span role="status" className="sr-only">{message}</span>
    </>
  )
}
