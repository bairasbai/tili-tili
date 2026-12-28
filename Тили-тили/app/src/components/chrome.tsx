import { createElement, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Briefcase, Heart, Home, MessageCircle, Search, Settings as SettingsIcon, Store, User } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router'
import { useStore } from '@/lib/store'
import { t, key } from '@/lib/i18n'
import { reviewsPendingRating, type Vendor as ServerVendor } from '@/lib/api/catalog'
import { artistGenreLabel } from '@/lib/artistProfile'
import { getChats } from '@/lib/api/chats'
import { useServerHealth } from '@/lib/api/health'
import { useApi } from '@/lib/api/useApi'
import { ApiError } from '@/lib/api/client'
import { useProgramOnline } from '@/lib/offlineProgramHooks'
import { ready } from '@/components/AsyncState'
import { fmt } from '@/lib/money'
import { useT } from '@/lib/useT'
import { activeTab, cn, goBack } from '@/lib/utils'
import { catIcon } from '@/lib/icons'
import type { ShortlistEntry } from '@/lib/api/shortlist'

/* Верхняя шапка страницы */
/*
 * `fallback` — куда вести «назад», когда истории нет (прямой заход по ссылке).
 * По умолчанию это главная, но внутри раздела она уводит вон из него: с детали
 * анкеты в панели человек ждёт возврата в очередь, а не выхода на «Главную».
 */
export function TopBar({ title, sub, back, right, fallback, wrapTitle = false }: { title: string; sub?: string; back?: boolean | (() => void); right?: React.ReactNode; fallback?: string; wrapTitle?: boolean }) {
  const nav = useNavigate()
  const back2 = () => goBack(n => nav(n), (to, o) => nav(to, o), fallback)
  return (
    <div className="px-5 pt-6 pb-2 flex items-start justify-between gap-3 fade-in">
      <div className="flex items-center gap-3 min-w-0">
        {back && (
          <button type="button" onClick={typeof back === 'function' ? back : back2} className="press w-11 h-11 rounded-full bg-[var(--card)] flex items-center justify-center shrink-0" style={{ boxShadow: 'var(--shadow)' }} aria-label={t('Назад')}>
            <ArrowLeft size={18} />
          </button>
        )}
        <div className="min-w-0">
          <h1 className={cn('font-serif-d text-[26px] leading-tight', wrapTitle ? 'break-words' : 'truncate')}>{title}</h1>
          {sub && <p className="text-[12px] text-[var(--soft)] mt-0.5">{sub}</p>}
        </div>
      </div>
      {right}
    </div>
  )
}

/* Нижняя стеклянная навигация.
 * Подписи лежат русскими ключами под `key()` и переводятся в месте показа
 * через `tt()` (R-257). Раньше здесь стоял `t()`: язык застывал на моменте
 * импорта, а `tt()` переводил уже переведённое — работало только потому,
 * что смена языка идёт через перезагрузку. */
const tabs = [
  { to: '/home', label: key('Главная'), icon: Home },
  { to: '/search', label: key('Поиск'), icon: Search },
  { to: '/wedding', label: '', icon: null }, // центральная кнопка
  { to: '/us/chats', label: key('Чаты'), icon: MessageCircle },
  { to: '/us', label: key('Мы'), icon: User },
]

