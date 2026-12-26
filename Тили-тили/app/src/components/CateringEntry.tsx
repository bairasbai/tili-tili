import { Suspense, useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { AsyncState, ready } from '@/components/AsyncState'
import { TopBar } from '@/components/chrome'
import { ApiError, isAuthorized } from '@/lib/api/client'
import { cateringNoticeWedding, cateringPath, unscopedCateringNoticePath } from '@/lib/api/notifications'
import { noWedding, useApi } from '@/lib/api/useApi'
import { listMyWeddings } from '@/lib/api/wedding'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope, useLegacySessionKey, type LegacyAction } from '@/lib/useLegacyActionScope'

export type CateringSession = { action: LegacyAction; renewScope: () => void }
type RenderMenu = (weddingId?: string, verifiedSession?: CateringSession) => ReactNode

export function CateringEntry({ renderMenu }: { renderMenu: RenderMenu }) {
  const { search } = useLocation()
  const target = cateringNoticeWedding(cateringPath + search)
  const [revision, setRevision] = useState(0)
  const renewScope = useCallback(() => setRevision(value => value + 1), [])
  const session = useLegacySessionKey(target ?? '') + '/' + revision
  if (cateringPath + search === unscopedCateringNoticePath) return <CateringEntryStatus>
    <div className="px-5 py-6">
      <p>{t('В этом уведомлении не указана свадьба.')}</p>
      <Link className="press mt-3 inline-flex min-h-11 max-w-full items-center rounded-xl border border-[var(--soft)] bg-[var(--card)] px-3 py-2 text-sm font-semibold text-[var(--ink)] break-words" to="/wedding">{t('Выберите свадьбу')}</Link>
    </div>
  </CateringEntryStatus>
  if (!new URLSearchParams(search).has('wedding')) return renderMenu()
  if (!target) return <CateringEntryStatus><p role="alert" className="px-5 py-6">{t('Свадьба не найдена')}</p></CateringEntryStatus>
  return <CateringNoticeEntry key={session} target={target} session={session} renderMenu={renderMenu} renewScope={renewScope} />
}

function CateringNoticeEntry({ target, session, renderMenu, renewScope }: {
  target: string
  session: string
  renderMenu: RenderMenu
  renewScope: () => void
}) {
  const capture = useLegacyActionScope(session)
  const access = useApi(async () => {
    if (!isAuthorized()) return noWedding<LegacyAction>()
    const action = capture()
    const weddings = await listMyWeddings({ ...action, requireList: true })
    const role = weddings.find(wedding => wedding.id === target)?.role
    if (role !== 'couple' && role !== 'coordinator') {
      throw new ApiError('http', 403, 'forbidden', t('Свадьба не найдена'))
    }
    return action
  }, [capture, target])
  const { reload } = access
  const online = useLiveAccess(reload, true)
  const sessionChanged = access.data !== null && !access.data.isCurrent()
  const current = online && ready(access) && !access.refreshing && !sessionChanged
  const denied = [401, 403, 404, 410].includes(access.failure?.status ?? 0)
  const discardMenu = denied || sessionChanged
  const [grant, setGrant] = useState<LegacyAction | null>(null)
  if (current && access.data !== grant) setGrant(access.data)
  if (discardMenu && grant) setGrant(null)
  useEffect(() => {
    if (sessionChanged) renewScope()
  }, [renewScope, sessionChanged])

  return <>
    {/* Keep the session observer mounted while the menu code loads. */}
    {grant && !discardMenu && <div hidden={!current} inert={!current}>
      <Suspense fallback={<CateringEntryStatus><AsyncState q={{ ...access, loading: true }} /></CateringEntryStatus>}>
        {renderMenu(target, { action: grant, renewScope })}
      </Suspense>
    </div>}
    {!current && <CateringEntryStatus>
      {online
        ? <AsyncState q={{ ...access, loading: access.loading || access.refreshing || sessionChanged }} forbiddenText={access.forbiddenText} />
        : <p role="status" className="px-5 py-6">{t('Нет связи с сервером')}</p>}
    </CateringEntryStatus>}
  </>
}

function CateringEntryStatus({ children }: { children: ReactNode }) {
  return <div className="pb-28"><TopBar back title={t('Меню и кейтеринг')} />{children}</div>
}
