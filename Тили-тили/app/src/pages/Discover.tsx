import { useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Heart, MapPin, Users, Wallet, ChevronRight, Navigation, X } from 'lucide-react'
import { TopBar } from '@/components/chrome'
import { useStore } from '@/lib/store'
import { getInspoLikes, getVendors, likeStory, unlikeStory, type Vendor } from '@/lib/api/catalog'
import { AsyncState, ready } from '@/components/AsyncState'
import { isAuthorized } from '@/lib/api/client'
import { useApi } from '@/lib/api/useApi'
import { cn } from '@/lib/utils'
import { fmt, rub } from '@/lib/money'
import { t, key } from '@/lib/i18n'
import { useEscape } from '@/lib/useEscape'
import story1 from '@/assets/inspiration/w1.webp'
import story2 from '@/assets/inspiration/w2.webp'
import story3 from '@/assets/inspiration/w3.webp'
import story4 from '@/assets/inspiration/w4.webp'
import story5 from '@/assets/inspiration/w5.webp'
import story6 from '@/assets/inspiration/w6.webp'
import story7 from '@/assets/inspiration/w7.webp'
import story8 from '@/assets/inspiration/w8.webp'

/*
 * «Вдохновение» — подборка сценариев свадеб региона.
 *
 * Истории живут во фронте намеренно: контракт говорит это прямо — на сервере
 * только идентификаторы отмеченных (`/inspiration/likes`). Это контент, а не
 * данные пары.
 *
 * Подписи «реальные свадьбы пар Башкортостана» здесь больше нет: пары и суммы
 * собраны редакцией как примеры, а выдавать их за конкретные чужие свадьбы
 * значит врать читателю. Заменить на настоящие истории — задача владельца,
 * она в списке блокеров.
 */
/*
 * `budget` — в копейках, как все деньги в коде (`money.ts`): литерал в рублях
 * оборачивается в `rub()`. До этого суммы стояли рублями, а печатались через
 * `fmt()` как копейки — «9 500 ₽» вместо «950 000 ₽», и разбор «Куда ушёл
 * бюджет» делил сумму в сто раз меньше настоящей (ревью D5-07).
 */