export function TabBar() {
  const nav = useNavigate()
  const loc = useLocation()
  const tt = useT()
  const activeTo = activeTab(tabs, loc.pathname)
  return (
    <nav className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[430px] glass-tab z-40">
      <div className="flex items-end justify-around px-2 pt-2 pb-[max(14px,env(safe-area-inset-bottom))]">
        {tabs.map(tb => {
          if (tb.icon === null)
            return (
              <button key="w" onClick={() => nav('/wedding')} aria-current={activeTo === tb.to ? 'page' : undefined} className="press halo relative -mt-8 w-[58px] h-[58px] shrink-0 rounded-full grad flex items-center justify-center text-[var(--on-grad)] text-[22px] border-4 border-[var(--bg)]" style={{ boxShadow: '0 12px 28px -8px rgba(201,138,138,.7)' }} aria-label={t('Свадьба')}>
                <svg aria-hidden="true" width="30" height="30" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <circle cx="11.5" cy="18" r="8" /><circle cx="20.5" cy="18" r="8" />
                  <path d="M16 2l2.5 3L16 8l-2.5-3z" fill="currentColor" stroke="none" />
                </svg>
                <span className="halo-label">{t('Свадьба')}</span>
              </button>
            )
          const Icon = tb.icon
          const on = tb.to === activeTo
          return (
            <button key={tb.to} onClick={() => nav(tb.to)} aria-current={on ? 'page' : undefined} className={cn('press flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center gap-1 py-1', on ? 'text-[var(--rose-deep)]' : 'text-[var(--soft)]')}>
              <Icon size={21} strokeWidth={on ? 2.4 : 1.8} />
              <span className="text-[11px] font-medium leading-tight">{tt(tb.label)}</span>
              {on && <span className="tab-dot" />}
            </button>
          )
        })}
      </div>
    </nav>
  )
}

/*
 * Нижняя навигация кабинета подрядчика (фича 007): Кабинет · Сделки · Чаты ·
 * Настройки — на всех `/vendor-app*`, кроме переписки, где низ занимает поле
 * ввода (как у пары). Раньше кабинет шёл без навигации вовсе: с любого экрана
 * выход был только кнопкой «назад», а продолжить переписку было негде.
 *
 * Бейдж на «Чатах» — сумма `unread` из `GET /chats`, того же ответа, что
 * рисует список. Без ответа и при нуле бейджа нет: «горит всегда» — не
 * состояние (R-178, R-180). Опроса здесь нет — список чатов опрашивает себя
 * сам, и второй опрос удваивал бы запросы; бейдж перечитывается при каждом
 * переходе между экранами кабинета.
 */
const vendorTabs = [
  { to: '/vendor-app', label: key('Кабинет'), icon: Store },
  { to: '/vendor-app/deals', label: key('Сделки'), icon: Briefcase },
  { to: '/vendor-app/chats', label: key('Чаты'), icon: MessageCircle },
  { to: '/vendor-app/settings', label: key('Настройки'), icon: SettingsIcon },
]

export function VendorTabBar() {
  const nav = useNavigate()
  const loc = useLocation()
  const tt = useT()
  const chats = useApi(() => {
    // Check live connectivity when the read starts, including queued reloads.
    if (!navigator.onLine) return Promise.reject(new ApiError('network', 0, 'network', 'Нет связи с сервером'))
    return getChats()
  }, [])
  useProgramOnline(chats.reload)
  /* Перечитывание на переходе — через `reload()`, а не через зависимость:
     смена зависимостей у `useApi` — «другой запрос», и бейдж гас бы до
     свежего ответа на каждом переходе (тот же класс, что RF-02). Путь
     сравнивается с прошлым, а не с фактом монтирования: первый запрос делает
     сам хук, и двойной вызов эффекта в StrictMode второго не добавляет. */
  const reloadChats = useRef(chats.reload)
  useEffect(() => { reloadChats.current = chats.reload })
  const seenPath = useRef(loc.pathname)
  useEffect(() => {
    if (seenPath.current === loc.pathname) return
    seenPath.current = loc.pathname
    if (navigator.onLine) reloadChats.current()
  }, [loc.pathname])
  const unread = ready(chats) ? (chats.data ?? []).reduce((sum, c) => sum + (c.unread ?? 0), 0) : 0
  /* «Кабинет» подсвечен и на его подэкранах — анкете, заявке, отзывах,
     Раньше это было отдельным условием только здесь; теперь то же правило
     работает и у навигации пары (F-RL-8-05). */
  const activeTo = activeTab(vendorTabs, loc.pathname)
  return (
    <nav className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[430px] glass-tab z-40" aria-label={t('Навигация кабинета')}>
      <div className="flex items-end justify-around px-2 pt-2 pb-[max(14px,env(safe-area-inset-bottom))]">
        {vendorTabs.map(tb => {
          const Icon = tb.icon
          const on = tb.to === activeTo
          return (
            <button key={tb.to} onClick={() => nav(tb.to)} aria-current={on ? 'page' : undefined} className={cn('press flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center gap-1 py-1', on ? 'text-[var(--rose-deep)]' : 'text-[var(--soft)]')}>
              <span className="relative">
                <Icon size={21} strokeWidth={on ? 2.4 : 1.8} />
                {tb.to === '/vendor-app/chats' && unread > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full grad text-[var(--on-grad)] text-[9px] font-bold flex items-center justify-center tabular">{unread}</span>
                )}
              </span>
              <span className="text-[11px] font-medium leading-tight">{tt(tb.label)}</span>
              {on && <span className="tab-dot" />}
            </button>
          )
        })}
      </div>
    </nav>
  )
}

