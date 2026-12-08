import { Link } from 'react-router'
import { Bar } from '@/components/chrome'
import type { getVendorProfile } from '@/lib/api/vendor'
import { t } from '@/lib/i18n'

type Profile = Pick<NonNullable<Awaited<ReturnType<typeof getVendorProfile>>>,
  'completeness' | 'published' | 'blocked' | 'verified'>

const missingLabel: Record<string, string> = {
  about: 'рассказа о себе', phone: 'рабочего телефона', priceFrom: 'цены «от»', packages: 'пакетов услуг',
}

const linkClass = 'press inline-flex min-h-11 items-center rounded-lg px-2 text-[12px] font-semibold text-[var(--rose-deep)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-deep)]'

export function VendorQuickStartCard({ profile, online, refreshing }: {
  profile: Profile
  online: boolean
  refreshing: boolean
}) {
  const title = t('Подготовка анкеты')
  const pct = profile.completeness?.pct ?? null
  const missing = (profile.completeness?.missing ?? []).map(field => t(missingLabel[field] ?? field))
  const verification = profile.verified === true ? t('Вы проверены')
    : profile.verified === false ? t('Без отметки о проверке') : t('Статус проверки пока неизвестен')

  return (
    <section aria-label={title} className="card p-4">
      <h2 className="mb-3 text-[14px] font-semibold">{title}</h2>
      {online && !refreshing ? (
        <>
          <div className="flex justify-between gap-2 text-[12px] mb-2">
            <span className="text-[var(--soft)]">{t('Заполненность анкеты')}</span>
            <b>{pct === null ? '—' : `${pct}%`}</b>
          </div>
          {pct !== null && <Bar pct={pct} />}
          {missing.length > 0 && <p className="text-[11px] text-[var(--soft)] mt-2">{t('Не хватает:')} {missing.join(', ')}</p>}
          {pct !== null && pct < 100 && <Link to="/vendor-app/profile" className={linkClass}>{t('Заполнить анкету')}</Link>}

          <div className="mt-3 border-t border-[var(--line)] pt-3 text-[12px]">
            {profile.blocked ? (
              <p role="alert" className="text-[var(--rose-ink)] font-semibold">{t('Анкета заблокирована модератором — в каталоге её нет, публикация закрыта')}</p>
            ) : profile.published === true && profile.blocked === false ? (
              <p className="text-[var(--sage-deep)] font-semibold">{t('Анкета опубликована — вы в каталоге')}</p>
            ) : profile.published === false ? (
              <p className="text-[var(--honey-deep)] font-semibold">{t('Анкета не опубликована — пары её не видят')}</p>
            ) : (
              <p className="text-[var(--soft)]">{t('Статус публикации пока неизвестен')}</p>
            )}
            {profile.published === false && profile.blocked === false && (
              <Link to="/vendor-app/profile" className={linkClass}>{t('Открыть анкету для публикации')}</Link>
            )}
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 border-t border-[var(--line)] text-[12px]">
            <span className={profile.verified === true ? 'text-[var(--sage-deep)] font-semibold' : 'text-[var(--soft)]'}>{verification}</span>
            <Link to="/vendor-app/verification" className={linkClass}>{t('Верификация')}</Link>
          </div>
        </>
      ) : (
        <p role="status" className="text-[12px] text-[var(--soft)]">
          {online ? t('Проверяем статус анкеты…') : t('Подключитесь к сети для проверки статуса анкеты.')}
        </p>
      )}
    </section>
  )
}