type Story = { id: string; pair: string; style: string; styleName: string; place: string; guests: number; budget: number; photo: string; tip: string; split: [string, number][]; season: string }
const STORIES: Story[] = [
  { id: 'w1', pair: key('Дина и Руслан'), style: 'boho', styleName: key('🌾 Бохо'), place: key('Шатёр у реки · Стерлитамак'), guests: 60, budget: rub(950000), photo: story1, season: key('Август 2025'), tip: key('Сэкономили на площадке — вложились в декор и живую музыку'), split: [[key('Площадка и кейтеринг'), 42], [key('Декор и флористика'), 18], [key('Фото и видео'), 16], [key('Музыка и ведущий'), 12], [key('Образы и детали'), 12]] },
  { id: 'w2', pair: key('Регина и Артур'), style: 'classic', styleName: key('🤍 Классика'), place: key('Банкетный зал «Маркони» · Уфа'), guests: 120, budget: rub(1800000), photo: story2, season: key('Июнь 2025'), tip: key('Первый танец с дымом — гости до сих пор вспоминают'), split: [[key('Площадка и кейтеринг'), 50], [key('Декор и флористика'), 14], [key('Фото и видео'), 12], [key('Музыка и ведущий'), 12], [key('Образы и детали'), 12]] },
  { id: 'w3', pair: key('Алсу и Марат'), style: 'minimal', styleName: key('◻️ Минимализм'), place: key('Лофт «Этажи» · Уфа'), guests: 40, budget: rub(620000), photo: story3, season: key('Сентябрь 2025'), tip: key('Камерный формат: только самые близкие, ноль лишнего'), split: [[key('Площадка и кейтеринг'), 45], [key('Декор и флористика'), 10], [key('Фото и видео'), 20], [key('Музыка и ведущий'), 10], [key('Образы и детали'), 15]] },
  { id: 'w4', pair: key('Гузель и Ильяс'), style: 'boho', styleName: key('🌿 Рустик'), place: key('База отдыха · Караидельский район'), guests: 80, budget: rub(780000), photo: story4, season: key('Июль 2025'), tip: key('Выездная церемония на закате — фото получились космос'), split: [[key('Площадка и кейтеринг'), 38], [key('Декор и флористика'), 22], [key('Фото и видео'), 15], [key('Музыка и ведущий'), 13], [key('Образы и детали'), 12]] },
  { id: 'w5', pair: key('Лейсан и Тимур'), style: 'classic', styleName: key('🏛 Палаты'), place: key('Ресторан «Белая речка» · Сибай'), guests: 90, budget: rub(1150000), photo: story5, season: key('Май 2026'), tip: key('Национальные мотивы в декоре — бабушки плакали от счастья'), split: [[key('Площадка и кейтеринг'), 48], [key('Декор и флористика'), 16], [key('Фото и видео'), 13], [key('Музыка и ведущий'), 12], [key('Образы и детали'), 11]] },
  { id: 'w6', pair: key('Влада и Егор'), style: 'minimal', styleName: key('🌆 Урбан'), place: key('Смотровая площадка · Баймак'), guests: 30, budget: rub(480000), photo: story6, season: key('Август 2026'), tip: key('Церемония на рассвете над степью — 30 гостей и ни одного лишнего'), split: [[key('Площадка и кейтеринг'), 35], [key('Декор и флористика'), 8], [key('Фото и видео'), 25], [key('Музыка и ведущий'), 12], [key('Образы и детали'), 20]] },
  { id: 'w7', pair: key('Айгуль и Данис'), style: 'boho', styleName: key('🍇 Усадьба'), place: key('Усадьба «Липовый сад» · Уфа'), guests: 150, budget: rub(2400000), photo: story7, season: key('Июнь 2026'), tip: key('Два дня праздника: первый — семья, второй — друзья'), split: [[key('Площадка и кейтеринг'), 52], [key('Декор и флористика'), 15], [key('Фото и видео'), 12], [key('Музыка и ведущий'), 11], [key('Образы и детали'), 10]] },
  { id: 'w8', pair: key('Камилла и Арслан'), style: 'classic', styleName: key('🕯 Вечерняя'), place: key('Шатёр «Речной берег» · Уфа'), guests: 70, budget: rub(890000), photo: story8, season: key('Сентябрь 2026'), tip: key('Свадьба при свечах после заката — без единого прожектора'), split: [[key('Площадка и кейтеринг'), 44], [key('Декор и флористика'), 20], [key('Фото и видео'), 14], [key('Музыка и ведущий'), 12], [key('Образы и детали'), 10]] },
]