/* Карточка подрядчика в выдаче */
/*
 * Карточка подрядчика из каталога сервера.
 *
 * Раньше принимала мок-запись со своими полями: цветом плитки, годами опыта и
 * значком «✓ проверен», который стоял у всех подряд. Теперь поля приходят с
 * сервера, и «проверен» показывается только тем, у кого документы правда
 * сверены (`verified`): значок доверия, стоящий у каждого, доверия не значит.
 *
 * Строка оценки ветвится по самой оценке, а не по числу отзывов: сервер
 * прячет рейтинг до третьего отзыва, и у анкеты с одним-двумя отзывами
 * `rating` — null при честном `reviewsCount`. Прежняя шаблонная строка
 * печатала «★ null (2)» буквами (ревью D5-02).
 */
export function VendorCard({ v, categoryTitle, categoryIcon, tile, candidateAction, candidateStatus, onOpen, onRemoveFavorite }: {
  v: ServerVendor
  categoryTitle?: string
  categoryIcon?: string
  tile?: string
  candidateAction?: React.ReactNode
  candidateStatus?: string
  onOpen: () => void
  onRemoveFavorite?: () => void
}) {
  const { favorites, toggleFav } = useStore()
  const id = v.id ?? ''
  const fav = !!onRemoveFavorite || favorites.includes(id)
  const titleId = useId()
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null)
  const photo = v.photoUrl !== failedPhoto ? v.photoUrl : null
  return (
    <div className="card overflow-hidden fade-up">
      <div className="flex items-start justify-between gap-3 p-3.5">
        {!photo && categoryIcon && <span aria-hidden="true" className={cn('flex size-10 shrink-0 items-center justify-center rounded-[10px] text-xl',
          tile ?? 'bg-[var(--rose-soft)]')}>{categoryIcon}</span>}
        <button type="button" disabled={!id}
          className="flex-1 min-w-0 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]"
          data-catalog-vendor-open={id || undefined} onClick={onOpen}>
          {photo && <img src={photo} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
            className="mb-3 h-36 w-full rounded-[10px] object-cover sm:h-44" onError={() => setFailedPhoto(photo)} />}
          <b id={titleId} className="font-serif-d text-[15px] block break-words">{v.name}</b>
          <span className="mt-1 block text-xs text-[var(--soft)]">
            {[categoryTitle ? t(categoryTitle) : undefined, v.city ? t(v.city) : undefined].filter(Boolean).join(' · ')}
            {v.artistGenre && <span> · {artistGenreLabel(v.artistGenre)}</span>}
            {v.rating != null
              ? ` · ★ ${v.rating}${v.reviewsCount != null ? ` (${v.reviewsCount})` : ''}`
              : (v.reviewsCount ?? 0) > 0
                ? ` · ${reviewsPendingRating(v.reviewsCount ?? 0)}`
                : t(' · Новый на платформе')}
            {v.verified && <i className="not-italic text-[var(--sage-deep)] font-bold"> {t('· ✓ проверен')}</i>}
            {/* Анкета из другого города — с городом и километрами от города
                поиска (фича 011): расстояние считает сервер от центров городов;
                ноль и null (свой город, нет координат) не показываем. */}
            {v.distanceKm != null && v.distanceKm > 0 && <span> · {v.distanceKm} {t('км')}</span>}
            {v.hasVideo && <span> · {t('▶ Видео')}</span>}
          </span>
          {v.priceFrom?.amount != null && (
            <span className="font-serif-d text-[14px] text-[var(--rose-ink)] font-semibold block mt-1">{t('от')} {fmt(v.priceFrom.amount)}</span>
          )}
        </button>
        <button type="button" disabled={!id} onClick={onRemoveFavorite ?? (() => { void toggleFav(id) })} aria-pressed={fav}
          aria-label={onRemoveFavorite ? t('Убрать из избранного') : t('В избранное')} aria-describedby={onRemoveFavorite ? titleId : undefined}
          className="press size-11 rounded-full bg-[var(--bg)] flex items-center justify-center shrink-0 focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)]">
          <Heart size={16} className={fav ? 'fill-[#C98A8A] text-[var(--rose-ink)]' : 'text-[var(--soft)]'} />
        </button>
      </div>
      {(candidateAction || candidateStatus) && <div className="px-3.5 pb-3.5 -mt-1 flex items-center justify-between gap-2">
        {candidateStatus && <span className="text-[10.5px] font-semibold text-[var(--sage-ink)]">{candidateStatus}</span>}
        {candidateAction}
      </div>}
    </div>
  )
}

