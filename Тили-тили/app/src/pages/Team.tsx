import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { Check, ChevronRight, Copy, Crown, Heart, Link2, Shield, Users, X } from 'lucide-react'
import { Tile, TopBar } from '@/components/chrome'
import { AsyncState } from '@/components/AsyncState'
import { LeaveWedding } from '@/components/LeaveWedding'
import { useStore } from '@/lib/store'
import { cn, copyText } from '@/lib/utils'
import { t, key } from '@/lib/i18n'
import { api, ApiError, isAuthorized, onSessionExpired, url } from '@/lib/api/client'
import { getMe, JOIN_CODE_KEY } from '@/lib/api/auth'
import { listMyWeddings } from '@/lib/api/wedding'
import { explainError, useApi } from '@/lib/api/useApi'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useEscape } from '@/lib/useEscape'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope, useLegacySessionKey, type LegacyAction } from '@/lib/useLegacyActionScope'
import { usePersist } from '@/lib/usePersist'
import { useRowCopyFeedback } from '@/lib/useRowCopyFeedback'
import { usePrivateRead } from '@/lib/usePrivateRead'
import { staffCopyOutcome } from '@/lib/staffCopyOutcome'

/* «Наша команда» — единое пространство свадьбы: роли и приглашения.
 * Бэкенд-модель: Wedding 1—n Member(userId, role: couple|helper|vendor|guest, joinedAt).
 * Приглашение: POST /weddings/:id/invites { role } → { code, url, expiresAt: now+7d }.
 * Принятие: POST /invites/:code/accept { userId } → member создан, код погашен (одноразовый). */
/* Ключи лежат под `key()`, перевод — в каждом месте показа (R-257).
   Подпись приглашения уходит на сервер тоже переведённой — как и было до правки,
   она в языке того, кто приглашает. */
const ROLES = [
  { id: 'partner', icon: '💞', tile: 'bg-[var(--rose-soft)]', name: key('Партнёр'), desc: key('Полный доступ: бюджет, сделки, документы, команда — всё как у вас.'), rights: [key('Бюджет и сделки'), key('Команда и документы'), key('Гости и приглашения'), key('Чек-лист и тайминг')] },
  { id: 'helper', icon: '🤝', tile: 'bg-[var(--sage-soft)]', name: key('Помощник'), desc: key('Свидетель, мама, подруга. Организация без финансов.'), rights: [key('Чек-лист и тайминг'), key('Гости и рассадка'), key('Заметки'), key('Без бюджета и сделок')] },
  { id: 'coordinator', icon: '🎖', tile: 'bg-[var(--honey)]', name: key('Координатор'), desc: key('Главный по дню X: командует подрядчиками в чате команды, правит тайминг. Финансы — только у пары.'), rights: [key('Тайминг и план Б'), key('Чаты с подрядчиками'), key('Чек-лист и гости'), key('Без бюджета и оплат')] },
  { id: 'vendor', icon: '📸', tile: 'bg-[var(--blue)]', name: key('Подрядчик'), desc: key('Видит только свои сделки, чаты с вами и вашу дату в календаре.'), rights: [key('Свои сделки'), key('Чат с парой'), key('Календарь даты')] },
] as const

/*
 * Код приглашения выпускает сервер, а не браузер.
 *
 * Раньше он собирался здесь из `Math.random()`. По этому коду человек входит
 * в чужую свадьбу — видит бюджет, гостей, договоры, — то есть это выдача
 * удостоверения, а не украшение. `Math.random()` предсказуем: в V8 это
 * xorshift128+ с общим состоянием на процесс, и по нескольким выданным кодам
 * следующие вычисляются. Ровно эта дыра закрывалась на сервере (ERR-0114),
 * закрывать её там и оставлять здесь — бессмысленно.
 *
 * Роли на экране и в контракте названы по-разному: «партнёр» в интерфейсе —
 * это `couple` на сервере, вторая половина пары с полным доступом.
 */
const SERVER_ROLE = { partner: 'couple', helper: 'helper', coordinator: 'coordinator', vendor: 'vendor' } as const

type Member = { user?: { id?: string; name?: string | null }; role?: string; isOwner?: boolean }
type Invite = { code?: string; url?: string; role?: string; label?: string | null; expiresAt?: string; used?: boolean }
const inviteUrl = (code: string) => `https://tili-tili.ru/join/${code}`

const ROLE_NAME: Record<string, string> = {
  couple: key('Пара'), helper: key('Помощник'), coordinator: key('Координатор'), vendor: key('Подрядчик'),
}
const ROLE_TILE: Record<string, string> = {
  couple: 'bg-[var(--rose-soft)]', helper: 'bg-[var(--sage-soft)]',
  coordinator: 'bg-[var(--honey)]', vendor: 'bg-[var(--blue)]',
}
const ROLE_ICON: Record<string, string> = { couple: '💞', helper: '🤝', coordinator: '🎖', vendor: '📸' }

/**
 * «через 6 дней» из даты истечения: срок ссылки — семь дней (контракт).
 * «Сейчас» приходит параметром: `Date.now()` в функции, которую зовут из JSX,
 * — то же нарушение чистоты рендера, что и в теле компонента (D1-17).
 */