export function Inspiration() {
  const nav = useNavigate()
  const [style, setStyle] = useState('all')
  const [budget, setBudget] = useState('all')
  const [open, setOpen] = useState<Story | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const closeStory = useRef<HTMLButtonElement>(null)
  const showStory = (story: Story, trigger: HTMLButtonElement) => {
    opener.current = trigger
    setOpen(story)
  }
  useLayoutEffect(() => {
    if (!open) return
    const trigger = opener.current
    closeStory.current?.focus()
    return () => { if (trigger?.isConnected) trigger.focus() }
  }, [open])
  useEscape(() => setOpen(null), open !== null)
  /*
   * Отметки — аккаунта, а не браузера. Раньше они лежали в `tt_inspo_likes`:
   * на втором устройстве сердечки были пустые, а смена телефона стирала их.
   */
  const likes = useApi(() => isAuthorized() ? getInspoLikes() : Promise.resolve({ storyIds: [] }), [])
  /* Ответ сервера — источник правды, поверх него лежат отметки этого сеанса:
     сердечко должно отзываться сразу, а не через круг до сервера. Отказ
     снимает наложение, и экран снова показывает то, что есть на сервере. */
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [updating, setUpdating] = useState<readonly string[]>([])
  const [failedStory, setFailedStory] = useState<string | null>(null)
  const liked = (id: string) => touched[id] ?? (likes.data?.storyIds ?? []).includes(id)

  const toggleLike = (id: string) => {
    if (updating.includes(id)) return
    const previous = liked(id)
    const next = !previous
    setFailedStory(null)
    setTouched(m => ({ ...m, [id]: next }))
    if (!isAuthorized()) return
    setUpdating(ids => [...ids, id])
    void (next ? likeStory(id) : unlikeStory(id))
      .catch(() => {
        setTouched(m => ({ ...m, [id]: previous }))
        setFailedStory(id)
      })
      .finally(() => setUpdating(ids => ids.filter(item => item !== id)))
  }
  const budgetOk = (b: number) => budget === 'all' || (budget === 'low' && b <= rub(700_000)) || (budget === 'mid' && b > rub(700_000) && b <= rub(1_200_000)) || (budget === 'high' && b > rub(1_200_000))
  const shown = STORIES.filter(s => (style === 'all' || s.style === style) && budgetOk(s.budget))
  return (
    <div className="pb-28">
      <TopBar back fallback="/home" title={t('Вдохновение')} sub={t('Примеры редакции')} />
      <p className="px-5 text-sm text-[var(--ink2)]">{t('Кадры и бюджеты иллюстрируют сценарии свадеб.')}</p>
      <div className="px-5 flex flex-wrap gap-2 mt-3">
        {[['all', t('Все стили')], ['classic', t('🤍 Классика')], ['boho', t('🌾 Бохо')], ['minimal', t('◻️ Минимализм')]].map(([id, l]) => (
          <button key={id} onClick={() => setStyle(id)} aria-pressed={style === id} className={cn('press min-h-11 px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap', style === id ? 'bg-[var(--primary-action)] text-[var(--primary-action-ink)]' : 'bg-[var(--card)] text-[var(--ink2)]')} style={{ boxShadow: 'var(--shadow)' }}>{l}</button>
        ))}
      </div>
      <div className="px-5 flex flex-wrap gap-2 mt-2.5">
        {[['all', t('Любой бюджет')], ['low', t('до 700 тыс')], ['mid', t('700 тыс – 1,2 млн')], ['high', t('1,2 млн+')]].map(([id, l]) => (
          <button key={id} onClick={() => setBudget(id)} aria-pressed={budget === id} className={cn('press min-h-11 px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap border', budget === id ? 'border-[var(--rose)] text-[var(--rose-ink)] bg-[var(--rose-soft)]/50' : 'border-transparent bg-[var(--card)] text-[var(--soft)]')} style={{ boxShadow: 'var(--shadow)' }}>{l}</button>
        ))}
      </div>
      <p role="status" className="px-5 mt-3 text-xs text-[var(--soft)]">{t('Найдено историй:')}<span className="ml-1">{shown.length}</span></p>
      {/* Отметки — с сервера; отказ на них раньше выглядел как «ничего не
          отмечено». */}
      {likes.error && <p role="alert" className="px-6 mt-1 text-[11.5px] text-[var(--rose-ink)]">{t('Отметки «нравится» не загрузились:')} {likes.error}</p>}
      <div className="px-5 mt-2 space-y-4 stagger">
        {!shown.length && <div className="card p-4 space-y-2">
          <p className="text-sm">{t('Для этих фильтров пока нет историй.')}</p>
          <button type="button" onClick={() => setBudget('all')} className="press min-h-11 px-4 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] text-sm font-semibold">
            {t('Сбросить бюджет')}
          </button>
        </div>}
        {shown.map((s, index) => (
          <article key={s.id} className="card overflow-hidden fade-up !p-0">
            <button type="button" onClick={e => showStory(s, e.currentTarget)} aria-label={t(s.season) + ' · ' + t(s.pair) + ' · ' + t('Разбор бюджета')}
              className="press relative block w-full overflow-hidden aspect-video bg-[var(--track)] focus-visible:outline-offset-[-4px]">
              <img src={s.photo} alt="" width={960} height={640} loading={index === 0 ? 'eager' : 'lazy'} decoding="async"
                className="absolute inset-0 h-full w-full object-cover" />
              <span className="absolute bottom-2.5 right-3 text-xs font-semibold px-3 py-1 rounded-full max-w-[90%] break-words bg-[var(--card)] text-[var(--ink)]">{t(s.season)}</span>
            </button>
            <div className="p-4">
              <div className="flex items-start justify-between">
                <button className="text-left min-w-0 break-words" onClick={e => showStory(s, e.currentTarget)}>
                  <b className="font-serif-d text-[17px]">{t(s.pair)}</b>
                  <p className="text-[11.5px] text-[var(--soft)] mt-0.5 flex items-center gap-1"><MapPin size={10} /> {t(s.place)}</p>
                </button>
                <button type="button" onClick={() => toggleLike(s.id)} className="press w-11 h-11 shrink-0 rounded-full bg-[var(--bg)] flex items-center justify-center" aria-label={t('Нравится')} aria-pressed={liked(s.id)} aria-disabled={updating.includes(s.id)}>
                  <Heart size={15} className={liked(s.id) ? 'text-[var(--rose-deep)] fill-[var(--rose)]' : 'text-[var(--soft2)]'} />
                </button>
              </div>
              <div className="flex gap-2 mt-3 flex-wrap">
                <span className="text-[11.5px] font-semibold px-2.5 py-1.5 rounded-full bg-[var(--bg)] flex items-center gap-1"><Users size={10} /> {s.guests} {t('гостей')}</span>
                <span className="text-[11.5px] font-semibold px-2.5 py-1.5 rounded-full bg-[var(--bg)] flex items-center gap-1"><Wallet size={10} /> {fmt(s.budget)}</span>
                <span className="text-[11.5px] font-semibold px-2.5 py-1.5 rounded-full bg-[var(--bg)]">{t(s.styleName)}</span>
              </div>
              <p className="text-[11.5px] text-[var(--ink2)] mt-3 leading-relaxed font-light">💡 {t(s.tip)}</p>
              {failedStory === s.id && <p role="alert" className="mt-2 text-xs text-[var(--rose-ink)]">{t('Не удалось обновить отметку. Попробуйте ещё раз.')}</p>}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-3">
                <button type="button" onClick={e => showStory(s, e.currentTarget)} className="press inline-flex min-h-11 items-center gap-1 rounded-[8px] px-3 text-xs font-semibold bg-[var(--primary-action)] text-[var(--primary-action-ink)]">{t('Разбор бюджета')}<ChevronRight size={12} aria-hidden="true" /></button>
                <Link to="/search/venue" className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-[var(--rose-ink)] underline">{t('Смотреть площадки')}<ChevronRight size={12} aria-hidden="true" /></Link>
              </div>
            </div>
          </article>
        ))}
      </div>
      {/* Детальный разбор истории — bottom sheet */}
      {open && (
        <div role="dialog" aria-modal="true" aria-label={t('Разбор свадьбы')} className="fixed inset-0 z-50 flex items-end justify-center" onClick={() => setOpen(null)} onKeyDown={e => {
          if (e.key !== 'Tab') return
          const controls = Array.from(sheet.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])
          const first = controls[0], last = controls[controls.length - 1]
          if (e.shiftKey && first && document.activeElement === first) { e.preventDefault(); last?.focus() }
          else if (!e.shiftKey && last && document.activeElement === last) { e.preventDefault(); first?.focus() }
        }}>
          <div className="absolute inset-0 bg-[var(--ink)]/45 backdrop-blur-sm fade-in" />
          <div ref={sheet} className="relative w-full max-w-[430px] bg-[var(--bg)] rounded-t-[28px] p-6 pb-10 pop max-h-[85dvh] overflow-y-auto no-scrollbar" onClick={e => e.stopPropagation()}>
            <div className="w-10 h-1 rounded-full bg-[var(--line)] mx-auto mb-4" />
            <div className="flex justify-end mb-2">
              <button ref={closeStory} type="button" onClick={() => setOpen(null)} aria-label={t('Закрыть')}
                className="press w-11 h-11 rounded-full bg-[var(--card)] text-[var(--ink2)] flex items-center justify-center"><X size={20} aria-hidden="true" /></button>
            </div>
            <div className="aspect-video overflow-hidden rounded-[20px] bg-[var(--track)]">
              <img src={open.photo} alt="" width={960} height={640} decoding="async" className="h-full w-full object-cover" />
            </div>
            <b className="font-serif-d text-[20px] block mt-3">{t(open.pair)}</b>
            <p className="text-[11px] text-[var(--soft)] mt-0.5">{t(open.place)} · {t(open.season)}</p>
            <div className="flex flex-wrap gap-2 mt-3">
              <span className="text-[11.5px] font-semibold px-2.5 py-1.5 rounded-full bg-[var(--card)]"><Users size={10} className="inline" /> {open.guests}</span>
              <span className="text-[11.5px] font-semibold px-2.5 py-1.5 rounded-full bg-[var(--card)]"><Wallet size={10} className="inline" /> {fmt(open.budget)}</span>
              <span className="text-[11.5px] font-semibold px-2.5 py-1.5 rounded-full bg-[var(--card)]">{t(open.styleName)}</span>
            </div>
            <h3 className="font-serif-d text-[15px] mt-5 mb-3">{t('Куда ушёл бюджет')}</h3>
            {open.split.map(([label, pct]) => (
              <div key={label} className="mb-2.5">
                <div className="flex flex-wrap justify-between gap-x-2 text-[11.5px] mb-1"><span className="text-[var(--ink2)]">{t(label)}</span><b className="tabular">{pct}% · {fmt(Math.round(open.budget * pct / 100))}</b></div>
                <div className="h-1.5 rounded-full bg-[var(--track)] overflow-hidden"><div className="h-full rounded-full grad" style={{ width: `${pct}%` }} /></div>
              </div>
            ))}
            <p className="text-[11.5px] text-[var(--ink2)] mt-4 leading-relaxed font-light">💡 {t(open.tip)}</p>
            <button onClick={() => nav('/search')} className="press w-full mt-5 min-h-12 px-4 py-3 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] font-semibold text-sm">{t('Собрать такую же команду ✨')}</button>
          </div>
        </div>
      )}
    </div>
  )
}

