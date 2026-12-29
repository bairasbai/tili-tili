import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { acceptTillyAction } from '@/lib/api/tillyActions'
const TillyActionCards = lazy(() => import('@/components/TillyActionCards').then(module => ({ default: module.TillyActionCards })))
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { ChevronLeft, Send, Settings, Globe, Bell, Shield, ShieldCheck, LogOut, FileText, LifeBuoy, Store, PartyPopper, GitCompareArrows, Flag, Mic } from 'lucide-react'
import { Tile, TopBar } from '@/components/chrome'
import { AsyncState, ready } from '@/components/AsyncState'
import { useStore } from '@/lib/store'
import { cn, goBack } from '@/lib/utils'
import { ReferralCopyButton } from '@/components/ReferralCopyButton'
import { getI18nLang, t, reloadToRoot } from '@/lib/i18n'
import { ComplaintSheet } from '@/components/ComplaintSheet'
import { ChatMessageEdit, ChatMessageEditedMark } from '@/components/ChatMessageEdit'
import { preferChatMessageRevision } from '@/lib/chatMessageRevision'
import { explainError, useApi } from '@/lib/api/useApi'
import { api, ApiError, beginLocalSessionAction, isAuthorized, onSessionChanged, onSessionExpired, url } from '@/lib/api/client'
import { editMessage, getChats, getMessages, getMessageRevisions, openChatSocket, sendMessage, sendTyping } from '@/lib/api/chats'
import { getWedding } from '@/lib/api/weddingData'
import { listMyWeddings } from '@/lib/api/wedding'
import { getVendorProfile } from '@/lib/api/vendor'
import { applyReferralCode, getMe, getReferral, signOutEverywhere } from '@/lib/api/auth'
import { DatePicker } from '@/components/DatePicker'
import { WeddingDateChange, type TimelineRepairTarget } from '@/components/WeddingDateChange'
import { OrganizerSeasonBoard } from '@/components/OrganizerSeasonBoard'
import { formatWeddingDate } from '@/lib/weddingDate'
import { useVendorReturn, useVendorReturnContext } from './useVendorReturn'
import { useLegacySessionKey } from '@/lib/useLegacyActionScope'

const profileRoles: Record<string, string> = { couple: 'Пара', helper: 'Помощник', coordinator: 'Координатор', vendor: 'Подрядчик' }

/* «Мы» — профиль пары */
export function Us() {
  const nav = useNavigate()
  const [retired, setRetired] = useState(false)
  const origin = useRef<ReturnType<typeof beginLocalSessionAction> | null>(null)
  const assertOrigin = useCallback(() => {
    if (!origin.current) throw new Error('Profile reader closed')
    origin.current.assertCurrent()
  }, [])
  const isOriginCurrent = useCallback(() => { try { assertOrigin(); return true } catch { return false } }, [assertOrigin])
  useLayoutEffect(() => {
    if (retired) return
    const action = beginLocalSessionAction(); origin.current = action
    const changed = onSessionChanged(() => setRetired(true)), expired = onSessionExpired(() => setRetired(true))
    return () => { origin.current = null; action.close(); changed(); expired() }
  }, [retired])
  if (retired) return <div className="pb-28"><TopBar title={t('Мы')} /><p role="alert" className="px-5 mt-6 text-[13px] text-[var(--soft)]">{t('Доступ и данные требуют нового чтения')}</p><button className="press mx-5 mt-4 px-5 py-3 rounded-full grad text-[var(--on-grad)]" onClick={() => nav('/auth')}>{t('Войти')}</button></div>
  return <SessionUs assertOrigin={assertOrigin} isOriginCurrent={isOriginCurrent} />
}

