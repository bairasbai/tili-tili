import { useState } from 'react'
import { useNavigate } from 'react-router'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { ApiError, beginLocalSessionAction } from '@/lib/api/client'
import { explainError } from '@/lib/api/useApi'
import { leaveOwnMembership, listMyWeddings } from '@/lib/api/wedding'
import { t } from '@/lib/i18n'
import { forgetOfflineDay, forgetOfflinePrograms, forgetOfflineSeating } from '@/lib/offlineAccess'
import { useStore } from '@/lib/store'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { safeGet } from '@/lib/usePersist'

type Props = { weddingId: string; title: string; checking: boolean; onAccessChanged: () => void }

export function LeaveWedding(props: Props) {
  const scope = useLegacySessionKey(props.weddingId)
  return <LeaveWeddingAction {...props} key={scope} scope={scope} />
}

function LeaveWeddingAction({ weddingId, title, checking, onAccessChanged, scope }: Props & { scope: string }) {
  const { adoptWeddings, setWeddingId } = useStore()
  const navigate = useNavigate()
  const capture = useLegacyActionScope(scope, weddingId)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function leave() {
    if (checking || pending || !navigator.onLine) return
    const origin = capture()
    if (!origin.isCurrent()) return
    // Once confirmed, reconcile the server result even if the team screen has closed.
    const action = beginLocalSessionAction()
    const isSelected = () => safeGet('tt_wedding_id') === JSON.stringify(weddingId)
    setPending(true); setError(null)
    try {
      let uncertainty: ApiError | null = null
      try {
        await leaveOwnMembership(weddingId, action)
      } catch (reason) {
        if (!(reason instanceof ApiError) || (!reason.isDown && reason.status !== 404)) throw reason
        uncertainty = reason
      }
      action.assertCurrent()

      const weddings = await listMyWeddings({ assertCurrent: action.assertCurrent, requireList: true }).catch(() => {
        if (uncertainty) throw uncertainty
        action.assertCurrent()
        return null
      })
      action.assertCurrent()
      if (weddings?.some(wedding => wedding.id === weddingId)) {
        if (isSelected()) adoptWeddings(weddings)
        if (origin.isCurrent()) {
          onAccessChanged()
          setError(uncertainty ? explainError(uncertainty) : t('Участие снова активно. Список свадеб обновлён.'))
        }
        return
      }

      forgetOfflineDay(weddingId)
      forgetOfflineSeating(weddingId)
      forgetOfflinePrograms({ weddingId, registeredOnly: true })
      if (!isSelected()) return
      const redirect = origin.isCurrent()
      if (!weddings) setWeddingId(null)
      adoptWeddings(weddings)
      if (redirect) navigate('/home', { replace: true })
    } catch (reason) {
      if (!origin.isCurrent()) return
      setError(explainError(reason))
      if (reason instanceof ApiError && (reason.isDown || [403, 404, 409].includes(reason.status))) onAccessChanged()
    } finally {
      action.close()
      if (origin.isCurrent()) setPending(false)
    }
  }

  return <section className="space-y-2">
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <button type="button" aria-disabled={checking || pending} onClick={event => { if (checking || pending) event.preventDefault() }}
          className="min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold text-[var(--rose-ink)] aria-disabled:opacity-50">
          {t('Выйти из свадьбы')}
        </button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogTitle>{t('Выйти из свадьбы')} «{title}»?</AlertDialogTitle>
        <AlertDialogDescription>{t('Вы потеряете доступ, который даёт ваша роль в команде этой свадьбы.')}</AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('Остаться в команде')}</AlertDialogCancel>
          <AlertDialogAction disabled={checking || pending} onClick={() => void leave()}>{t('Подтвердить выход')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {pending && <p role="status" className="text-xs">{t('Выходим из свадьбы…')}</p>}
    {error && <p role="alert" className="text-xs text-[var(--rose-ink)]">{error}</p>}
  </section>
}