/*
 * Площадки города.
 *
 * Экран был картой из четырёх выдуманных площадок с выдуманными координатами
 * и ценами: «Усадьба «Липовый сад» · 54.8690,55.9210 · от 250 000 ₽». Подпись
 * под картой признавалась сама: «Точки приблизительные в моке». Кнопка
 * «Маршрут» вела в Яндекс.Карты по этим же придуманным координатам — человек
 * поехал бы в поле.
 *
 * Координат в контракте нет вовсе (геокодер не подключён), поэтому карты
 * здесь больше нет: показываем настоящие площадки каталога своего города, а
 * «Найти на карте» ищет по названию, а не ставит точку, которой мы не знаем.
 */
export function VenuesMap() {
  const { city } = useStore()
  const q = useApi(() => getVendors({ categoryId: 'venue', city, limit: 20 }), [city])
  const fresh = ready(q) && !q.refreshing
  const venues = fresh ? (q.data?.items ?? []).filter((venue): venue is typeof venue & { id: string } => !!venue.id) : []

  return (
    <div className="pb-28">
      <TopBar back fallback="/home" title={t('Площадки')} sub={t(city) + t(' и окрестности')} />
      <div className="px-5 mt-3">
        <AsyncState q={q} forbiddenText={q.forbiddenText} />
        {fresh && !venues.length && (
          <p className="text-sm text-[var(--soft)] py-8 text-center">{t('В вашем городе площадок пока нет. Мы добавляем их постоянно.')}</p>
        )}
        <div className="space-y-2.5">
          {venues.map(venue => <VenueRow key={venue.id} venue={venue} searchCity={city} />)}
        </div>
      </div>
    </div>
  )
}