function SessionUs({ assertOrigin, isOriginCurrent }: { assertOrigin: () => void; isOriginCurrent: () => boolean }) {
  const { lang, setLang, weddingDate, setWeddingDate, weddingId, forgetSession } = useStore()
  const options = { assertCurrent: assertOrigin }
  /* Своя свадьба, а не «Алина Козлова & Тимур Волков» из моков: имя, город и
     площадка хранятся у неё. Экран профиля показывал чужую пару каждому. */
  const wq = useApi(() => weddingId ? getWedding(weddingId, options) : Promise.resolve(null), [weddingId])
  const wedding = ready(wq) && !wq.refreshing ? wq.data : null
  const memberships = useApi(() => weddingId ? listMyWeddings(options) : Promise.resolve([]), [weddingId])
  const profileReturn = useVendorReturn('profile', ready(memberships) && !memberships.refreshing)
  const role = ready(memberships) ? memberships.data?.find(item => item.id === weddingId)?.role : undefined
  const [dateErr, setDateErr] = useState<string | null>(null)
  const nav = useNavigate()
  const [datePicker, setDatePicker] = useState(false)
  const dateButtonRef = useRef<HTMLButtonElement>(null)
  /* Реферальный код — свой, а не написанный в разметке. */
  const ref = useApi(() => getReferral(options), [])
  /*
   * Чужой код (ревью D1-22). Экран показывал свой код и «приглашено: 0», а
   * ввести код, по которому пришёл, было негде — `POST /referral/{code}/apply`
   * не звал никто, и счётчик у всех навсегда оставался нулём.
   */
  const [refCode, setRefCode] = useState<string | null>(null)
  const [refBusy, setRefBusy] = useState(false)
  const [refDone, setRefDone] = useState(false)
  const [refErr, setRefErr] = useState<string | null>(null)
  const applyCode = async () => {
    const code = (refCode ?? '').trim().toUpperCase()
    if (!code || refBusy || !isOriginCurrent()) return
    setRefBusy(true); setRefErr(null)
    try {
      await applyReferralCode(code, options)
      assertOrigin()
      setRefDone(true)
      setRefCode(null)
      ref.reload()
    } catch (e) { if (isOriginCurrent()) setRefErr(explainError(e)) } finally { if (isOriginCurrent()) setRefBusy(false) }
  }
  /* Выход — тот же, что «Выйти со всех устройств» в настройках (D1-20/D4-05):
     кнопка была `nav('/auth')` без единого запроса и без очистки устройства.
     После очистки устройства — память стора (RF-01): переход на вход не
     перезагружает страницу, и без сброса мозаика с телефонами подрядчиков
     открывалась «Назад» без токена. */
  const [leaving, setLeaving] = useState(false)
  /* Отказ сервера по делу — словами под кнопкой, токены на месте (ревью 015, FA2). */
  const [leaveErr, setLeaveErr] = useState<string | null>(null)
  const signOut = async () => {
    if (leaving || !isOriginCurrent()) return
    setLeaving(true)
    setLeaveErr(null)
    try {
      await signOutEverywhere(options)
    } catch (e) {
      if (!isOriginCurrent()) return
      setLeaveErr(explainError(e))
      setLeaving(false)
      return
    }
    if (isAuthorized()) return
    forgetSession()
    nav('/auth')
  }
  /* Признак сотрудника приходит в своём профиле. Пробный запрос в саму панель
     сюда не годится: код `forbidden` не отличает «не сотрудник» от «нет
     согласия», и меню ходило бы в админку при каждом открытии экрана. */
  const me = useApi(() => getMe(options), [])
  const vendor = useApi(() => getVendorProfile(options).catch(error => {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }), [])
  // Время в теле компонента запрещено (R-04) — снимаем один раз.
  const [today] = useState(() => new Date())
  return (
    <div ref={profileReturn.region} tabIndex={-1} className="pb-28">
      <TopBar title={t('Мы')} sub={t('Профиль пары и настройки')} />
      <div className="px-5 mt-3">
        <div className="card p-5 text-center fade-up">
          {/* Буквы — из названия своей свадьбы. «А» и «Т» стояли константами
              и не менялись ни у кого. */}
          <div className="flex justify-center -space-x-3.5">
            {(wedding?.title ?? '').split(/[&♥+]/).slice(0, 2).map((part, i) => (
              <div key={i} className={cn('w-16 h-16 rounded-full text-[var(--on-grad)] font-serif-d text-[26px] flex items-center justify-center border-4 border-[var(--card)]', i === 0 ? 'bg-[var(--rose)]' : 'bg-[var(--sage)]')}>
                {part.trim()[0] ?? '·'}
              </div>
            ))}
          </div>
          <b className="font-serif-d text-[20px] block mt-3">{wedding?.title ?? t('Ваша свадьба')}</b>
          {role && <p className="mt-1 text-sm text-[var(--ink2)]">{t('Ваша роль')} · {t(profileRoles[role] ?? role)}</p>}
          {/* Отказ на своей свадьбе раньше не показывался: карточка молча
              стояла с «Ваша свадьба» вместо названия. */}
          {wq.error && <p role="alert" className="text-[11px] text-[var(--rose-ink)] mt-1 leading-relaxed">{wq.error}</p>}
          <button ref={dateButtonRef} onClick={() => setDatePicker(true)} className="press text-[11.5px] text-[var(--soft)] mt-1 underline decoration-dotted underline-offset-4">
            {[weddingDate ? formatWeddingDate(weddingDate) : t('Выбрать дату свадьбы'), wedding?.city?.name].filter(Boolean).join(' · ')}
          </button>
          <button onClick={() => nav('/us/team')} className="press mt-4 px-5 min-h-11 rounded-full bg-[var(--bg)] text-sm font-semibold text-[var(--rose-deep)]">
            {t('Люди и доступ')}
          </button>
        </div>

        <OrganizerSeasonBoard assertOrigin={assertOrigin} />

        {/* Код выдаёт сервер. Здесь стояло «ТИЛИ-АЛИНА · приглашено: 2» —
            код выдуманной пары, который кнопка «Копировать» клала человеку в
            буфер обмена. Своего кода он при этом не узнавал никогда. */}
        <div className="card p-5 mt-4 relative overflow-hidden">
          <div className="absolute -right-8 -top-8 w-28 h-28 rounded-full bg-[var(--rose-soft)] opacity-70" />
          <span className="text-[10px] tracking-[.18em] uppercase text-[var(--rose-deep)] font-semibold relative">{t('Реферальная программа')}</span>
          {/* «3 000 ₽ на премиум-функции» обещало начисление, которого нет
              (`/referral/{code}/apply` только записывает, кто кого привёл), и
              функции, которых нет: приложение бесплатно целиком. «Пока не
              начисляются» тоже обещало — начисления в коде нет (R-174). */}
          <p className="text-[12px] text-[var(--ink2)] mt-2 leading-relaxed relative">{t('Пригласите пару по своему коду: когда она введёт его здесь, счётчик вырастет. Бонусов за приглашения нет — приложение бесплатно.')}</p>
          {ready(ref) && ref.data?.code ? (
            <div className="flex items-center gap-2.5 mt-3.5 relative">
              <div className="flex-1 card-s px-4 py-3 flex items-center justify-between">
                <b className="text-[13px] tracking-[.12em]">{ref.data.code}</b>
                <span className="text-[9.5px] text-[var(--soft)]">{t('приглашено:')} {ref.data.invited ?? 0}</span>
              </div>
              <ReferralCopyButton key={ref.data.code} value={ref.data.code} isOriginCurrent={isOriginCurrent} />
            </div>
          ) : (
            <p className="text-[11px] text-[var(--soft)] mt-3.5 relative">{t('Код появится, когда сервер его выдаст.')}</p>
          )}
          {/* Чужой код: один раз на аккаунт, отказ — словами сервера (D1-22). */}
          {refDone ? (
            <p className="text-[11px] text-[var(--sage-deep)] mt-3 relative">{t('Код применён')}</p>
          ) : refCode === null ? (
            <button onClick={() => setRefCode('')} className="press text-[11.5px] font-semibold text-[var(--rose-deep)] mt-3 relative">{t('У меня есть код')}</button>
          ) : (
            <div className="flex items-center gap-2.5 mt-3 relative">
              <input value={refCode} onChange={e => setRefCode(e.target.value)} onKeyDown={e => e.key === 'Enter' && void applyCode()} autoFocus
                placeholder="ТИЛИ-ИМЯ" className="flex-1 card-s px-4 py-3 text-[13px] tracking-[.12em] outline-none placeholder:text-[var(--soft2)]" />
              <button onClick={() => void applyCode()} disabled={refBusy || !refCode.trim()} className="press h-[44px] px-5 rounded-full card-s text-[12px] font-semibold disabled:opacity-40">{refBusy ? t('Секунду…') : t('Применить')}</button>
            </div>
          )}
          {refErr && <p role="alert" className="text-[11px] text-[var(--rose-ink)] mt-2 relative">{refErr}</p>}
        </div>

        <div className="card px-4 py-1.5 mt-4">
          {[
            { id: 'profile', icon: Settings, label: t('Настройки'), tile: 'bg-[var(--peach)]', to: '/settings#profile' },
            /* Подпись «22:00–09:00» отсюда убрана: она никогда не
               рисовалась (поле `badge` не читается), а тихие часы теперь
               настраиваются и могут быть выключены. */
            { id: 'notifications', icon: Bell, label: t('Уведомления и тихие часы'), tile: 'bg-[var(--honey)]', to: '/settings#notifications' },
            { id: 'support', icon: LifeBuoy, label: t('Поддержка и FAQ'), tile: 'bg-[var(--rose-soft)]', to: '/support' },
            { id: 'offer', icon: FileText, label: t('Оферта'), tile: 'bg-[var(--blue)]', to: '/legal/offer' },
            { id: 'privacy', icon: FileText, label: t('Персональные данные'), tile: 'bg-[var(--blue)]', to: '/legal/privacy' },
            { id: 'devices', icon: Shield, label: t('Сессии и устройства'), tile: 'bg-[var(--sage-soft)]', to: '/settings#devices' },
          ].map(it => (
            <button key={it.id} ref={button => profileReturn.row(it.id, button)} onClick={() => profileReturn.open(it.id, it.to)} className="press w-full flex items-center gap-3 py-3.5 text-left border-b border-[var(--track)] last:border-none">
              <Tile icon={<it.icon aria-hidden="true" size={16} className="text-[var(--ink2)]" />} tile={it.tile} size={38} />
              <span className="flex-1 text-[13px] font-medium ml-1">{it.label}</span>
            </button>
          ))}
          <div className="flex items-center gap-3 py-3.5">
            <Tile icon={<Globe aria-hidden="true" size={16} className="text-[var(--ink2)]" />} tile="bg-[var(--lav)]" size={38} />
            <span className="flex-1 text-[13px] font-medium ml-1">{t('Язык интерфейса')}</span>
            <div className="flex bg-[var(--bg)] rounded-full p-1">
              {(['ru', 'en'] as const).map(l => (
                <button key={l} onClick={() => { if (l !== lang) { setLang(l); reloadToRoot() } }} className={cn('press px-3.5 py-1.5 rounded-full text-[11px] font-bold uppercase', lang === l ? 'grad text-[var(--on-grad)]' : 'text-[var(--soft)]')}>{l}</button>
              ))}
            </div>
          </div>
        </div>

        <div className="card px-4 py-1.5 mt-3.5">
          {[
            { icon: GitCompareArrows, label: t('Сравнение подрядчиков'), tile: 'bg-[var(--lav)]', to: '/compare' },
            { icon: Bell, label: t('Избранное'), tile: 'bg-[var(--rose-soft)]', to: '/favorites' },
            { icon: FileText, label: t('Заметки и идеи'), tile: 'bg-[var(--peach)]', to: '/notes' },
            { icon: Mic, label: t('Клятвы и тосты'), tile: 'bg-[var(--lav)]', to: '/tools/speech' },
            { icon: PartyPopper, label: t('После свадьбы'), tile: 'bg-[var(--honey)]', to: '/after' },
            ...(ready(vendor) && !vendor.refreshing && (vendor.data === null || vendor.data?.id) ? [{ icon: Store,
              label: t(vendor.data ? 'Кабинет специалиста' : 'Стать специалистом'), tile: 'bg-[var(--sage-soft)]', to: '/vendor-app' }] : []),
            /* Панель платформы — только сотруднику и только по ответу сервера.
               Пока ответа нет, пункта нет вовсе: показывать его всем и ловить
               403 на входе значит обещать раздел, которого у человека не будет. */
            ...(me.data?.isStaff === true
              ? [{ icon: ShieldCheck, label: t('Админка'), tile: 'bg-[var(--blue)]', to: '/admin' }]
              : []),
          ].map(it => (
            <button key={it.label} onClick={() => nav(it.to)} className="press w-full flex items-center gap-3 py-3.5 text-left border-b border-[var(--track)] last:border-none">
              <Tile icon={<it.icon aria-hidden="true" size={16} className="text-[var(--ink2)]" />} tile={it.tile} size={38} />
              <span className="flex-1 text-[13px] font-medium ml-1">{it.label}</span>
            </button>
          ))}
        </div>

        <button onClick={() => void signOut()} disabled={leaving} className="press w-full card-s mt-4 py-4 text-[13px] font-semibold text-[var(--rose-deep)] flex items-center justify-center gap-2 disabled:opacity-50">
          <LogOut size={15} /> {leaving ? t('Секунду…') : t('Выйти из аккаунта')}
        </button>
        <p className="mt-2 px-1 text-xs text-[var(--ink2)]">{t('Выйти со всех устройств')}</p>
        {leaveErr && <p role="alert" className="text-[11.5px] text-[var(--rose-ink)] leading-relaxed mt-2 px-1">{leaveErr}</p>}
        <p className="text-center text-[10px] text-[var(--soft2)] mt-4">{t('Тили-тили v0.1 · MVP · сделано с любовью в Уфе')}</p>
      </div>

      {datePicker && weddingId && <WeddingDateChange key={weddingId} weddingId={weddingId} currentDate={weddingDate} now={today}
        returnFocusRef={dateButtonRef}
        onApply={async (date, confirmation) => { await setWeddingDate(date, confirmation); wq.reload() }}
        onRepairBlock={role === 'couple' && !memberships.refreshing ? blockId => {
          if (!isOriginCurrent()) return
          const timelineRepair: TimelineRepairTarget = { weddingId, blockId, currentDate: weddingDate }
          nav('/wedding/timeline', { state: { timelineRepair } })
        } : undefined}
        onClose={() => setDatePicker(false)} />}
      {datePicker && !weddingId && (
        <DatePicker
          value={weddingDate}
          now={today}
          /* Перенос уходит на сервер и может не пройти: дата бывает занята у
             забронированной команды (409). Пока ответа нет, шторку не
             закрываем, а отказ показываем словами. */
          onPick={(iso) => void (async () => {
            if (!isOriginCurrent()) return
            setDateErr(null)
            try { await setWeddingDate(iso); assertOrigin(); setDatePicker(false) } catch (e) { if (isOriginCurrent()) setDateErr(explainError(e)) }
          })()}
          error={dateErr}
          onClose={() => setDatePicker(false)}
        />
      )}
    </div>
  )
}

