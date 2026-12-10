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
      <h1 className="font-serif-d text-[22px]">{t('Приглашение на свадьбу')}</h1>
      {target ? (
        <>
          {!online && <p role="status" className="text-[12.5px] text-[var(--soft)]">{t('Нет связи с сервером')}</p>}
          <button type="button" disabled={!online} className="press h-12 px-5 rounded-full card-s text-[12.5px] font-semibold disabled:opacity-50"
            onClick={() => { if (navigator.onLine) void navigate(target, { replace: true }) }}>
            {t('Открыть приглашение')}
          </button>
        </>
      ) : (
        <p role="alert" className="text-[12.5px] text-[var(--soft)]">{t('Попросите пару прислать новую ссылку.')}</p>
      )}
    </main>
  )
}
