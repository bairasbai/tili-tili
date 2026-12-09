import { useEffect, type ReactNode } from 'react'
import { Link, Navigate, useLocation } from 'react-router'
import { AsyncState, ready } from '@/components/AsyncState'
import { TopBar } from '@/components/chrome'
import { ApiError, isAuthorized } from '@/lib/api/client'
import { cateringNoticeWedding, cateringPath, unscopedCateringNoticePath } from '@/lib/api/notifications'
import { noWedding, useApi } from '@/lib/api/useApi'
import { listMyWeddings } from '@/lib/api/wedding'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useStore } from '@/lib/store'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

export function CateringEntry({ children }: { children: ReactNode }) {
  const { search } = useLocation()
  const target = cateringNoticeWedding(cateringPath + search)
  const session = useLegacySessionKey(target ?? '')
  if (cateringPath + search === unscopedCateringNoticePath) return <CateringEntryStatus>
    <div className="px-5 py-6">
      <p>{t('В этом уведомлении не указана свадьба.')}</p>
      <Link className="btn btn-ghost mt-3" to="/wedding">{t('Выберите свадьбу')}</Link>
    </div>
  </CateringEntryStatus>
  if (!new URLSearchParams(search).has('wedding')) return children
  if (!target) return <CateringEntryStatus><p role="alert" className="px-5 py-6">{t('Свадьба не найдена')}</p></CateringEntryStatus>
  return <CateringNoticeEntry key={session} target={target} session={session} />
}

function CateringNoticeEntry({ target, session }: { target: string; session: string }) {
  const { weddingId, setWeddingId } = useStore()
  const capture = useLegacyActionScope(session)
  const access = useApi(async () => {
    if (!isAuthorized()) return noWedding<string>()
    const action = capture()
    const weddings = await listMyWeddings({ ...action, requireList: true })
    const role = weddings.find(wedding => wedding.id === target)?.role
    if (role !== 'couple' && role !== 'coordinator') {
      throw new ApiError('http', 403, 'forbidden', t('Свадьба не найдена'))
    }
    return target
  }, [capture, target])
  const online = useLiveAccess(access.reload, true)
  const confirmed = online && ready(access) && !access.refreshing && access.data === target

  useEffect(() => {
    if (confirmed && weddingId !== target && navigator.onLine && capture().isCurrent()) setWeddingId(target)
  }, [capture, confirmed, setWeddingId, target, weddingId])

  if (confirmed && weddingId === target) return <Navigate replace to={cateringPath} />
  return <CateringEntryStatus>
    {online
      ? <AsyncState q={{ ...access, loading: confirmed || access.loading || access.refreshing }} forbiddenText={access.forbiddenText} />
      : <p role="status" className="px-5 py-6">{t('Нет связи с сервером')}</p>}
  </CateringEntryStatus>
}

function CateringEntryStatus({ children }: { children: ReactNode }) {
  return <div className="pb-28"><TopBar back title={t('Меню и кейтеринг')} />{children}</div>
}