/*
 * Список чатов.
 *
 * Прежний список был витриной: «Елена Смирнова · Отправила вам договор»,
 * «Артём Краснов · Аванс получил», «Чат дня X · откроется 13 июня» — одни и
 * те же пять строк у каждого, кто открывал экран. Теперь чаты приходят с
 * сервера: у пары — подрядчики, команда и день X, у подрядчика — его пары.
 *
 * Режим кабинета (`home="/vendor-app"`, фича 007): тот же экран по адресу
 * `/vendor-app/chats`. Список — из того же `GET /chats`: сервер сам подписывает
 * чаты подрядчика названием свадьбы. Меняются только слова и адреса — заголовок
 * «Чаты с парами», строки ведут в переписку кабинета, «назад» — в кабинет, а не
 * на главную пары. До этого у `/vendor-app` маршрута чатов не было вовсе:
 * подрядчик отвечал на заявку и продолжить переписку не мог. Файл не
 * разрезается: `Chats`/`Chat` живут здесь (`react-refresh/only-export-components`).
 */
export function Chats({ home }: { home?: '/vendor-app' }) {
  const session = useLegacySessionKey('vendor-chats')
  return <ChatsView key={home ? session : 'pair-chats'} home={home} />
}

function ChatsView({ home }: { home?: '/vendor-app' }) {
  const nav = useNavigate()
  const cabinet = home === '/vendor-app'
  const chatsBase = cabinet ? '/vendor-app/chats' : '/us/chats'
  const { weddingId, sessionRevision } = useStore()
  const location = useLocation()
  const origin = location.state as { assistantUnavailable?: boolean; weddingId?: string | null; sessionRevision?: number } | null
  const assistantUnavailable = !cabinet && origin?.assistantUnavailable === true
    && origin.weddingId === weddingId && origin.sessionRevision === sessionRevision
  const returnedSearch = useVendorReturnContext<string>('vendor-chats')
  const [q, setQ] = useState(cabinet ? returnedSearch ?? '' : '')
  /* «Сейчас» для сравнения со сроком открытия чата дня X — не в отрисовке
     (D4-22), а вместе с опросом: снятое один раз при монтировании оно
     держало «Откроется 14 июня 09:00» и после девяти, пока экран не
     перемонтируют (RF-05, R-171). */
  const [now, setNow] = useState(() => Date.now())
  /* Список тоже перечитывается сам. Живого канала у него нет — он не про
     конкретный чат, — но человек, оставивший экран открытым, иначе не увидит
     ни новой реплики, ни значка непрочитанного, пока не уйдёт и не вернётся. */
  const list = useApi(() => getChats(), [])
  const { region, row, open } = useVendorReturn<string>('vendor-chats', cabinet && ready(list) && !list.refreshing)
  const searchField = useRef<HTMLInputElement>(null)
  /* Опрос — через `reload()`, а не через счётчик в зависимостях: смена
     зависимостей для `useApi` — «другой запрос», список пустел с «Загружаем…»
     каждые полминуты (тот же класс, что RF-02 на дне X). */
  const reloadList = useRef(list.reload)
  useEffect(() => { reloadList.current = list.reload })
  useEffect(() => {
    const poll = window.setInterval(() => { setNow(Date.now()); reloadList.current() }, 30_000)
    return () => window.clearInterval(poll)
  }, [])
  const chats = list.data ?? []
  const shown = chats.filter(c =>
    (c.title ?? '').toLowerCase().includes(q.toLowerCase()) ||
    (c.lastMessage ?? '').toLowerCase().includes(q.toLowerCase()))

  return (
    <div className="pb-28">
      <TopBar back fallback={home}
        title={cabinet ? t('Чаты с парами') : t('Чаты')}
        sub={cabinet ? t('Пары · команды забронированных свадеб') : t('Подрядчики · команда · день X')} />
      {assistantUnavailable && <div className="mx-5 mt-3 flex flex-wrap items-center justify-between gap-2 card px-4 py-2">
        <p role="status" className="text-sm">{t('Не нашли чат с Тилем для выбранной свадьбы.')}</p>
        <button type="button" onClick={() => nav(location.pathname + location.search + location.hash, { replace: true })}
          className="press min-h-11 text-sm font-semibold text-[var(--rose-ink)]">{t('Закрыть')}</button>
      </div>}
      <AsyncState q={list} />
      <div ref={cabinet ? region : undefined} tabIndex={cabinet ? -1 : undefined} className="px-5 mt-3">
        {cabinet && <p className="mb-2 text-xs text-[var(--soft)]">{t('Поиск по названию и последнему сообщению')}</p>}
        <input ref={cabinet ? searchField : undefined} type="search" value={q} onChange={e => setQ(e.target.value)} aria-label={t('Поиск по чатам…')}
          placeholder={t('Поиск по чатам…')} className="w-full min-h-11 card-s px-4 py-3 text-sm placeholder:text-[var(--soft)]" />
        {cabinet && q !== '' && <button type="button" className="press min-h-11 text-sm font-semibold text-[var(--rose-ink)]"
          onClick={() => { setQ(''); searchField.current?.focus() }}>{t('Очистить поиск')}</button>}
      </div>
      {ready(list) && chats.length > 0 && !shown.length && (
        <div className="px-5 mt-3">
          <p role="status" className="text-sm text-[var(--ink2)]">{t(cabinet ? 'Совпадений в названиях и последних сообщениях нет.' : 'По этому запросу чаты не найдены.')}</p>
          {!cabinet && <button type="button" className="press min-h-11 text-sm font-semibold text-[var(--rose-ink)]" onClick={() => setQ('')}>
            {t('Очистить поиск')}
          </button>}
        </div>
      )}
      {!chats.length && ready(list) && (
        <p className="px-5 mt-4 text-[12.5px] text-[var(--soft)] leading-relaxed">
          {cabinet
            ? t('Чатов пока нет. Они появляются, когда пара пишет вам из каталога или бронирует вас.')
            : t('Чатов пока нет. Они появляются, когда вы пишете подрядчику из каталога или собираете команду свадьбы.')}
        </p>
      )}
      <div className="px-5 mt-3 space-y-2.5 stagger">
        {shown.map(c => (
          <button key={c.id} ref={cabinet ? node => row(c.id, node) : undefined} type="button"
            onClick={() => cabinet ? open(c.id, `${chatsBase}/${c.id}`, undefined, q) : nav(`${chatsBase}/${c.id}`)}
            className="press w-full card-s p-3.5 flex items-center gap-3 text-left fade-up">
            <Tile icon={CHAT_ICON[c.kind ?? ''] ?? '💬'} tile={CHAT_TILE[c.kind ?? ''] ?? 'bg-[var(--track)]'} size={48} />
            <div className="flex-1 min-w-0">
              <div className="flex justify-between items-baseline gap-2">
                <b className={cn('text-[13.5px]', cabinet ? 'min-w-0 break-words [overflow-wrap:anywhere]' : 'truncate')}>{c.title}</b>
                {/* Чат убранного своего подрядчика: читать можно, писать некому
                    (`Chat.closed`, фича 005) — строка говорит это до открытия. */}
                {c.closed && <span className="text-[9px] font-bold px-2 py-0.5 rounded-full bg-[var(--track)] text-[var(--track-ink)] shrink-0">{t('закрыт')}</span>}
                {!cabinet && c.kind === 'vendor' && c.leadDeclined && (
                  <span className="text-[10px] font-bold text-[var(--rose-ink)]">{t('Заявка отклонена')}</span>
                )}
              </div>
              {cabinet && c.kind && CABINET_CHAT_TYPE[c.kind] && <p className="mt-0.5 text-xs font-semibold text-[var(--soft)]">{t(CABINET_CHAT_TYPE[c.kind]!)}</p>}
              {/* Чат дня X до срока закрыт — вместо реплики говорим, когда он
                  откроется. Пустая строка читалась бы как «сообщений нет». */}
              <p className="text-[11.5px] text-[var(--soft)] truncate mt-0.5">
                {c.kind === 'day' && c.openFrom && new Date(c.openFrom).getTime() > now
                  ? `${t('Откроется')} ${new Date(c.openFrom).toLocaleString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`
                  : c.lastMessage || t('Сообщений пока нет')}
              </p>
            </div>
            {!!c.unread && <span className={cn('h-5 rounded-full grad text-[var(--on-grad)] text-[10px] font-bold flex items-center justify-center shrink-0', cabinet ? 'min-w-5 px-1' : 'w-5')}>
              {cabinet && <span className="sr-only">{t('Непрочитанных сообщений:')} </span>}{c.unread}
            </span>}
          </button>
        ))}
      </div>
    </div>
  )
}