function daysLeft(iso: string | undefined, now: number): string {
  if (!iso) return ''
  const ms = Date.parse(iso) - now
  if (Number.isNaN(ms) || ms <= 0) return t('истекла')
  return `${Math.ceil(ms / 86_400_000)} ${t('дн.')}`
}

/** Роли, которые пара может назначить участнику (контракт `PATCH …/members/{userId}`). */
const ASSIGNABLE_ROLES = ['couple', 'helper', 'coordinator'] as const

export function Team() {
  const { weddingId } = useStore()
  const scope = useLegacySessionKey(JSON.stringify(weddingId))
  return <TeamContent key={scope} weddingId={weddingId} scope={scope} />
}

function TeamContent({ weddingId, scope }: { weddingId: string | null; scope: string }) {
  const nav = useNavigate()
  const capture = useLegacyActionScope(scope, weddingId)
  const teamMembersId = useId()
  const [storedLargeText, setLargeText] = usePersist(`tt_family_team_text:${weddingId ?? ''}`, false)
  const largeText = storedLargeText === true
  const [invite, setInvite] = useState<{ role: typeof ROLES[number]; link: string } | null>(null)
  const inviteTrigger = useRef<HTMLButtonElement | null>(null)
  const rowCopy = useRowCopyFeedback()
  const [members, setMembers] = useState<Member[]>([])
  const [membersCurrent, setMembersCurrent] = useState(false)
  const [memberReadError, setMemberReadError] = useState<string | null>(null)
  const memberRequest = useRef(0)
  /* Список пришёл. Без этого «Пока только вы» стояло и тогда, когда состав
     неизвестен: пустой массив до ответа и пустой массив после — разные вещи. */
  const [loaded, setLoaded] = useState(false)
  const [invites, setInvites] = useState<Invite[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  /* Момент открытия экрана — от него считаются «дн.» у ссылок (D1-17). */
  const [openedAt] = useState(() => Date.now())
  /* Закрыли до ответа — значит, открывать уже нечего (см. `openInvite`). */
  const cancelled = useRef(false)
  const closeInvite = () => {
    cancelled.current = true
    setInvite(null)
    if (!invite) inviteTrigger.current?.focus()
    inviteTrigger.current = null
  }
  useEscape(closeInvite, !invite)

  /*
   * Своя роль — из списка свадеб (D1-25). Помощнику и координатору
   * приглашения запрещены (POST → 403), а список ссылок сервер отдаёт им без
   * кодов: блок «Пригласить» и кнопки строк для них — кнопки без действия.
   * Пока роль не пришла, блока нет: показать его значит обещать право,
   * которого ещё не знаем; на его месте — состояние запроса (RF-03).
   */
  const mine = useApi(() => listMyWeddings(capture()), [capture])
  const myWedding = mine.data?.find(w => w.id === weddingId)
  const myRole = myWedding?.role ?? null
  /* В списке участников действия с чужим участием отделены от выхода из своей роли. */
  const me = useApi(() => getMe(), [])
  const myId = me.data?.id ?? null
  /* Участник, над которым открыт выбор роли / подтверждение удаления. */
  const [roleFor, setRoleFor] = useState<string | null>(null)
  const [removeFor, setRemoveFor] = useState<string | null>(null)
  const [memberBusy, setMemberBusy] = useState(false)

  const explain = useCallback((e: unknown) => e instanceof ApiError
    ? (e.isDown ? t('Сервер недоступен. Попробуйте позже') : t(e.message))
    : t('Что-то пошло не так'), [])

  const load = useCallback(async () => {
    if (!weddingId) return
    let read: LegacyAction
    try { read = capture(); read.assertCurrent() } catch { return }
    const request = ++memberRequest.current
    const current = () => request === memberRequest.current && read.isCurrent()
    setMembersCurrent(false)
    try {
      const [m, iv] = await Promise.all([
        api.get(url('/weddings/{weddingId}/members', { weddingId }), read),
        api.get(url('/weddings/{weddingId}/invites', { weddingId }), read),
      ])
      if (!current()) return
      if (!Array.isArray(m)) throw new Error('Server did not return team members')
      setMembers(m)
      setInvites(iv ?? [])
      setLoaded(true)
      setMembersCurrent(true)
      setMemberReadError(null)
    } catch (e) {
      if (!current()) return
      setMembers([])
      setInvites([])
      setLoaded(false)
      setInvite(null)
      setRoleFor(null)
      setRemoveFor(null)
      setMemberReadError(explain(e))
    }
  }, [capture, explain, weddingId])

  useEffect(() => { void load() }, [load])
  const { reload: reloadRole } = mine
  const refresh = useCallback(() => { reloadRole(); void load() }, [load, reloadRole])
  const online = useLiveAccess(refresh)
  const iAmCouple = online && membersCurrent && !mine.refreshing && myRole === 'couple'
  if (invite && (!online || myRole !== 'couple')) setInvite(null)
  const handleWriteError = (e: unknown) => {
    setErr(explain(e))
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
      setMembers([])
      setInvites([])
      setLoaded(false)
      setRoleFor(null)
      setRemoveFor(null)
      closeInvite()
      refresh()
    }
  }

  /*
   * Смена роли и удаление участника (D1-14). Контракт и сервер умели это
   * давно (`PATCH`/`DELETE /weddings/{id}/members/{userId}`), экран — нет:
   * скомпрометированный помощник или ушедший координатор оставались в команде
   * навсегда. 409 `last_couple` показывается словами сервера.
   */
  const changeRole = async (userId: string, role: typeof ASSIGNABLE_ROLES[number]) => {
    if (!weddingId || !iAmCouple || memberBusy) return
    const origin = capture()
    setMemberBusy(true); setErr(null)
    try {
      await api.patch(url('/weddings/{weddingId}/members/{userId}', { weddingId, userId }), { role }, origin)
      if (!origin.isCurrent()) return
      setRoleFor(null)
      await load()
    } catch (e) { if (origin.isCurrent()) handleWriteError(e) } finally { setMemberBusy(false) }
  }
  const removeMember = async (userId: string) => {
    if (!weddingId || !iAmCouple || memberBusy) return
    const origin = capture()
    setMemberBusy(true); setErr(null)
    try {
      await api.delete(url('/weddings/{weddingId}/members/{userId}', { weddingId, userId }), origin)
      if (!origin.isCurrent()) return
      setRemoveFor(null)
      await load()
    } catch (e) {
      if (!origin.isCurrent()) return
      handleWriteError(e)
      /* Подтверждение начинается заново: взведённая кнопка рядом с отказом —
         необратимое действие под пальцем (тот же приём, что в отмене свадьбы). */
      setRemoveFor(null)
    } finally { setMemberBusy(false) }
  }

  /*
   * Код выпускает сервер: шторка открывается уже с готовым кодом, а не с
   * придуманным на клиенте. Пока запрос идёт, кнопка занята.
   *
   * Если человек успел нажать Escape, пока код выпускался, шторку не
   * открываем: поздний ответ выталкивал её обратно поверх экрана, который
   * человек только что закрыл. Ссылка при этом создана и видна в списке
   * активных — отменять выпуск задним числом было бы хуже.
   */
  const openInvite = async (r: typeof ROLES[number], trigger: HTMLButtonElement) => {
    if (!weddingId || !iAmCouple || busy) return
    const origin = capture()
    setBusy(true); setErr(null)
    inviteTrigger.current = trigger
    cancelled.current = false
    try {
      const created = await api.post(url('/weddings/{weddingId}/invites', { weddingId }), {
        role: SERVER_ROLE[r.id], label: t(r.name),
      }, origin)
      if (!origin.isCurrent()) return
      void load()
      if (cancelled.current) return
      if (!created?.code) throw new Error('Server did not return an invitation code')
      setInvite({ role: r, link: created.url || inviteUrl(created.code) })
    } catch (e) { if (origin.isCurrent()) handleWriteError(e) } finally { setBusy(false) }
  }

  const revoke = async (code?: string) => {
    if (!code || !iAmCouple || memberBusy) return
    const origin = capture()
    setMemberBusy(true); setErr(null)
    try {
      await api.delete(url('/invites/{code}', { code }), origin)
      if (origin.isCurrent()) await load()
    } catch (e) { if (origin.isCurrent()) handleWriteError(e) } finally { setMemberBusy(false) }
  }

  const rowValue = (iv: Invite) => iv.url ?? inviteUrl(iv.code ?? '')
  const rowCopyId = (iv: Invite) => JSON.stringify([iv.code, rowValue(iv)])
  const pageError = err ?? memberReadError

  return (
    <div className="pb-28">
      <TopBar back title={t('Наша команда')} sub={myWedding?.title} />
      <div className="px-5 mt-3 space-y-3.5">
        {pageError && <p role="alert" className="text-sm text-[var(--rose-ink)] leading-relaxed px-1">{pageError}</p>}
        {memberReadError && <button type="button" className="press card-s min-h-11 px-4 text-sm font-semibold" onClick={() => { setErr(null); refresh() }}>{t('Повторить')}</button>}
        {/* Без свадьбы приглашать некуда — но «свадьбы нет» не факт о вышедшем
            человеке (ERR-0278/R-278): не вошёл — зовём войти, а не заводить
            свадьбу заново. Молчащая кнопка хуже объяснения: человек жмёт и не
            понимает, почему ничего не происходит (R-05). */}
        {!weddingId && (isAuthorized() ? (
          <p className="text-[12px] text-[var(--soft)] leading-relaxed px-1">
            {t('Сначала создайте свадьбу — пройдите короткий опрос, и команду можно будет собирать.')}
          </p>
        ) : (
          <div className="text-center px-1">
            <p className="text-[12px] text-[var(--soft)] leading-relaxed">{t('Войдите, чтобы собрать команду')}</p>
            <button onClick={() => nav('/auth')} className="press mt-3 px-5 h-[40px] rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold">{t('Войти')}</button>
          </div>
        ))}
        {myRole && <div role="group" aria-label={t('Режим для родителей')}
          className="card flex flex-wrap items-center justify-between gap-2 px-4 py-2">
          {online && !mine.refreshing && <div className="space-y-1">
            <p className="text-sm">{t('Ваша роль')} · {t(ROLE_NAME[myRole] ?? myRole)}</p>
            {membersCurrent && <p className={cn('text-[var(--ink2)]', largeText ? 'text-sm' : 'text-xs')}>{t('Участников в команде')} · {members.length}</p>}
          </div>}
          <button type="button" aria-controls={teamMembersId} aria-pressed={largeText} onClick={() => setLargeText(value => value !== true)}
            className="min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold aria-pressed:bg-[var(--sage-soft)]">
            {t('Крупный шрифт')}
          </button>
        </div>}
        {/* Кто уже внутри */}
        <h2 className="font-serif-d text-lg">{t('Кто уже помогает')}</h2>
        <div id={teamMembersId} className="card px-4 py-1.5">
          {/* Утверждение о составе команды — только когда состав известен.
              При отказе сервера «Пока только вы» врало бы о том, что
              помощников нет. */}
          {!loaded && !pageError && weddingId && (
            <p className="text-[11.5px] text-[var(--soft)] py-4 text-center">{t('Загружаем…')}</p>
          )}
          {loaded && members.length === 0 && (
            <p className="text-[11.5px] text-[var(--soft)] py-4 text-center">{t('Пока только вы. Пригласите тех, кто планирует вместе с вами.')}</p>
          )}
          {members.map((m, k) => {
            const uid = m.user?.id ?? ''
            /* Действия над участником — только паре и не над собой (D1-14). */
            const actions = iAmCouple && !!uid && !!myId && uid !== myId && !m.isOwner
            return (
              <div key={uid || k} data-member={uid || undefined} className={cn('py-3.5', k !== members.length - 1 && 'border-b border-[var(--track)]')}>
                <div className="flex items-center gap-3">
                  <Tile icon={ROLE_ICON[m.role ?? 'helper'] ?? '🤝'} tile={ROLE_TILE[m.role ?? 'helper'] ?? 'bg-[var(--sage-soft)]'} size={42} />
                  <div className="flex-1 min-w-0">
                    <b className={cn('break-words', largeText ? 'text-[17px]' : 'text-[13px]')}>{m.user?.name || t('Без имени')}</b>
                    <p className={cn('text-[var(--soft)]', largeText ? 'text-sm' : 'text-[10px]')}>
                      {t(ROLE_NAME[m.role ?? ''] ?? m.role)}
                      {m.isOwner && <> · {t('Владелец свадьбы')}</>}
                    </p>
                  </div>
                  {m.role === 'couple' && <Crown size={14} className="text-[var(--gold-soft)]" />}
                  {actions && (
                    <>
                      <button onClick={() => { setRemoveFor(null); setRoleFor(roleFor === uid ? null : uid) }} disabled={memberBusy} className={cn('press min-h-11 font-bold text-[var(--rose-deep)] disabled:opacity-50', largeText ? 'text-sm' : 'text-xs')} aria-label={t('Сменить роль')}>{t('Роль')}</button>
                      <button onClick={() => { setRoleFor(null); setRemoveFor(removeFor === uid ? null : uid) }} disabled={memberBusy} className="press min-h-11 min-w-11 grid place-items-center text-[var(--rose-deep)] disabled:opacity-50" aria-label={t('Убрать из команды')}><X size={16} /></button>
                    </>
                  )}
                </div>
                {actions && roleFor === uid && (
                  <div className="flex flex-wrap gap-1.5 mt-2.5 pl-[54px]">
                    {ASSIGNABLE_ROLES.filter(r => r !== m.role).map(r => (
                      <button key={r} onClick={() => void changeRole(uid, r)} disabled={memberBusy} className={cn('press min-h-11 font-semibold px-3 rounded-full bg-[var(--card)] text-[var(--ink2)] disabled:opacity-50', largeText ? 'text-sm' : 'text-xs')} style={{ boxShadow: 'var(--shadow)' }}>
                        {t(ROLE_NAME[r])}
                      </button>
                    ))}
                  </div>
                )}
                {/* Первое нажатие — только вопрос; убрать из команды можно одним тапом,
                    а вернуть — только новой ссылкой. */}
                {actions && removeFor === uid && (
                  <div className={cn('flex flex-wrap items-center gap-3 mt-2.5 pl-[54px]', largeText ? 'text-sm' : 'text-xs')}>
                    <p className="w-full text-[var(--ink2)]">{m.user?.name || t('Без имени')} · {myWedding?.title}<br />{t('Убрать из команды? Доступ к свадьбе пропадёт сразу.')}</p>
                    <button onClick={() => setRemoveFor(null)} disabled={memberBusy} className="press min-h-11 font-semibold">{t('Отмена')}</button>
                    <button onClick={() => void removeMember(uid)} disabled={memberBusy} className="press min-h-11 font-bold text-[var(--rose-deep)] disabled:opacity-50">{t('Да, убрать')}</button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        {/* Раньше в примере стоял «Тимур» — имя из моков, а не из этой
            команды. Правило то же, что и на карточке пары: чужого имени на
            своём экране быть не должно. */}
        {/* «Мгновенно» обещало живой канал, которого у бюджета нет: данные
            общие на сервере и перечитываются при открытии экрана. */}
        <p className="text-[10.5px] text-[var(--soft)] px-1 leading-relaxed">{t('💡 Данные общие: расход, добавленный любым из команды, виден всем при следующем открытии бюджета.')}</p>

        {/* Пригласить — только паре (D1-25): помощнику и координатору сервер
            отвечает 403, а кнопка, за которой заведомо отказ, — кнопка без
            действия. Пока роль едет — «Загружаем…», не пришла — причина и
            «Повторить» (RF-03): без этого пара при отказе `GET /weddings`
            видела список участников без блока «Пригласить» и читала это как
            «приглашать нельзя» (R-179). Без свадьбы приглашать некуда —
            и спрашивать не о чем. */}
        {weddingId && <AsyncState q={mine} />}
        {online && myRole === 'couple' && !memberReadError && <>
          <div className="flex justify-between items-baseline px-1 mt-2">
            <h2 className="font-serif-d text-[18px]">{t('Пригласить')}</h2>
          </div>
          <div className="space-y-2.5">
            {ROLES.map(r => (
              <button key={r.id} onClick={event => void openInvite(r, event.currentTarget)} aria-disabled={busy || !iAmCouple} className="press w-full card p-4 flex items-center gap-3.5 text-left aria-disabled:opacity-50">
                <Tile icon={r.icon} tile={r.tile} size={46} />
                <div className="flex-1">
                  <b className="text-[14px]">{t(r.name)}</b>
                  <p className="text-[10.5px] text-[var(--soft)] mt-0.5 leading-snug">{t(r.desc)}</p>
                </div>
                <ChevronRight size={16} className="text-[var(--soft)]" />
              </button>
            ))}
          </div>
        </>}

        {/* Активные приглашения */}
        <div className="flex justify-between items-baseline px-1 mt-2">
          <h2 className="font-serif-d text-[18px]">{t('Активные ссылки')}</h2>
          {/* Число и «ссылок нет» — только по пришедшему списку: то же
              правило, что для состава команды выше. */}
          <span className="text-[10px] text-[var(--soft)]">{loaded ? `${invites.filter(x => !x.used).length} ${t('действуют')}` : '—'}</span>
        </div>
        <div className="card px-4 py-1.5">
          {loaded && invites.length === 0 && (
            <p className="text-[11.5px] text-[var(--soft)] py-4 text-center">{t('Активных ссылок нет.')}</p>
          )}
          {invites.map((iv, k) => (
            <div key={iv.code ?? k} className={cn('flex items-center gap-3 py-3.5 fade-up', k !== invites.length - 1 && 'border-b border-[var(--track)]')}>
              <Link2 size={15} className="text-[var(--sage-deep)] shrink-0" />
              <div className="flex-1 min-w-0">
                {/* Код сервер отдаёт только паре; остальным — роль и срок. */}
                <b className="text-[12.5px] tabular">{(iAmCouple && iv.code) || t(ROLE_NAME[iv.role ?? ''] ?? iv.role)}</b>
                <p className="text-[10px] text-[var(--soft)]">{iAmCouple && iv.code && <>{t(ROLE_NAME[iv.role ?? ''] ?? iv.role)} · </>}{daysLeft(iv.expiresAt, openedAt)}</p>
              </div>
              {/* Копировать и отзывать может только тот, кому сервер отдал код. */}
              {iAmCouple && !!iv.code && <>
                <div className="min-w-0 max-w-[42%] shrink-0 text-right">
                  <button type="button" disabled={memberBusy || rowCopy.busy} aria-busy={rowCopy.feedback?.id === rowCopyId(iv) && rowCopy.feedback.status === 'pending'}
                    onClick={() => void rowCopy.copy(rowCopyId(iv), rowValue(iv))} className="press text-[10.5px] font-bold text-[var(--sage-deep)] disabled:opacity-50">{t('Копия')}</button>
                  <p role="status" className="break-words text-xs">{rowCopy.feedback?.id === rowCopyId(iv)
                    ? rowCopy.feedback.status === 'copied' ? t('Скопировано')
                      : rowCopy.feedback.status === 'failed' ? t('Не получилось скопировать ссылку') : '' : ''}</p>
                </div>
                <button disabled={memberBusy || rowCopy.busy} onClick={() => void revoke(iv.code)} className="press text-[var(--rose-deep)] disabled:opacity-50" aria-label={t('Отозвать ссылку')}><X size={14} /></button>
              </>}
            </div>
          ))}
        </div>

        <div className="card-s px-4 py-3 flex gap-2.5">
          <Shield size={15} className="text-[var(--sage-deep)] shrink-0 mt-0.5" />
          {/* Отзыв гасит ссылку, а не участника: того, кто уже вошёл, пара
              убирает крестиком в строке участника (D1-14). */}
          <p className="text-[11px] text-[var(--ink2)] leading-relaxed"><b>{t('Безопасность:')}</b> {t('каждая ссылка одноразовая и живёт 7 дней. Отозвать можно в один тап — ссылка перестанет открываться.')}</p>
        </div>
        {weddingId && (myRole === 'helper' || myRole === 'coordinator') && <LeaveWedding weddingId={weddingId}
          title={myWedding?.title || t('Свадьба')} checking={!online || mine.refreshing} onAccessChanged={mine.reload} />}
      </div>

      {invite && online && myRole === 'couple' && <InviteSheet
        key={invite.link} role={invite.role} link={invite.link} capture={capture}
        trigger={inviteTrigger.current} onClose={closeInvite} onOpenChats={() => nav('/us/chats')} />}
    </div>
  )
}

function InviteSheet({ role, link, capture, trigger, onClose, onOpenChats }: {
  role: typeof ROLES[number]; link: string; capture: () => LegacyAction; trigger: HTMLButtonElement | null
  onClose: () => void; onOpenChats: () => void
}) {
  const field = useRef<HTMLInputElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const copying = useRef(false)
  const [status, setStatus] = useState<'idle' | 'pending' | 'copied' | 'failed'>('idle')


  const copy = async (openChats: boolean) => {
    if (copying.current || !field.current) return
    const origin = capture()
    const input = field.current
    const isCurrent = () => field.current === input && origin.isCurrent()
    copying.current = true
    setStatus('pending')
    const outcome = await staffCopyOutcome(() => copyText(link, isCurrent))
    if (!isCurrent()) return
    copying.current = false
    setStatus(outcome)
    if (outcome === 'copied' && openChats) onOpenChats()
  }

  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent showCloseButton={false}
      onOpenAutoFocus={event => { event.preventDefault(); close.current?.focus() }}
      onCloseAutoFocus={event => {
        event.preventDefault()
        if (trigger?.isConnected) trigger.focus()
      }}
      className="top-auto bottom-0 translate-y-0 max-w-[430px] sm:max-w-[430px] gap-0 max-h-[95dvh] overflow-y-auto rounded-b-none rounded-t-[32px] pb-[max(28px,env(safe-area-inset-bottom))]">
      <DialogTitle className="sr-only">{t('Пригласить в команду')}</DialogTitle>
      <div className="flex items-center gap-3">
        <Tile icon={role.icon} tile={role.tile} size={46} />
        <div className="flex-1">
          <h2 className="font-serif-d text-lg">{t(role.name)}</h2>
          <DialogDescription className="text-sm text-[var(--ink2)]">{t('ссылка одноразовая · живёт 7 дней')}</DialogDescription>
        </div>
        <button ref={close} type="button" aria-label={t('Закрыть')} onClick={onClose} className="press min-w-11 min-h-11 rounded-full bg-[var(--card)] grid place-items-center"><X size={16} aria-hidden="true" /></button>
      </div>
      <div className="flex flex-wrap gap-1.5 mt-4">
        {role.rights.map(right => <span key={right} className="text-xs font-semibold px-2.5 py-1.5 rounded-full bg-[var(--card)] text-[var(--ink2)] flex items-center gap-1"><Check size={12} aria-hidden="true" />{t(right)}</span>)}
      </div>
      <div className="flex items-center gap-2 mt-4">
        <input ref={field} aria-label={t('Ссылка приглашения')} readOnly value={link} onFocus={event => event.target.select()}
          className="min-w-0 flex-1 min-h-11 card-s px-3 text-sm" />
        <button type="button" aria-label={t('Копировать ссылку без закрытия')} aria-disabled={status === 'pending'} onClick={() => void copy(false)}
          className="press min-w-11 min-h-11 rounded-full card grid place-items-center aria-disabled:opacity-50"><Copy size={16} aria-hidden="true" /></button>
      </div>
      <p role="status" className="text-sm mt-2">{status === 'copied' ? t('Скопировано')
        : status === 'failed' ? t('Копирование недоступно. Выделите текст и скопируйте вручную.') : ''}</p>
      <button type="button" aria-disabled={status === 'pending'} onClick={() => void copy(false)}
        className="press w-full min-h-12 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] px-4 py-2 font-semibold text-sm mt-2 aria-disabled:opacity-50">{t('Скопировать ссылку')}</button>
      <button type="button" aria-disabled={status === 'pending'} onClick={() => void copy(true)}
        className="press w-full min-h-12 rounded-full card font-semibold text-sm mt-2 aria-disabled:opacity-50">{t('Скопировать и открыть чаты')}</button>
    </DialogContent>
  </Dialog>
}

/* Принятие приглашения: /join/:code */
/* Роль на экране приглашения выводится из ответа сервера, а не из строки кода:
   код читаемый, но он подсказка человеку, а не источник прав. */
const ROLE_CARD: Record<string, typeof ROLES[number]> = {
  couple: ROLES[0], helper: ROLES[1], coordinator: ROLES[2], vendor: ROLES[3],
}

export function Join() {
  const { code } = useParams()
  const scope = useLegacySessionKey(code ?? '')
  return <JoinInvitation key={scope} code={code ?? ''} />
}

const INACTIVE_INVITE = 'Ссылка недействительна: истекла, отозвана или уже использована'
const ACCEPTANCE_UNCONFIRMED = 'Принятие приглашения пока не подтверждено. Проверьте результат.'
const INVITE_WEDDING_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function JoinInvitation({ code }: { code: string }) {
  const nav = useNavigate()
  const { finishOnboarding, setWeddingId } = useStore()
  const invitation = useApi(() => code && navigator.onLine
    ? api.get(url('/invites/{code}', { code }), { auth: false }) : Promise.resolve(null), [code])
  const { data, online, checking, region, refresh, keepFocus } = usePrivateRead(invitation, undefined, true)
  const getAction = useLegacyActionScope(code)
  const [joined, setJoined] = useState<{ role: string; weddingTitle?: string; inviterName?: string } | null>(null)
  const [busy, setBusy] = useState<'accept' | 'check' | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [withdrawn, setWithdrawn] = useState(false)
  const [confirmation, setConfirmation] = useState<'needed' | 'rechecking' | null>(null)
  const pending = useRef<AbortController | null>(null)
  const restoreFocus = useRef(false)
  const exit = useRef<HTMLButtonElement>(null)
  const checkButton = useRef<HTMLButtonElement>(null)
  const joinedHeading = useRef<HTMLHeadingElement>(null)
  const denied = withdrawn || invitation.failure?.status === 410
  const needsConfirmation = confirmation !== null
  const canCheck = Boolean(code && online && (needsConfirmation || (denied && isAuthorized())))
  const preview = denied || confirmation === 'needed' ? null : data
  const role = preview?.role ? ROLE_CARD[preview.role] : undefined
  const reading = invitation.loading || checking
  const closed = (denied || (needsConfirmation && !role)) && !busy
  const readingStatus = reading && online && (!closed || confirmation === 'rechecking')
  const visibleStatus = busy ? !role : readingStatus

  useEffect(() => {
    if (joined) joinedHeading.current?.focus()
  }, [joined])

  const signIn = useCallback(() => {
    try { sessionStorage.setItem(JOIN_CODE_KEY, code) } catch { /* приватный режим — вернётся по ссылке */ }
    nav('/auth')
  }, [code, nav])

  useEffect(() => onSessionExpired(() => {
    const attempt = pending.current
    if (!attempt || attempt.signal.aborted || !code || isAuthorized()) return
    // Keep the invitation when refresh expires the session before its new screen mounts.
    attempt.abort()
    signIn()
  }), [code, signIn])
  useLayoutEffect(() => () => pending.current?.abort(), [])

  useLayoutEffect(() => {
    if (busy || (!denied && !needsConfirmation)) return
    if (document.activeElement === region.current || (restoreFocus.current && document.activeElement === document.body)) {
      const target = needsConfirmation && canCheck ? checkButton : exit
      target.current?.focus({ preventScroll: true })
    }
    restoreFocus.current = false
  }, [busy, canCheck, denied, needsConfirmation, region])

  const resolveInvitation = async (mode: 'accept' | 'check') => {
    if (!code || !navigator.onLine || pending.current) return
    if (mode === 'accept' ? !preview || !role : !canCheck) return
    if (mode === 'check' && !isAuthorized()) { signIn(); return }

    const action = getAction()
    const attempt = new AbortController()
    const options = { signal: attempt.signal, assertCurrent: action.assertCurrent }
    pending.current = attempt
    restoreFocus.current = region.current?.contains(document.activeElement) === true
    setBusy(mode)
    setErr(null)
    if (mode === 'check') setConfirmation('needed')
    try {
      const accepted = mode === 'accept'
        ? await api.post(url('/invites/{code}/accept', { code }), undefined, options)
        : await api.get(url('/invites/{code}/acceptance', { code }), options)
      if (attempt.signal.aborted || !action.isCurrent()) return
      if (typeof accepted?.weddingId !== 'string' || !INVITE_WEDDING_ID.test(accepted.weddingId)
        || typeof accepted.role !== 'string' || !Object.hasOwn(ROLE_CARD, accepted.role)) {
        throw new Error(t(ACCEPTANCE_UNCONFIRMED))
      }
      setWeddingId(accepted.weddingId)
      setJoined({ role: accepted.role, ...(mode === 'accept' && { weddingTitle: preview?.weddingTitle, inviterName: preview?.inviterName }) })
    } catch (e) {
      if (attempt.signal.aborted || !action.isCurrent()) return
      /* Без входа принять нельзя — ведём на вход, а код запоминаем (D1-21):
         после согласия экран входа вернёт сюда. Раньше здесь был только
         текст «Сначала войдите», без перехода и без памяти о коде. */
      if (e instanceof ApiError && e.status === 401) {
        signIn()
        return
      }
      if (e instanceof ApiError && e.status === 410) {
        if (mode === 'accept') { keepFocus(); setConfirmation(null); setWithdrawn(true) }
        else if (!withdrawn) {
          // A 410 can precede the original commit. Invalidate the old preview before allowing a fresh one.
          refresh()
          setConfirmation('rechecking')
        }
      } else if (mode === 'accept' && (!(e instanceof ApiError) || e.isDown || e.status === 408)) {
        keepFocus()
        setConfirmation('needed')
      } else {
        setErr(explainError(e))
      }
    } finally {
      pending.current = null
      if (!attempt.signal.aborted && action.isCurrent()) setBusy(null)
    }
  }

  if (joined) return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center fade-up">
      <div className="w-[92px] h-[92px] rounded-full grad flex items-center justify-center text-[var(--on-grad)] pop" style={{ boxShadow: '0 20px 44px -14px rgba(201,138,138,.6)' }}><Heart size={36} fill="#fff" /></div>
      <h1 ref={joinedHeading} tabIndex={-1} className="font-serif-d text-[28px] mt-7">{t('Вы в команде!')}</h1>
      {joined.weddingTitle && <p className="text-lg mt-3 break-words">{joined.weddingTitle}</p>}
      <p className="text-sm text-[var(--ink2)] mt-2">{t('Ваша роль')} · {t(ROLE_CARD[joined.role]!.name)}</p>
      {joined.inviterName && <p className="text-sm text-[var(--ink2)] mt-2">{joined.inviterName} {t('добавил(а) вас в пространство свадьбы. Организуем вместе!')}</p>}
      <button onClick={() => { finishOnboarding(); nav('/home') }} className="press w-full min-h-14 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] px-4 py-3 font-semibold text-sm mt-8">{t('Открыть нашу свадьбу ✨')}</button>
    </div>
  )

  const message = busy ? null : closed && !needsConfirmation ? t(INACTIVE_INVITE)
    : !online ? t('Нет связи с сервером') : needsConfirmation ? err ?? t(ACCEPTANCE_UNCONFIRMED)
    : err ?? (!reading && (invitation.error || invitation.forbiddenText))

  return (
    <div ref={region} role="region" tabIndex={-1} aria-label={t('Приглашение')} className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      {role && <Tile icon={role.icon} tile={role.tile} size={72} />}
      {/* Без ответа сервера имени свадьбы нет — не склеиваем заглушку с
          «приглашают вас», иначе выходит «Вас приглашают приглашают вас». */}
      <h1 className="font-serif-d text-[26px] mt-6">
        {preview?.weddingTitle ? <>{preview.weddingTitle}<br />{t('приглашают вас')}</> : t('Приглашение')}
      </h1>
      {role && <p className="text-[12.5px] text-[var(--soft)] mt-2">{t('как')} <b className="text-[var(--rose-ink)]">{t(role.name).toLowerCase()}</b></p>}
      {message && <p role="alert" className="text-[12px] text-[var(--rose-ink)] mt-3 leading-relaxed">{message}</p>}
      {role && <div className="card p-4 mt-6 w-full text-left">
        <span className="text-[10px] tracking-[.16em] uppercase text-[var(--soft)] font-semibold">{t('Вам будет доступно')}</span>
        <div className="mt-2.5 space-y-1.5">
          {role.rights.map(r => <p key={r} className="text-[12px] text-[var(--ink2)] flex items-center gap-2"><Check size={12} className="text-[var(--sage-deep)]" />{t(r)}</p>)}
        </div>
      </div>}
      <span role="status" className={visibleStatus ? 'mt-3 text-[12px] text-[var(--soft)]' : 'sr-only'}>
        {busy ? t('Секунду…') : readingStatus ? t('Проверяем доступ…') : ''}
      </span>
      {role && <button onClick={() => void resolveInvitation('accept')} disabled={busy !== null} className={cn('press w-full min-h-14 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] px-4 py-3 font-semibold text-sm mt-5', busy && 'opacity-50')}>{busy ? t('Секунду…') : t('Принять приглашение')}</button>}
      {canCheck && busy !== 'accept' && (
        <button ref={checkButton} onClick={() => void resolveInvitation('check')} disabled={busy === 'check'} className="press w-full p-2 text-center text-[12px] text-[var(--soft)] mt-4">{t('Проверить принятие')}</button>
      )}
      {/* Тупика быть не должно: приглашение не открылось — человек всё равно
          должен куда-то уйти, а не остаться на экране с одной серой кнопкой. */}
      {!role && busy !== 'accept' && (
        <button ref={exit} onClick={() => nav('/')} className="press w-full text-center text-[12px] text-[var(--soft)] mt-4">{t('Открыть приложение')}</button>
      )}
      {!closed && !busy && online && !reading && invitation.failure?.isDown && (
        <button onClick={refresh} className="press w-full p-2 text-center text-[12px] text-[var(--soft)]">{t('Повторить')}</button>
      )}
      {role && <p className="text-[10px] text-[var(--soft2)] mt-4 flex items-center gap-1.5"><Users size={11} />{t('код')} {code}{t('· одноразовый')}</p>}
    </div>
  )
}
