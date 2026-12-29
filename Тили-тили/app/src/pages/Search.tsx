import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useNavigationType, useParams } from 'react-router'
import { Search as SearchIcon, SlidersHorizontal, Play, MapPin, Check, Phone, X } from 'lucide-react'
import { fmt, rub } from '@/lib/money'
import { CATEGORY_TILE, DEFAULT_TILE } from '@/lib/categoryTiles'
import { getAvailability, getCategories, getVendors, getVendor, requestConcierge, reviewsPendingRating, type Vendor, type VendorFilters } from '@/lib/api/catalog'
import { useApi, explainError, type AsyncData } from '@/lib/api/useApi'
import { ARTIST_CATEGORY_ID, artistGenreLabel, artistGenres } from '@/lib/artistProfile'
import { CATALOG_RADII, DEFAULT_CATALOG_RADIUS, catalogSearchContext, readCatalogReturnPosition, readCatalogSearchFilters, type CatalogFilterKey } from '@/lib/catalogSearchFilters'
import { PublishedVenueHalls } from '@/components/VenueHallPlans'
import { formatWeddingDate } from '@/lib/weddingDate'
import { readReplacementSearch, replacementSearchQuery } from '@/lib/replacementSearch'
import { ShortlistReplaceDialog, TopBar, VendorCard } from '@/components/chrome'
import { VendorPortfolioVideos } from '@/components/VendorPortfolioVideos'
import { VendorDayBookingDialog } from '@/components/VendorDayBookingDialog'
import { VendorAvailabilityCalendar } from '@/components/VendorAvailabilityCalendar'
import { AsyncState, ErrorState, ready } from '@/components/AsyncState'
import { ComplaintSheet } from '@/components/ComplaintSheet'
import { getVendorReviews } from '@/lib/api/reviews'
import { getVendorBookingPolicy, getOrderResourceCommitments, prepareResourceOrder, type ResourceOrderPreparationWrite } from '@/lib/api/orders'
import { getSlots, getWedding, getWeddingEvents } from '@/lib/api/weddingData'
import { ensureSlotForCategory, replaceSlot, type ReplaceSlotWrite } from '@/lib/api/slots'
import { addShortlistCandidate, getShortlist, type ShortlistEntry } from '@/lib/api/shortlist'
import type { components } from '@/lib/api/schema'
import { useStore } from '@/lib/store'
import { cn, copyText, currentMonth, plural } from '@/lib/utils'
import { chatRouteForVendor } from '@/lib/api/chats'
import { vendorChatAccessMessage } from '@/lib/vendorChatAccess'
import { ApiError, beginLocalSessionAction, isAuthorized, newIdempotencyKey, onSessionChanged, onSessionExpired, SESSION_EXPIRED, SIGN_IN_REQUIRED, type ProgramEventPrecondition } from '@/lib/api/client'
import { SESSION_EXPIRED_STATE } from '@/lib/api/auth'
import { listMyWeddings } from '@/lib/api/wedding'
import { t } from '@/lib/i18n'
import { OfferRequestComposer } from '@/components/OfferRequestComposer'
import { OfferSummary } from '@/components/OfferSummary'
import { slotEventContext, slotEventPrecondition } from '@/lib/slotEventContext'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { legacyCommandAttempt, uncertainLegacyCommand, type LegacyCommandAttempt } from '@/lib/legacyCommandAttempt'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { catIcon } from '@/lib/icons'
import { useVendorDayStatus, vendorDayDescription, vendorDayStatus } from '@/lib/vendorDayAvailability'

type ReplacementCommand = { scope: string; weddingId: string; slotId: string; key: string } & (
  { kind: 'day'; body: ReplaceSlotWrite; programEventContext: ProgramEventPrecondition } |
  { kind: 'resources'; body: ResourceOrderPreparationWrite & { replaceSelected: true; expectedSelectedDealId: string } }
)

class BookingReviewRequired extends Error {}

function selectedWeddingIs(weddingId: string | null) {
  try { return isAuthorized() && JSON.parse(localStorage.getItem('tt_wedding_id') ?? 'null') === weddingId }
  catch { return false }
}

function slotQuery(search: string) {
  const query = new URLSearchParams(), intent = new URLSearchParams(search)
  for (const key of ['slotId', 'replaceSlot']) for (const id of intent.getAll(key)) query.append(key, id)
  return query.toString()
}

/** A read's original 401 must not consume refresh tokens from a later context. */
function useScopedApi<T>(read: (options: { assertCurrent: () => void }) => Promise<T>, deps: unknown[], scope: string, weddingId: string | null) {
  const alive = useRef(false), currentScope = useRef(scope)
  currentScope.current = scope
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  return useApi(async () => {
    const session = beginLocalSessionAction()
    const assertCurrent = () => {
      session.assertCurrent()
      if (!alive.current || currentScope.current !== scope || (weddingId && isAuthorized() && !selectedWeddingIs(weddingId))) throw new Error('scope_changed')
    }
    try { assertCurrent(); return await read({ assertCurrent }) }
    finally { session.close() }
  }, [scope, ...deps])
}

function useCandidateConnection() {
  const [revision, setRevision] = useState(0)
  const recheck = useCallback(() => { if (navigator.onLine) setRevision(value => value + 1) }, [])
  return { online: useLiveAccess(recheck), revision }
}

function ExplicitSlotState({ active, valid, pending, retry }: { active: boolean; valid: boolean; pending: boolean; retry: () => void }) {
  const nav = useNavigate()
  if (!active) return null
  if (pending) return <p role="status" className="text-[12px] text-[var(--soft)] mt-3">{t('Проверяем выбранную позицию…')}</p>
  if (valid) return null
  return <div className="mt-3 space-y-2 text-[12px] text-[var(--soft)]">
    <p role="alert">{t('Позиция недоступна или относится к другой категории. Выберите её заново в команде.')}</p>
    <button type="button" className="press underline mr-3" onClick={retry}>{t('Обновить позицию')}</button><button type="button" className="press underline" onClick={() => nav('/wedding')}>{t('Открыть команду')}</button>
  </div>
}

function shortlistFromError(error: unknown): ShortlistEntry[] | null {
  if (!(error instanceof ApiError) || error.code !== 'shortlist_full') return null
  const entries = error.details.shortlist
  return Array.isArray(entries) ? entries as ShortlistEntry[] : null
}

function candidateError(error: unknown): string {
  if (error instanceof BookingReviewRequired) return error.message
  if (error instanceof ApiError && error.code === 'slot_missing')
    return t('Сначала пара должна добавить это место в свадьбу')
  return explainError(error)
}

/** Явное подтверждение, какую существующую отметку заменить при лимите в три. */
function CandidateControl({ weddingId, slotId, exactSlotId, vendorId, vendorName, entries, canAdd, onAdded, onSettled }: {
  weddingId: string | null
  slotId?: string
  exactSlotId?: string
  vendorId: string
  vendorName: string
  entries: ShortlistEntry[]
  canAdd: boolean
  onAdded: (entry: ShortlistEntry) => void
  onSettled: () => void
}) {
  const nav = useNavigate()
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [err, setErr] = useState<string | null>(null)
  const [replace, setReplace] = useState<ShortlistEntry[] | null>(null)
  const [replaceErr, setReplaceErr] = useState<string | null>(null)
  const existing = entries.find(entry => entry.vendor?.id === vendorId)
  const scope = JSON.stringify([weddingId, slotId, exactSlotId, vendorId, canAdd])
  const currentScope = useRef(scope), alive = useRef(false)
  currentScope.current = scope
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const add = async () => {
    if (!weddingId || !canAdd || busyRef.current || !selectedWeddingIs(weddingId)) return
    const session = beginLocalSessionAction()
    const current = () => { session.assertCurrent(); return alive.current && currentScope.current === scope && selectedWeddingIs(weddingId) }
    const assertCurrent = () => { if (!current()) throw new Error('scope_changed') }
    busyRef.current = true
    setBusy(true)
    setErr(null)
    try {
      const entry = await addShortlistCandidate(weddingId, vendorId, undefined, exactSlotId, { assertCurrent })
      if (!current()) return
      if (exactSlotId && entry.slotId !== exactSlotId) throw new BookingReviewRequired(t('Позиция или доступ изменились. Обновите позицию в команде.'))
      onAdded(entry)
      onSettled()
    } catch (error) {
      try { if (!current()) return } catch { return }
      const full = shortlistFromError(error)
      if (full) {
        setReplace(exactSlotId ? full.filter(entry => entry.slotId === exactSlotId) : full)
        setReplaceErr(null)
        onSettled()
      } else {
        setErr(candidateError(error))
      }
    } finally {
      session.close()
      busyRef.current = false
      if (alive.current) setBusy(false)
    }
  }

  const replaceEntry = async (entry: ShortlistEntry) => {
    if (!weddingId || !canAdd || busyRef.current || !selectedWeddingIs(weddingId) || (slotId && entry.slotId !== slotId)) return
    const session = beginLocalSessionAction()
    const current = () => { session.assertCurrent(); return alive.current && currentScope.current === scope && selectedWeddingIs(weddingId) }
    const assertCurrent = () => { if (!current()) throw new Error('scope_changed') }
    busyRef.current = true
    setBusy(true)
    setReplaceErr(null)
    try {
      /* Сервер проверяет stable entryId и меняет запись под одной блокировкой.
         Клиент не может оставить список без кандидата между DELETE и PUT. */
      const added = await addShortlistCandidate(weddingId, vendorId, entry.id, exactSlotId, { assertCurrent })
      if (!current()) return
      if (exactSlotId && added.slotId !== exactSlotId) throw new BookingReviewRequired(t('Позиция или доступ изменились. Обновите позицию в команде.'))
      onAdded(added)
      setReplace(null)
      onSettled()
    } catch (error) {
      try { if (!current()) return } catch { return }
      const full = shortlistFromError(error)
      if (full) {
        setReplace(exactSlotId ? full.filter(entry => entry.slotId === exactSlotId) : full)
        setReplaceErr(t('Кандидаты изменились. Выберите, кого заменить'))
      } else {
        setReplaceErr(candidateError(error))
      }
      onSettled()
    } finally {
      session.close()
      busyRef.current = false
      if (alive.current) setBusy(false)
    }
  }

  if (existing) return slotId === existing.slotId
    ? <button type="button" onClick={() => nav(`/wedding/slot/${existing.slotId}`)} className="press text-[10.5px] font-semibold text-[var(--sage-ink)] underline underline-offset-2">{t('✓ Уже в кандидатах')}</button>
    : <span role="status" className="text-[10.5px] font-semibold text-[var(--sage-ink)]">{t('✓ Добавлено — обновляем место…')}</span>
  if (!weddingId || (!canAdd && !replace && !err)) return null

  return (
    <>
      {canAdd && <button type="button" disabled={busy} onClick={() => void add()} className="press px-3.5 min-h-11 rounded-full bg-[var(--rose-soft)] text-[var(--rose-ink)] text-[11px] font-semibold disabled:opacity-50">
        {busy ? t('Добавляем…') : t('В кандидаты')}
      </button>}
      {err && <p role="alert" className="text-[10.5px] text-[var(--rose-ink)] mt-1.5">{err}</p>}
      {replace && <ShortlistReplaceDialog
        entries={replace}
        incomingName={vendorName}
        busy={busy}
        canReplace={canAdd}
        error={replaceErr}
        onClose={() => { if (!busy) { setReplace(null); setReplaceErr(null) } }}
        onReplace={entry => void replaceEntry(entry)}
      />}
    </>
  )
}

/** Кандидатские действия не притворяются пустыми, пока права и места ещё неизвестны. */
function CandidateLoadState({ active, online, slotsState, roles, shortlist, readsShortlist, hasSlot, retrySlots }: {
  active: boolean
  online: boolean
  slotsState: 'idle' | 'loading' | 'ready' | 'error'
  roles: ReturnType<typeof useApi>
  shortlist: ReturnType<typeof useApi>
  readsShortlist: boolean
  hasSlot: boolean
  retrySlots: () => void
}) {
  if (!active) return null
  if (!online) return <p role="status" className="mt-2 text-[11px] text-[var(--soft)]">{t('Нет связи с сервером')}</p>
  if (roles.refreshing) return <p role="status" className="mt-2 text-[11px] text-[var(--soft)]">{t('Проверяем доступ…')}</p>
  if (!ready(roles)) return <div className="mt-2"><AsyncState q={roles} forbiddenText={roles.forbiddenText} /></div>
  if (slotsState === 'error') return <div className="mt-2"><ErrorState error={t('Сервер недоступен. Попробуйте позже')} retry={retrySlots} /></div>
  if (slotsState !== 'ready') return <p className="mt-2 py-2 text-center text-[11px] text-[var(--soft)]">{t('Проверяем доступ…')}</p>
  if (readsShortlist && hasSlot && (!ready(shortlist) || shortlist.refreshing)) {
    if (shortlist.refreshing) return <p className="mt-2 py-2 text-center text-[11px] text-[var(--soft)]">{t('Проверяем доступ…')}</p>
    return <div className="mt-2"><AsyncState q={shortlist} forbiddenText={shortlist.forbiddenText} /></div>
  }
  return null
}

/* Каталог категорий */
type CatalogHomeTarget = { kind: 'category' | 'vendor' | 'assistant'; id: string }

type CatalogHomeReturn = {
  key: string
  query: string
  target: CatalogHomeTarget
  isCurrent: () => boolean
  close: () => void
}

let catalogHomeReturn: CatalogHomeReturn | null = null

function rememberCatalogHome(key: string, query: string, target: CatalogHomeTarget) {
  catalogHomeReturn?.close()
  const session = beginLocalSessionAction()
  const close = () => {
    unsubscribe()
    unsubscribeExpired()
    session.close()
    if (catalogHomeReturn?.close === close) catalogHomeReturn = null
  }
  const unsubscribe = onSessionChanged(close)
  const unsubscribeExpired = onSessionExpired(close)
  catalogHomeReturn = {
    key, query, target, close,
    isCurrent: () => { try { session.assertCurrent(); return true } catch { return false } },
  }
}

