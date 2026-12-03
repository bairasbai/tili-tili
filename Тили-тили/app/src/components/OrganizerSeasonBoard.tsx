import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { AsyncState, ready } from '@/components/AsyncState'
import { ApiError } from '@/lib/api/client'
import { useApi } from '@/lib/api/useApi'
import { listMyWeddings } from '@/lib/api/wedding'
import { getTasks } from '@/lib/api/weddingData'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { coordinatorWeddings, earliestSeasonTask } from '@/lib/organizerSeason'
import { useLegacyActionScope } from '@/lib/useLegacyActionScope'
import { shortWeddingDate } from '@/lib/weddingDate'

export function OrganizerSeasonBoard({ assertOrigin }: { assertOrigin: () => void }) {
  const q = useApi(async () => coordinatorWeddings(await listMyWeddings({ assertCurrent: assertOrigin })), [assertOrigin])
  const [open, setOpen] = useState(false)
  const [project, setProject] = useState<string | null>(null)
  const [shown, setShown] = useState(false)
  const [roleLost, setRoleLost] = useState(false)
  const id = useId()
  const headingButton = useRef<HTMLButtonElement>(null)
  const focusInProjects = useRef(false)
  const reload = q.reload
  const reloadBoard = useCallback(() => {
    if (focusInProjects.current) headingButton.current?.focus({ preventScroll: true })
    reload()
  }, [reload])
  const online = useLiveAccess(reloadBoard)
  const showProjects = online && ready(q) && !q.refreshing && !!q.data?.length
  if (showProjects && !shown) setShown(true)
  useLayoutEffect(() => {
    if (!showProjects && focusInProjects.current) headingButton.current?.focus({ preventScroll: true })
  }, [showProjects])
  const recheckProjects = useCallback(() => {
    setRoleLost(true)
    setProject(null)
    reloadBoard()
  }, [reloadBoard])
  if (!shown && !showProjects) return null

  return <section className="card p-4 mt-4" aria-labelledby={`${id}-heading`}>
    <h2 id={`${id}-heading`}>
      <button ref={headingButton} type="button" className="press w-full min-h-11 text-left text-[13.5px] font-semibold"
        aria-expanded={open} aria-controls={`${id}-projects`} onFocus={() => { focusInProjects.current = false }}
        onClick={() => setOpen(value => !value)}>{t('Свадьбы сезона')}</button>
    </h2>
    <div id={`${id}-projects`} hidden={!open} onFocusCapture={() => { focusInProjects.current = true }}
      onBlurCapture={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) focusInProjects.current = false }}>
      {open && !online && <p role="status" className="text-[12px] text-[var(--soft)]">{t('Подключитесь к сети, чтобы увидеть свадьбы сезона.')}</p>}
      {open && online && q.refreshing && <p role="status" className="text-[12px] text-[var(--soft)]">{t('Проверяем доступ к свадьбам…')}</p>}
      {open && online && !q.refreshing && <AsyncState q={{ ...q, reload: reloadBoard }} />}
      {open && roleLost && <p role="alert" className="text-[12px] text-[var(--rose-ink)]">{t('Сроки доступны координатору этой свадьбы.')}</p>}
      {open && online && ready(q) && !q.refreshing && !q.data?.length &&
        <p role="status" className="text-[12px] text-[var(--soft)]">{t('Свадеб с ролью координатора пока нет.')}</p>}
      {open && showProjects && <ul className="divide-y divide-[var(--line)]">
        {q.data?.map(wedding => {
          const current = wedding.id === project
          const panel = `${id}-${wedding.id}`
          return <li key={wedding.id}>
            <button type="button" id={`${panel}-toggle`} className="press w-full min-h-11 py-2 flex items-center justify-between gap-3 text-left"
              aria-expanded={current} aria-controls={panel} onClick={() => { setRoleLost(false); setProject(previous => previous === wedding.id ? null : wedding.id) }}>
              <span className="text-[12px] font-semibold break-words min-w-0">{wedding.title || t('Свадьба')}</span>
              <span className="text-[11px] text-[var(--soft)] shrink-0">{shortWeddingDate(wedding.date ?? null) || t('Дата не назначена')}</span>
            </button>
            <div id={panel} hidden={!current}>
              {current && <WeddingDeadline weddingId={wedding.id} assertOrigin={assertOrigin} onRefuse={recheckProjects}
                focusWedding={() => document.getElementById(`${panel}-toggle`)?.focus({ preventScroll: true })} />}
            </div>
          </li>
        })}
      </ul>}
    </div>
  </section>
}

function WeddingDeadline({ weddingId, assertOrigin, onRefuse, focusWedding }: {
  weddingId: string; assertOrigin: () => void; onRefuse: () => void; focusWedding: () => void
}) {
  const capture = useLegacyActionScope(weddingId)
  const q = useApi(async () => {
    const action = capture()
    const assertCurrent = () => { assertOrigin(); action.assertCurrent() }
    try {
      const tasks = await getTasks(weddingId, false, { assertCurrent })
      const memberships = await listMyWeddings({ assertCurrent })
      if (!memberships.some(wedding => wedding.id === weddingId && wedding.role === 'coordinator')) {
        throw new ApiError('http', 403, 'coordinator_access_lost', t('Сроки доступны координатору этой свадьбы.'))
      }
      if (!Array.isArray(tasks)) throw new Error('Missing season checklist')
      return { task: earliestSeasonTask(tasks) }
    } catch (error) {
      if (error instanceof ApiError && [401, 403, 404, 410].includes(error.status) && action.isCurrent()) onRefuse()
      throw error
    }
  }, [weddingId, assertOrigin, capture, onRefuse])

  if (!q.data || q.refreshing) return <AsyncState q={{ ...q, reload: () => { focusWedding(); q.reload() } }} forbiddenText={q.forbiddenText} />
  const { task } = q.data
  const query = new URLSearchParams({ wedding: weddingId })
  if (task) query.set('task', task.id)
  return <div className="pb-3 px-2 text-[12px]">
    {task ? <p>{t('Первый открытый срок')} · {shortWeddingDate(task.due)} · {task.custom ? task.title : t(task.title)}</p>
      : <p>{t('У открытых задач пока нет сроков.')}</p>}
    <Link className="inline-flex min-h-11 items-center font-semibold underline" to={'/wedding/checklist?' + query.toString()}>
      {t(task ? 'Открыть задачу' : 'Открыть чек-лист')}
    </Link>
  </div>
}
