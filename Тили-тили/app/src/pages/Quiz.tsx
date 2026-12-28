import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { ChevronLeft, Check, MapPin, Search, CalendarDays, Heart, UserRound } from 'lucide-react'
import { useStore, EMPTY_QUIZ, type QuizAnswers } from '@/lib/store'
import { useQuizDraft } from '@/lib/useQuizDraft'
import { cn, goBack } from '@/lib/utils'
import { CityPicker } from '@/components/CityPicker'
import { DatePicker } from '@/components/DatePicker'
import { QuizReview } from '@/components/QuizReview'
import { formatWeddingDate } from '@/lib/weddingDate'
import { t } from '@/lib/i18n'
import { api, ApiError, beginLocalSessionAction, consentOutdated, isAuthorized, onSessionChanged, onSessionExpired } from '@/lib/api/client'
import { patchMe } from '@/lib/api/auth'
import { useProgramOnline } from '@/lib/offlineProgramHooks'
import type { components } from '@/lib/api/schema'
import { budgetFromRange, createWedding, guestsFromRange, listMyWeddings } from '@/lib/api/wedding'

interface Step {
  q: string
  hint?: string
  opts: string[]
  /** Строка под названием: что этот вариант вообще значит. */
  desc?: Record<string, string>
  multi?: boolean
}

/*
 * Стили — с объяснением. Название вроде «Рустик» ничего не говорит тому,
 * кто первый раз выбирает свадьбу, а выбор влияет на всю выдачу каталога.
 *
 * Список собран из того, что уже живёт в продукте: шесть прежних, три
 * из историй «Вдохновения» (Усадьба, Урбан, Вечерняя) и три из тем
 * приглашений (Морская, Театральная, Средиземноморская). Ничего не
 * придумано на пустом месте — иначе стиль был бы в квизе и нигде больше.
 */
const STYLES: [string, string][] = [
  ['🤍 Классика', 'Белое платье, живые цветы, банкетный зал. Ничего лишнего и всегда уместно'],
  ['🌿 Бохо', 'Пампасная трава, макраме, свободная посадка. Много воздуха и мало правил'],
  ['◻️ Минимализм', 'Пустые стены, одна фактура, короткий список гостей. Красота за счёт пропорций'],
  ['✨ Люкс', 'Хрусталь, золото, живой оркестр. Вечер, где всё дорого — и это видно'],
  ['🌾 Рустик', 'Дерево, лён, полевые цветы. Амбар или база отдыха вместо банкетного зала'],
  ['🖤 Модерн', 'Графика, чёрный, необычные ракурсы. Свадьба, похожая на съёмку для журнала'],
  ['🍇 Усадьба', 'Старый дом, парк, два дня праздника. Гости остаются ночевать'],
  ['🌆 Урбан', 'Лофт, крыша, смотровая площадка. Город вместо декораций'],
  ['🕯 Вечерняя', 'Церемония после заката, свечи вместо прожекторов. Камерно и тепло'],
  ['⚓️ Морская', 'Синий, канаты, открытая вода. Причал, яхта или берег'],
  ['🎭 Театральная', 'Бархат, кулисы, выход под музыку. Праздник как спектакль'],
  ['🍋 Средиземноморская', 'Лимоны, терракота, длинный стол под небом. Итальянское лето'],
]

/* Шаг даты и шаг города — со своими экранами: в первом календарь,
 * во втором поиск по справочнику. Остальные — список вариантов. */
const DATE_STEP = 0
const CITY_STEP = 1
/* Шаг имени — последний: добавленный в конец, он не сдвигает индексы
   прежних ответов, на которые опирается сборка `collected`. */
const NAME_STEP = 8
/* Шаг «Что уже забронировано?» — единственный с выбором нескольких. */
const BOOKED_STEP = 7

/*
 * Подпись варианта → код для сервера (фича 018). Сервер получает коды, а не
 * русские строки: подпись — ключ словаря и переводится на экране, а по коду
 * сервер меняет мозаику, тайминг и чек-лист новой свадьбы. Ключи — те же
 * строки, что в `steps` ниже: переименовали вариант — поправьте и здесь,
 * иначе ответ перестанет доходить (тест `quizAnswers.test.tsx`, К3).
 */