export function SearchCategories() {
  const location = useLocation()
  const { sessionRevision, weddingId, city, weddingDate } = useStore()
  const [sessionExpired, setSessionExpired] = useState(false)
  // Причина истечения переживает очистку каталога при смене сеанса.
  useLayoutEffect(() => {
    const stopChanged = onSessionChanged(() => setSessionExpired(false))
    const stopExpired = onSessionExpired(() => setSessionExpired(true))
    return () => { stopChanged(); stopExpired() }
  }, [])
  const returnKey = JSON.stringify([location.key, weddingId, city, weddingDate])
  const scope = useLegacySessionKey(JSON.stringify([sessionRevision, returnKey]))
  if (sessionExpired && !isAuthorized()) {
    return <div className="pb-28">
      <TopBar title={t('Все специалисты')} />
      <CatalogAccess message={t(SESSION_EXPIRED)} sessionExpired />
    </div>
  }
  return <SearchCatalogHome key={scope} scope={scope} returnKey={returnKey} />
}

function SearchCatalogHome({ scope, returnKey }: { scope: string; returnKey: string }) {
  const nav = useNavigate()
  const navigation = useNavigationType()
  const { city, weddingId, weddingDate } = useStore()
  const [restore, setRestore] = useState(() => {
    const previous = catalogHomeReturn
    return navigation === 'POP' && previous?.key === returnKey && previous.isCurrent() ? previous : null
  })
  const [query, setQuery] = useState(restore?.query ?? '')
  useEffect(() => { catalogHomeReturn?.close() }, [returnKey])
  const cats = useScopedApi(options => getCategories(city, options), [city], scope, weddingId)
  const queryTrimmed = query.trim()
  const open = (to: string, target: CatalogHomeTarget) => {
    rememberCatalogHome(returnKey, query, target)
    nav(to)
  }

  return (
    <div className="pb-28">
      <TopBar title={t('Все специалисты')} sub={t(city)} />
      <div className="px-5 mt-2">
        <SearchCatalogField initialQuery={query} onQuery={value => { setRestore(null); setQuery(value) }} />
      </div>
      <SearchCatalogResults key={queryTrimmed} query={queryTrimmed} cats={cats} city={city}
        scope={scope} weddingId={weddingId} weddingDate={weddingDate} returnTarget={restore?.target} open={open} />
    </div>
  )
}

function SearchCatalogField({ initialQuery, onQuery }: { initialQuery: string; onQuery: (value: string) => void }) {
  const [text, setText] = useState(initialQuery)
  const [intro, setIntro] = useState(initialQuery.length === 0)
  const input = useRef<HTMLInputElement>(null)
  const ruler = useRef<HTMLSpanElement>(null)
  const glow = useRef<HTMLSpanElement>(null)
  const composing = useRef(false)
  const hideCaret = () => { if (glow.current) glow.current.hidden = true }
  const positionCaret = (element: HTMLInputElement) => {
    const start = element.selectionStart
    if (!ruler.current || !glow.current || composing.current || document.activeElement !== element ||
      !element.value || start === null || start !== element.selectionEnd) {
      hideCaret()
      return
    }
    ruler.current.textContent = element.value.slice(0, start)
    const offset = ruler.current.getBoundingClientRect().width - element.scrollLeft
    glow.current.style.left = `${offset}px`
    glow.current.hidden = offset < 0 || offset > element.clientWidth
  }
  const changeText = (value: string) => {
    setText(value)
    if (value.trim()) setIntro(false)
    if (!composing.current) onQuery(value)
  }

  return (
    <div className="search-catalog-field" data-intro={intro ? 'true' : undefined}>
      <SearchIcon size={19} aria-hidden="true" className="shrink-0 text-[var(--soft)]" />
      <div className="search-catalog-control">
        <input ref={input} type="search" maxLength={100} value={text} aria-label={t('Поиск специалистов')}
          placeholder={t('Фотограф, торт, шатёр…')} className="search-catalog-input"
          onChange={event => { changeText(event.currentTarget.value); positionCaret(event.currentTarget) }}
          onFocus={event => positionCaret(event.currentTarget)} onBlur={hideCaret}
          onClick={event => positionCaret(event.currentTarget)} onSelect={event => positionCaret(event.currentTarget)}
          onKeyUp={event => positionCaret(event.currentTarget)} onScroll={event => positionCaret(event.currentTarget)}
          onCompositionStart={() => { composing.current = true; hideCaret() }}
          onCompositionEnd={event => {
            composing.current = false
            changeText(event.currentTarget.value)
            positionCaret(event.currentTarget)
          }} />
        <span ref={ruler} className="search-catalog-ruler" aria-hidden="true" />
        <span ref={glow} className="search-catalog-caret" aria-hidden="true" hidden />
      </div>
      {text && <button type="button" aria-label={t('Очистить поиск')} className="search-catalog-clear"
        onClick={() => { changeText(''); hideCaret(); input.current?.focus() }}>
        <X size={18} aria-hidden="true" />
      </button>}
    </div>
  )
}

function CatalogAccess({ message, sessionExpired = false }: { message?: string; sessionExpired?: boolean }) {
  return <div className="py-5 text-center">
    <p role="alert" className="text-sm text-[var(--rose-ink)]">{message ?? t('Войдите, чтобы продолжить')}</p>
    <Link to="/auth" replace={sessionExpired} state={sessionExpired ? SESSION_EXPIRED_STATE : undefined}
      className="press mt-3 inline-flex min-h-11 items-center rounded-[8px] bg-[var(--primary-action)] px-5 text-sm font-semibold text-[var(--primary-action-ink)]">{t('Войти')}</Link>
  </div>
}

function SearchCatalogResults({ query, cats, city, scope, weddingId, weddingDate, returnTarget, open }: {
  query: string
  cats: AsyncData<Awaited<ReturnType<typeof getCategories>>>
  city: string
  scope: string
  weddingId: string | null
  weddingDate: string | null
  returnTarget?: CatalogHomeTarget
  open: (path: string, target: CatalogHomeTarget) => void
}) {
  const { slots } = useStore()
  const region = useRef<HTMLDivElement>(null)
  const restored = useRef(false)
  const length = Array.from(query).length
  const searchNames = length >= 2
  const found = useScopedApi(options => searchNames ? getVendors({ q: query, city, date: weddingDate, limit: 5 }, options) : Promise.resolve({ items: [] }),
    [query, city, weddingDate, searchNames], scope, weddingId)
  const catsReady = ready(cats) && !cats.refreshing
  const namesReady = !searchNames || (ready(found) && !found.refreshing)
  const normalized = query.toLowerCase()
  const categories = catsReady ? (cats.data ?? []).filter(cat =>
    !!cat.id && (!query || [cat.title, t(cat.title ?? '')].some(title => title?.toLowerCase().includes(normalized))),
  ) : []
  const people = searchNames && namesReady ? found.data?.items ?? [] : []
  const empty = catsReady && namesReady && length !== 1 && categories.length === 0 && people.length === 0
  const returnedReady = returnTarget?.kind === 'category' ? !cats.loading && !cats.refreshing
    : returnTarget?.kind === 'vendor' ? !found.loading && !found.refreshing
      : catsReady && namesReady

  useEffect(() => {
    const root = region.current
    if (!root || !returnTarget || !returnedReady || restored.current) return
    const target = returnTarget.kind === 'assistant' ? root.querySelector<HTMLButtonElement>('[data-search-catalog-assistant]')
      : Array.from(root.querySelectorAll<HTMLButtonElement>('[data-search-catalog-category],[data-catalog-vendor-open]'))
        .find(button => returnTarget.kind === 'category'
          ? button.dataset.searchCatalogCategory === returnTarget.id
          : button.dataset.catalogVendorOpen === returnTarget.id)
    restored.current = true
    const element = target ?? root
    element.focus({ preventScroll: true })
    element.scrollIntoView?.({ block: 'center', behavior: 'auto' })
  }, [returnTarget, returnedReady])

  return (
    <div ref={region} role="region" aria-label={t('Результаты поиска')} tabIndex={-1}
      className="search-catalog-results mt-4 space-y-5 px-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--rose-ink)]">
      {cats.loading || cats.refreshing ? <p role="status" className="text-sm text-[var(--soft)]">{t('Загружаем каталог…')}</p>
        : <AsyncState q={cats} denied={<CatalogAccess message={cats.forbiddenText} />} />}
      {categories.length > 0 && (
        <section aria-label={t('Категории')}>
          <h2 className="mb-2 text-sm font-semibold">{t('Категории')}</h2>
          <ul className="search-category-grid">
            {categories.map(cat => {
              const id = cat.id ?? ''
              const Icon = catIcon(id)
              const status = slots.find(slot => slot.categoryId === id)?.state
              return <li key={id}>
                <button type="button" className="search-category-tile press card-s flex h-full min-h-20 w-full items-start gap-2 p-2.5 text-left" data-search-catalog-category={id}
                  onClick={() => open(`/search/${encodeURIComponent(id)}`, { kind: 'category', id })}>
                  <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-[8px]', CATEGORY_TILE[id] ?? DEFAULT_TILE)}>
                    <Icon size={18} aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-semibold leading-snug">{t(cat.title ?? '')}</span>
                    {typeof cat.vendorsCount === 'number' && cat.vendorsCount > 0 && (
                      <span className="mt-1 block text-xs text-[var(--soft)]">{cat.vendorsCount} {t('рядом')}</span>
                    )}
                    {(status === 'booked' || status === 'prebooked') && <span className="mt-1 block text-xs font-semibold text-[var(--sage-deep)]">{t('✓ Есть')}</span>}
                    {(status === 'hold' || status === 'candidate') && <span className="mt-1 block text-xs font-semibold text-[var(--honey-deep)]">{t('⏳ Ищем')}</span>}
                  </span>
                </button>
              </li>
            })}
          </ul>
        </section>
      )}
      {length === 1 && <p role="status" className="text-sm text-[var(--soft)]">{t('Для поиска по имени введите ещё один символ.')}</p>}
      {searchNames && (
        <section aria-label={t('Специалисты')}>
          <h2 className="mb-2 text-sm font-semibold">{t('Специалисты')}</h2>
          {found.loading || found.refreshing ? <p role="status" className="text-sm text-[var(--soft)]">{t('Ищем подрядчиков…')}</p>
            : <AsyncState q={found} denied={cats.forbidden ? <></> : <CatalogAccess message={found.forbiddenText} />} />}
          {people.length > 0 && <div className="space-y-2.5">
            {people.map(vendor => {
              const id = vendor.id ?? ''
              const category = catsReady ? cats.data?.find(cat => cat.id === vendor.categoryId) : undefined
              return <VendorCard key={id} v={vendor} categoryTitle={category?.title} categoryIcon={category?.icon}
                tile={CATEGORY_TILE[vendor.categoryId ?? ''] ?? DEFAULT_TILE}
                onOpen={() => { if (id) open(`/vendor/${encodeURIComponent(id)}`, { kind: 'vendor', id }) }} />
            })}
          </div>}
          {namesReady && people.length === 0 && categories.length > 0 && <p className="text-sm text-[var(--soft)]">{t('По этому запросу пока нет анкет специалистов.')}</p>}
        </section>
      )}
      {empty && (
        <div className="py-8 text-center">
          <p className="font-semibold">{t('Ничего не нашлось')}</p>
          <p className="mt-2 text-sm text-[var(--soft)]">{t('Попробуйте другое слово или спросите Тиля.')}</p>
          <button type="button" data-search-catalog-assistant onClick={() => open('/assistant', { kind: 'assistant', id: '' })}
            className="press mt-4 min-h-11 rounded-[8px] bg-[var(--primary-action)] px-5 text-sm font-semibold text-[var(--primary-action-ink)]">
            {t('Спросить Тиля')}
          </button>
        </div>
      )}
    </div>
  )
}
export function VendorList() {
  const { catId } = useParams(), location = useLocation(), { weddingId, slots } = useStore()
  const context = catalogSearchContext(new URLSearchParams(location.search))
  const selected = slots.find(s => s.id === context.get('slotId'))
  const [session, setSession] = useState(0)
  useEffect(() => {
    const reset = () => setSession(n => n + 1), changed = onSessionChanged(reset), expired = onSessionExpired(reset)
    return () => { changed(); expired() }
  }, [])
  return <VendorListView key={`${weddingId}:${catId}:${context}:${session}:${JSON.stringify(selected?.programEvent)}`} />
}

