import { useId } from 'react'
import { Link } from 'react-router'
import { Check } from 'lucide-react'
import { getI18nLang, t } from '@/lib/i18n'
import { formatRedaction } from '@/lib/legal'
import { cn } from '@/lib/utils'

export function ConsentDocuments({ checked, disabled, onToggle, policyVersion }: {
  checked: boolean
  disabled: boolean
  onToggle: () => void
  policyVersion: string | null
}) {
  const termsId = useId()
  const versionId = useId()
  const label = t('Я согласен на обработку персональных данных')
  const linkClass = 'inline-flex min-h-11 items-center text-[var(--rose-deep)] underline underline-offset-2 focus-visible:outline-2'

  return <div>
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label}
      aria-describedby={policyVersion ? `${termsId} ${versionId}` : termsId}
      disabled={disabled} onClick={onToggle}
      className="press flex min-h-11 w-full items-start gap-3 text-left focus-visible:outline-2 disabled:opacity-60">
      <span aria-hidden="true" className={cn('w-[22px] h-[22px] rounded-[7px] shrink-0 flex items-center justify-center mt-0.5 border-[1.5px]', checked ? 'grad border-transparent' : 'border-[var(--line)] bg-[var(--card)]')}>
        {checked && <Check size={13} className="text-[var(--on-grad)]" />}
      </span>
      <span className="text-[11px] text-[var(--ink2)] leading-relaxed">
        {label}{' '}<span id={termsId}>{t('и принимаю оферту и политику конфиденциальности.')}</span>
      </span>
    </button>
    <div className="flex flex-wrap gap-x-4 pl-[34px] text-[11px] font-semibold">
      <Link to="/legal/offer" className={linkClass}>{t('Оферта')}</Link>
      <Link to="/legal/privacy" className={linkClass}>{t('Политика конфиденциальности')}</Link>
    </div>
    {policyVersion && <p id={versionId} className="pl-[34px] text-[10px] text-[var(--soft2)]">
      {t('редакция от')} {formatRedaction(policyVersion, getI18nLang())}
    </p>}
  </div>
}
