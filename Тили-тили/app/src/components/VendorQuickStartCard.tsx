import { ChevronRight, Rocket } from 'lucide-react'
import { Link } from 'react-router'
import { AsyncState, ready } from '@/components/AsyncState'
import { Bar } from '@/components/chrome'
import type { AsyncData } from '@/lib/api/useApi'
import type { getVendorProfile } from '@/lib/api/vendor'
import { key, t } from '@/lib/i18n'

type Profile = Pick<Awaited<ReturnType<typeof getVendorProfile>>,
  'id' | 'published' | 'blocked' | 'moderationReason' | 'mediaRights' | 'verified' | 'completeness'>

const missingLabels = {
  about: key('рассказа о себе'),
  phone: key('рабочего телефона'),
  priceFrom: key('цены «от»'),
  packages: key('пакетов услуг'),
}

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose)]'

export function VendorQuickStartCard({ profile, online }: { profile: AsyncData<Profile | null>; online: boolean }) {
  return (
    <section className="card p-4" aria-label={t('Быстрый старт')}>
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <Rocket size={16} aria-hidden="true" className="text-[var(--rose-deep)]" />
        {t('Быстрый старт')}
      </h2>
      {!online ? <p role="status" className="mt-2 text-xs text-[var(--soft)]">{t('Нет связи с сервером')}</p>
        : profile.refreshing ? <p role="status" className="mt-2 text-xs text-[var(--soft)]">{t('Обновляем…')}</p>
          : !ready(profile) ? <AsyncState q={profile} />
            : profile.data ? <QuickStartDetails profile={profile.data} />
              : <p role="status" className="mt-2 text-xs text-[var(--soft)]">{t('Анкета подрядчика недоступна')}</p>}
    </section>
  )
}

function QuickStartDetails({ profile }: { profile: Profile }) {
  const { id, blocked, published, moderationReason, mediaRights, verified, completeness } = profile
  const pct = completeness?.pct ?? null
  const missing = completeness?.missing?.map(field => t(missingLabels[field]))
  const mayEdit = Boolean(id) && (blocked === true || (blocked === false && typeof published === 'boolean'))
  const draft = mayEdit && blocked === false && published === false

  return (
    <div className="mt-3 space-y-3">
      <div>
        <div className="flex justify-between gap-2 text-xs">
          <span className="text-[var(--soft)]">{t('Заполненность анкеты')}</span>
          <b className="tabular">{pct === null ? '—' : `${pct}%`}</b>
        </div>
        {pct !== null && <div className="mt-2" aria-hidden="true"><Bar pct={pct} /></div>}
        {missing && missing.length > 0 && (
          <p className="mt-2 text-xs text-[var(--soft)]">{t('Не хватает:')} {missing.join(', ')}</p>
        )}
      </div>
      {blocked === true ? (
        <p role="alert" className="text-xs font-semibold text-[var(--rose-ink)]">
          {t('Анкета заблокирована модератором — в каталоге её нет, публикация закрыта')}
        </p>
      ) : mayEdit && published === true ? (
        <p className="text-xs font-semibold text-[var(--sage-ink)]">{t('Анкета опубликована — вы в каталоге')}</p>
      ) : draft ? (
        <div className="space-y-1 text-xs">
          <p className="font-semibold text-[var(--ink2)]">
            {moderationReason ? t('Анкета снята с публикации') : t('Анкета не опубликована — пары её не видят')}
          </p>
          {moderationReason && <p className="whitespace-pre-wrap break-words text-[var(--soft)]">{moderationReason}</p>}
          {mediaRights === false && <p className="text-[var(--soft)]">{t('Подтвердите права на фото и видео — без этого анкету не опубликовать')}</p>}
        </div>
      ) : (
        <p role="status" className="text-xs text-[var(--soft)]">{t('Статус публикации недоступен')}</p>
      )}
      {mayEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/vendor-app/profile" className={`press inline-flex min-h-11 items-center gap-2 rounded-full grad px-4 text-xs font-semibold text-[var(--on-grad)] ${focusRing}`}>
            {draft ? t('Продолжить заполнение анкеты') : t('Редактировать анкету')}
            <ChevronRight size={15} aria-hidden="true" />
          </Link>
          <Link to="/vendor-app/verification" className={`press inline-flex min-h-11 items-center gap-2 rounded-full bg-[var(--bg)] px-4 text-xs font-semibold text-[var(--ink2)] ${focusRing}`}>
            {verified === true ? t('Вы проверены') : t('Статус верификации')}
          </Link>
        </div>
      )}
    </div>
  )
}