function VendorListView() {
  const { catId = 'photo' } = useParams()
  const nav = useNavigate()
  const location = useLocation(), intent = new URLSearchParams(location.search)
  const context = catalogSearchContext(intent)
  const explicitSlot = intent.has('slotId'), explicitId = intent.get('slotId')
  const replacement = readReplacementSearch(intent)
  const replacementDate = replacement?.date
  const detailsQuery = replacement ? replacementSearchQuery(replacement) : explicitSlot ? slotQuery(location.search) : ''
  const { city: currentCity, weddingDate, weddingId, slots, slotsState, refreshSlots, sessionRevision } = useStore()
  const city = replacement?.city ?? currentCity
  const connection = useCandidateConnection()
  const { onDate, budget, rating, video, radius, artistGenre } = readCatalogSearchFilters(intent)
  const updateSearch = (params: URLSearchParams) => {
    if (params.toString() === intent.toString()) return
    nav({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true, state: location.state })
  }
  const setFilter = (key: CatalogFilterKey, value?: string) => {
    const next = new URLSearchParams(intent)
    if (value === undefined) next.delete(key)
    else next.set(key, value)
    updateSearch(next)
  }
  const cats = useApi(() => getCategories(), [])
  const cat = (cats.data ?? []).find(c => c.id === catId)
  const slot = explicitSlot ? slots.find(s => s.id === explicitId && s.categoryId === catId) : slots.find(s => s.categoryId === catId)
  const readScope = JSON.stringify([weddingId, catId, context.toString(), slot?.programEvent, connection.revision])
  const eventContext = slotEventContext(slot, weddingDate)
  const calendarDate = explicitSlot ? (slot && eventContext.known ? eventContext.date : null) : replacementDate ?? weddingDate
  const date = replacementDate ?? (onDate ? calendarDate : null)
  const canResetFilters = Boolean((date && !replacementDate) || budget || rating || video || radius !== DEFAULT_CATALOG_RADIUS || artistGenre)
  const resetFilters = () => {
    if (!canResetFilters) return
    const next = catalogSearchContext(intent)
    if (!replacementDate) next.set('dateFilter', 'off')
    updateSearch(next)
  }
  const exactSlots = useScopedApi(options => explicitSlot && weddingId ? getSlots(weddingId, options) : Promise.resolve(null), [explicitSlot, explicitId, weddingId], readScope, weddingId)
  const explicitValid = !explicitSlot || (!intent.has('replaceSlot') && intent.getAll('slotId').length === 1 && !!explicitId && ready(exactSlots) && !exactSlots.refreshing && !!slot && !!exactSlots.data?.some(s => s.id === explicitId && s.categoryId === catId && JSON.stringify(s.programEvent) === JSON.stringify(slot.programEvent)))
  const myWeddings = useScopedApi(options => weddingId ? listMyWeddings(options) : Promise.resolve([]), [weddingId], readScope, weddingId)
  const role = ready(myWeddings) && !myWeddings.refreshing ? myWeddings.data?.find(w => w.id === weddingId)?.role : undefined
  const canReadShortlist = role === 'couple' || role === 'helper' || role === 'coordinator'
  const shortlist = useScopedApi(
    options => weddingId && slot?.id && canReadShortlist && explicitValid ? getShortlist(weddingId, slot.id, options) : Promise.resolve([] as ShortlistEntry[]),
    [weddingId, slot?.id, canReadShortlist, explicitValid],
    `${readScope}:${slot?.id}:${canReadShortlist}:${explicitValid}`, weddingId,
  )
  const candidateAccessReady = connection.online && ready(myWeddings) && !myWeddings.refreshing && slotsState === 'ready' && explicitValid
  const canManageCandidates = candidateAccessReady
    && (role === 'couple' || (role === 'helper' && !!slot))
  const canAddCandidate = canManageCandidates
    && !shortlist.refreshing
    && (!slot || ready(shortlist))
  const [justAdded, setJustAdded] = useState<{ scope: string; entry: ShortlistEntry } | null>(null)
  const shortlistScope = `${weddingId ?? ''}:${catId}:${slot?.id ?? ''}:${connection.revision}`
  const shortlistEntries = candidateAccessReady && canReadShortlist ? [
    ...(ready(shortlist) && (!explicitSlot || !shortlist.refreshing) ? (shortlist.data ?? []).filter(entry => !explicitSlot || entry.slotId === slot?.id) : []),
    ...(justAdded?.scope === shortlistScope && !shortlist.error && !shortlist.forbidden
      && !shortlist.data?.some(entry => entry.id === justAdded.entry.id) ? [justAdded.entry] : []),
  ] : []

  /*
   * Фильтры отрабатывает сервер, а не браузер.
   *
   * Параметр `date` убирает отмеченную занятость. Подтверждение подрядчика
   * проверяется отдельно в его анкете.
   * Сортировка по рейтингу и цене — тоже параметр: фильтровать локально
   * страницу из тридцати записей значит показывать «топ» из случайной
   * тридцатки, а не из полутора тысяч.
   */
  const filters = useMemo<VendorFilters>(() => ({
    categoryId: catId,
    artistGenre: catId === ARTIST_CATEGORY_ID ? artistGenre : undefined,
    city,
    date,
    hasVideo: video ? true : undefined,
    ratingMin: rating ? 4.8 : undefined,
    priceMax: budget ? 10_000_000 : undefined,
    sort: budget ? 'price_asc' : 'rating',
    limit: 30,
    radiusKm: radius,
  }), [catId, artistGenre, city, date, video, rating, budget, radius])
  const returnKey = JSON.stringify([sessionRevision, weddingId, context.toString(), slot?.programEvent, filters])
  const previous = readCatalogReturnPosition(location.state)
  const position = previous?.key === returnKey ? previous : null
  const [showFilters, setShowFilters] = useState(() => position?.showFilters ?? true)
  const results = useRef<HTMLDivElement>(null)
  const restoredEntry = useRef<string | null>(null)
  const list = useApi(() => getVendors(filters), [filters])
  const visibleList = ready(list) && !list.refreshing ? list.data : null

  /*
   * Страницы после первой.
   *
   * Сервер отдаёт тридцать анкет и `nextCursor`; раньше курсор не читался, и
   * категория из двух тысяч анкет заканчивалась на тридцатой без единого
   * слова об этом (ревью D5-05). Дочитанные страницы привязаны к ключу
   * запроса: сменился фильтр или город — первая страница едет заново, а
   * хвост прошлого запроса к ней не пришивается.
   */
  const pageScope = useMemo(() => ({ filters, head: visibleList, pending: false }), [filters, visibleList])
  const currentPageScope = useRef<typeof pageScope | null>(null)
  useLayoutEffect(() => {
    currentPageScope.current = pageScope
    return () => { currentPageScope.current = null }
  }, [pageScope])
  const [more, setMore] = useState<{
    scope: typeof pageScope
    items: Vendor[]
    pages: number
    next: string | null
    busy: boolean
    error: string | null
  } | null>(null)
  /*
   * Заявка консьержу (План §18.12, фича 008, экран 18). Пока анкет в городе
   * мало, пустая выдача честно предлагает подбор руками за сутки: путь
   * `POST /catalog/concierge` был в контракте, а экрана к нему не было —
   * пустая категория предлагала лишь спросить Тиля. Состояние привязано к
   * категории: экран один на все `/search/:catId`, и принятая заявка
   * фотографа не должна закрывать форму декоратору. После 201 форма закрыта,
   * вместо кнопки — итог: второе нажатие было бы второй заявкой и 409.
   */
  const [concierge, setConcierge] = useState<{ cat: string; step: 'closed' | 'open' | 'sent'; budget: string; comment: string }>({ cat: '', step: 'closed', budget: '', comment: '' })
  const cz = concierge.cat === catId ? concierge : { cat: catId, step: 'closed' as const, budget: '', comment: '' }
  const setCz = (patch: Partial<typeof cz>) => setConcierge({ ...cz, ...patch })
  const [czBusy, setCzBusy] = useState(false)
  const [czErr, setCzErr] = useState<string | null>(null)
  /* Город заявки — город СВАДЬБЫ, если она есть (фича 014, A6): консьерж
     ищет подрядчика туда, где свадьба, а не туда, где телефон. Стор — запас:
     без свадьбы или пока её карточка не пришла. Отказ на этом запросе экран
     каталога не роняет — он не про каталог. */
  const wedding = useApi(() => (weddingId ? getWedding(weddingId).catch(() => null) : Promise.resolve(null)), [weddingId])
  const conciergeCity = replacement?.city ?? (wedding.data?.city?.name || city)
  const sendConcierge = async () => {
    setCzBusy(true)
    setCzErr(null)
    try {
      /* Бюджет вводится целыми рублями, уходит копейками (`Money`, инвариант §5.7). */
      const budget = cz.budget ? rub(Number(cz.budget)) : undefined
      const comment = cz.comment.trim()
      await requestConcierge(catId, { ...(budget !== undefined ? { budget } : {}), ...(comment ? { comment } : {}), ...(conciergeCity ? { city: conciergeCity } : {}) })
      setCz({ step: 'sent' })
    } catch (e) { setCzErr(explainError(e)) } finally { setCzBusy(false) }
  }
  const tail = pageScope.head && more?.scope === pageScope ? more : null
  const nextCursor = tail ? tail.next : (visibleList?.nextCursor ?? null)
  const shownIds = new Set<string>()
  const shown = [...(visibleList?.items ?? []), ...(tail?.items ?? [])].filter(item => {
    if (!item.id) return true
    if (shownIds.has(item.id)) return false
    shownIds.add(item.id)
    return true
  })
  const moreBusy = !!tail?.busy
  const moreErr = tail?.error

  const loadMore = useCallback(async () => {
    if (!nextCursor || pageScope.pending || currentPageScope.current !== pageScope) return
    pageScope.pending = true
    const pending = { scope: pageScope, items: tail?.items ?? [], pages: tail?.pages ?? 0,
      next: nextCursor, busy: true, error: null }
    setMore(pending)
    try {
      const page = await getVendors({ ...pageScope.filters, cursor: nextCursor })
      if (currentPageScope.current !== pageScope) return
      setMore({ ...pending, items: [...pending.items, ...(page?.items ?? [])], pages: pending.pages + 1,
        next: page?.nextCursor ?? null, busy: false })
    } catch (e) {
      if (currentPageScope.current === pageScope) setMore({ ...pending, busy: false, error: explainError(e) })
    } finally {
      pageScope.pending = false
    }
  }, [nextCursor, pageScope, tail])

  useEffect(() => {
    if (!position || !visibleList || !explicitValid || moreBusy || restoredEntry.current === location.key || !results.current) return
    const vendor = Array.from(results.current.querySelectorAll<HTMLButtonElement>('[data-catalog-vendor-open]'))
      .find(button => button.dataset.catalogVendorOpen === position.vendorId)
    if (!vendor && nextCursor && (tail?.pages ?? 0) < position.pages) {
      if (!moreErr) void loadMore()
      return
    }
    restoredEntry.current = location.key
    const target = vendor ?? results.current
    target.focus({ preventScroll: true })
    target.scrollIntoView?.({ block: 'center', behavior: 'auto' })
  }, [position, visibleList, explicitValid, moreBusy, location.key, nextCursor, tail?.pages, moreErr, loadMore])

  function openVendor(vendorId: string | undefined) {
    if (!vendorId) return
    const catalogReturn = { key: returnKey, vendorId, pages: tail?.pages ?? 0, showFilters }
    nav(location.pathname + location.search + location.hash, { replace: true, state: { ...location.state, catalogReturn } })
    nav(`/vendor/${encodeURIComponent(vendorId)}${detailsQuery ? `?${detailsQuery}` : ''}`)
  }

  /* Подпись — по фактическому параметру запроса, а не «рекомендованные»:
     уходит `sort=rating`, для чипа «до 100 тыс» — `price_asc`. Число «рядом»
     называется только когда список дочитан до конца; пока есть курсор, это
     размер страницы, а не число подрядчиков. */
  const sortLabel = budget ? t('сначала дешевле') : t('по рейтингу')
  /* Радиус в подписи — тот, что ушёл в запрос: «рядом» без километров
     читалось как «в городе», а сервер искал в сотне. */
  const radiusLabel = radius === 0 ? t('только город') : `${t('до')} ${radius} ${t('км')}`
  const sub = visibleList
    ? `${nextCursor ? `${t('первые')} ${shown.length}` : `${shown.length} ${t('рядом')}`} · ${radiusLabel} · ${t('сортировка:')} ${sortLabel}`
    : undefined
  const toggles: { key: CatalogFilterKey; label: string; pressed: boolean; next?: string }[] = [
    ...(calendarDate ? [{ key: 'dateFilter' as const, label: `${t('На дату ')}${formatWeddingDate(calendarDate)}`, pressed: !!date, next: date ? 'off' : undefined }] : []),
    { key: 'video', label: t('С видео'), pressed: video, next: video ? undefined : '1' },
    { key: 'rating', label: t('Рейтинг 4.8+'), pressed: rating, next: rating ? undefined : '1' },
    { key: 'budget', label: t('до 100 тыс ₽'), pressed: budget, next: budget ? undefined : '1' },
  ]
  const activeConditions = toggles.filter(item => item.pressed && item.key !== 'dateFilter').map(item => item.label)
  if (catId === ARTIST_CATEGORY_ID && artistGenre) activeConditions.push(artistGenreLabel(artistGenre))

  return (
    <div className="pb-28">
      <TopBar back wrapTitle title={cat?.title ?? t('Категория')} sub={sub} right={
        <button onClick={() => setShowFilters(s => !s)} className={cn('press w-11 h-11 shrink-0 rounded-full flex items-center justify-center', showFilters ? 'grad text-[var(--on-grad)]' : 'bg-[var(--card)]')} style={{ boxShadow: 'var(--shadow)' }} aria-label={t('Фильтры')} aria-expanded={showFilters}>
          <SlidersHorizontal size={16} />
        </button>
      } />
      {/* Описание категории — из справочника (миграция 39): что делает
          подрядчик и что у него спросить. Нет описания — нет строки. */}
      {cat?.description && <p className="px-5 mt-1 text-[11.5px] text-[var(--soft)] leading-relaxed">{cat.description}</p>}
      <section aria-label={t('Условия поиска')} className="mx-4 sm:mx-5 mt-2 rounded-[10px] border border-[var(--line)] bg-[var(--card)] px-3 py-2.5 text-sm">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <MapPin size={16} aria-hidden="true" className="text-[var(--rose-ink)]" />
          <strong className="font-semibold">{city || t('Все города')}</strong>
          <span aria-hidden="true">·</span>
          <span>{date ? formatWeddingDate(date) : t('Любая дата')}</span>
        </p>
        {!showFilters && activeConditions.length > 0 && <p className="mt-1 text-xs text-[var(--soft)]">
          {activeConditions.join(' · ')}
        </p>}
      </section>
      {replacement && <p className="px-5 mt-3 text-[12px] text-[var(--soft)]">
        {t('Подтвердите время у подрядчика перед бронированием.')}
      </p>}
      {showFilters && <div className="px-5 flex gap-2 mt-2 overflow-x-auto no-scrollbar">
        {toggles.map(({ key, label, pressed, next }) => (
          <button type="button" key={key} aria-pressed={pressed} disabled={key === 'dateFilter' && !!replacementDate}
            onClick={() => setFilter(key, next)}
            className={cn('press px-4 py-2.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap', pressed ? 'grad text-[var(--on-grad)]' : 'bg-[var(--card)] text-[var(--soft)]')} style={{ boxShadow: 'var(--shadow)' }}>
            {label}
          </button>
        ))}
        {/* Сравниваем ту категорию, которую человек и открыл: без неё экран
            сравнения показывал бы избранное, а он пришёл из списка фотографов. */}
        <button onClick={() => nav(slot?.id ? `/compare?slot=${slot.id}` : `/compare?cat=${catId}`)} className="press px-4 py-2.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap bg-[var(--card)] text-[var(--rose-deep)]" style={{ boxShadow: 'var(--shadow)' }}>{slot?.id ? t('⇄ Сравнить') : t('Сравнить избранное')}</button>
        {/* Радиус — отдельным выбором, не чипом-переключателем: он сочетается с
            любым чипом. Смена — новый запрос и новая первая страница (ключ). */}
        <select value={radius} onChange={e => setFilter('radius', e.target.value === String(DEFAULT_CATALOG_RADIUS) ? undefined : e.target.value)} aria-label={t('Радиус поиска')}
          className="press px-4 py-2.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap bg-[var(--card)] text-[var(--soft)] outline-none" style={{ boxShadow: 'var(--shadow)' }}>
          <option value={0}>{t('только город')}</option>
          {CATALOG_RADII.slice(1).map(km => <option key={km} value={km}>{`${t('до')} ${km} ${t('км')}`}</option>)}
        </select>
      </div>}
      {showFilters && catId === ARTIST_CATEGORY_ID && <label className="mx-5 mt-3 flex items-center gap-3 text-sm">
        <span>{t('Жанр')}</span>
        <select value={artistGenre ?? ''} onChange={e => setFilter('genre', e.target.value || undefined)}
          className="min-w-0 min-h-11 rounded-xl bg-[var(--card)] px-3">
          <option value="">{t('Все жанры')}</option>
          {artistGenres.map(genre => <option key={genre} value={genre}>{artistGenreLabel(genre)}</option>)}
        </select>
      </label>}
      <div className="px-5">
        <CandidateLoadState
          active={!!weddingId}
          online={connection.online}
          slotsState={slotsState}
          roles={myWeddings}
          shortlist={shortlist}
          readsShortlist={canReadShortlist}
          hasSlot={!!slot}
          retrySlots={refreshSlots}
        />
      </div>
      {showFilters && <button type="button" onClick={resetFilters} aria-disabled={!canResetFilters}
        className="press min-h-11 mx-5 text-xs underline aria-disabled:opacity-50">{t('Сбросить фильтры')}</button>}
      <div ref={results} role="region" aria-label={t('Результаты поиска')} tabIndex={-1}
        className="px-5 mt-4 space-y-3.5 stagger focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)]">
        {(list.loading || list.refreshing) && <p className="text-[12px] text-[var(--soft)] py-6 text-center">{t('Загружаем каталог…')}</p>}
        {/* Перезапрашиваем оба: при недоступном сервере падает и список, и
            справочник категорий, а без второго у экрана нет даже названия. */}
        {(list.error || cats.error) && (
          <ErrorState error={(list.error ?? cats.error)!} retry={() => { list.reload(); cats.reload() }} />
        )}
        {(list.forbidden || cats.forbidden) && (
          <div className="py-6 text-center">
            <p role="alert" className="text-[12px] text-[var(--rose-ink)] leading-relaxed px-6">{list.forbiddenText ?? cats.forbiddenText}</p>
            <button onClick={() => nav('/auth')} className="press mt-3 px-5 min-h-11 rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold">{t('Войти')}</button>
          </div>
        )}
        <ExplicitSlotState active={explicitSlot && connection.online} valid={explicitValid} pending={exactSlots.loading || exactSlots.refreshing || slotsState === 'loading'} retry={() => { exactSlots.reload(); refreshSlots() }} />
        {date && <p className="text-xs text-[var(--soft)]">{t('Подтверждение даты смотрите в анкете подрядчика')}</p>}
        {shown.map(v => (
          <VendorCard key={v.id} v={v}
            categoryTitle={cat?.title}
            categoryIcon={cat?.icon}
            tile={CATEGORY_TILE[catId] ?? DEFAULT_TILE}
            candidateAction={v.id && (canManageCandidates || shortlistEntries.some(entry => entry.vendor?.id === v.id)) ? <CandidateControl
              weddingId={weddingId}
              slotId={slot?.id}
              exactSlotId={explicitSlot ? slot?.id : undefined}
              vendorId={v.id}
              vendorName={v.name ?? t('Подрядчик')}
              entries={shortlistEntries}
              canAdd={canAddCandidate}
              onAdded={entry => setJustAdded({ scope: shortlistScope, entry })}
              onSettled={() => { shortlist.reload(); refreshSlots() }}
            /> : undefined}
            candidateStatus={candidateAccessReady && role === 'helper' && !slot ? t('Сначала пара должна добавить это место в свадьбу') : undefined}
            onOpen={() => openVendor(v.id)} />
        ))}
        {/* Кнопка стоит, пока сервер отдаёт курсор: без него список дочитан. */}
        {ready(list) && nextCursor && (
          <div className="text-center pt-1">
            {moreErr && <p role="alert" className="text-[12px] text-[var(--rose-ink)] leading-relaxed mb-2">{moreErr}</p>}
            <button disabled={moreBusy} onClick={() => void loadMore()} className="press px-6 h-[44px] rounded-full card-s text-[12.5px] font-semibold disabled:opacity-50">
              {moreBusy ? t('Загружаем ещё…') : t('Показать ещё')}
            </button>
          </div>
        )}
        {visibleList && !cats.error && !cats.forbidden && shown.length === 0 && !nextCursor && (
          <div className="text-center py-10 fade-up">
            <b className="text-[14px]">{t('Под фильтр никто не подходит')}</b>
            <p className="text-[11.5px] text-[var(--soft)] mt-1.5">{t('Смягчите условия — или спросите Тиля, он расширит поиск')}</p>
            {!showFilters && canResetFilters && <button type="button" onClick={resetFilters} className="press min-h-11 text-xs underline">{t('Сбросить фильтры')}</button>}
            {/* Только вошедшему: путь требует токен, кнопка с заведомым 401
                равна кнопке без действия (R-176). Слова итога — ровно те, что
                обещает контракт: подбор вручную, ответ в течение суток. */}
            {isAuthorized() && (
              cz.step === 'sent' ? (
                <p className="text-[12px] font-semibold text-[var(--sage-deep)] mt-4">{t('Заявка принята — свяжемся в течение суток')}</p>
              ) : cz.step === 'open' ? (
                <div className="card p-4 mt-4 text-left space-y-2.5">
                  <p className="text-[12.5px] font-semibold">{t('Заявка консьержу')}</p>
                  <p className="text-[11px] text-[var(--soft)]">{t('Бюджет и пожелания — необязательно, но с ними подбор точнее')}</p>
                  <div className="flex items-center gap-2 h-11 px-4 rounded-full bg-[var(--bg)]">
                    <input value={cz.budget} onChange={e => setCz({ budget: e.target.value.replace(/\D/g, '').slice(0, 9) })} inputMode="numeric" aria-label={t('Бюджет, ₽')} placeholder={t('Бюджет, ₽')} className="flex-1 bg-transparent text-[13px] outline-none tabular" />
                    <span className="text-[13px] text-[var(--soft)]">₽</span>
                  </div>
                  <textarea value={cz.comment} onChange={e => setCz({ comment: e.target.value })} maxLength={2000} rows={3} aria-label={t('Комментарий')} placeholder={t('Что важно: стиль, пожелания, сроки')}
                    className="w-full rounded-2xl bg-[var(--bg)] px-4 py-3 text-[13px] outline-none placeholder:text-[var(--soft2)] resize-y" />
                  {czErr && <p role="alert" className="text-[11.5px] text-[var(--rose-ink)] leading-relaxed">{czErr}</p>}
                  <div className="flex gap-2.5">
                    <button onClick={() => setCz({ step: 'closed' })} className="press flex-1 h-[42px] rounded-full bg-[var(--bg)] text-[12px] font-semibold text-[var(--soft)]">{t('Отмена')}</button>
                    <button disabled={czBusy} onClick={() => void sendConcierge()} className="press flex-1 h-[42px] rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold disabled:opacity-50">{czBusy ? t('Отправляем…') : t('Отправить')}</button>
                  </div>
                </div>
              ) : (
                <button onClick={() => setCz({ step: 'open' })} className="press mt-4 px-6 h-[44px] rounded-full grad text-[var(--on-grad)] text-[12.5px] font-semibold">{t('Оставить заявку консьержу')}</button>
              )
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/* Анкета подрядчика */
/*
 * Обёртка с `key` по идентификатору: состояние экрана — выбранный пакет,
 * «в моей свадьбе», ошибка, хвост отзывов — принадлежит одной анкете. Переход
 * с анкеты на похожую снизу менял только `id`, и галочка «добавлен» с ошибкой
 * прежнего подрядчика оставались на новом (ревью 015).
 */
export function VendorDetail() {
  const { id } = useParams()
  const location = useLocation()
  const { weddingId, slots } = useStore()
  const intent = new URLSearchParams(location.search)
  const selected = slots.find(s => s.id === (intent.get('slotId') ?? intent.get('replaceSlot')))
  const [sessionRevision, setSessionRevision] = useState(0)
  useEffect(() => {
    const reset = () => setSessionRevision(value => value + 1), changed = onSessionChanged(reset), expired = onSessionExpired(reset)
    return () => { changed(); expired() }
  }, [])
  return <VendorDetailView key={`${id ?? ''}:${weddingId ?? ''}:${location.search}:${sessionRevision}:${JSON.stringify(selected?.programEvent)}`} id={id} />
}

function VendorDetailView({ id }: { id: string | undefined }) {
  const nav = useNavigate()
  const location = useLocation()
  const { slots, slotsState, bookVendor, weddingDate, weddingId, adoptWeddings, refreshSlots, city: currentCity } = useStore()
  const connection = useCandidateConnection()
  const [pkg, setPkg] = useState(0)
  const [added, setAdded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [replaceBusy, setReplaceBusy] = useState(false)
  const [replaceError, setReplaceError] = useState<string | null>(null)
  const [replaced, setReplaced] = useState(false)
  const [replaceUncertain, setReplaceUncertain] = useState(false)
  const replacing = useRef(false)
  const replacement = useRef<ReplacementCommand | null>(null)
  const [chatBusy, setChatBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  /* Жалоба на анкету (§18.2) — своя шторка, `POST /complaints`. */
  const [complaint, setComplaint] = useState(false)
  /* «Поделиться» без Web Share (десктоп) копирует текст молча — как и в
     других местах, подтверждаем словом (живой обход ролей). */
  const [shared, setShared] = useState(false)
  const shareAttempt = useRef(0)
  const shareTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearShareTimer = () => {
    if (shareTimer.current !== null) clearTimeout(shareTimer.current)
    shareTimer.current = null
  }
  useLayoutEffect(() => () => {
    shareAttempt.current++
    if (shareTimer.current !== null) clearTimeout(shareTimer.current)
    shareTimer.current = null
  }, [])
  const markCopied = async (text: string) => {
    const attempt = ++shareAttempt.current
    clearShareTimer()
    setShared(false)
    const current = () => shareAttempt.current === attempt
    const copied = await copyText(text, current).catch(() => false)
    if (!current() || !copied) return
    setShared(true)
    shareTimer.current = setTimeout(() => {
      if (current()) setShared(false)
      shareTimer.current = null
    }, 1500)
  }
  const preparation = useRef<{ scope: string; slotId: string; body: ResourceOrderPreparationWrite; key: string } | null>(null)
  const booking = useRef<LegacyCommandAttempt<{ slotId: string; vendorId: string; price: number; packageId?: string }> | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    const invalidate = () => { alive.current = false; replacement.current = null }
    const changed = onSessionChanged(invalidate), expired = onSessionExpired(invalidate)
    return () => { changed(); expired() }
  }, [])

  const detail = useApi(() => id ? getVendor(id) : Promise.resolve(null), [id])
  const needsSignIn = !isAuthorized() && detail.failure?.status === 401
  const readScope = JSON.stringify([weddingId, id, location.search])
  const candidateReadScope = `${readScope}:${connection.revision}`
  const bookingPolicy = useScopedApi(options => id ? getVendorBookingPolicy(id, options) : Promise.resolve(null), [id], readScope, weddingId)
  const policyKnown = ready(bookingPolicy) && !!bookingPolicy.data && ['legacy_day', 'resources'].includes(bookingPolicy.data.mode)
    && /^(0|[1-9]\d{0,18})$/.test(bookingPolicy.data.revision)
  const resourceMode = policyKnown && bookingPolicy.data?.mode === 'resources'
  const dayBooking = policyKnown && !resourceMode
  const cats = useApi(() => getCategories(), [])
  const v = detail.data
  const cat = (cats.data ?? []).find(c => c.id === v?.categoryId)
  const slotIntent = new URLSearchParams(location.search), explicitSlot = slotIntent.has('slotId'), explicitId = slotIntent.get('slotId')
  const replaceSlotId = slotIntent.getAll('replaceSlot').length === 1 ? slotIntent.get('replaceSlot') : null
  const urgentSearch = readReplacementSearch(slotIntent)
  const searchCity = urgentSearch?.city ?? currentCity
  const replaceIntent = slotIntent.has('replaceSlot')
  const slot = explicitSlot ? slots.find(s => s.id === explicitId && s.categoryId === v?.categoryId) : slots.find(s => s.categoryId === v?.categoryId)
  const requestedReplaceSlot = replaceSlotId ? slots.find(s => s.id === replaceSlotId && s.categoryId === v?.categoryId) : undefined
  const contextSlot = replaceIntent ? requestedReplaceSlot : slot
  const calendarContext = slotEventContext(contextSlot, weddingDate)
  const calendarDate = urgentSearch?.date ?? ((explicitSlot || replaceIntent) && !contextSlot ? null : calendarContext.known ? calendarContext.date : null)
  const noCalendarDateCopy = calendarContext.explicit || explicitSlot || replaceIntent
    ? calendarContext.date ? t('Часовой пояс неизвестен') : t('Дата не задана')
    : t('Дата свадьбы не выбрана — показаны занятые дни текущего месяца')
  /* Занятость — с сервера, а не из хеша по идентификатору. Раньше «занятые»
     даты рисовались формулой от строки: календарь выглядел настоящим и врал. */
  /* Без даты свадьбы календарь показывает ТЕКУЩИЙ месяц — и занятость за
     него действительно запрашивается. Раньше `month` был пустой строкой:
     заголовок пустой, сетка в ноль клеток, запроса нет вовсе — а подпись под
     карточкой обещала «показаны занятые дни месяца». Обещание без данных
     (R-174/R-178, F-RL-8-09). Месяц — местный (R-293). */
  const month = calendarDate ? calendarDate.slice(0, 7) : currentMonth()
  const avail = useScopedApi(
    options => id && connection.online ? getAvailability(id, month, options) : Promise.resolve(null),
    [id, month, connection.online], candidateReadScope, weddingId,
  )
  const availKnown = connection.online && ready(avail) && !avail.refreshing
  const dayStatus = useVendorDayStatus(availKnown ? avail.data : null, calendarDate)
  const freeOnDate = !urgentSearch && dayBooking && dayStatus === 'confirmed' && !busy && !replaceBusy
  /* Отзывы — публичная лента этого подрядчика, а не общая заготовка. */
  const reviews = useApi(() => id ? getVendorReviews(id) : Promise.resolve(null), [id])
  /*
   * Страницы отзывов после первой. Лента отдаётся по десять с курсором;
   * раньше курсор не читался, и «47 отзывов» в шапке кончались на десятом
   * без кнопки «ещё» (ревью D5-26а). Хвост привязан к анкете: открыли другую
   * — он не пришивается к её первой странице.
   */
  const [moreReviews, setMoreReviews] = useState<{ vendorId: string; items: components['schemas']['Review'][]; next: string | null }>({ vendorId: '', items: [], next: null })
  const [reviewsBusy, setReviewsBusy] = useState(false)
  const [reviewsErr, setReviewsErr] = useState<string | null>(null)
  const reviewsTail = moreReviews.vendorId === id ? moreReviews : null
  const reviewsCursor = reviewsTail ? reviewsTail.next : (reviews.data?.nextCursor ?? null)
  const reviewItems = [...(reviews.data?.items ?? []), ...(reviewsTail?.items ?? [])]

  const loadMoreReviews = async () => {
    if (!id || !reviewsCursor || reviewsBusy) return
    setReviewsBusy(true)
    setReviewsErr(null)
    try {
      const page = await getVendorReviews(id, 10, reviewsCursor)
      setMoreReviews(m => ({
        vendorId: id,
        items: [...(m.vendorId === id ? m.items : []), ...(page?.items ?? [])],
        next: page?.nextCursor ?? null,
      }))
    } catch (e) {
      setReviewsErr(explainError(e))
    } finally {
      setReviewsBusy(false)
    }
  }

  /* Похожие — свободные на дату свадьбы: подпись под календарём обещает
     «похожих свободных ниже», а список без даты показывал и занятых (ревью 015). */
  const similar = useApi(
    () => v?.categoryId ? getVendors({ categoryId: v.categoryId, city: searchCity, date: calendarDate, limit: 6 }) : Promise.resolve({ items: [] }),
    [v?.categoryId, searchCity, calendarDate],
  )
  /*
   * Своя анкета глазами пары (фича 007). Владельца сервер пускает и к
   * неопубликованной. Во всех состояниях своей анкеты сервер добавляет
   * `published`/`blocked`; у чужой этих полей нет. Этот ответ уже определяет
   * владельца без запроса к кабинету, который у пары без анкеты даёт 404.
   * Кнопки самому себе
   * («Написать», «Забронировать») заменяются ссылкой на мастер.
   */
  const mine = !!v?.id && (v.published !== undefined || v.blocked !== undefined)
  const exactSlots = useScopedApi(options => explicitSlot && weddingId ? getSlots(weddingId, options) : Promise.resolve(null), [explicitSlot, explicitId, weddingId], candidateReadScope, weddingId)
  const explicitValid = !explicitSlot || (!slotIntent.has('replaceSlot') && slotIntent.getAll('slotId').length === 1 && !!explicitId && ready(exactSlots) && !exactSlots.refreshing && !!slot && !!exactSlots.data?.some(s => s.id === explicitId && s.categoryId === v?.categoryId && JSON.stringify(s.programEvent) === JSON.stringify(slot.programEvent)))
  const signedIn = isAuthorized()
  const myWeddings = useScopedApi(options => signedIn && connection.online
    ? listMyWeddings({ ...options, requireList: true }) : Promise.resolve([]), [signedIn, connection.online], candidateReadScope, weddingId)
  const freshWeddings = ready(myWeddings) && !myWeddings.refreshing ? myWeddings.data : null
  const role = freshWeddings?.find(w => w.id === weddingId)?.role
  const recoveringWedding = signedIn && connection.online && !weddingId && !!freshWeddings?.length
  useEffect(() => {
    if (recoveringWedding && freshWeddings && selectedWeddingIs(null)) adoptWeddings(freshWeddings)
  }, [adoptWeddings, freshWeddings, recoveringWedding])
  const chatAccessFailed = !!myWeddings.error || myWeddings.forbidden
  const chatAccess = !signedIn ? null : !connection.online ? 'Нет связи с сервером' : vendorChatAccessMessage({
    role, pending: myWeddings.loading || myWeddings.refreshing || recoveringWedding, failed: chatAccessFailed,
    noWedding: !weddingId && freshWeddings?.length === 0,
  })
  const captureChat = useLegacyActionScope(JSON.stringify([id, role, chatAccess, signedIn]), weddingId)
  const canReadShortlist = role === 'couple' || role === 'helper' || role === 'coordinator'
  const shortlistSlot = replaceIntent ? requestedReplaceSlot : slot
  const eventContext = slotEventContext(shortlistSlot, weddingDate, myWeddings.data?.find(w => w.id === weddingId)?.tz)
  const differentEventDate = urgentSearch && eventContext.date !== urgentSearch.date
  const actionDate = differentEventDate && eventContext.date ? formatWeddingDate(eventContext.date) : null
  const shortlist = useScopedApi(
    options => weddingId && shortlistSlot?.id && canReadShortlist && explicitValid ? getShortlist(weddingId, shortlistSlot.id, options) : Promise.resolve([] as ShortlistEntry[]),
    [weddingId, shortlistSlot?.id, canReadShortlist, explicitValid],
    `${candidateReadScope}:${shortlistSlot?.id}:${canReadShortlist}:${explicitValid}`, weddingId,
  )
  const candidateAccessReady = connection.online && ready(myWeddings) && !myWeddings.refreshing && slotsState === 'ready' && explicitValid
  const canManageCandidates = candidateAccessReady
    && (role === 'couple' || (role === 'helper' && !!slot))
  const canAddCandidate = canManageCandidates
    && !shortlist.refreshing
    && (!slot || ready(shortlist))
  const [justAdded, setJustAdded] = useState<{ scope: string; entry: ShortlistEntry } | null>(null)
  const shortlistScope = `${weddingId ?? ''}:${v?.categoryId ?? ''}:${shortlistSlot?.id ?? ''}:${connection.revision}`
  const shortlistEntries = candidateAccessReady && canReadShortlist ? [
    ...(ready(shortlist) && (!explicitSlot || !shortlist.refreshing) ? (shortlist.data ?? []).filter(entry => !explicitSlot || entry.slotId === slot?.id) : []),
    ...(justAdded?.scope === shortlistScope && !shortlist.error && !shortlist.forbidden
      && !shortlist.data?.some(entry => entry.id === justAdded.entry.id) ? [justAdded.entry] : []),
  ] : []
  const candidateEntry = v?.id ? shortlistEntries.find(entry => entry.vendor?.id === v.id) : undefined
  const alreadyCandidate = !!candidateEntry
  const replaceEntry = replaceIntent && v?.id
    ? shortlistEntries.find(entry => entry.vendor?.id === v.id && entry.available === true && entry.occupancy !== 'busy')
    : undefined
  const replaceReady = candidateAccessReady && ready(shortlist) && !shortlist.refreshing && ready(detail)
  const paymentBlocksResourceReplacement = resourceMode && (requestedReplaceSlot?.dealState === 'paid_deposit' || (requestedReplaceSlot?.paid ?? 0) > 0)
  const canReplace = !explicitSlot && replaceReady
    && role === 'couple'
    && eventContext.acquisitionReady
    && !!replaceSlotId
    && !!requestedReplaceSlot
    && requestedReplaceSlot.categoryId === v?.categoryId
    && ['booked', 'paid'].includes(requestedReplaceSlot.state)
    && !!requestedReplaceSlot.dealId
    && ['candidate', 'contacted', 'negotiating', 'booked', 'paid_deposit'].includes(requestedReplaceSlot.dealState ?? '')
    && requestedReplaceSlot.vendorId !== v?.id
    && !!replaceEntry
    && !paymentBlocksResourceReplacement
  const resourceReplacement = resourceMode && requestedReplaceSlot?.dealState === 'booked'
  const replacementScope = JSON.stringify([weddingId, slotsState, role, location.search, weddingDate, requestedReplaceSlot?.programEvent,
    requestedReplaceSlot?.dealId, requestedReplaceSlot?.dealState, requestedReplaceSlot?.vendorId,
    requestedReplaceSlot?.external, v?.id, v?.packages?.[pkg]?.id, v?.packages?.[pkg]?.price?.amount])
  const currentReplacementScope = useRef(replacementScope)
  currentReplacementScope.current = replacementScope
  const captureReplacement = useLegacyActionScope(replacementScope, weddingId)
  const replaceIntentError = !replaceIntent || replaceError || replaced || !replaceReady ? null
    : role !== 'couple' ? t('Замену брони может подтвердить только пара')
    : paymentBlocksResourceReplacement ? t('Сначала урегулируйте оплату прежней сделки')
    : !requestedReplaceSlot || requestedReplaceSlot.categoryId !== v?.categoryId
      || !['booked', 'paid'].includes(requestedReplaceSlot.state) || !requestedReplaceSlot.dealId
      || requestedReplaceSlot.dealState === 'done' || requestedReplaceSlot.vendorId === v?.id
      ? t('Это место больше нельзя заменить из этой анкеты')
      : !replaceEntry ? t('Этот кандидат больше не доступен для замены')
      : null
  /* Этот подрядчик уже в слоте свадьбы (кандидат, бронь, оплата): кнопка
     «Забронировать» вела бы в 409 `slot_taken` с советом «сначала
     отмените сделку» — про сделку с ним же. Вместо неё — путь к сделке
     (живой обход ролей). Занят ли слот другим — решает сервер, как и раньше. */
  const dealHere = candidateAccessReady && canReadShortlist && slot && slot.state !== 'empty' && slot.vendorId === v?.id && slot.dealId ? slot.dealId : null
  const addScope = JSON.stringify([weddingId, explicitId, explicitValid, candidateAccessReady, role, slot, v?.id, v?.packages?.[pkg], weddingDate])
  const bookingScope = useLegacySessionKey(JSON.stringify([weddingId, location.search, role, slot, v?.id, v?.categoryId, v?.packages?.[pkg], weddingDate]))
  const captureBooking = useLegacyActionScope(bookingScope, weddingId)
  const currentAddScope = useRef(addScope)
  currentAddScope.current = addScope

  async function verifyDayBeforeBooking(vendorId: string, date: string | null, assertCurrent: () => void) {
    if (!date) return
    const seen = date === calendarDate ? dayStatus : 'unknown'
    try {
      const latest = await getAvailability(vendorId, date.slice(0, 7), { assertCurrent })
      assertCurrent()
      if (!latest) throw new BookingReviewRequired(t('Не удалось проверить дату. Обновите анкету и попробуйте снова'))
      const fresh = vendorDayStatus(latest, date)
      if (fresh === 'busy' || (fresh === 'hold' && seen !== 'hold') || (fresh === 'unknown' && seen === 'confirmed')) {
        throw new BookingReviewRequired(vendorDayDescription(fresh))
      }
    } catch (error) {
      assertCurrent()
      avail.reload()
      if (error instanceof ApiError && (error.kind !== 'http' || error.status >= 500)) {
        throw new BookingReviewRequired(t('Не удалось проверить дату. Обновите анкету и попробуйте снова'))
      }
      throw error
    }
  }

  async function readBookingEvent(selected: Parameters<typeof slotEventPrecondition>[0], targetWedding: string, assertCurrent: () => void): Promise<ProgramEventPrecondition> {
    const additional = slotEventPrecondition(selected)
    if (additional) return additional
    const main = selected?.programEvent?.isMain ? selected.programEvent
      : (await getWeddingEvents(targetWedding, { assertCurrent }))?.find(event => event.isMain)
    assertCurrent()
    if (!main?.id || !main.timeZone || main.date !== eventContext.date || (eventContext.timeZone && main.timeZone !== eventContext.timeZone)) {
      throw new BookingReviewRequired(t('Данные изменились. Обновите список и повторите действие'))
    }
    return { id: main.id, date: main.date, timeZone: main.timeZone }
  }
  /* Телефон показывается только тому, кто этого подрядчика забронировал
   * (решение владельца 2026-09-03). До брони разговор идёт в чате: номер
   * в открытом каталоге — это готовая база для обзвона.
   * Решает сервер, а не экран: `phone` приходит заполненным только паре с
   * бронью, иначе null. Поэтому блок контакта смотрит на само поле, а не на
   * состояние слота в браузере — иначе локальная запись могла бы обещать
   * номер, которого сервер не прислал, или скрыть присланный. */

  /*
   * Бронь необратима: она занимает дату в календаре подрядчика. Поэтому
   * галочка «в моей свадьбе» ставится только после ответа сервера, а не
   * сразу по нажатию. Раньше `setAdded(true)` стоял безусловно — экран
   * рапортовал об успехе даже тогда, когда бронировать было нечего.
   *
   * Мозаика — 12 слотов из шаблона, а категорий в каталоге 35. Подрядчику из
   * категории вне шаблона слот заводится тут же (`POST …/slots`, фича 014, A1):
   * раньше кнопка упиралась в надпись «категория не входит в мозаику», и
   * аниматора было некуда забронировать. Слот уже есть — сервер называет его
   * (409 `slot_exists`), бронь идёт в него.
   */
  const add = async (dayConfirmed = false) => {
    if (!policyKnown) return
    const price = v?.packages?.[pkg]?.price?.amount
    if (!v?.id || busy) return
    if (!candidateAccessReady || role !== 'couple') { setErr(t('Заказ выбирает пара — обновите сведения о свадьбе')); return }
    if (!v.categoryId || !weddingId) { setErr(t('Сначала заведите свадьбу')); return }
    let origin: ReturnType<typeof captureBooking>
    try { origin = captureBooking(); origin.assertCurrent() } catch { return }
    setErr(null)
    setBusy(true)
    const session = beginLocalSessionAction()
    const current = () => { origin.assertCurrent(); session.assertCurrent(); return alive.current && currentAddScope.current === addScope && selectedWeddingIs(weddingId) }
    const assertCurrent = () => { if (!current()) throw new Error('scope_changed') }
    let sent = false
    try {
      const policy = await getVendorBookingPolicy(v.id, { assertCurrent })
      if (!current()) return
      if (!policy || !['legacy_day', 'resources'].includes(policy.mode) || !/^(0|[1-9]\d{0,18})$/.test(policy.revision)) {
        throw new BookingReviewRequired(t('Способ бронирования не подтверждён — обновите анкету'))
      }
      if (policy.mode !== (dayConfirmed ? 'legacy_day' : 'resources')) {
        bookingPolicy.reload()
        throw new BookingReviewRequired(t('Данные изменились. Обновите список и повторите действие'))
      }
      if (policy.mode === 'legacy_day' && !eventContext.acquisitionReady) {
        throw new BookingReviewRequired(t('Укажите часовой пояс дополнительного мероприятия перед бронированием'))
      }
      if (policy.mode === 'legacy_day' && price == null) { setErr(t('У этого подрядчика не указана цена пакета')); return }
      const bookingEvent = dayConfirmed ? await readBookingEvent(slot, weddingId, assertCurrent) : undefined
      // A lost reply can leave our own booking in the calendar. Replay its
      // original command so the authoritative receipt can settle that attempt.
      const retry = dayConfirmed && booking.current?.scope === bookingScope && booking.current.origin === origin
      if (bookingEvent && !retry) {
        await verifyDayBeforeBooking(v.id, bookingEvent.date, assertCurrent)
        if (!current()) return
      }
      let slotId: string
      if (explicitSlot) {
        const [memberships, freshSlots] = await Promise.all([listMyWeddings({ assertCurrent }), getSlots(weddingId, { assertCurrent })])
        if (!current()) return
        const fresh = freshSlots?.find(s => s.id === explicitId && s.categoryId === v.categoryId)
        if (memberships.find(w => w.id === weddingId)?.role !== 'couple' || !explicitValid || !fresh?.id
          || (!retry && (fresh.deal?.id ?? null) !== (slot?.dealId ?? null)) || JSON.stringify(fresh.programEvent) !== JSON.stringify(slot?.programEvent)) {
          exactSlots.reload(); refreshSlots()
          throw new BookingReviewRequired(t('Позиция или доступ изменились. Обновите позицию в команде.'))
        }
        slotId = fresh.id
      } else slotId = slot?.id ?? (await ensureSlotForCategory(weddingId, v.categoryId, { assertCurrent }))
      if (!current()) return
      if (policy.mode === 'resources') {
        const scope = `${weddingId}:${slotId}:${slot?.dealId ?? ''}:${v.id}:${v.packages?.[pkg]?.id ?? ''}`
        if (preparation.current && preparation.current.scope !== scope) preparation.current = null
        const command = preparation.current ?? { scope, slotId, key: newIdempotencyKey(), body: {
          vendorId: v.id, packageId: v.packages?.[pkg]?.id ?? null,
          expectedSelectedDealId: slot?.dealId ?? null, expectedPolicyRevision: policy.revision,
        } }
        preparation.current = command
        const prepared = await prepareResourceOrder(weddingId, command.slotId, command.body, command.key, { assertCurrent })
        if (!current()) return
        if (!prepared?.dealId || !['candidate', 'contacted', 'negotiating'].includes(prepared.state)) {
          throw new BookingReviewRequired(t('Подготовка заказа пока не подтверждена — обновите сведения'))
        }
        preparation.current = null
        refreshSlots()
        nav(`/deal/${prepared.dealId}`)
        return
      }
      /* Выбранный пакет уходит в бронь: сделка помнит, что именно продано
         (`Deal.packageName`, фича 005). До ревью 015 цена бралась из пакета,
         а сам пакет — нет, и в кабинете подрядчика стояло «без пакета» (FB1). */
      if (booking.current?.scope !== bookingScope || booking.current?.origin !== origin) booking.current = null
      const command = booking.current ?? legacyCommandAttempt(bookingScope,
        { slotId, vendorId: v.id, price: price!, packageId: v.packages?.[pkg]?.id }, bookingEvent, origin)
      booking.current = command
      sent = true
      await bookVendor(command.body.slotId, command.body.vendorId, command.body.price, command.body.packageId,
        { assertCurrent, idempotencyKey: command.key, programEventContext: command.programEventContext })
      if (current()) { booking.current = null; setAdded(true) }
    } catch (e) {
      try { if (!current()) return } catch { return }
      if (sent && !uncertainLegacyCommand(e)) booking.current = null
      if (e instanceof ApiError && e.kind === 'http') preparation.current = null
      if (alive.current) setErr(e instanceof BookingReviewRequired ? e.message : explainError(e))
    } finally {
      session.close()
      if (alive.current) setBusy(false)
    }
  }

  const replaceBooking = async () => {
    const price = v?.packages?.[pkg]?.price?.amount
    const replaceWeddingId = weddingId
    if (!canReplace || !replaceWeddingId || !requestedReplaceSlot || !v?.id || replacing.current || !policyKnown || (!resourceReplacement && (price == null || price <= 0))) return
    let origin: ReturnType<typeof captureReplacement>
    try { origin = captureReplacement(); origin.assertCurrent() } catch { return }
    const scope = replacementScope
    const session = beginLocalSessionAction()
    const current = () => origin.isCurrent() && alive.current && currentReplacementScope.current === scope && selectedWeddingIs(replaceWeddingId)
    const assertCurrent = () => { session.assertCurrent(); if (!current()) throw new Error('scope_changed') }
    replacing.current = true
    setReplaceError(null)
    setReplaceBusy(true)
    let sent = false
    let refreshAfter = true
    try {
      const weddings = await listMyWeddings({ assertCurrent })
      if (!current()) return
      if (weddings.find(w => w.id === replaceWeddingId)?.role !== 'couple') {
        throw new BookingReviewRequired(t('Замену брони может подтвердить только пара'))
      }
      if (replacement.current && replacement.current.scope !== scope) replacement.current = null
      // A committed replacement changes the selected deal. Let the server
      // authorize the replay and return the receipt for the original command.
      let command: ReplacementCommand | null = replacement.current?.kind === 'day' ? replacement.current : null
      if (!command) {
        const latest = (await getSlots(replaceWeddingId, { assertCurrent }))?.find(item => item.id === requestedReplaceSlot.id)
        if (!current()) return
        const previousDealId = latest?.deal?.id
        if (!previousDealId || previousDealId !== requestedReplaceSlot.dealId || latest?.deal?.state !== requestedReplaceSlot.dealState || JSON.stringify(latest?.programEvent) !== JSON.stringify(requestedReplaceSlot.programEvent)) {
          throw new BookingReviewRequired(t('Выбранный заказ изменился — обновите позицию'))
        }
        const policy = await getVendorBookingPolicy(v.id, { assertCurrent })
        if (!current()) return
        if (!policy || !['legacy_day', 'resources'].includes(policy.mode) || !/^(0|[1-9]\d{0,18})$/.test(policy.revision)
          || BigInt(policy.revision) > 9223372036854775807n) {
          throw new BookingReviewRequired(t('Способ бронирования не подтверждён — обновите анкету'))
        }
        const previous = requestedReplaceSlot.external ? null : await getOrderResourceCommitments(previousDealId, { assertCurrent })
        if (!current()) return
        if (!requestedReplaceSlot.external && (!previous || !['not_reserved', 'reserved', 'released'].includes(previous.state))) {
          throw new BookingReviewRequired(t('Прежняя бронь не подтверждена — обновите заказ'))
        }
        const kind = resourceReplacement ? 'resources' : 'day'
        if (policy.mode === 'resources' ? kind !== 'resources' : previous?.state === 'reserved' || kind === 'resources') {
          throw new BookingReviewRequired(t(resourceReplacement ? 'Способ бронирования изменился — обновите анкету' : 'Для замены нужно согласовать ресурсы.'))
        }
        const target = { scope, weddingId: replaceWeddingId, slotId: requestedReplaceSlot.id }
        const source = { expectedSelectedDealId: previousDealId, vendorId: v.id, expectedPolicyRevision: policy.revision }
        const packageId = v.packages?.[pkg]?.id
        if (kind === 'day') {
          const programEventContext = await readBookingEvent(requestedReplaceSlot, replaceWeddingId, assertCurrent)
          await verifyDayBeforeBooking(v.id, programEventContext.date, assertCurrent)
          if (!current()) return
          command = { ...target, key: newIdempotencyKey(), kind, programEventContext, body: { ...source,
            expectedSelectedDealState: requestedReplaceSlot.dealState as ReplaceSlotWrite['expectedSelectedDealState'],
            ...(packageId ? { packageId } : {}), price: { amount: price!, currency: 'RUB' } } }
        } else {
          command = replacement.current ?? { ...target, key: newIdempotencyKey(), kind,
            body: { ...source, packageId: packageId ?? null, replaceSelected: true } }
          if (command.kind !== kind || command.body.expectedPolicyRevision !== policy.revision) {
            throw new BookingReviewRequired(t('Способ бронирования изменился — обновите анкету'))
          }
        }
      }
      replacement.current = command
      sent = true
      if (command.kind === 'resources') {
        const result = await prepareResourceOrder(command.weddingId, command.slotId, command.body, command.key, { assertCurrent })
        if (!current()) return
        if (!result || !['candidate', 'contacted', 'negotiating'].includes(result.state)
          || result.replacesDealId !== command.body.expectedSelectedDealId
          || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(result.dealId)
          || result.dealId.toLowerCase() === command.body.expectedSelectedDealId.toLowerCase()) {
          throw new Error(t('Результат замены пока не подтверждён'))
        }
        replacement.current = null
        nav(`/deal/${result.dealId}?replacement=1`)
        return
      }
      const result = await replaceSlot(command.weddingId, command.slotId, command.body, command.key,
        { assertCurrent, programEventContext: command.programEventContext })
      if (!current()) return
      if (result?.id !== command.slotId || result.deal?.vendor?.id !== command.body.vendorId || result.deal.state !== 'booked'
        || typeof result.deal.id !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(result.deal.id)
        || result.deal.id.toLowerCase() === command.body.expectedSelectedDealId.toLowerCase()) {
        throw new Error(t('Результат замены пока не подтверждён'))
      }
      replacement.current = null
      setReplaceUncertain(false)
      setReplaced(true)
    } catch (error) {
      try { assertCurrent() } catch { return }
      const uncertain = sent && (!(error instanceof ApiError) || error.kind !== 'http' || error.status >= 500 || error.code === 'idempotency_in_progress')
      refreshAfter = !uncertain || replacement.current?.kind !== 'day'
      if (!uncertain) replacement.current = null
      setReplaceUncertain(uncertain)
      setReplaceError(uncertain ? t('Результат замены пока не подтверждён. Повторите проверку.')
        : error instanceof BookingReviewRequired ? error.message : `${t('Замена не выполнена — обновите позицию.')} ${explainError(error)}`)
    } finally {
      session.close()
      replacing.current = false
      if (alive.current) setReplaceBusy(false)
      if (refreshAfter && current()) refreshSlots()
    }
  }

  const openChat = async () => {
    if (!v?.id || chatAccess) return
    const action = captureChat()
    if (!action.isCurrent()) return
    if (!signedIn) { setErr(t(SIGN_IN_REQUIRED)); return }
    setErr(null)
    setChatBusy(true)
    try {
      const route = await chatRouteForVendor(v.id)
      if (action.isCurrent()) nav(route)
    } catch (e) {
      if (action.isCurrent()) setErr(explainError(e))
    } finally {
      setChatBusy(false)
    }
  }

  /* Переход после галочки — эффектом с отменой, а не голым setTimeout в
     обработчике. Несмонтированный экран не должен через 900 мс утащить
     человека на /wedding со страницы, которую он за это время открыл сам. */
  useEffect(() => {
    if (!added) return
    const id = setTimeout(() => nav('/wedding'), 900)
    return () => clearTimeout(id)
  }, [added, nav])

  /* Пока анкеты нет — состояние, а не пустой экран. Раньше отсутствие
     подрядчика подменялось первым из мок-списка: открыв чужую ссылку,
     человек видел чью-то чужую анкету вместо «не нашлось». */
  if (!v) return (
    <div className="pb-44">
      <TopBar back title={t('Анкета подрядчика')} sub={searchCity} />
      <div className="px-5 mt-8 text-center fade-up">
        {detail.loading && <p className="text-[12.5px] text-[var(--soft)]">{t('Загружаем анкету…')}</p>}
        {detail.error && !needsSignIn && <ErrorState error={detail.error} retry={() => { detail.reload(); cats.reload() }} />}
        {(detail.forbidden || needsSignIn) && (
          <>
            <p role="alert" className="text-[12.5px] text-[var(--rose-ink)] leading-relaxed">{needsSignIn ? t(SIGN_IN_REQUIRED) : detail.forbiddenText}</p>
            <button onClick={() => nav('/auth', { state: { vendorProfileId: id } })} className="press mt-3 px-5 min-h-11 rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold">{t('Войти')}</button>
          </>
        )}
        {!detail.loading && !detail.error && !detail.forbidden && <p className="text-[12.5px] text-[var(--soft)]">{t('Анкета не найдена')}</p>}
      </div>
    </div>
  )

  const acquisitionButton = (
    <button type="button" onClick={dayBooking ? undefined : () => void add()} disabled={busy || added || !policyKnown || bookingPolicy.refreshing || !candidateAccessReady || role !== 'couple' || (!resourceMode && !eventContext.acquisitionReady)} className="press flex-[1.4] min-w-0 min-h-[52px] rounded-full grad text-[var(--on-grad)] px-2 font-semibold text-[13.5px] disabled:opacity-60" style={{ boxShadow: '0 16px 36px -12px rgba(201,138,138,.65)' }}>
      {added ? t('✓ В моей свадьбе!') : busy ? t(dayBooking ? 'Бронируем…' : 'Подготавливаем заказ…') : t(resourceMode ? 'Подготовить заказ' : 'Забронировать')}
      {!added && !busy && differentEventDate && <span className="block text-[11px] font-medium">{actionDate ?? t('Дата не задана')}</span>}
    </button>
  )

  return (
    <div className="pb-32">
      <TopBar back title={cat?.title ?? t('Анкета подрядчика')} sub={t('Анкета подрядчика')} right={
        <button onClick={() => {
          const url = new URL(window.location.pathname, window.location.origin).href
          const data = { title: `${v.name}${t(' — Тили-тили')}`, text: `${[cat?.title, v.city?.trim()].filter(Boolean).join(' · ')}${v.priceFrom?.amount != null ? `${t(' · от ')}${fmt(v.priceFrom.amount)}` : ''}`, url }
          if (navigator.share) navigator.share(data).catch(() => {})
          else void markCopied(`${data.title}\n${data.text}\n${data.url}`)
        }} className="press min-h-11 px-4 rounded-full bg-[var(--card)] text-[11.5px] font-semibold text-[var(--rose-deep)]" style={{ boxShadow: 'var(--shadow)' }}>{shared ? t('Скопировано') : t('Поделиться')}</button>
      } />
      {/* Что видят пары на самом деле: `published`/`blocked` приходят только
          владельцу, и его надо предупредить прежде, чем он начнёт проверять
          цены. Блокировка — сильнее «не опубликована»: публикация закрыта. */}
      {v.blocked ? (
        <p role="alert" className="mx-5 mt-2 rounded-2xl bg-[var(--rose-soft)] px-4 py-3 text-[12px] font-semibold text-[var(--rose-ink)] leading-relaxed">{t('Анкета заблокирована модератором — в каталоге её нет, публикация закрыта')}</p>
      ) : v.published === false ? (
        <p role="alert" className="mx-5 mt-2 rounded-2xl bg-[var(--honey)] px-4 py-3 text-[12px] font-semibold text-[var(--honey-ink)] leading-relaxed">{t('Анкета не опубликована — пары её пока не видят')}</p>
      ) : null}
      {/* Галерея */}
      <div className="px-5 mt-2">
        <div className="flex gap-2 overflow-x-auto no-scrollbar">
          {Array.from({ length: Math.max(1, v.gallery?.length ?? 1) }).map((_, k) => (
            <div key={k} className={cn('relative w-[200px] h-[250px] rounded-[22px] shrink-0', CATEGORY_TILE[v.categoryId ?? ''] ?? DEFAULT_TILE)} style={{ boxShadow: 'var(--shadow)' }}>
              <div className="absolute inset-0 rounded-[22px]" style={{ background: `radial-gradient(circle at ${30 + k * 15}% ${25 + k * 10}%, rgba(255,255,255,.7), transparent 60%)` }} />
              <span className="absolute inset-0 flex items-center justify-center text-[44px]">{cat?.icon}</span>
              {/* Отметка в галерее использует признак из каталога. Длительность
                  конкретного ролика показана рядом с его плеером. */}
              {k === 0 && v.hasVideo && (
                <span className="absolute bottom-3 left-3 flex items-center gap-1.5 text-[10px] font-bold px-2.5 py-1.5 rounded-full bg-black/50 text-white"><Play size={10} /> {t('видео')}</span>
              )}
            </div>
          ))}
        </div>
        {/* Подпись считает настоящие кадры. «5 фото · видео до 3 минут» стояло
            константой и у анкеты без единого файла. */}
        <p className="text-[10px] text-[var(--soft)] mt-2 text-center">
          {v.gallery?.length
            ? `${v.gallery.length} ${plural(v.gallery.length, t('фото'), t('фото'), t('фото'))}${v.hasVideo ? t(' · видео') : ''}`
            : t('Фото появятся, когда подрядчик их загрузит')}
        </p>
      </div>

      {!v.blocked && <VendorPortfolioVideos media={v.media} />}

      <div className="px-5 mt-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex-1 basis-[10rem] min-w-0">
            <h1 className="font-serif-d text-[26px] break-words [overflow-wrap:anywhere]">{v.name}</h1>
            <p className="text-[12px] text-[var(--soft)] mt-1 flex flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]">
              {/* Город — из анкеты; «+ 100 км» стояло константой у всех: радиуса
                  выезда сервер не знает, а каталог ищет по точному городу. */}
              <MapPin size={12} /> {v.city?.trim() || t('город не указан')}
              {/* Ветка — по самой оценке: сервер прячет её до третьего отзыва,
                  и у анкеты с двумя отзывами здесь стояла пустая звезда и
                  «2 отзывов» (ревью D5-02). */}
              {v.rating != null
                ? <span>· ★ {v.rating}{v.reviewsCount != null ? ` · ${v.reviewsCount} ${plural(v.reviewsCount, t('отзыв'), t('отзыва'), t('отзывов'))}` : ''}</span>
                : (v.reviewsCount ?? 0) > 0
                  ? <span>· {reviewsPendingRating(v.reviewsCount ?? 0)}</span>
                  : <span>{t('· Новый на платформе')}</span>}
            </p>
          </div>
          {freeOnDate && <span className="text-[11px] font-bold px-2.5 py-1.5 rounded-full bg-[var(--sage-soft)] text-[var(--sage-ink)] max-w-full whitespace-normal [overflow-wrap:anywhere]">{t('● Свободен на вашу дату')}</span>}
        </div>
        <p className="text-[13px] text-[var(--ink2)] leading-relaxed mt-3 font-light">{v.about}</p>
        {v.id && v.categoryId === 'venue' && <PublishedVenueHalls key={v.id} vendorId={v.id} weddingId={weddingId} />}
        {v.categoryId === ARTIST_CATEGORY_ID && (v.artistGenre || v.artistSetDuration || v.artistRider) && (
          <dl className="card-s mt-3 space-y-2 p-4 text-xs break-words">
            {v.artistGenre && <div><dt className="font-semibold">{t('Жанр')}</dt><dd>{artistGenreLabel(v.artistGenre)}</dd></div>}
            {v.artistSetDuration && <div><dt className="font-semibold">{t('Длительность сета')}</dt><dd>{v.artistSetDuration}</dd></div>}
            {v.artistRider && <div><dt className="font-semibold">{t('Технические требования к площадке')}</dt><dd className="whitespace-pre-wrap">{v.artistRider}</dd></div>}
          </dl>
        )}

        {/* Контакт: только своим — тем, кто уже забронировал */}
        <div className="card-s p-4 mt-3.5 flex flex-wrap items-center gap-3">
          <span className="w-9 h-9 rounded-full bg-[var(--sage-soft)] flex items-center justify-center shrink-0"><Phone size={15} className="text-[var(--sage-ink)]" /></span>
          {v.phone ? (
            <>
              <div className="flex-1 min-w-0">
                <span className="text-[11px] tracking-[.14em] uppercase text-[var(--soft)] font-semibold block">{t('Телефон подрядчика')}</span>
                <a href={`tel:${(v.phone ?? '').replace(/[^+\d]/g, '')}`} className="text-[14px] font-semibold tabular">{v.phone}</a>
              </div>
              <a href={`tel:${(v.phone ?? '').replace(/[^+\d]/g, '')}`} className="press min-h-11 px-4 rounded-full grad text-[var(--on-grad)] text-[11.5px] font-bold flex items-center">{t('Позвонить')}</a>
            </>
          ) : (
            <p className="text-[11.5px] text-[var(--soft)] leading-relaxed">
              {t('Телефон откроется после брони — до неё пишите в чат: переписка остаётся в приложении вместе с договором.')}
            </p>
          )}
        </div>
      </div>

      {/* Проверка подрядчика.
          Карточка «Проверен · ✓ верифицирован» стояла у КАЖДОЙ анкеты, а
          признак `verified` сервер ставит только после сверки документов
          модератором. Галочка без документов — та же выдумка, что чужой
          отзыв: по ней доверяют деньги. */}
      <div className="px-5 mt-4">
        {v.verified ? (
        <div className="card p-4" style={{ border: '1.5px solid var(--sage-deep)' }}>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="w-8 h-8 shrink-0 rounded-full bg-[var(--sage-soft)] flex items-center justify-center text-[14px]">🛡</span>
            <b className="text-[13px]">{t('Проверен «Тили-тили»')}</b>
            <span className="ml-auto text-[11px] font-bold px-2 py-1 rounded-full bg-[var(--sage-soft)] text-[var(--sage-ink)]">{t('✓ верифицирован')}</span>
          </div>
          <div className="mt-3 space-y-1.5 text-[11.5px] text-[var(--soft)]">
            {/*
              Здесь стояли два обещания, которых нет ни в коде, ни в контракте:
              «Оплата через эскроу: деньги заморожены до дня X» и «За отмену в
              последний момент — штраф рейтинга». Эскроу не существует —
              платёжный провайдер не подключён, и в разделе «Поддержка» то же
              приложение отвечает обратное: «оплата — напрямую подрядчику по
              договору, мы агрегатор и не являемся стороной сделки». Рейтинг
              считается только по отзывам, за отмену он не меняется. Обещать
              человеку защиту денег, которой нет, — худшее, что может сделать
              этот экран.
            */}
            <p>✓ {t('Паспорт / ИП сверены модератором')}</p>
            {/* Ниже на этом же экране сервер отдаёт отзывы с бейджем «Гость
                свадьбы» (§15): «только от пар» было неправдой (ревью D5-18). */}
            <p>✓ {t('Отзывы пар — только после сделки; отзывы гостей отмечены отдельно')}</p>
            <p>✓ {t('Договор из шаблона: предмет, сроки и стоимость письменно')}</p>
          </div>
        </div>
        ) : (
          <p className="text-[11px] text-[var(--soft)] px-1 leading-relaxed">{t('Документы этого подрядчика модератор ещё не сверял — договор и переписка остаются в приложении.')}</p>
        )}
      </div>

      {/* Пакеты */}
      <div className="px-5 mt-5">
        <h2 className="font-serif-d text-[19px] px-1 mb-2">{t('Пакеты и цены')}</h2>
        <div className="space-y-2.5">
          {(v.packages ?? []).map((p, k) => (
            <button key={p.id ?? `${k}-${p.name}`} type="button" aria-pressed={pkg === k} onClick={() => setPkg(k)} className={cn('press w-full card p-4 text-left', pkg === k && 'ring-2 ring-[var(--rose)]')}>
              <div className="flex justify-between items-center">
                <b className="text-[14px]">{p.name}</b>
                <span className={cn('font-serif-d text-[17px] font-semibold tabular', p.price?.amount != null ? 'text-[var(--rose-ink)]' : 'text-[var(--soft)] text-[12px]')}>{p.price?.amount != null ? fmt(p.price.amount) : t('цена не названа')}</span>
              </div>
              <ul className="mt-2 space-y-1">
                {(p.includes ?? []).map((it, index) => (
                  <li key={`${index}-${it}`} className="text-[11.5px] text-[var(--soft)] flex items-center gap-1.5"><Check size={11} className="text-[var(--sage-deep)]" />{it}</li>
                ))}
              </ul>
            </button>
          ))}
        </div>
        <CandidateLoadState
          active={!!weddingId}
          online={connection.online}
          slotsState={slotsState}
          roles={myWeddings}
          shortlist={shortlist}
          readsShortlist={canReadShortlist}
          hasSlot={!!shortlistSlot}
          retrySlots={refreshSlots}
        />
        <ExplicitSlotState active={explicitSlot && connection.online} valid={explicitValid} pending={exactSlots.loading || exactSlots.refreshing || slotsState === 'loading'} retry={() => { exactSlots.reload(); refreshSlots() }} />
        {!resourceMode && eventContext.undatedAdditional && <p className="mt-3 text-[11px] text-[var(--soft)]">{t('Дата ещё не выбрана. Занятость на конкретный день не подтверждена. Первую дату нужно согласовать с исполнителем.')}</p>}
        {!resourceMode && candidateAccessReady && !eventContext.acquisitionReady && <p className="mt-3 text-[11px] text-[var(--soft)]">{t('Укажите часовой пояс дополнительного мероприятия перед бронированием')}</p>}
        {replaceIntent && replaceIntentError && <p role="alert" className="mt-3 text-[11px] text-[var(--rose-ink)]">{replaceIntentError}</p>}
        {candidateAccessReady && role === 'couple' && replaceIntent && !mine && (canReplace || !!replaceError || replaced) && (
          <div className="mt-3">
            {!replaced && canReplace && (
              <section aria-label={t('Перед заменой')} className="mb-3 rounded-xl border border-[var(--line)] p-3 text-[11px] text-[var(--soft)] space-y-2 break-words">
                <h3 className="font-semibold text-[var(--ink)]">{t('Перед заменой')}</h3>
                <p>{t('Прежний подрядчик')}: {requestedReplaceSlot?.vendor ?? t('название не указано')}</p>
                <p>{t('Новый подрядчик')}: {v.name ?? t('название не указано')} · {t('Пакет')}: {v.packages?.[pkg]?.name ?? t('название не указано')}</p>
                <p>{t(resourceReplacement ? 'Прежняя бронь действует до подтверждения замены.' : 'Если замена завершится успешно, прежний заказ будет отменён. Восстановление прежней брони не гарантируется.')}</p>
                {!resourceReplacement && !requestedReplaceSlot?.external && <p>{t('После отмены прежнего заказа дата освобождается, если её не удерживает другая бронь этой свадьбы.')}</p>}
                <p>{t('Замена не оформляет возврат денег. Условия возврата и удержаний уточните у прежнего подрядчика.')}</p>
              </section>
            )}
            {replaceError && <p role="alert" className="mb-2 text-[11px] text-[var(--rose-ink)]">{replaceError}</p>}
            {replaced ? (
              <p role="status" className="text-[11px] font-semibold text-[var(--sage-ink)]">{t('Подрядчик заменён в свадьбе')}</p>
            ) : canReplace ? (
              <button type="button" disabled={replaceBusy || !policyKnown || bookingPolicy.refreshing || (!resourceReplacement && (v.packages?.[pkg]?.price?.amount ?? 0) <= 0)} onClick={() => void replaceBooking()} className="press px-4 min-h-11 rounded-full grad text-[var(--on-grad)] text-[11px] font-semibold disabled:opacity-50">
                {replaceBusy ? t(resourceReplacement ? 'Подготавливаем заказ…' : 'Заменяем подрядчика…') : replaceUncertain ? t('Проверить и повторить замену') : t(resourceReplacement ? 'Согласовать замену' : 'Заменить в свадьбе')}
              </button>
            ) : null}
          </div>
        )}
        {!replaceIntent && v.id && !mine && (canManageCandidates || alreadyCandidate) && (
          <div className="mt-3">
            <div className="flex items-center gap-3">
              <CandidateControl
                weddingId={weddingId}
                slotId={slot?.id}
                exactSlotId={explicitSlot ? slot?.id : undefined}
                vendorId={v.id}
                vendorName={v.name ?? t('Подрядчик')}
                entries={shortlistEntries}
                canAdd={canAddCandidate}
                onAdded={entry => setJustAdded({ scope: shortlistScope, entry })}
                onSettled={() => { shortlist.reload(); refreshSlots() }}
              />
            </div>
            {v.categoryId === 'show' && role === 'couple' && canAddCandidate && !alreadyCandidate && (
              <p className="mt-2 text-[11px] text-[var(--soft)]">{t('Добавьте артиста в кандидаты, чтобы отправить приглашение на выступление.')}</p>
            )}
            {role === 'couple' && weddingId && candidateEntry && (
              <>
                {candidateEntry.request && <div className="card-s rounded-[16px] p-3 mt-3 text-[11px]"><OfferSummary request={candidateEntry.request} currentWeddingDate={eventContext.date} weddingTz={eventContext.timeZone} timeZoneKnown={eventContext.timeZoneKnown} /></div>}
                {differentEventDate && <p className="mt-3 text-[11px] text-[var(--soft)]">
                  {actionDate ? `${t('Дата мероприятия для запроса')} · ${actionDate}` : t('Для запроса пока нет даты мероприятия.')}
                </p>}
                <OfferRequestComposer weddingId={weddingId} slotId={candidateEntry.slotId} entries={[candidateEntry]} currentWeddingDate={eventContext.date} weddingTz={eventContext.timeZone} eventContextKey={eventContext.key} programEventContext={eventContext.precondition} forArtist={v.categoryId === 'show'} canRequest={candidateAccessReady && role === 'couple' && eventContext.acquisitionReady} disabled={shortlist.refreshing} onChanged={shortlist.reload} />
              </>
            )}
          </div>
        )}
        {v.id && !mine && candidateAccessReady && role === 'helper' && !slot && (
          <p className="mt-3 text-[11px] text-[var(--soft)]">{t('Сначала пара должна добавить это место в свадьбу')}</p>
        )}
      </div>

      <VendorAvailabilityCalendar query={avail} month={month} date={calendarDate} noDateText={noCalendarDateCopy}
        online={connection.online} ready={availKnown} mode={resourceMode ? 'resources' : dayBooking ? 'legacy_day' : null}
        status={dayStatus} urgent={!!urgentSearch} refreshPolicy={bookingPolicy.reload} />

      {/* Отзывы.
          Раньше здесь у КАЖДОГО подрядчика стояли одни и те же три отзыва,
          написанные в коде, — «Гульнара и Тимур», «Дина и Руслан» и «Гость
          свадьбы Алины и Тимура», — да ещё с пометкой «сделка через
          «Тили-тили» — отзыв подтверждён». Пара выбирала человека по чужой
          выдумке, а подрядчику приписывались слова, которых о нём никто не
          говорил. */}
      <div className="px-5 mt-5">
        <h2 className="font-serif-d text-[19px] px-1 mb-2">{t('Отзывы')}</h2>
        <AsyncState q={reviews} />
        {ready(reviews) && !reviewItems.length && (
          <p className="text-[11.5px] text-[var(--soft)] px-1 leading-relaxed">{t('Отзывов пока нет. Они появляются после завершённых сделок и от гостей свадеб.')}</p>
        )}
        <div className="space-y-2.5">
          {reviewItems.map(r => (
            <div key={r.id} className="card-s p-4">
              <div className="flex justify-between items-center gap-2">
                <b className="text-[12.5px]">{r.authorName}</b>
                <span role={r.rating == null ? undefined : 'img'} aria-label={r.rating == null ? undefined : `${t('Рейтинг')}: ${r.rating}/5`} className="text-[10px] text-[var(--honey-deep)] tracking-wide">{'★'.repeat(r.rating ?? 0)}</span>
              </div>
              <p className="text-[11.5px] text-[var(--ink2)] leading-relaxed mt-1.5 font-light">{r.text}</p>
              {/* Источник ставит сервер: у пары договор, у гостя впечатление. */}
              {r.source === 'couple' ? (
                <p className="text-[11px] font-bold text-[var(--sage-deep)] mt-2">✓ {t('сделка через «Тили-тили» — отзыв подтверждён')}</p>
              ) : (
                <span className="inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[var(--blue)] text-[var(--blue-ink)] mt-2">{t('Гость свадьбы')}</span>
              )}
              {r.reply?.text && (
                <div className="mt-2.5 pl-3 border-l-2 border-[var(--track)]">
                  <p className="text-[10px] font-bold text-[var(--soft)]">{t('Ответ подрядчика')}</p>
                  <p className="text-[11px] text-[var(--ink2)] leading-relaxed font-light">{r.reply.text}</p>
                </div>
              )}
            </div>
          ))}
        </div>
        {/* Жалоба на анкету: чужую и опубликованную — свою и черновик
            модерации показывать незачем. */}
        {!mine && v.published !== false && !v.blocked && (
          <button onClick={() => setComplaint(true)} className="press mt-4 text-[11px] font-semibold text-[var(--soft)] underline underline-offset-2">
            {t('Пожаловаться на анкету')}
          </button>
        )}
        {complaint && <ComplaintSheet target="vendor" targetId={v.id ?? ''} title={v.name ?? t('Анкета подрядчика')} onClose={() => setComplaint(false)} />}
        {/* Пока сервер отдаёт курсор, лента не дочитана — кнопка стоит. */}
        {ready(reviews) && reviewsCursor && (
          <div className="text-center mt-3">
            {reviewsErr && <p role="alert" className="text-[11.5px] text-[var(--rose-ink)] leading-relaxed mb-2">{reviewsErr}</p>}
            <button disabled={reviewsBusy} onClick={() => void loadMoreReviews()} className="press px-5 min-h-11 rounded-full card-s text-[12px] font-semibold disabled:opacity-50">
              {reviewsBusy ? t('Загружаем ещё…') : t('Показать ещё отзывы')}
            </button>
          </div>
        )}
      </div>

      {/* Похожие */}
      <div className="px-5 mt-5">
        <h2 className="font-serif-d text-[19px] px-1 mb-2">{t('Похожие специалисты')}</h2>
        {/* Пустая полоса без объяснения одинаково выглядела при отказе сервера
            и при единственном подрядчике в городе. */}
        {similar.error && <ErrorState error={similar.error} retry={similar.reload} />}
        {ready(similar) && !(similar.data?.items ?? []).some(x => x.id !== v.id && (!explicitSlot || x.categoryId === v.categoryId)) && (
          <p className="text-[11.5px] text-[var(--soft)] px-1 leading-relaxed">{t('Похожих в вашем городе пока нет')}</p>
        )}
        <div className="flex gap-2.5 overflow-x-auto no-scrollbar">
          {/* Похожие — из той же категории и города, с сервера. */}
          {(similar.data?.items ?? []).filter(x => x.id !== v.id && (!explicitSlot || x.categoryId === v.categoryId)).slice(0, 4).map(x => (
            <button key={x.id} onClick={() => {
              const query = urgentSearch ? replacementSearchQuery(urgentSearch) : explicitSlot ? slotQuery(location.search) : ''
              nav(`/vendor/${x.id}${query ? `?${query}` : ''}`)
            }} className={cn('press w-[120px] shrink-0 card-s p-3 text-center', CATEGORY_TILE[x.categoryId ?? ''] ?? DEFAULT_TILE)}>
              <span className="text-[24px]">{cat?.icon}</span>
              <b className="text-[10.5px] block mt-1.5 leading-tight truncate">{x.name}</b>
              {x.priceFrom?.amount != null && <span className="text-[11px] text-[var(--rose-ink)] font-bold tabular">{t('от')} {fmt(x.priceFrom.amount)}</span>}
            </button>
          ))}
        </div>
      </div>

      {/* CTA */}
      {mine ? (
        /* Своя анкета: писать и бронировать самого себя нельзя — сервер
           ответил бы отказом, а кнопка с одним исходом хуже её отсутствия.
           Вместо них — путь в мастер, где анкету и правят. */
        <div className="action-bar fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[430px] glass-tab px-5 pt-3 pb-[max(18px,env(safe-area-inset-bottom))] flex items-center gap-3 z-40">
          <span className="flex-1 text-[12.5px] font-semibold text-[var(--ink2)]">{t('Это ваша анкета')}</span>
          <button onClick={() => nav('/vendor-app/profile')} className="press h-[48px] px-6 rounded-full grad text-[var(--on-grad)] font-semibold text-[13px]" style={{ boxShadow: '0 16px 36px -12px rgba(201,138,138,.65)' }}>{t('Редактировать')}</button>
        </div>
      ) : (
      <div className="action-bar fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[430px] glass-tab px-5 pt-3 pb-[max(18px,env(safe-area-inset-bottom))] flex gap-2.5 z-40">
        {/* Раньше кнопка вела на выдуманный чат `ch1` — один и тот же у всех
            подрядчиков. Теперь переписка создаётся на сервере и открывается
            своя. Создание — запрос (`POST /chats/vendor/{id}`), и отказ на
            нём показывается словами: плавающий промис без catch молча не
            делал ничего при 401/403/429 и обрыве сети (ревью D5-15). */}
        {chatAccess
          ? <div className="flex-1 self-center text-[12px] leading-snug text-[var(--ink2)]">
              <p role="status">{t(chatAccess)}</p>
              {chatAccessFailed && connection.online && <button type="button" onClick={myWeddings.reload} className="min-h-11 font-semibold underline">{t('Повторить')}</button>}
            </div>
          : <button disabled={chatBusy} onClick={openChat} className="press flex-1 h-[52px] rounded-full bg-[var(--card)] font-semibold text-[13.5px] disabled:opacity-60" style={{ boxShadow: 'var(--shadow)' }}>{chatBusy ? t('Открываем чат…') : t('Написать')}</button>}
        {!replaceIntent && (dealHere && !added ? (
          <button onClick={() => nav(`/deal/${dealHere}`)} className="press flex-[1.4] h-[52px] rounded-full grad text-[var(--on-grad)] font-semibold text-[13.5px]" style={{ boxShadow: '0 16px 36px -12px rgba(201,138,138,.65)' }}>{t('✓ В моей свадьбе · открыть сделку')}</button>
        ) : (
          dayBooking ? (
            <VendorDayBookingDialog
              key={addScope}
              trigger={acquisitionButton}
              date={eventContext.date}
              dayStatus={calendarDate === eventContext.date ? dayStatus : 'unknown'}
              packageName={v.packages?.[pkg]?.name}
              price={v.packages?.[pkg]?.price?.amount}
              onConfirm={() => void add(true)}
            />
          ) : acquisitionButton
        ))}
      </div>
      )}
      {err && (
        <div className="fixed bottom-[176px] left-1/2 -translate-x-1/2 w-full max-w-[430px] px-5 z-40">
          <p role="alert" className="rounded-2xl bg-[var(--card)] px-4 py-3 text-[12.5px] text-[var(--rose-ink)]" style={{ boxShadow: 'var(--shadow)' }}>{err}</p>
        </div>
      )}
    </div>
  )
}
