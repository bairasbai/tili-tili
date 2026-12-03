import { useId, useLayoutEffect, useRef, useState } from 'react'
import { key, t } from '@/lib/i18n'
import { fmt } from '@/lib/money'
import { estimateVenueCosts, type VenueCostField, type VenueCostInput } from '@/lib/venueCostAudit'

const fields = [
  { field: 'base', title: key('Базовая цена площадки, ₽') },
  { field: 'service', title: key('Сервисный сбор, %'), error: key('Введите процент от 0 до 100 с точностью до двух знаков.') },
  { field: 'corkageRate', title: key('Пробковый сбор за гостя, ₽'), error: key('Укажите сбор за гостя. Если он бесплатный, введите 0.') },
  { field: 'guests', title: key('Гостей для расчёта сбора'), integer: true, error: key('Для пробкового сбора укажите от 1 до 10 000 гостей.') },
  { field: 'extraMinutes', title: key('Продление, мин'), integer: true, error: key('Для продления укажите целое число от 1 до 1440 минут.') },
  { field: 'extraHourlyRate', title: key('Час продления, ₽'), error: key('Укажите ставку за час. Для бесплатного продления введите 0.') },
  { field: 'equipment', title: key('Аренда звука и света, ₽') },
] satisfies readonly { field: VenueCostField; title: string; integer?: true; error?: string }[]

const points = [
  key('Срок сдачи фотографий и видео, условия просрочки'),
  key('Возврат аванса при отмене или переносе'),
  key('Условия замены специалиста'),
  key('Пробковый и сервисный сборы, аренда оборудования'),
  key('Цена продления площадки и работы команды'),
  key('Время и стоимость монтажа и разбора оборудования'),
  key('Согласие на публикацию фотографий и видео'),
  key('Питание команды и парковка'),
]

export function VenueCostAudit({ checking }: { checking: boolean }) {
  const id = useId()
  const fallback = useRef<HTMLDivElement>(null)
  const lastField = useRef<HTMLElement | null>(null)
  const restoreField = useRef<HTMLElement | null>(null)
  const [inputs, setInputs] = useState<VenueCostInput>({})
  const [checked, setChecked] = useState<string[]>([])
  const estimate = estimateVenueCosts(inputs)
  const message = estimate.kind === 'empty' ? t('Введите базовую цену, чтобы увидеть расчёт.')
    : estimate.kind === 'invalid' ? t('Проверьте отмеченные поля.')
    : null

  useLayoutEffect(() => {
    const active = document.activeElement
    if (checking && lastField.current && (fallback.current?.contains(active) || active === document.body)) {
      restoreField.current = lastField.current
      fallback.current?.focus({ preventScroll: true })
    } else if (!checking) {
      if (active === fallback.current) restoreField.current?.focus({ preventScroll: true })
      restoreField.current = null
    }
  }, [checking])

  return (
    <div ref={fallback} tabIndex={-1} aria-label={t('Условия договора и доплаты площадки')}>
      <details hidden={checking} inert={checking} className="card-s mx-5 mt-3 px-4 py-2 text-sm"
        onFocusCapture={e => { lastField.current = e.target }}
        onBlurCapture={e => {
          if (e.relatedTarget && e.relatedTarget !== fallback.current && !e.currentTarget.contains(e.relatedTarget)) lastField.current = null
        }}>
        <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">{t('Условия договора и доплаты площадки')}</summary>
        <fieldset className="mt-3 space-y-3" aria-describedby={`${id}-hint`}>
          <legend className="font-semibold">{t('Расчёт цены площадки')}</legend>
          <p id={`${id}-hint`} className="text-xs text-[var(--soft)]">{t('Введите цены из предложения площадки. Если доплат нет, оставьте их поля пустыми. Сервисный сбор считается от базовой цены.')}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {fields.map(({ field, title, integer, error }) => {
              const invalid = estimate.invalid.includes(field)
              const issueId = `${id}-${field}`
              return <label key={field} className="text-xs">
                <span id={`${issueId}-label`}>{t(title)}</span>
                <input type="text" inputMode={integer ? 'numeric' : 'decimal'} maxLength={22} value={inputs[field] ?? ''} aria-invalid={invalid}
                  aria-labelledby={`${issueId}-label`} aria-describedby={invalid ? issueId : undefined}
                  className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 text-sm aria-invalid:border-[var(--rose-ink)]"
                  onChange={e => setInputs({ ...inputs, [field]: e.target.value })} />
                {invalid && <span id={issueId} className="mt-1 block text-[var(--rose-ink)]">{t(error ?? key('Введите сумму в рублях с точностью до двух знаков.'))}</span>}
              </label>
            })}
          </div>
          <div id={`${id}-estimate`} role="status" className="rounded-lg bg-[var(--bg)] px-3 py-2">
            {estimate.kind === 'estimate' ? (
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 break-words">
                <dt>{t('Сервисный сбор')}</dt><dd>{fmt(estimate.serviceFee)}</dd>
                <dt>{t('Пробковый сбор')}</dt><dd>{fmt(estimate.corkage)}</dd>
                <dt>{t('Продление')}</dt><dd>{fmt(estimate.overtime)}</dd>
                <dt>{t('Оборудование')}</dt><dd>{fmt(estimate.equipment)}</dd>
                <dt>{t('Всего доплат')}</dt><dd>{fmt(estimate.extras)}</dd>
                <dt className="font-semibold">{t('Итого по введённым ценам')}</dt><dd className="font-semibold">{fmt(estimate.total)}</dd>
              </dl>
            ) : <span className="text-xs">{message}</span>}
          </div>
        </fieldset>
        <fieldset className="my-4 space-y-1.5">
          <legend className="mb-1 font-semibold">{t('Что сверить перед подписанием')}</legend>
          {points.map(point => <label key={point} className="flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-2.5 py-1.5">
            <input type="checkbox" className="size-4 shrink-0 accent-[var(--rose-deep)]" checked={checked.includes(point)} onChange={e => {
              setChecked(e.target.checked ? [...checked, point] : checked.filter(item => item !== point))
            }} />
            <span className="text-xs leading-relaxed">{t(point)}</span>
          </label>)}
          <p className="text-xs text-[var(--soft)]">{t('Отметки и суммы хранятся, пока открыт этот экран.')}</p>
        </fieldset>
      </details>
    </div>
  )
}