const CABINET_CHAT_TYPE: Partial<Record<string, string>> = {
  vendor: 'Чат с парой', team: 'Команда свадьбы', day: 'Чат дня свадьбы', crew: 'Чат команды подрядчика',
  external: 'Внешний чат', tilly: 'Чат с Тилем',
}

const CHAT_ICON: Record<string, string> = {
  vendor: '💼', external: '🤝', team: '💍', crew: '🛠', day: '🥂', tilly: '✦',
}

const CHAT_TILE: Record<string, string> = {
  vendor: 'bg-[var(--rose-soft)]',
  external: 'bg-[var(--peach)]',
  team: 'bg-[var(--sage-soft)]',
  crew: 'bg-[var(--lav)]',
  day: 'bg-[var(--honey)]',
  tilly: 'bg-[var(--blue)]',
}

/*
 * Диалог.
 *
 * Раньше собеседник был таймером: через 1,6 секунды после отправки экран сам
 * дописывал «Отлично, принято! Отвечу подробно чуть позже сегодня 🙌». Человек
 * видел ответ, которого никто не писал, и ждал того, чего не будет.
 *
 * Теперь история и отправка идут на сервер, а доставка — двумя путями. Живой
 * канал отдаёт событие сразу; если его нет (Redis не поднят, сеть режет
 * соединение, вкладка в фоне) — опрос раз в 30 секунд, штатный запасной путь
 * §13.4. Оба пути делают одно и то же: перечитывают хвост истории.
 */
