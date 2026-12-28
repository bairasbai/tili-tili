import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Heart, Trash2, Wine, Users } from 'lucide-react'
import { fmt, rub } from '@/lib/money'
import { CATEGORY_TILE, DEFAULT_TILE } from '@/lib/categoryTiles'
import { getCategories, getFavorites } from '@/lib/api/catalog'
import { useApi, explainError } from '@/lib/api/useApi'
import { ApiError, beginLocalSessionAction, isAuthorized } from '@/lib/api/client'
import { Tile, TopBar, VendorCard } from '@/components/chrome'
import { WeddingMoodboard } from '@/components/WeddingMoodboard'
import { AsyncState, ready } from '@/components/AsyncState'
import { cn } from '@/lib/utils'
import { t, getI18nLang } from '@/lib/i18n'
import { useStore } from '@/lib/store'
import { usePrivateRead, usePrivateReadSession } from '@/lib/usePrivateRead'
import { createNote, deleteNote, getNotes, readLegacyNotes, LEGACY_NOTES_KEY } from '@/lib/api/notes'
import { VenueVisitComparison } from '@/components/VenueVisitComparison'
import { useLegacyActionScope, useLegacySessionKey, type LegacyAction } from '@/lib/useLegacyActionScope'

/* Избранное — отложенные подрядчики (боль: «кандидаты теряются в переписках») */
const favoritesAction = 'press inline-flex min-h-11 max-w-full items-center justify-center rounded-[8px] px-5 py-2 text-center text-sm font-semibold bg-[var(--primary-action)] text-[var(--primary-action-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]'

export function Favorites() {
  const { key, page, signIn } = usePrivateReadSession('favorites')
  return (
    <div className="pb-28" ref={page}>
      <TopBar back title={t('Избранное')} />
      {isAuthorized() ? <FavoriteList key={key} /> : (
        <div className="px-5 py-6 text-center">
          <p className="mb-4 text-sm text-[var(--soft)]">{t('Войдите, чтобы увидеть свои сохранённые анкеты')}</p>
          <Link to="/auth" ref={signIn} className={favoritesAction}>{t('Войти')}</Link>
        </div>
      )}
    </div>
  )
}

function FavoriteList() {
  const nav = useNavigate()
  const { toggleFav } = useStore()
  const capture = useLegacyActionScope('favorites')
  const favs = useApi(() => getFavorites(capture()), [capture])
  const cats = useApi(() => getCategories(), [])
  const { data, region, online, checking, refresh, keepFocus } = usePrivateRead(favs, cats.reload)
  const pending = useRef(new Set<string>())
  const [removing, setRemoving] = useState<Set<string>>(() => new Set())
  const [failed, setFailed] = useState(false)
  const list = (data ?? []).flatMap(v => v.id && !removing.has(v.id) ? [{ ...v, id: v.id }] : [])
  const catOf = (id?: string) => cats.data?.find(c => c.id === id)
  const categoryId = list[0]?.categoryId

  const remove = async (id: string) => {
    const origin = capture()
    if (!origin.isCurrent() || pending.current.has(id)) return
    pending.current.add(id)
    keepFocus()
    setRemoving(new Set(pending.current))
    setFailed(false)
    const result = await toggleFav(id, true)
    pending.current.delete(id)
    if (!origin.isCurrent()) return
    if (result.ok || (result.error instanceof ApiError && [401, 403, 404].includes(result.error.status))) {
      refresh()
    } else {
      setFailed(true)
    }
    setRemoving(new Set(pending.current))
  }

  return (
    <div ref={region} role="region" aria-label={t('Избранное')} tabIndex={-1}
      className="px-5 mt-3 space-y-3.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--rose-ink)]">
      {!online ? <p role="status" className="py-6 text-center text-sm text-[var(--soft)]">{t('Нет сети — новые данные недоступны')}</p>
        : checking ? <p role="status" className="py-6 text-center text-sm text-[var(--soft)]">{t('Загружаем…')}</p>
          : <AsyncState q={favs} forbiddenText={favs.forbiddenText} />}
      {data && <>
        <p role="status" className="text-sm text-[var(--soft)]">{t('Сохранено:')} {list.length}</p>
        {failed && <p role="alert" className="text-sm text-[var(--rose-ink)]">{t('Не удалось убрать из избранного. Повторите попытку.')}</p>}
        {list.map(v => (
          <VendorCard key={v.id} v={v}
            categoryTitle={catOf(v.categoryId)?.title}
            categoryIcon={catOf(v.categoryId)?.icon}
            tile={CATEGORY_TILE[v.categoryId ?? ''] ?? DEFAULT_TILE}
            onOpen={() => nav(`/vendor/${encodeURIComponent(v.id)}`)}
            onRemoveFavorite={() => { void remove(v.id) }} />
        ))}
        {list.length === 0 && removing.size === 0 && (
          <div className="py-10 text-center">
            <div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-[var(--rose-soft)]"><Heart size={24} className="text-[var(--rose-ink)]" aria-hidden="true" /></div>
            <p className="mt-4 font-semibold">{t('Пока пусто')}</p>
            <p className="my-3 text-sm leading-relaxed text-[var(--soft)]">{t('Сохраняйте анкеты сердцем, чтобы открыть их позже.')}</p>
            <Link to="/search" className={favoritesAction}>{t('К каталогу')}</Link>
          </div>
        )}
        {list.length === 1 && <Link to={categoryId ? `/search/${encodeURIComponent(categoryId)}` : '/search'} className={favoritesAction + ' w-full'}>{t('Найти ещё специалиста')}</Link>}
        {list.length >= 2 && <Link to="/compare" className={favoritesAction + ' w-full'}>{t('Выбрать для сравнения')}</Link>}
      </>}
    </div>
  )
}