/** Выбор конкретной отметки для замены — никогда не удаляем кандидата неявно. */
export function ShortlistReplaceDialog({ entries, incomingName, busy, canReplace = true, error, onClose, onReplace }: {
  entries: ShortlistEntry[]
  incomingName: string
  busy: boolean
  canReplace?: boolean
  error: string | null
  onClose: () => void
  onReplace: (entry: ShortlistEntry) => void
}) {
  const dialog = useRef<HTMLDivElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    close.current?.focus()
    return () => previous?.focus()
  }, [])
  useEffect(() => {
    if (busy) dialog.current?.focus()
    else if (document.activeElement === dialog.current) close.current?.focus()
  }, [busy])

  return (
    <div role="dialog" aria-modal="true" aria-label={t('Заменить кандидата')} className="fixed inset-0 z-[70] bg-black/45 flex items-end justify-center" onClick={onClose} onKeyDown={e => {
      if (e.key === 'Escape' && !busy) { e.preventDefault(); onClose(); return }
      if (e.key !== 'Tab') return
      const controls = Array.from(dialog.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])
      if (!controls.length) {
        e.preventDefault()
        dialog.current?.focus()
        return
      }
      const first = controls[0]!
      const last = controls[controls.length - 1]!
      if (document.activeElement === dialog.current) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }}>
      <div ref={dialog} tabIndex={-1} className="w-full max-w-[430px] rounded-t-[26px] bg-[var(--bg)] px-5 pt-5 pb-[max(20px,env(safe-area-inset-bottom))]" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-serif-d text-[20px]">{t('Место заполнено')}</h2>
            <p className="text-[12px] text-[var(--soft)] mt-1 leading-relaxed">{t('Выберите, кого заменить, чтобы добавить')} {incomingName}.</p>
          </div>
          <button ref={close} type="button" onClick={onClose} disabled={busy} className="press w-11 h-11 shrink-0 rounded-full bg-[var(--card)] text-[var(--soft)] disabled:opacity-50" aria-label={t('Закрыть')}>×</button>
        </div>
        {error && <p role="alert" className="text-[11.5px] text-[var(--rose-ink)] mt-3 leading-relaxed">{error}</p>}
        <div className="space-y-2 mt-4">
          {entries.map(entry => (
            <button key={entry.id} type="button" disabled={busy || !canReplace} onClick={() => onReplace(entry)} className="press w-full min-h-11 card-s px-4 py-3 flex items-center justify-between gap-3 text-left disabled:opacity-50">
              <span className="min-w-0"><b className="block text-[12.5px] truncate">{entry.position}. {entry.vendor?.name ?? t('Анкета недоступна')}</b><span className="text-[10px] text-[var(--soft)]">{t('Заменить этого кандидата')}</span></span>
              <span className="text-[11px] font-semibold text-[var(--rose-deep)] shrink-0">{busy ? t('Заменяем…') : t('Заменить')}</span>
            </button>
          ))}
        </div>
        {!entries.length && <p className="text-[12px] text-[var(--soft)] mt-4">{t('Список кандидатов изменился. Обновите страницу и попробуйте снова.')}</p>}
        <button type="button" onClick={onClose} disabled={busy}
          className="press w-full min-h-11 mt-3 rounded-full bg-[var(--card)] text-[var(--ink)] text-[12px] font-semibold disabled:opacity-50">{t('Отмена')}</button>
      </div>
    </div>
  )
}