const FORMAT_CODE: Record<string, components['schemas']['WeddingFormat']> = {
  'Классика: ЗАГС + банкет': 'classic',
  'Выездная церемония': 'outdoor',
  'Камерная свадьба': 'intimate',
  'Банкет+ на 2 дня': 'two_day',
}
const PLANNER_CODE: Record<string, components['schemas']['WeddingPlanner']> = {
  'Сами': 'self',
  'С помощью агентства': 'agency',
  'Ищем координатора': 'coordinator',
}
const PREBOOKED_CODE: Record<string, components['schemas']['PrebookedCategory']> = {
  'Площадка': 'venue',
  'Фотограф': 'photo',
  'Видеограф': 'video',
  'Ведущий': 'host',
}
/* «Пока ничего» — ответ, а не вариант брони: он исключает остальные, и они — его. */
const NOTHING_BOOKED = 'Пока ничего'

/*
 * Ключи — русские строки, перевод только при отрисовке (`t()` в разметке).
 * До ревью 015 варианты переводились здесь, при загрузке модуля: в ответах
 * квиза и в свадьбе на сервере оседали английские строки, и «Классика» на
 * другом языке становилась другим ответом (инвариант R-07, FB4). Текст про
 * стиль — честный: каталог по стилю не фильтрует, его учитывает Тиль (R-174).
 */
const NOT_DECIDED = 'Ещё не решили'
const steps: Step[] = [
  { q: 'Когда ваша свадьба?', hint: 'Дату можно изменить позже', opts: [] },
  { q: 'Сколько гостей?', opts: ['До 30', '30–60', '60–100', '100+'] },
  { q: 'Общий бюджет?', hint: 'Можно примерно — поможем распределить', opts: ['До 500 тыс ₽', '500 тыс — 1 млн ₽', '1–2 млн ₽', '2 млн+ ₽', 'Пока не знаем'] },
  { q: 'Какой формат?', opts: ['Классика: ЗАГС + банкет', 'Выездная церемония', 'Камерная свадьба', 'Банкет+ на 2 дня'] },
  {
    q: 'Стиль и настроение?',
    hint: 'Стиль запишется в свадьбу — Тиль учитывает его в подсказках',
    opts: STYLES.map(([name]) => name),
    desc: Object.fromEntries(STYLES),
  },
  { q: 'Кто планирует?', opts: ['Сами', 'С помощью агентства', 'Ищем координатора'] },
  { q: 'Что уже забронировано?', multi: true, opts: ['Площадка', 'Фотограф', 'Видеограф', 'Ведущий', NOTHING_BOOKED] },
  /* Имена спрашиваются последними и обязательно: из них складывается название
     свадьбы («Алина ♥ Тимур»). Своё имя — тоже: после входа по SMS в профиле
     его нет, и свадьба называлась бы одним именем партнёра (фича 018).
     В Плане ч. 6 этого шага нет — расхождение вынесено владельцу. */
  { q: 'Как вас зовут?', hint: 'Из имён сложится название вашей свадьбы', opts: [] },
]

export default function Quiz() {
  const [sessionRevision, setSessionRevision] = useState(0)
  const reset = useCallback(() => setSessionRevision(value => value + 1), [])
  useEffect(() => {
    const owner = beginLocalSessionAction()
    const inspect = () => { try { owner.assertCurrent() } catch { reset() } }
    const changed = onSessionChanged(inspect), expired = onSessionExpired(reset)
    // The action retains queued A→B→A storage evidence even when storage is A again.
    const storage = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === 'tt_auth' || event.key === null)) inspect()
    }
    window.addEventListener('storage', storage)
    return () => { owner.close(); changed(); expired(); window.removeEventListener('storage', storage) }
  }, [reset, sessionRevision])
  return <QuizView key={sessionRevision} resetView={reset} />
}