/* Заметки и идеи (боль: «референсы в трёх мессенджерах») */
/*
 * Заметки — на сервере, у свадьбы (фича 014, блокер №7): их видит и пишет вся
 * команда, смена телефона их не теряет. Раньше они жили в `localStorage`, и
 * экран честно писал «хранятся только на этом устройстве». Заметки прежней
 * версии, если они остались в хранилище, переносятся одной кнопкой — по
 * запросу на каждую, — и хранилище очищается; без нажатия ничего не уходит.
 * Без свадьбы заметок нет: они принадлежат ей, а не аккаунту.
 */
export function Notes() {
  const { weddingId } = useStore()
  const scope = useLegacySessionKey(weddingId ?? '')
  return <WeddingNotes key={scope} scope={scope} weddingId={weddingId} />
}

const noteLimit = 2000
let legacyTransferInProgress = false
const legacyNotesUpdates = new EventTarget()

function WeddingNotes({ weddingId, scope }: { weddingId: string | null; scope: string }) {
  const nav = useNavigate()
  const capture = useLegacyActionScope(scope)
  const q = useApi(() => (weddingId ? getNotes(weddingId, capture()) : Promise.resolve(null)), [weddingId, capture])
  const notes = q.data ?? []
  const [text, setText] = useState('')
  const editor = useRef<HTMLTextAreaElement>(null)
  const focusComparison = useRef(false)
  useLayoutEffect(() => {
    if (!focusComparison.current || !editor.current) return
    focusComparison.current = false
    editor.current.focus()
    editor.current.setSelectionRange(text.length, text.length)
  }, [text])
  const [busy, setBusy] = useState<'add' | 'move' | string | null>(null)
  const pending = useRef(false)
  const [err, setErr] = useState<string | null>(null)
  /* Заметки прежней версии читаются один раз, на монтировании: хранилище — не
     состояние экрана, и перечитывать его на каждом рендере незачем. */
  const [legacy, setLegacy] = useState<string[]>(() => readLegacyNotes())
  useEffect(() => {
    const changed = () => setLegacy(readLegacyNotes())
    legacyNotesUpdates.addEventListener('change', changed)
    return () => legacyNotesUpdates.removeEventListener('change', changed)
  }, [])

  const run = async (key: string, action: (origin: LegacyAction) => Promise<unknown>) => {
    if (pending.current) return
    const origin = capture()
    if (!origin.isCurrent()) return
    pending.current = true
    setBusy(key)
    setErr(null)
    try {
      await action(origin)
      if (origin.isCurrent()) q.reload()
    } catch (e) {
      if (!origin.isCurrent()) return
      setErr(explainError(e))
      /* Заметки уже нет (партнёр удалил её раньше) — список перечитывается,
         иначе строка оставалась бы с крестиком, который отвечает 404 (ревью 015). */
      if (e instanceof ApiError && e.status === 404) q.reload()
    } finally {
      pending.current = false
      if (origin.isCurrent()) setBusy(null)
    }
  }
  const add = () => {
    const body = text.trim()
    if (!body || !weddingId || [...body].length > noteLimit) return
    void run('add', async origin => {
      await createNote(weddingId, body, origin)
      if (origin.isCurrent()) setText(current => current.trim() === body ? '' : current)
    })
  }
  const appendComparison = (summary: string) => {
    const current = text.trim()
    if (`\n\n${current}\n\n`.includes(`\n\n${summary}\n\n`)) {
      editor.current?.focus()
      editor.current?.setSelectionRange(text.length, text.length)
      return true
    }
    const draft = [current, summary].filter(Boolean).join('\n\n')
    if ([...draft].length > noteLimit) return false
    focusComparison.current = true
    setText(draft)
    return true
  }
  const remove = (id: string) => { if (weddingId) void run(id, origin => deleteNote(weddingId, id, origin)) }
  /* Перенос: по запросу на заметку, старые первыми — так они лягут в том же
     порядке, что были. Хранилище очищается только после того, как все ушли:
     оборвалось на середине — оставшиеся ждут следующего нажатия, а те, что
     уже на сервере, из списка переноса убираются. */
  const move = () => {
    if (!weddingId) return
    if (legacyTransferInProgress) { setErr(t('Перенос заметок уже идёт.')); return }
    void run('move', async origin => {
      const transfer = beginLocalSessionAction()
      legacyTransferInProgress = true
      try {
        const rest = readLegacyNotes()
        if (origin.isCurrent()) setLegacy([...rest])
        for (const item of [...rest].reverse()) {
          // An acknowledged request still updates the old queue, but leaving the screen stops the next send.
          if (!origin.isCurrent()) break
          await createNote(weddingId, item, transfer)
          transfer.assertCurrent()
          rest.splice(rest.indexOf(item), 1)
          try {
            if (rest.length) localStorage.setItem(LEGACY_NOTES_KEY, JSON.stringify(rest.map(t => ({ text: t }))))
            else localStorage.removeItem(LEGACY_NOTES_KEY)
            legacyNotesUpdates.dispatchEvent(new Event('change'))
          } catch { /* приватный режим */ }
          if (origin.isCurrent()) setLegacy([...rest])
        }
      } finally {
        transfer.close()
        legacyTransferInProgress = false
      }
    })
  }
  const when = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'short' }) : '')
  const legacyCaption = `${t('На этом устройстве остались заметки прежней версии:')} ${legacy.length}`

  return (
    <div className="pb-28">
      <TopBar back title={t('Заметки и идеи')} sub={t('Всё, что не хочется забыть')} />
      <div className="px-5 mt-3">
        {!weddingId ? (
          <div className="text-center py-14 fade-up">
            <b className="text-[15px] block">{t('Заметки принадлежат свадьбе')}</b>
            <p className="text-[12px] text-[var(--soft)] mt-1.5 leading-relaxed">{t('Заведите свадьбу — и записывайте идеи вместе с партнёром')}</p>
            <button onClick={() => nav('/quiz')} className="press mt-5 px-6 h-[44px] rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold">{t('Начать новую свадьбу')}</button>
          </div>
        ) : (
          <>
            <div className="card-s px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <p id="note-audience">{t('Заметки видит вся команда свадьбы')}</p>
                {text.trim() && <span className="font-semibold text-[var(--rose-ink)]">{t('Черновик')}</span>}
              </div>
              <div className="mt-1 flex flex-wrap items-end gap-2.5">
              <textarea ref={editor} rows={2} aria-label={t('Новая заметка…')} aria-describedby="note-audience" value={text} onChange={e => setText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); add() } }}
                placeholder={t('Новая заметка…')} className="min-w-0 flex-[1_1_10rem] rounded-md bg-transparent py-2.5 text-[13.5px] placeholder:text-[var(--soft2)] focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)]" />
                <button type="button" onClick={add} aria-describedby="note-audience" disabled={!!busy || !text.trim() || [...text.trim()].length > noteLimit}
                  className={favoritesAction + ' disabled:opacity-50'}>{t('Добавить')}</button>
              </div>
            </div>
            {[...text.trim()].length > noteLimit && <p role="alert" className="mt-2 text-[12px] text-[var(--rose-ink)]">
              {t('В заметке должно быть не больше 2000 символов.')}
            </p>}
            {ready(q) && q.data !== null && <VenueVisitComparison disabled={q.refreshing || !!busy} onDraft={appendComparison} />}
            {err && <p role="alert" className="text-[11.5px] text-[var(--rose-ink)] mt-2 leading-relaxed">{err}</p>}
            {legacy.length > 0 && (
              <div className="card-s p-4 mt-3 fade-up">
                <p className="text-[12px] leading-relaxed">{legacyCaption}</p>
                <p className="text-[10.5px] text-[var(--soft)] mt-1 leading-relaxed">{t('Перенесите их к свадьбе — увидит вся команда, а телефон можно менять.')}</p>
                <button onClick={move} disabled={!!busy} className="press mt-3 h-[38px] px-5 rounded-full grad text-[var(--on-grad)] text-[11.5px] font-semibold disabled:opacity-50">
                  {busy === 'move' ? t('Переносим…') : t('Перенести на сервер')}
                </button>
              </div>
            )}
            <div className="space-y-2.5 mt-4 stagger">
              <AsyncState q={q} />
              {notes.map(n => {
                const by = `${n.authorName ?? t('без имени')} · ${when(n.createdAt)}`
                return (
                  <div key={n.id} className="card-s p-4 flex items-center gap-3 fade-up">
                    <Tile icon="📌" tile="bg-[var(--honey)]" size={40} />
                    <div className="flex-1 min-w-0">
                      <p className="text-[12.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{n.text}</p>
                      <p className="text-[10px] text-[var(--soft2)] mt-1">{by}</p>
                    </div>
                    <button onClick={() => remove(n.id)} disabled={!!busy} className="press text-[var(--soft2)] disabled:opacity-50" aria-label={t('Удалить')}><Trash2 size={15} /></button>
                  </div>
                )
              })}
              {ready(q) && notes.length === 0 && <p className="text-center text-[12px] text-[var(--soft2)] py-10">{t('Заметок пока нет — запишите первую идею')}</p>}
            </div>
            {q.data && ready(q) && <WeddingMoodboard weddingId={weddingId} />}
          </>
        )}
      </div>
    </div>
  )
}