/*
 * Системную запись (предупреждение платформы о выводе сделки мимо договора,
 * сдвиг тайминга, перенос даты) сервер помечает `Message.system` (контракт
 * v0.29.0, фича 005). До этого экран узнавал её по тексту — держал копию
 * серверного `PAYOUT_WARNING` и сверял слово в слово (D4-15); любая другая
 * системная запись рисовалась репликой «участник вышел».
 */

type MessagesPage = NonNullable<Awaited<ReturnType<typeof getMessages>>>
type Message = NonNullable<MessagesPage['items']>[number]
/** Страница старше курсора: та же выборка, что и хвост, но «до» указанной точки (D4-09). */
const getMessagesBefore = (chatId: string, cursor: string) =>
  api.get(`${url('/chats/{chatId}/messages', { chatId })}?cursor=${encodeURIComponent(cursor)}&limit=50` as '/chats/{chatId}/messages')

/*
 * Всё, что экран уже видел в этом чате, по идентификатору: хвост при каждом
 * перечитывании и дочитанные страницы. Один общий склад, а не «хвост плюс
 * старые страницы»: хвост — последние 50, и когда приходят новые реплики,
 * прежние выпадают из него; без склада между хвостом и дочитанным появлялась
 * бы дыра. `next`: `undefined` — ещё не листали, курсор берётся из хвоста;
 * `null` — дочитано до начала. Привязано к чату, чтобы не пережить его смену.
 */
type History = { chatId: string; byId: Record<string, Message>; next: string | null | undefined }
const NO_HISTORY: History = { chatId: '', byId: {}, next: undefined }

/** Хронологический порядок: сервер отдаёт свежие первыми, в переписке последняя реплика внизу. */
const bySentAt = (a: Message, b: Message) =>
  (a.sentAt ?? '').localeCompare(b.sentAt ?? '') || (a.id ?? '').localeCompare(b.id ?? '')

/* `home="/vendor-app"` — переписка открыта из кабинета подрядчика (фича 007):
   «назад» ведёт в его список чатов, а не в чаты пары. Сама переписка та же. */
export function Chat({ home }: { home?: '/vendor-app' }) {
  const { id } = useParams(), nav = useNavigate()
  const [retired, setRetired] = useState(false)
  const origin = useRef<ReturnType<typeof beginLocalSessionAction> | null>(null)
  const assertOrigin = useCallback(() => {
    if (!origin.current) throw new Error('Chat reader closed')
    origin.current.assertCurrent()
  }, [])
  const isOriginCurrent = useCallback(() => { try { assertOrigin(); return true } catch { return false } }, [assertOrigin])
  useLayoutEffect(() => {
    if (retired) return
    const action = beginLocalSessionAction(); origin.current = action
    const changed = onSessionChanged(() => setRetired(true)), expired = onSessionExpired(() => setRetired(true))
    return () => { origin.current = null; action.close(); changed(); expired() }
  }, [retired])
  if (retired) return <div className="pb-28"><TopBar title={t('Чат')} /><p role="alert" className="px-5 mt-6 text-[13px] text-[var(--soft)]">{t('Доступ и данные требуют нового чтения')}</p><button className="press mx-5 mt-4 px-5 py-3 rounded-full grad text-[var(--on-grad)]" onClick={() => nav('/auth')}>{t('Войти')}</button></div>
  return <SessionChat key={id ?? ''} home={home} assertOrigin={assertOrigin} isOriginCurrent={isOriginCurrent} />
}