function QuizView({ resetView }: { resetView: () => void }) {
  const nav = useNavigate()
  const { finishOnboarding, saveQuizDraft, city: defaultCity, cityRegion: defaultRegion, setCity, setWeddingId, adoptWeddings } = useStore()
  const total = steps.length + 1 // + шаг города
  const { draft, updateDraft, finishDraft, assertDraftCurrent } = useQuizDraft(total - 1, resetView)
  const { step: i, answers, date, venue, ownEdit, partner, attentionMode } = draft
  const city = draft.city?.name ?? defaultCity
  const cityRegion = draft.city?.region ?? defaultRegion
  const [picker, setPicker] = useState(false)
  const [datePicker, setDatePicker] = useState(false)
  /* Своё имя: пока его не трогали — то, что в профиле. Производная, а не эффект с
     `setState`: профиль может прийти, когда человек уже печатает, и тогда
     напечатанное важнее. */
  const [profileName, setProfileName] = useState('')
  const profileWrites = useRef(0)
  const [readRevision, setReadRevision] = useState(0)
  const reconnect = useCallback(() => setReadRevision(value => value + 1), [])
  const online = useProgramOnline(reconnect)
  useEffect(() => {
    if (!online || !navigator.onLine || !isAuthorized() || consentOutdated()) return
    let alive = true
    const writesAtRead = profileWrites.current
    const owner = beginLocalSessionAction()
    const disconnect = () => { alive = false }
    window.addEventListener('offline', disconnect)
    const assertCurrent = () => {
      if (!alive || !navigator.onLine || writesAtRead !== profileWrites.current) throw new Error('Profile read is no longer current')
      owner.assertCurrent()
    }
    // The same fence also guards the client's retry after access-token refresh.
    void api.get('/users/me', { assertCurrent }).then(profile => {
      assertCurrent()
      setProfileName(profile.name?.trim() ?? '')
    }).catch(error => {
      if (!alive || !navigator.onLine || writesAtRead !== profileWrites.current) return
      try { owner.assertCurrent() } catch { return }
      if (error instanceof ApiError && [401, 403, 404, 410].includes(error.status)) setProfileName('')
    }).finally(() => owner.close())
    // A confirmed name stays in this session's memory during a network loss.
    // Pending responses cannot replace it after disconnect, unmount or a scope change.
    return () => { alive = false; owner.close(); window.removeEventListener('offline', disconnect) }
  }, [online, readRevision])
  const ownName = ownEdit ?? profileName
  const [busyPhase, setBusyPhase] = useState<'create' | 'check' | null>(null)
  const busy = busyPhase !== null
  const [err, setErr] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const focusNextHeading = useRef(false)
  const live = useRef(true)
  const creation = useRef<{ disconnected: boolean } | null>(null)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  /* «Сегодня» снимается один раз за жизнь экрана: время в теле компонента
   * запрещено (R-04), а квиз не переживает полуночи. */
  const [today] = useState(() => new Date())
  const cityDone = i === CITY_STEP && !!answers[CITY_STEP]
  const s = i < CITY_STEP ? steps[i] : steps[i - 1]
  const sel = answers[i] ?? []
  const last = i === total - 1
  const hasReview = draft.flow === 'short' || draft.flow === 'extended'
  const review = last && hasReview && draft.review === 'shown'
  const editing = draft.review === 'editing'
  const final = review || (last && !hasReview)
  const checking = final && draft.creationUncertain
  const displayedTotal = draft.flow === 'short' || (!draft.flow && i <= CITY_STEP) ? 4 : total + Number(draft.flow === 'extended')
  const displayedStep = review ? displayedTotal : draft.flow === 'short' && last ? 3 : i + 1
  useEffect(() => {
    if (!focusNextHeading.current) return
    focusNextHeading.current = false
    headingRef.current?.focus()
  }, [i, review])
  // На шаге даты «дальше» открыт и без даты: «ещё не решили» — тоже ответ.
  const canNext = i === DATE_STEP ? date !== null || sel.includes(NOT_DECIDED)
    : i === CITY_STEP ? cityDone
    : i === NAME_STEP ? ownName.trim().length > 0 && partner.trim().length > 0
    : sel.length > 0

  const pick = (option: string) => {
    /* «Пока ничего» снимает прежние отметки, а при выборе подрядчика снимается само. */
    let selected = [option]
    if (s?.multi) {
      if (sel.includes(option)) selected = sel.filter(item => item !== option)
      else if (option !== NOTHING_BOOKED) selected = [...sel.filter(item => item !== NOTHING_BOOKED), option]
    }
    updateDraft({ answers: { ...answers, [i]: selected } })
  }
  const pickCity = (name: string, region: string) => {
    setCity(name, region)
    updateDraft({ city: { name, region }, answers: { ...answers, [CITY_STEP]: [name] } })
  }
  const pickDate = (date: string | null, answer: string) =>
    updateDraft({ date, answers: { ...answers, [DATE_STEP]: [answer] } })
  const move = (patch: Parameters<typeof updateDraft>[0]) => {
    setErr(null)
    setNotice(null)
    focusNextHeading.current = true
    updateDraft(patch)
  }
  const returnToReview = () => move({ step: NAME_STEP, review: 'shown' })
  const next = () => {
    if (final) { void create(); return }
    if (editing || last) { returnToReview(); return }
    if (i === CITY_STEP) { move({ step: NAME_STEP, flow: 'short' }); return }
    move({ step: i + 1 })
  }
  const back = () => {
    if (review) move({ step: NAME_STEP, review: undefined })
    else if (editing) returnToReview()
    else if (last && draft.flow === 'short') move({ step: CITY_STEP })
    else if (i > 0) move({ step: i - 1 })
    else goBack(n => nav(n), (to, options) => nav(to, options), '/auth')
  }
  const editReview = (step: number) => move({ step, review: 'editing' })
  const details = () => move({ step: 2, review: undefined, flow: review ? 'extended' : 'full' })
  /* При пропуске выбранный вариант снимается. На шаге города очищается название площадки. */
  const skip = () => {
    if (i === CITY_STEP) return move({ step: i + 1, venue: '', flow: 'full' })
    const remaining = { ...answers }
    delete remaining[i]
    move({ step: i + 1, answers: remaining, date: i === DATE_STEP ? null : date })
  }

  /*
   * Свадьба заводится на сервере, а не только в состоянии.
   *
   * Раньше квиз просто складывал ответы в localStorage. Теперь из них
   * создаётся свадьба: сервер заводит её вместе с мозаикой слотов,
   * чек-листом и таймингом одной транзакцией. Её идентификатор нужен всему
   * дальнейшему — на путях `/weddings/{weddingId}/…` висит большая часть
   * приложения.
   *
   * Локальные ответы сохраняются в любом случае, в том числе когда сервер не
   * ответил: человек прошёл девять шагов, и терять их из-за сети нельзя.
   */
  const create = async () => {
    // Connectivity is checked at invocation too: the offline event may not have
    // reached the render yet. A pending action is never replayed on reconnect.
    if (!final || (!canNext && !checking) || creation.current || !live.current || !navigator.onLine) return
    try { assertDraftCurrent() } catch { return }
    const owner = beginLocalSessionAction()
    const attempt = { disconnected: false }
    creation.current = attempt
    const disconnect = () => { attempt.disconnected = true }
    window.addEventListener('offline', disconnect)
    const ownsView = () => {
      if (!live.current) return false
      try { assertDraftCurrent(); owner.assertCurrent(); return true } catch { return false }
    }
    const canApply = () => ownsView() && !attempt.disconnected && navigator.onLine
    const assertCurrent = () => {
      if (!canApply()) throw new Error('Wedding creation is no longer current')
    }
    setBusyPhase(checking ? 'check' : 'create'); setErr(null); setNotice(null)
    const one = (step: number) => answers[step]?.[0] ?? null
    const collected: QuizAnswers = {
      ...EMPTY_QUIZ,
      date,
      ...(venue.trim() ? { venue: venue.trim() } : {}),
      guests: one(2),
      budget: one(3),
      format: one(4),
      style: one(5),
      planner: one(6),
      attentionMode,
      booked: answers[BOOKED_STEP] ?? [],
    }
    let weddingRequestStarted = false
    let savedName = false
    try {
      if (checking) {
        if (!isAuthorized()) throw new Error('Session expired')
        const list = await listMyWeddings({ assertCurrent, requireList: true })
        assertCurrent()
        const existing = list.find(wedding => wedding.role === 'couple' && wedding.id)
        if (existing?.id) {
          finishDraft()
          adoptWeddings(list)
          setWeddingId(existing.id)
          finishOnboarding()
          nav('/home')
        } else {
          updateDraft({ creationUncertain: false })
          setNotice(t('Свадьба ещё не найдена. Теперь можно повторить создание.'))
        }
        return
      }
      /* Название свадьбы сервер собирает из имени в профиле, поэтому имя уходит
         туда первым — и только если в профиле его нет или его изменили. Не
         сохранилось — свадьбу не заводим: она называлась бы одним партнёром. */
      const own = ownName.trim()
      if (own !== profileName) {
        await patchMe({ name: own }, { assertCurrent })
        assertCurrent()
        // A refused wedding does not undo the name change. Ignore earlier profile reads.
        profileWrites.current++
        setProfileName(own)
        savedName = true
      }
      assertCurrent()
      weddingRequestStarted = true
      updateDraft({ creationUncertain: true })
      const id = await createWedding({
        partnerName: partner.trim(),
        city: { name: city, region: cityRegion },
        date,
        venue: collected.venue,
        guestsPlanned: guestsFromRange(collected.guests),
        budgetTotal: budgetFromRange(collected.budget),
        style: collected.style ?? undefined,
        /* Коды, а не подписи (фича 018). Пропущенный вопрос не шлёт ничего — как старый клиент. */
        format: collected.format ? FORMAT_CODE[collected.format] : undefined,
        planner: collected.planner ? PLANNER_CODE[collected.planner] : undefined,
        attentionMode: collected.attentionMode,
        prebooked: answers[BOOKED_STEP] ? collected.booked.flatMap(b => PREBOOKED_CODE[b] ?? []) : undefined,
      }, { assertCurrent })
      assertCurrent()
      finishDraft()
      setWeddingId(id)
      finishOnboarding(collected)
      nav('/home')
    } catch (e) {
      if (!ownsView()) return
      // A dispatched POST may already have committed. Keep this owner's
      // answers, but never apply a late result or automatically send it again.
      if (!canApply()) { saveQuizDraft(collected); return }
      if (checking) { setErr(t('Не удалось проверить свадьбу. Попробуйте ещё раз.')); return }
      /*
       * 409 `wedding_exists` (контракт v0.29.0): живая свадьба уже есть —
       * партнёр завёл её с другого устройства, или телефон её не помнил.
       * Вторую сервер не заводит; экран открывает первую по `weddingId` из
       * `details`, а не оставляет человека с текстом отказа на последнем
       * шаге квиза (фича 005). Список свадеб — стору: сверка при запуске
       * могла пройти, когда свадьбы ещё не было; не пришёл — свадьба всё
       * равно известна из ответа, сверка остаётся какой была.
       */
      if (e instanceof ApiError && e.code === 'wedding_exists') {
        const existing = typeof e.details.weddingId === 'string' ? e.details.weddingId : null
        if (existing) {
          let list: Awaited<ReturnType<typeof listMyWeddings>> | undefined
          try { list = await listMyWeddings({ assertCurrent }) } catch { /* см. выше */ }
          if (!ownsView()) return
          if (!canApply()) { saveQuizDraft(collected); return }
          setErr(t('У вас уже есть свадьба — открываем её'))
          finishDraft()
          setWeddingId(existing)
          finishOnboarding()
          if (list) adoptWeddings(list)
          nav('/home')
          return
        }
      }
      saveQuizDraft(collected)
      const refused = e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 499 && e.code !== 'wedding_exists'
      if (weddingRequestStarted && !refused) return
      if (weddingRequestStarted) updateDraft({ creationUncertain: false })
      const message = e instanceof ApiError
        ? (e.isDown ? t('Сервер недоступен. Попробуйте позже') : e.message)
        : t('Что-то пошло не так')
      if (savedName) setNotice(t('Имя сохранено. Свадьбу пока не удалось создать.'))
      setErr(message)
    } finally {
      if (ownsView()) setBusyPhase(null)
      owner.close()
      window.removeEventListener('offline', disconnect)
      if (creation.current === attempt) creation.current = null
    }
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-xl flex-col">
      <div className="flex items-center gap-3 px-5 pt-6">
        <button disabled={busy} onClick={back} className="press w-11 h-11 shrink-0 rounded-full bg-[var(--card)] flex items-center justify-center" aria-label={t('Назад')}>
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
        <div className="flex-1 h-1.5 rounded-full bg-[var(--track)] overflow-hidden" aria-hidden="true">
          <div className="h-full rounded-full bg-[#7b2031]" style={{ width: `${displayedStep / displayedTotal * 100}%` }} />
        </div>
        <span className="text-sm text-[var(--ink2)] font-semibold tabular">{displayedStep}/{displayedTotal}</span>
      </div>

      {review ? (
        <QuizReview headingRef={headingRef} onDetails={details} disabled={busy}
          rows={[
            { label: t('Дата свадьбы'), value: date ? formatWeddingDate(date) : t('Без даты'), edit: () => editReview(DATE_STEP) },
            { label: t('Город свадьбы'), value: [...new Set([t(city), t(cityRegion)]), venue.trim()].filter(Boolean).join(' · '), edit: () => editReview(CITY_STEP) },
            { label: t('Имена пары'), value: [ownName.trim(), partner.trim()].filter(Boolean).join(' · '), edit: () => editReview(NAME_STEP) },
          ]}
          details={[
            { step: 2, label: t('Сколько гостей?') }, { step: 3, label: t('Общий бюджет?') },
            { step: 4, label: t('Какой формат?') }, { step: 5, label: t('Стиль и настроение?') },
            { step: 6, label: t('Кто планирует?') }, { step: 7, label: t('Что уже забронировано?') },
          ].map(({ step, label }) => ({ label, value: answers[step]?.map(t).join(', ') || t('Не выбрано') }))} />
      ) : i === DATE_STEP ? (
        <div key="date" className="flex-1 px-6 pt-8 fade-up">
          <h1 ref={headingRef} tabIndex={-1} className="font-serif-d text-[30px] leading-tight">{t(steps[DATE_STEP]!.q)}</h1>
          <p className="text-[12.5px] text-[var(--soft)] mt-2">{t('Дату можно изменить позже')}</p>
          <button onClick={() => setDatePicker(true)} className="press w-full mt-6 card-s p-4 flex items-center gap-3 text-left">
            <CalendarDays size={16} className="text-[var(--soft2)]" />
            {date ? (
              <b className="flex-1 text-[14px]">{formatWeddingDate(date)}</b>
            ) : (
              <span className="flex-1 text-[13.5px] text-[var(--soft2)]">{t('Выбрать день в календаре')}</span>
            )}
          </button>
          <button
            onClick={() => pickDate(null, NOT_DECIDED)}
            aria-pressed={!date && sel.includes(NOT_DECIDED)}
            className={cn('press w-full mt-2.5 card-s p-4 flex items-center justify-between text-left text-[14px]',
              !date && sel.includes(NOT_DECIDED) && 'ring-2 ring-[var(--rose)]')}
          >
            <span className="font-medium">{t('Ещё не решили')}</span>
            <span className={cn('w-6 h-6 rounded-full border-2 flex items-center justify-center transition-all',
              !date && sel.includes(NOT_DECIDED) ? 'bg-[#C98A8A] border-[#C98A8A]' : 'border-[#EAD9CF]')}>
              {!date && sel.includes(NOT_DECIDED) && <Check size={13} color="#fff" strokeWidth={3} />}
            </span>
          </button>
          <p className="text-[10.5px] text-[var(--soft2)] mt-5 leading-relaxed">
            {t('💡 Без даты тоже работает: чек-лист и бюджет соберутся, а сроки появятся, как только дата будет.')}
          </p>
        </div>
      ) : i === NAME_STEP ? (
        <div key="name" className="flex-1 px-6 pt-8 fade-up">
          <h1 ref={headingRef} tabIndex={-1} className="font-serif-d text-[30px] leading-tight">{t('Как вас зовут?')}</h1>
          <p className="text-[12.5px] text-[var(--soft)] mt-2">{t('Из имён сложится название вашей свадьбы')}</p>
          <div className="card-s flex items-center gap-3 px-5 py-4 mt-6">
            <UserRound size={16} className="text-[var(--rose-ink)]" />
            <div className="min-w-0 flex-1">
              <label htmlFor="quiz-own-name" className="block text-[12.5px] font-semibold">{t('Ваше имя')}</label>
              <input
                id="quiz-own-name"
                disabled={busy}
                value={ownName}
                onChange={e => updateDraft({ ownEdit: e.target.value.slice(0, 120) })}
                autoComplete="given-name"
                placeholder={t('Ваше имя')}
                className="bg-transparent text-[15px] w-full placeholder:text-[var(--soft2)]"
              />
            </div>
          </div>
          <div className="card-s flex items-center gap-3 px-5 py-4 mt-2.5">
            <Heart size={16} className="text-[var(--rose-ink)]" />
            <div className="min-w-0 flex-1">
              <label htmlFor="quiz-partner-name" className="block text-[12.5px] font-semibold">{t('Имя партнёра')}</label>
              <input
                id="quiz-partner-name"
                disabled={busy}
                value={partner}
                onChange={e => updateDraft({ partner: e.target.value.slice(0, 120) })}
                autoComplete="off"
                placeholder={t('Имя партнёра')}
                className="bg-transparent text-[15px] w-full placeholder:text-[var(--soft2)]"
              />
            </div>
          </div>
          <p className="text-[10.5px] text-[var(--soft2)] mt-5 leading-relaxed">
            {t('💡 Ваше имя сохранится в профиле — его можно изменить в настройках.')}
          </p>
          <details className="card-s mt-4 p-4">
            <summary className="text-[12.5px] font-semibold cursor-pointer">{t('Режим уведомлений — необязательно')}</summary>
            <label htmlFor="quiz-attention" className="block text-[12px] mt-3">{t('Как получать обновления')}</label>
            <select id="quiz-attention" value={attentionMode} disabled={busy}
              onChange={e => updateDraft({ attentionMode: e.target.value as components['schemas']['WeddingAttention']['mode'] })}
              className="block w-full min-w-0 min-h-11 mt-2 rounded-xl border border-[var(--track)] bg-[var(--card)] px-3 text-[13px]">
              <option value="essential">{t('Только важное')}</option>
              <option value="coordinator">{t('Через координатора')}</option>
              <option value="detailed">{t('Подробный обзор')}</option>
            </select>
            <p className="text-[11px] text-[var(--soft)] mt-2">{t('По умолчанию — только важное. Изменить режим и выбрать принятого координатора можно позднее в настройках.')}</p>
          </details>
        </div>
      ) : i === CITY_STEP ? (
        <div key="city" className="flex-1 px-6 pt-8 fade-up">
          <h1 ref={headingRef} tabIndex={-1} className="font-serif-d text-[30px] leading-tight">{t('Город праздника?')}</h1>
          <p className="text-[12.5px] text-[var(--soft)] mt-2">{t('Работаем по всей России — от Уфы до райцентров вроде Сибая и Баймака')}</p>
          <button onClick={() => setPicker(true)} className="press w-full mt-6 card-s p-4 flex items-center gap-3 text-left">
            <Search size={16} className="text-[var(--soft2)]" />
            {cityDone ? (
              <span className="flex-1 flex items-center gap-2">
                <b className="text-[14px]">{city}</b>
                <span className="text-[10.5px] text-[var(--soft)]">{cityRegion}</span>
              </span>
            ) : (
              <span className="flex-1 text-[13.5px] text-[var(--soft2)]">{t('Начните вводить название…')}</span>
            )}
            <MapPin size={15} className="text-[var(--rose-deep)]" />
          </button>
          <div className="flex flex-wrap gap-2 mt-4">
            {['Уфа', 'Сибай', 'Баймак', 'Стерлитамак', 'Москва', 'Казань'].map(n => {
              const region = n === 'Москва' ? 'Москва' : n === 'Казань' ? 'Татарстан' : 'Башкортостан'
              const selected = sel.includes(n) && city === n && cityRegion === region
              return (
                <button key={n} type="button" onClick={() => pickCity(n, region)} aria-pressed={selected}
                  className={cn('press inline-flex items-center gap-1.5 min-h-11 px-3.5 py-2 rounded-full text-xs font-semibold', selected ? 'grad text-[var(--on-grad)]' : 'bg-[var(--card)] text-[var(--ink2)]')}
                  style={{ boxShadow: 'var(--shadow)' }}>
                  {selected && <Check aria-hidden="true" className="shrink-0" size={14} strokeWidth={3} />}
                  {t(n)}
                </button>
              )
            })}
          </div>
          <label htmlFor="quiz-venue" className="block mt-5 text-[12.5px] font-semibold">{t('Название площадки (необязательно)')}</label>
          <input id="quiz-venue" value={venue} onChange={event => updateDraft({ venue: event.target.value })} maxLength={200}
            className="w-full min-h-11 mt-2 rounded-xl border border-[var(--track)] bg-[var(--card)] px-3 text-[14px]" />
          {/* Каталог ищет по городу свадьбы: радиус и отметка «выезд» были
              обещанием, которого в выдаче нет (сервер умеет радиус, экран его
              не запрашивает — решение владельца, RELEASE-BLOCKERS). */}
          <p className="text-[10.5px] text-[var(--soft2)] mt-5 leading-relaxed">{t('💡 В каталоге — подрядчики города свадьбы. Город можно поменять в настройках в любой момент.')}</p>
        </div>
      ) : (
      <div key={i} className="flex-1 px-6 pt-8 fade-up">
        <h1 ref={headingRef} tabIndex={-1} className="font-serif-d text-[30px] leading-tight">{t(s.q)}</h1>
        {s.hint && <p className="text-[12.5px] text-[var(--soft)] mt-2">{t(s.hint)}</p>}
        {s.multi && <p className="text-[12.5px] text-[var(--soft)] mt-2">{t('Можно выбрать несколько')}</p>}
        <div className="mt-6 space-y-2.5 stagger">
          {s.opts.map(o => {
            const on = sel.includes(o)
            return (
              <button key={o} onClick={() => pick(o)} aria-pressed={on} className={cn('press w-full card-s p-4 flex items-center justify-between gap-3 text-left text-[14px] fade-up', on && 'ring-2 ring-[var(--rose)]')}>
                <span className="min-w-0">
                  <span className="font-medium block">{t(o)}</span>
                  {/* Объяснение всегда видно: раскрывать его тапом значит просить
                      действие ровно там, где человек и так не понимает выбора. */}
                  {s.desc?.[o] && (
                    <span className="block text-[11.5px] text-[var(--soft)] leading-snug mt-1">{t(s.desc[o])}</span>
                  )}
                </span>
                <span className={cn('w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 transition-all', on ? 'bg-[#C98A8A] border-[#C98A8A]' : 'border-[#EAD9CF]')}>
                  {on && <Check size={13} color="#fff" strokeWidth={3} />}
                </span>
              </button>
            )
          })}
        </div>
      </div>
      )}

      <div className="px-6 pb-[max(28px,env(safe-area-inset-bottom))] pt-4">
        {err && <p role="alert" className="mb-3 text-sm leading-relaxed text-[var(--rose-ink)]">{err}</p>}
        {!err && !busy && checking && <p role="status" className="mb-3 text-sm text-[var(--ink2)]">{t('Ответ о создании не получен. Сначала проверьте, появилась ли свадьба.')}</p>}
        {notice && <p role="status" className="mb-3 text-sm text-[var(--ink2)]">{notice}</p>}
        {final && !online && <p role="status" className="mb-3 text-sm text-[var(--ink2)]">
          {checking ? t('Подключитесь к интернету, чтобы проверить свадьбу.') : t('Подключитесь к интернету, чтобы создать свадьбу.')}
        </p>}
        <button type="button" onClick={next}
          disabled={(!canNext && !checking) || busy || (final && !online)}
          className="press w-full min-h-[52px] rounded-xl bg-[var(--burgundy-action)] px-4 py-3 font-semibold text-[var(--burgundy-action-ink)] disabled:opacity-50">
          {busy ? (busyPhase === 'check' ? t('Загружаем…') : t('Создаём…'))
            : checking ? t('Проверить, создана ли свадьба')
            : final ? t('Создать мою свадьбу ✨')
            : editing ? t('Вернуться к сводке')
            : last ? t('Проверьте ответы')
            : i === CITY_STEP ? t('Продолжить к именам') : t('Далее')}
        </button>
        {i === CITY_STEP && !editing && cityDone && <button type="button" onClick={details}
          className="press mt-2 min-h-11 w-full text-sm font-semibold text-[var(--rose-ink)]">{t('Уточнить детали')}</button>}
        {!last && !editing && <button type="button" onClick={skip}
          className="press mt-2 min-h-11 w-full text-sm text-[var(--ink2)]">
          {sel.length > 0 && i !== CITY_STEP ? t('Пропустить и очистить ответ') : t('Пропустить вопрос')}
        </button>}
      </div>

      {datePicker && (
        <DatePicker
          value={date}
          now={today}
          onPick={(iso) => { pickDate(iso, iso); setDatePicker(false) }}
          onClose={() => setDatePicker(false)}
        />
      )}

      {picker && (
        <CityPicker
          onClose={() => setPicker(false)}
          onPick={(c) => { pickCity(c.n, c.r); setPicker(false) }}
        />
      )}
    </div>
  )
}