function VenueRow({ venue, searchCity }: { venue: Vendor & { id: string }; searchCity: string }) {
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null)
  const photo = venue.photoUrl !== failedPhoto ? venue.photoUrl : null
  const city = venue.city?.trim() || searchCity
  const name = venue.name?.trim() || t('Площадка')
  const mapQuery = encodeURIComponent([name, city].filter(Boolean).join(' '))
  const price = venue.priceFrom?.amount

  return (
    <article className="card-s flex flex-wrap items-center gap-2 p-3">
      <Link to={'/vendor/' + encodeURIComponent(venue.id)} className="press inline-flex min-h-11 flex-1 basis-40 min-w-0 items-center gap-3 text-left">
        {photo && <img src={photo} alt="" width={72} height={64} loading="lazy" decoding="async"
          onError={() => setFailedPhoto(photo)} className="h-16 w-[72px] shrink-0 rounded-[8px] object-cover" />}
        <span className="min-w-0 flex-1">
          <b className="block text-sm font-semibold [overflow-wrap:anywhere]">{name}</b>
          <span className="block text-xs text-[var(--ink2)] [overflow-wrap:anywhere]">{t(city)}</span>
          <span className="mt-1 block text-xs text-[var(--ink2)]">
            {price == null ? t('цена по запросу') : t('от') + ' ' + fmt(price)}
          </span>
        </span>
      </Link>
      <a href={'https://yandex.ru/maps/?text=' + mapQuery} target="_blank" rel="noreferrer"
        aria-label={t('Найти на карте') + ' · ' + name + ', ' + t(city)}
        title={t('Откроется поиск по названию и городу')}
        className="press inline-flex min-h-11 shrink-0 items-center gap-2 px-2 text-xs font-semibold text-[var(--rose-ink)] underline">
        <Navigation size={16} aria-hidden="true" />{t('На карте')}
      </a>
    </article>
  )
}