/* Заголовок секции */
export function SectionHead({ title, sub, link, onLink }: { title: string; sub?: string; link?: string; onLink?: () => void }) {
  return (
    <div className="mt-6 mb-1">
      <div className="flex justify-between items-baseline px-1">
        <h2 className="font-serif-d text-[19px]">{title}</h2>
        {link && <button onClick={onLink} className="text-[11.5px] text-[var(--rose-deep)] font-semibold press">{link}</button>}
      </div>
      {sub && <p className="text-[11.5px] text-[var(--soft)] px-1 mt-0.5">{sub}</p>}
    </div>
  )
}

/* Иконка-плитка */
export function Tile({ icon, tile, size = 46, cat }: { icon: ReactNode; tile: string; size?: number; cat?: string }) {
  return (
    <div className={cn('rounded-[14px] flex items-center justify-center shrink-0', tile)} style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {cat ? createElement(catIcon(cat), { size: Math.round(size * 0.44), className: 'text-[var(--ink2)]' }) : icon}
    </div>
  )
}

/* Совет ИИ-координатора */
export function AiTip({ text, onPress }: { text: string; onPress?: () => void }) {
  const inner = (
    <>
      <div className="w-[30px] h-[30px] rounded-full grad flex items-center justify-center text-[var(--on-grad)] text-[13px] shrink-0">✦</div>
      <p className="text-[11.5px] leading-relaxed text-[var(--soft)]"><b className="text-[var(--ink)]">{t('Тиль:')}</b> {text}</p>
    </>
  )
  const cls = 'sheen w-full text-left card p-3.5 flex gap-3 items-start'
  const style = { background: 'linear-gradient(135deg,var(--card),var(--rose-soft))', border: '1px solid rgba(201,138,138,.25)' }
  // без обработчика — просто карточка, не выглядит кликабельной и не «глотает» тапы
  if (!onPress) return <div className={cls} style={style}>{inner}</div>
  return <button onClick={onPress} className={cn(cls, 'press')} style={style}>{inner}</button>
}

/* Прогресс-полоска */
export function Bar({ pct, color }: { pct: number; color?: string }) {
  return (
    <div className="h-2 rounded-full bg-[var(--track)] overflow-hidden">
      <div className="h-full rounded-full transition-all duration-700" style={{ width: `${Math.min(100, pct)}%`, background: color ?? 'var(--grad)' }} />
    </div>
  )
}

/* Connection status occupies real layout space; it must not cover page controls. */
export function OfflineBanner() {
  const [online, setOnline] = useState(() => navigator.onLine)
  /* Сеть и сервер — разные поломки: при живом Wi-Fi и лежащем бэкенде
     navigator.onLine говорит «онлайн», а приложение показывает пустоту. */
  const server = useServerHealth()
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off) }
  }, [])
  if (online && server !== 'down') return null
  return (
    <div role="status" data-testid="connection-status" className="relative w-full z-50 px-5 pt-2">
      <div className="rounded-2xl bg-[var(--ink)] text-[var(--bg)] text-[11.5px] font-semibold px-4 py-2.5 text-center" style={{ boxShadow: 'var(--shadow-lift)' }}>
        {/* A saved DayX snapshot is read-only, not an offline write queue. */}
        {online
          ? t('Сервер не отвечает — актуальность данных не проверена')
          : t('Нет сети — новые данные недоступны')}
      </div>
    </div>
  )
}

/* Плашка «Изменения мгновенно видны: … — подрядчик получает обновление и
   подтверждает ✓» убрана вместе с последним местом, где стояла (рассадка,
   ERR-0157): мгновенного канала к подрядчику нет — обновления он читает в
   кабинете, а «подтверждает» было нарисовано. Компонент оставался
   экспортом без единого вызова. */