/* Калькулятор алкоголя (боль жениха: «сколько брать, чтобы хватило и не переплатить») */
/*
 * Нормы — редакционные константы банкетного формата, а не расчёт Тиля: у
 * ИИ-координатора нет модели, и подписывать его именем таблицу из кода
 * значит приписывать ему то, чего он не делал (ревью D5-24, R-174).
 */
export function AlcoholCalc() {
  const [guestsN, setGuestsN] = useState(80)
  const [strong, setStrong] = useState(true)
  const drinks = [
    { name: t('Игристое'), per: 0.5, unit: t('л/чел'), bottle: 0.75, icon: '🥂' },
    { name: t('Вино'), per: 0.4, unit: t('л/чел'), bottle: 0.75, icon: '🍷' },
    ...(strong ? [{ name: t('Крепкое'), per: 0.25, unit: t('л/чел'), bottle: 0.5, icon: '🥃' }] : []),
    { name: t('Вода и соки'), per: 1.5, unit: t('л/чел'), bottle: 1.5, icon: '💧' },
  ]
  return (
    <div className="pb-28">
      <TopBar back title={t('Калькулятор алкоголя')} sub={t('Нормы банкетного формата')} />
      <div className="px-5 mt-3 space-y-3.5">
        <div className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span id="drink-guest-count" className="flex items-center gap-2 text-sm font-semibold"><Users size={15} aria-hidden="true" className="text-[var(--rose-deep)]" />{t('Гостей для расчёта')}</span>
            <div role="group" aria-labelledby="drink-guest-count" aria-describedby="drink-guest-step" className="flex items-center gap-2">
              <button type="button" aria-label={t('Уменьшить число гостей')} disabled={guestsN === 10}
                onClick={() => setGuestsN(g => Math.max(10, g - 10))} className="press size-11 rounded-full bg-[var(--bg)] font-bold disabled:opacity-50">−</button>
              <output aria-labelledby="drink-guest-count" className="w-10 text-center text-xl font-semibold tabular">{guestsN}</output>
              <button type="button" aria-label={t('Увеличить число гостей')} disabled={guestsN === 300}
                onClick={() => setGuestsN(g => Math.min(300, g + 10))} className="press size-11 rounded-full bg-[var(--bg)] font-bold disabled:opacity-50">+</button>
            </div>
          </div>
          <p id="drink-guest-step" className="mt-2 text-xs text-[var(--soft)]">{t('От 10 до 300 гостей с шагом 10')}</p>
          <p className="mt-1 text-xs text-[var(--soft)]" role="status">
            {guestsN === 10 ? t('Достигнут минимум: 10 гостей.') : guestsN === 300 ? t('Достигнут максимум: 300 гостей.') : ''}
          </p>
          <div className="flex items-center justify-between mt-4">
            <span className="text-[13px] font-medium flex items-center gap-2"><Wine size={15} className="text-[var(--rose-deep)]" />{t('Крепкие напитки')}</span>
            <button type="button" role="switch" aria-checked={strong} onClick={() => setStrong(value => !value)} className="grid min-h-11 min-w-11 shrink-0 place-items-center" aria-label={t('Крепкие напитки')}>
              <span aria-hidden="true" className={cn('relative h-[27px] w-[46px] rounded-full transition-colors', strong ? 'grad' : 'bg-[var(--track)]')}>
                <span className={cn('absolute top-[3px] size-[21px] rounded-full bg-[var(--card)] shadow transition-all', strong ? 'left-[22px]' : 'left-[3px]')} />
              </span>
            </button>
          </div>
        </div>

        <div className="card px-4 py-1.5">
          {drinks.map((d, i) => {
            const litres = d.per * guestsN
            const bottles = Math.ceil(litres / d.bottle)
            return (
              <div key={d.name} className={cn('flex items-center gap-3 py-3.5', i !== drinks.length - 1 && 'border-b border-[var(--track)]')}>
                <span className="text-[22px]">{d.icon}</span>
                <div className="flex-1">
                  <b className="text-[13px]">{d.name}</b>
                  <p className="text-[10px] text-[var(--soft)]">{d.per} {d.unit}</p>
                </div>
                <b className="font-serif-d text-[16px] text-[var(--rose-deep)] tabular">{bottles} {t('бут.')}</b>
              </div>
            )
          })}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--track)] py-3.5">
            <span className="text-sm text-[var(--soft)]">{t('Ориентир по выбранным настройкам')}</span>
            <b className="font-serif-d text-[18px] tabular">{fmt(rub(guestsN * (strong ? 750 : 500)))}</b>
          </div>
        </div>
        <p className="text-xs text-[var(--soft)]">{t('Число гостей задаётся вручную. Расчёт не меняет смету.')}</p>
        <div className="card-s p-4 text-[11.5px] text-[var(--ink2)] leading-relaxed">
          ✦ <b>{t('Совет:')}</b> {t('закладывайте +10% запаса. Для усадьбы уточните пробковый сбор — иногда выгоднее закупаться самим. Берите с чеком: невскрытое часто принимают обратно.')}
        </div>
      </div>
    </div>
  )
}
