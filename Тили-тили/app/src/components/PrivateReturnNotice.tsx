import { t } from '@/lib/i18n'

export function PrivateReturnNotice() {
  return <p role="status" className="mx-5 my-3 rounded-xl border border-[var(--line)] bg-[var(--card)] px-4 py-3 text-sm leading-relaxed text-[var(--ink)]">
    {t('Исходная страница недоступна в этом аккаунте.')}
  </p>
}
