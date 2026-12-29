import { useLocation, useNavigate } from 'react-router'
import { sharedGuestInviteTarget } from '@/lib/guestInviteUrl'
import { t } from '@/lib/i18n'
import { useProgramOnline } from '@/lib/offlineProgramHooks'

export default function GuestInviteShared() {
  const { hash } = useLocation()
  const navigate = useNavigate()
  const target = sharedGuestInviteTarget(hash)
  const online = useProgramOnline(undefined, true)

  return (
    <main className="min-h-dvh flex flex-col items-center justify-center gap-4 px-8 text-center">
      <h1 className="font-serif-d text-[28px] leading-tight">{t('Приглашение на свадьбу')}</h1>
      {target ? (
        <>
          <p className="max-w-xs text-sm leading-relaxed">{t('Откройте приглашение на устройстве, которым будете пользоваться.')}</p>
          {!online && <p role="status" className="max-w-xs text-sm text-[var(--soft)]">
            {t('Нет связи с сервером')}. {t('Когда связь появится, нажмите кнопку ниже.')}
          </p>}
          <button type="button" disabled={!online} className="press w-full max-w-xs min-h-[52px] px-5 py-3 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] text-base font-semibold disabled:opacity-50"
            onClick={() => { if (navigator.onLine) void navigate(target, { replace: true }) }}>
            {t('Открыть приглашение')}
          </button>
        </>
      ) : (
        <p role="alert" className="text-sm text-[var(--soft)]">{t('Попросите пару прислать новую ссылку.')}</p>
      )}
    </main>
  )
}