function SessionChat({ home, assertOrigin, isOriginCurrent }: { home?: '/vendor-app'; assertOrigin: () => void; isOriginCurrent: () => boolean }) {
  const { id } = useParams()
  const nav = useNavigate()
  const chatId = id ?? ''
  const listRoute = home ? `${home}/chats` : '/us/chats'
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [peerTyping, setPeerTyping] = useState(false)
  const [live, setLive] = useState(false)
  const alive = useRef(false), accessClosed = useRef(false), typingTimer = useRef<number | undefined>(undefined)
  const [refusal, setRefusal] = useState<ApiError | null>(null)
  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false; if (typingTimer.current !== undefined) window.clearTimeout(typingTimer.current) }
  }, [])
  const assertReader = useCallback(() => {
    assertOrigin()
    if (!alive.current || accessClosed.current) throw new Error('Chat reader closed')
  }, [assertOrigin])
  const isReaderCurrent = () => { try { assertReader(); return true } catch { return false } }
  const privateFailure = (error: unknown): error is ApiError => error instanceof ApiError && [401, 403, 404, 410].includes(error.status)
  const refuse = (error: unknown) => {
    if (privateFailure(error) && alive.current && isOriginCurrent()) { accessClosed.current = true; setRefusal(error) }
  }

  const chats = useApi(async () => { assertReader(); const data = await getChats(); assertReader(); return data }, [])
  /* Чат ищем среди своих: чужой идентификатор в адресе не должен открывать
     пустую переписку с работающим полем ввода. */
  const chat = (chats.data ?? []).find(c => c.id === chatId)
  const pairVendorChat = !home && chat?.kind === 'vendor'
  const reloadVendorChatSummary = useEffectEvent(() => {
    if (pairVendorChat) chats.reload()
  })
  const weddingId = chat?.weddingId
  const missing = !!chatId && ready(chats) && !chat
  /*
   * Хвост истории — последние 50. 423 здесь не отказ, а расписание: чат дня X
   * до срока закрыт (D4-11). Раньше расписанием считалась ЛЮБАЯ ошибка
   * истории у чата дня — и в день свадьбы при обрыве сети пара читала
   * «откроется 13 июня 09:00» (прошедшую дату) вместо «нет связи».
   */
  const [historyState, setHistory] = useState<History>(NO_HISTORY)
  const history = historyState.chatId === chatId ? historyState : NO_HISTORY
  /** Положить страницу на склад; `next` меняется только у страниц, прочитанных курсором. */
  const remember = (items: Message[], next?: string | null) => {
    assertReader()
    setHistory(prev => {
      const base = prev.chatId === chatId ? prev : NO_HISTORY
      const byId = { ...base.byId }
      for (const m of items) if (m.id) byId[m.id] = byId[m.id] ? preferChatMessageRevision(byId[m.id]!, m) : m
      return { chatId, byId, next: next === undefined ? base.next : next }
    })
  }
  const q = useApi<MessagesPage | { locked: true } | null>(
    () => {
      assertReader()
      return chatId ? getMessages(chatId)
        .then(page => { remember(page?.items ?? []); return page })
        .catch((e: unknown) => {
          if (e instanceof ApiError && e.status === 423) return { locked: true as const }
          throw e
        })
      : Promise.resolve(null)
    },
    [chatId],
  )
  /* Перечитывание хвоста — `reload()`: по событию сокета, по опросу и после
     отправки данные остаются на экране, «Загружаем…» сверху не мигает. */
  const reloadTail = useRef(q.reload)
  useEffect(() => { reloadTail.current = q.reload })
  const tail = q.data && 'items' in q.data ? q.data : null
  const locked = !!q.data && 'locked' in q.data
  /*
   * Старые страницы — курсором, а не ростом `limit` (D4-09): сервер режет
   * `limit` до 100, и кнопка «раньше» после второго нажатия ничего не меняла,
   * а сообщения старше сотого прочитать было нельзя. Дописываем сверху.
   */
  const [moreBusy, setMoreBusy] = useState(false)
  const [moreErr, setMoreErr] = useState<string | null>(null)
  const nextCursor = history.next === undefined ? (tail?.nextCursor ?? null) : history.next
  const loadEarlier = async () => {
    if (!nextCursor || moreBusy || !isReaderCurrent()) return
    setMoreBusy(true); setMoreErr(null)
    try {
      const page = await getMessagesBefore(chatId, nextCursor)
      assertReader()
      remember(page?.items ?? [], page?.nextCursor ?? null)
    } catch (e) { if (isReaderCurrent()) { refuse(e); setMoreErr(explainError(e)) } } finally { if (isReaderCurrent()) setMoreBusy(false) }
  }
  /* Хвост добавляем и здесь: его ответ и запись на склад приходят одной
     пачкой, но полагаться на порядок обновлений состояния незачем. */
  const merged: Record<string, Message> = { ...history.byId }
  for (const m of tail?.items ?? []) {
    if (m.id) merged[m.id] = merged[m.id] ? preferChatMessageRevision(merged[m.id]!, m) : m
  }
  const messages = Object.values(merged).sort(bySentAt)
  const canEditMessages = chat?.kind === 'day' || chat?.kind === 'vendor' || chat?.kind === 'external'
  const rereadMessages = async (ids: string[]) => {
    for (let start = 0; start < ids.length; start += 100) {
      assertReader()
      const page = await getMessageRevisions(chatId, ids.slice(start, start + 100), { assertCurrent: assertReader })
      remember(page?.items ?? [])
    }
  }
  const refreshVisibleRevisions = useEffectEvent((editedId?: string) => {
    if (!canEditMessages || !isReaderCurrent()) return
    const tailIds = new Set(tail?.items?.map(m => m.id) ?? [])
    const ids = editedId ? (merged[editedId] ? [editedId] : []) : Object.keys(history.byId).filter(id => !tailIds.has(id))
    void rereadMessages(ids).catch(refuse)
  })

  const me = useApi(() => { assertReader(); return getMe({ assertCurrent: assertReader }) }, [])
  const myId = me.data?.id
  // This optional identity read supplies author labels. A missing profile
  // response alone does not deny a chat whose own endpoints still authorize it.
  const principalFailure = me.failure && [401, 403].includes(me.failure.status) ? me.failure : null
  const knownFailure = [q.failure, chats.failure, principalFailure].find(privateFailure) ?? null
  const refused = refusal ?? knownFailure
  useLayoutEffect(() => {
    if (!knownFailure) return
    accessClosed.current = true
    setRefusal(knownFailure)
  }, [knownFailure])
  const [complaint, setComplaint] = useState<{ id: string; author: string; excerpt: string; revision: number } | null>(null)
  useLayoutEffect(() => {
    if (!refused) return
    setHistory(NO_HISTORY); setText(''); setPeerTyping(false); setLive(false); setComplaint(null)
  }, [refused])
  /* Для обработчика канала: он создаётся один раз на чат, а свой идентификатор
     приходит позже. */
  const myIdRef = useRef<string | undefined>(undefined)
  useLayoutEffect(() => { myIdRef.current = myId }, [myId])

  /* Живой канал и опрос — один механизм: оба просто просят перечитать хвост.
     Опрос не выключается при живом канале нарочно: обрыв соединения проходит
     молча, и без опроса чат тихо застывает. */
  useEffect(() => {
    if (!chatId || refused) return
    let active = true
    const current = () => active && alive.current && !accessClosed.current && isOriginCurrent()
    const close = openChatSocket(
      chatId,
      e => {
        if (!current()) return
        if (e.type === 'message') {
          reloadTail.current()
          if (e.editedMessageId) { refreshVisibleRevisions(e.editedMessageId); reloadVendorChatSummary() }
        }
        /* Хаб доставляет событие и его автору (D4-08): без сравнения три точки
           «печатает» появлялись под собственным полем ввода при каждом
           нажатии клавиши. Пока свой идентификатор неизвестен — не показываем:
           утверждать «собеседник печатает», не зная, кто это, нельзя. */
        if (e.type === 'typing' && myIdRef.current && e.actorId !== myIdRef.current) {
          setPeerTyping(true)
          if (typingTimer.current !== undefined) window.clearTimeout(typingTimer.current)
          typingTimer.current = window.setTimeout(() => { if (current()) setPeerTyping(false) }, 4000)
        }
      },
      /* Состояние канала сообщает он сам. Раньше экран выводил его из
         пришедшего события и больше не менял: сокет закрывался вместе с
         истечением токена, а подпись до конца сеанса обещала «связь живая». */
      value => {
        if (!current()) return
        setLive(value)
        if (value) refreshVisibleRevisions()
      },
    )
    const refresh = () => {
      if (!current()) return
      reloadTail.current()
      refreshVisibleRevisions()
      reloadVendorChatSummary()
    }
    const poll = window.setInterval(refresh, 30_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      active = false
      close()
      window.clearInterval(poll)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      if (typingTimer.current !== undefined) window.clearTimeout(typingTimer.current)
    }
  }, [chatId, refused, isOriginCurrent])

  /* Прокрутка к последней реплике: без неё новое сообщение приходит за край
     экрана, и человек видит старую переписку, считая, что ничего не пришло. */
  const scrollRef = useRef<HTMLDivElement | null>(null)
  /* Прыгаем вниз на новую реплику, а не на любое изменение списка: подгрузка
     старых сообщений добавляет их сверху, и прыжок вниз отбросил бы человека
     от того места, куда он поднялся. */
  const lastId = messages[messages.length - 1]?.id
  const scrollToLatest = useEffectEvent(() => {
    const el = scrollRef.current
    if (el && !complaint) el.scrollTop = el.scrollHeight
  })
  useEffect(() => { scrollToLatest() }, [lastId, peerTyping])

  /* «Печатает…» уходит не на каждую букву: событие живёт секунды, а запросов
     на каждый символ было бы столько же, сколько нажатий. */
  const typingSentAt = useRef(0)
  const onType = (value: string) => {
    if (!isReaderCurrent()) return
    setText(value)
    const now = Date.now()
    if (value.trim() && now - typingSentAt.current > 3000) {
      typingSentAt.current = now
      void sendTyping(chatId).catch(() => undefined)
    }
  }

  const send = () => void (async () => {
    const body = text.trim()
    if (!body || sending || !isReaderCurrent()) return
    setSending(true)
    setErr(null)
    try {
      await sendMessage(chatId, body)
      assertReader()
      setText('')
      reloadTail.current()
      /* Счётчик суток Тиля живёт в списке чатов (`Chat.tilly`, фича 010): после
         отправки его перечитывает сервер, а не экран прибавляет единицу. */
      if (chat?.kind === 'tilly') chats.reload()
    } catch (e) { if (isReaderCurrent()) { refuse(e); setErr(explainError(e)) } } finally { if (isReaderCurrent()) setSending(false) }
  })()

  /* Два состояния, которые не являются поломкой и требуют своих слов.
     Чат дня X до срока закрыт (423, см. `locked` выше) — это расписание, а не
     отказ. Чат исполнителей пара не читает вовсе (403): его ведёт координатор
     без неё (решение владельца 2026-09-03), и общий текст «у вашей роли нет
     доступа» здесь врёт — роль как раз её. */
  const closedToMe = q.forbidden || refused?.status === 403
  /* Свой подрядчик убран — сделка отменена, чат закрыт (`Chat.closed`,
     контракт v0.29.0): переписка остаётся паре для чтения, писать некому.
     Поле ввода закрыто заранее — иначе первое же слово получало бы 409
     `chat_closed` (фича 005). Список пришёл без чата, а сервер всё же
     отказал — его текст показывается словами, как любой отказ отправки. */
  const closedChat = !!chat?.closed

  if (refused && refused.status !== 403) return <div className="pb-28"><TopBar back title={t('Чат')} fallback={listRoute} /><p role="alert" className="px-5 mt-6 text-[13px] text-[var(--soft)]">{explainError(refused)}</p><button className="press mx-5 mt-4 px-5 py-3 rounded-full grad text-[var(--on-grad)]" onClick={() => nav(listRoute)}>{t('Чаты')}</button></div>

  if (!chatId || missing) return (
    <div className="pb-28">
      <TopBar back title={t('Чат')} fallback={home ? listRoute : undefined} />
      <p className="px-5 mt-6 text-[13px] text-[var(--soft)]">{t('Такого чата у вас нет')}</p>
    </div>
  )

  const isReportable = (message: Message): message is Message & { id: string } =>
    !!chat && chat.kind !== 'tilly' && !!message.id && !message.system && message.mine !== true &&
    (message.senderId ? (myId ? message.senderId !== myId : message.mine === false)
      : !!message.guestName || chat.kind === 'external')
  const lastReportable = home && !refused && !locked ? [...messages].reverse().find(isReportable) : undefined
  const openComplaint = (message: Message, button: HTMLButtonElement) => {
    if (!isReaderCurrent() || !isReportable(message)) return
    const author = message.guestName?.trim() || (chat?.kind === 'vendor' || chat?.kind === 'external' ? chat.title : null) || t('Участник')
    const characters = Array.from(message.text?.trim().replace(/\s+/g, ' ') ?? '')
    const excerpt = characters.length
      ? characters.slice(0, 140).join('') + (characters.length > 140 ? '…' : '')
      : t('Сообщение без текста')
    button.focus({ preventScroll: true })
    setComplaint({ id: message.id, author, excerpt, revision: message.revision ?? 0 })
  }
  return (
    <div className="h-dvh flex flex-col">
      <div className="glass-tab border-t-0 border-b px-4 pt-6 pb-3 flex items-center gap-3 z-10">
        <button onClick={() => goBack(n => nav(n), (to, o) => nav(to, o), listRoute)} className="press w-9 h-9 rounded-full bg-[var(--card)] flex items-center justify-center" style={{ boxShadow: 'var(--shadow)' }} aria-label={t('Назад')}>
          <ChevronLeft size={17} />
        </button>
        <Tile icon={CHAT_ICON[chat?.kind ?? ''] ?? '💬'} tile={CHAT_TILE[chat?.kind ?? ''] ?? 'bg-[var(--track)]'} size={38} />
        <div className="flex-1 min-w-0">
          <b className="text-[14px] block truncate">{chat?.title ?? t('Чат')}</b>
          {/* Раньше здесь стояло «● онлайн · сделка: фотограф, 14.06» — у всех
              и всегда. Кто в сети, сервер не сообщает; вместо выдумки говорим
              то, что знаем: доходят ли события живым каналом. */}
          <span className="text-[10px] text-[var(--soft)]">{live ? t('связь живая') : t('обновление раз в 30 секунд')}</span>
          {/* Чат Тиля (фича 010): счётчик суток и признак «за ним есть модель» —
              только по `Chat.tilly` из ответа сервера. Раньше в шапке стояло
              выдуманное «42/50 сообщений сегодня» — счётчика не существовало;
              теперь число считает сервер, а без ответа строки нет (R-178). */}
          {chat?.tilly && (
            <span className="block text-[10px] text-[var(--soft)]">
              {`${t('сегодня')} ${chat.tilly.usedToday} ${t('из')} ${chat.tilly.limitPerDay}`}
              {!chat.tilly.live && ` · ${t('без ИИ — ответы появятся, когда помощник заработает')}`}
            </span>
          )}
        </div>
        {lastReportable && (
          <button type="button" onClick={event => openComplaint(lastReportable, event.currentTarget)}
            className="press size-11 rounded-full bg-[var(--card)] flex items-center justify-center shrink-0 focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)]"
            style={{ boxShadow: 'var(--shadow)' }} aria-label={t('Пожаловаться на последнее сообщение')} title={t('Пожаловаться на последнее сообщение')}>
            <Flag size={16} />
          </button>
        )}
      </div>
      {!refused && pairVendorChat && chat.leadDeclined && (
        <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-[var(--rose-soft)] text-[var(--rose-ink)] text-[12px]">
          <p role="status">{t('Заявка отклонена')}</p>
          <Link to={chat.leadCategoryId ? `/search/${encodeURIComponent(chat.leadCategoryId)}` : '/search'} className="font-semibold underline underline-offset-2">
            {t('Продолжить поиск')}
          </Link>
        </div>
      )}
      {complaint && !refused && (
        <ComplaintSheet target="message" targetId={complaint.id} title={chat?.title ?? t('Чат')} onClose={() => setComplaint(null)}
          message={{
            author: complaint.author,
            excerpt: complaint.excerpt,
            assertCurrent: assertReader,
            onAccessDenied: refuse,
            showOwnComplaints: !home,
            check: async assertCurrent => {
              try {
                const { items } = await getMessageRevisions(chatId, [complaint.id], { assertCurrent })
                if (!Array.isArray(items)) throw new Error('Invalid message lookup response')
                const current = items.find(item => item.id === complaint.id)
                if (!current || !isReportable(current)) return 'removed'
                return (current.revision ?? 0) === complaint.revision ? 'available' : 'changed'
              } catch (error) {
                if (isReaderCurrent()) refuse(error)
                throw error
              }
            },
          }} />
      )}

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4 space-y-2.5">
        {closedToMe ? (
          <p className="text-center text-[12.5px] text-[var(--soft)] px-6 mt-6 leading-relaxed">
            {chat?.kind === 'crew'
              ? t('Эту переписку ведёт координатор с подрядчиками — без вас. Вы видите, что она есть, но не читаете её.')
              : t('Эта переписка закрыта для вашей роли.')}
          </p>
        ) : locked ? (
          <p className="text-center text-[12.5px] text-[var(--soft)] px-6 mt-6 leading-relaxed">
            {chat?.openFrom
              ? `${t('Чат дня свадьбы откроется')} ${new Date(chat.openFrom).toLocaleString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`
              : t('Чат дня свадьбы ещё закрыт')}
          </p>
        ) : (
          <>
            <AsyncState q={q} />
            {/* Сервер сказал, что есть ещё — значит история не начинается
                здесь, и человек должен это видеть. Следующая страница — по
                курсору последней прочитанной (D4-09). */}
            {nextCursor && (
              <div className="text-center">
                <button onClick={() => void loadEarlier()} disabled={moreBusy} className="press text-[11px] font-semibold text-[var(--soft)] bg-[var(--card)] px-4 py-2 rounded-full disabled:opacity-50" style={{ boxShadow: 'var(--shadow)' }}>
                  {moreBusy ? t('Загружаем…') : t('Показать сообщения раньше')}
                </button>
              </div>
            )}
            {moreErr && <p role="alert" className="text-center text-[11px] text-[var(--rose-ink)]">{moreErr}</p>}
            {!messages.length && ready(q) && (
              <p className="text-center text-[12px] text-[var(--soft)] py-6">{t('Сообщений пока нет — напишите первым')}</p>
            )}
            {messages.map(m => {
              const mine = m.mine === true || (!!myId && m.senderId === myId)
              const messageId = m.id
              /* Системная запись — по признаку сервера, не по тексту: «⚠ Заеду
                 за тортом в 12» читалось как предупреждение платформы, а сдвиг
                 тайминга рисовался репликой ушедшего (D4-15, фича 005).
                 Показывать её пузырём собеседника нельзя: пара прочтёт как
                 слова подрядчика. Пустой отправитель у остальных значит
                 разное (так написано в контракте): у своего подрядчика — это
                 он сам, аккаунта у него нет; у Тиль — сама Тиль; в остальных —
                 человек, чей аккаунт стёрт: `messages.sender_id` обнуляется
                 при удалении пользователя. */
              const system = m.system === true
              /* Реплика гостя в чате дня X (фича 009): аккаунта у гостя нет,
                 `senderId` пуст, автора называет `guestName` из списка гостей.
                 Без этого признака «автобус задерживается» от Марины рисовалось
                 бы «Участник вышел». */
              const guest = !system && !!m.guestName
              /* Только когда вид чата известен: без ответа `GET /chats` реплики
                 своего подрядчика и Тиля подписывались «Участник вышел» (ревью 015). */
              const anonymous = !system && !guest && m.senderId === null && !!chat && chat.kind !== 'external' && chat.kind !== 'tilly'
              if (system) return (
                <p key={m.id} className="text-center text-[11px] text-[var(--soft)] leading-relaxed px-6 py-2">
                  ⚠ {m.text}
                </p>
              )
              return (
                <div key={m.id} className={cn('flex fade-up', mine ? 'justify-end' : 'justify-start')}>
                  <div className={cn('max-w-[78%] min-w-0 px-4 py-3 text-[13px] leading-relaxed [overflow-wrap:anywhere]',
                    mine ? 'grad text-[var(--on-grad)] rounded-br-[6px]' : 'card rounded-bl-[6px] text-[var(--ink)]')}
                    style={{ borderRadius: 18 }}>
                    {anonymous && <span className="block text-[9.5px] text-[var(--soft)] mb-1">{t('Участник вышел')}</span>}
                    {guest && <span className="block text-[9.5px] text-[var(--soft)] mb-1">{m.guestName} · {t('гость')}</span>}
                    {/* Предупреждение о выводе сделки мимо платформы (§18.2)
                        приходит отдельным системным сообщением от сервера — его
                        видят обе стороны, и рисовать его на пузыре не нужно. */}
                    {m.text}
                    {mine && canEditMessages && !closedChat && messageId && m.editableUntil &&
                      <ChatMessageEdit
                        message={{ id: messageId, text: m.text ?? '', revision: m.revision ?? 0, editedAt: m.editedAt ?? null, editableUntil: m.editableUntil }}
                        maxLength={4000}
                        onSave={async body => {
                          assertReader()
                          try {
                            const updated = await editMessage(chatId, messageId, body, { assertCurrent: assertReader })
                            remember([{ ...m, ...updated }])
                            return updated
                          } catch (error) {
                            if (privateFailure(error)) reloadTail.current()
                            throw error
                          }
                        }}
                        onRefresh={() => rereadMessages([messageId])}
                      />}
                    {chat?.kind === 'tilly' && weddingId && m.id && !!m.actions?.length && <Suspense fallback={<p>{t('Загружаем…')}</p>}><TillyActionCards weddingId={weddingId} messageId={m.id} actions={m.actions} accept={(actionId, assertCurrent) => acceptTillyAction(weddingId, actionId, assertCurrent)} /></Suspense>}
                    <span className={cn('block text-[9px] mt-1 text-right', mine ? 'text-white/70' : 'text-[var(--soft)]')}>
                      {m.sentAt ? new Date(m.sentAt).toLocaleTimeString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', { hour: '2-digit', minute: '2-digit' }) : ''}
                      {m.editedAt && <> · <ChatMessageEditedMark editedAt={m.editedAt} /></>}
                    </span>
                  </div>
                  {!home && isReportable(m) && (
                    <button type="button" onClick={event => openComplaint(m, event.currentTarget)}
                      className="press ml-1 size-11 self-end shrink-0 rounded-full flex items-center justify-center text-[var(--ink2)] hover:bg-[var(--card)] focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)]"
                      aria-label={t('Пожаловаться на сообщение')} title={t('Пожаловаться на сообщение')}>
                      <Flag size={15} />
                    </button>
                  )}
                </div>
              )
            })}
            {peerTyping && (
              <div className="flex justify-start fade-up">
                <div className="card rounded-[18px] px-4 py-3 flex gap-1">
                  {[0, 1, 2].map(d => <span key={d} className="w-1.5 h-1.5 rounded-full bg-[var(--rose)] animate-bounce" style={{ animationDelay: `${d * 0.15}s` }} />)}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {err && <p role="alert" className="px-5 pb-2 text-[12px] text-[var(--rose-ink)]">{err}</p>}
      {closedChat ? (
        <p className="glass-tab border-t-0 border-b-0 px-5 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] text-center text-[11.5px] text-[var(--soft)] leading-relaxed">
          {t('Подрядчик убран — переписка осталась для чтения, писать больше некому')}
        </p>
      ) : !locked && !closedToMe && (
        <div className="glass-tab border-t-0 border-b-0 px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] flex gap-2.5">
          {/* Кнопки вложения нет: она добавляла строку «📷 Референс_букета.jpg ·
              2,4 МБ» в переписку, хотя файл никуда не уходил. Вложения появятся
              вместе с файловым хранилищем. */}
          <input value={text} onChange={e => onType(e.target.value)} onKeyDown={e => e.key === 'Enter' && send()}
            placeholder={t('Сообщение…')} className="flex-1 bg-[var(--card)] rounded-full px-5 h-[48px] text-[13.5px] outline-none placeholder:text-[var(--soft2)]" style={{ boxShadow: 'var(--shadow)' }} />
          <button disabled={sending || !text.trim()} onClick={send} className="press w-[48px] h-[48px] rounded-full grad text-[var(--on-grad)] flex items-center justify-center shrink-0 disabled:opacity-40" aria-label={t('Отправить')}><Send size={17} /></button>
        </div>
      )}
    </div>
  )
}
