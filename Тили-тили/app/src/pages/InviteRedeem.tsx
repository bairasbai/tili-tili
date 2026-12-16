import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react'
import { UNSAFE_NavigationContext, useLocation, useNavigate, useParams, type Location } from 'react-router'
import { guestToken, redeemInvite, saveGuestToken } from '@/lib/api/guest'
import { explainError } from '@/lib/api/useApi'
import { api, ApiError } from '@/lib/api/client'
import { guestDayGeneration, subscribeGuestDayChanges } from '@/lib/guestDayOffline'
import { captureGuestInviteGrantFence, forgetGuestInviteGrant, getGuestInviteGrant, guestInviteGrantIsCurrent, guestInviteGrantKey,
  isUnmappedGuestInviteToken, rememberGuestInviteGrant, type GuestInviteGrant } from '@/lib/guestInviteGrants'
import { t } from '@/lib/i18n'
import { useProgramOnline } from '@/lib/offlineProgramHooks'

/* Короткая именная ссылка открывает приглашение после успешного обмена кода. */
export default function InviteRedeem() {
  const { code } = useParams()
  const [attempt, setAttempt] = useState(0)
  return <InviteExchange key={JSON.stringify([code, attempt])} code={code} retry={() => setAttempt(value => value + 1)} />
}

type InviteOutcome =
  | { kind: 'stored'; grant: GuestInviteGrant; stillCurrent: () => boolean }
  | { kind: 'redeemed' | 'associated'; grantKey: string | null; token: string; stillCurrent: () => boolean }
  | { kind: 'error'; error: unknown }
  | { kind: 'off-route' }

type InviteState =
  | { kind: 'loading' | 'dead' | 'forgotten' }
  | { kind: 'error'; message: string }
  | { kind: 'stored'; grant: GuestInviteGrant; message?: string }

function captureInvitationAction(): () => boolean {
  const sameStorage = captureGuestInviteGrantFence()
  const generation = guestDayGeneration()
  const currentToken = guestToken()
  return () => sameStorage() && guestDayGeneration() === generation && guestToken() === currentToken
}

const invalidLink = (error: unknown) => error instanceof ApiError && error.status === 410
const tryLater = () => t('Сервер недоступен. Попробуйте позже')

async function verifyInviteGrant(shareCode: string, guestToken: string, isCurrent: () => boolean, signal?: AbortSignal) {
  await api.post('/invite/restore', { shareCode, guestToken }, {
    auth: false,
    signal,
    assertCurrent: () => {
      if (!isCurrent()) throw new DOMException('Invitation changed', 'AbortError')
    },
    onResponse: response => {
      if (response.status !== 204) throw new ApiError('http', 503, 'guest_invite_restore_incomplete', tryLater())
    },
  })
}

function InviteExchange({ code, retry }: { code?: string; retry: () => void }) {
  const nav = useNavigate()
  const location = useLocation()
  const { basename, navigator: routerNavigator } = useContext(UNSAFE_NavigationContext)
  const history = routerNavigator as typeof routerNavigator & { readonly location?: Location }
  const [state, setState] = useState<InviteState>({ kind: code ? 'loading' : 'dead' })
  const [checking, setChecking] = useState<AbortController | null>(null)
  const online = useProgramOnline(undefined, true)
  const started = useRef<Promise<InviteOutcome> | null>(null)
  const routeIsCurrent = useRef<(() => boolean) | null>(null)
  const pendingRestore = useRef<AbortController | null>(null)
  const finishRestore = useCallback((controller: AbortController) => {
    if (pendingRestore.current !== controller) return
    pendingRestore.current = null
    setChecking(current => current === controller ? null : current)
  }, [])
  const cancelRestore = useCallback(() => {
    const controller = pendingRestore.current
    if (!controller) return
    finishRestore(controller)
    controller.abort()
  }, [finishRestore])

  useLayoutEffect(() => {
    if (!code) return
    const shareCode = code.toUpperCase()
    let current = true
    const base = basename.replace(/\/$/, '').toLowerCase()
    const atOriginalLocation = () => {
      const live = history.location
      return live?.key === location.key
        && live.pathname.slice(0, base.length).toLowerCase() === base
        && live.pathname.slice(base.length) === location.pathname
        && live.search === location.search && live.hash === location.hash
    }
    const isCurrent = () => current && atOriginalLocation()
    routeIsCurrent.current = isCurrent
    // Observe even an A → B → A change delivered by storage events in this tab.
    const stopGuestObservation = subscribeGuestDayChanges(() => {})
    let observedGrant: GuestInviteGrant | null = null
    async function inspectInvite(): Promise<InviteOutcome> {
      const stillCurrent = captureInvitationAction()
      const previousToken = guestToken()
      const grantKey = await guestInviteGrantKey(shareCode)
      if (!atOriginalLocation()) return { kind: 'off-route' }
      if (!stillCurrent()) return { kind: 'error', error: new ApiError('http', 503, 'guest_invite_changed', tryLater()) }
      const grant = getGuestInviteGrant(grantKey)
      if (grant) return { kind: 'stored', grant, stillCurrent }
      if (!navigator.onLine) return { kind: 'error', error: new ApiError('network', 0, 'network', 'Нет связи с сервером') }
      try {
        return { kind: 'redeemed', grantKey, token: await redeemInvite(shareCode), stillCurrent }
      } catch (error) {
        if (!invalidLink(error) || !grantKey || !previousToken || !stillCurrent()
          || !isUnmappedGuestInviteToken(previousToken)) return { kind: 'error', error }
        if (!atOriginalLocation()) return { kind: 'off-route' }
        try {
          // Legacy storage has the active token without a code. The server alone may associate it.
          await verifyInviteGrant(shareCode, previousToken, () => atOriginalLocation() && stillCurrent() && navigator.onLine)
          return { kind: 'associated', grantKey, token: previousToken, stillCurrent }
        } catch (verificationError) {
          return atOriginalLocation() ? { kind: 'error', error: verificationError } : { kind: 'off-route' }
        }
      }
    }
    let subscribed = false
    let outcome: InviteOutcome | undefined
    const receive = (result: InviteOutcome) => {
      if (!current) return
      outcome = result
      syncExchange()
    }
    function syncExchange() {
      if (!isCurrent()) return
      if (!subscribed) {
        subscribed = true
        // StrictMode подписывается на тот же запрос.
        const pending = started.current ??= inspectInvite()
        void pending.then(receive)
        return
      }
      if (!outcome) return
      const result = outcome
      outcome = undefined
      if (result.kind === 'off-route') {
        started.current = null
        subscribed = false
        syncExchange()
        return
      }
      if (result.kind === 'error') {
        setState(invalidLink(result.error) ? { kind: 'dead' } : { kind: 'error', message: explainError(result.error) })
        return
      }
      if (!result.stillCurrent()) {
        setState({ kind: 'error', message: tryLater() })
        return
      }
      if (result.kind === 'stored') {
        observedGrant = result.grant
        setState(guestInviteGrantIsCurrent(result.grant) ? { kind: 'stored', grant: result.grant } : { kind: 'forgotten' })
        return
      }
      if (result.grantKey && !rememberGuestInviteGrant(result.grantKey, result.token)) {
        setState({ kind: 'error', message: tryLater() })
        return
      }
      if (result.kind === 'associated') {
        observedGrant = getGuestInviteGrant(result.grantKey)
        setState(observedGrant ? { kind: 'stored', grant: observedGrant } : { kind: 'error', message: tryLater() })
        return
      }
      saveGuestToken(result.token)
      if (guestToken() !== result.token) {
        setState({ kind: 'error', message: tryLater() })
        return
      }
      nav('/invite', { replace: true })
    }
    syncExchange()
    // Suspense может оставить экран смонтированным между «Назад» и «Вперёд».
    const syncHistory = () => {
      if (!isCurrent()) cancelRestore()
      else syncExchange()
    }
    window.addEventListener('popstate', syncHistory)
    const checkGrant = (event: StorageEvent) => {
      if (isCurrent() && observedGrant && (event.key === null || event.key === observedGrant.key)
        && !guestInviteGrantIsCurrent(observedGrant)) {
        cancelRestore()
        setState({ kind: 'forgotten' })
      }
    }
    window.addEventListener('storage', checkGrant)
    return () => {
      current = false
      if (routeIsCurrent.current === isCurrent) {
        routeIsCurrent.current = null
        cancelRestore()
      }
      stopGuestObservation()
      window.removeEventListener('popstate', syncHistory)
      window.removeEventListener('storage', checkGrant)
    }
  }, [basename, cancelRestore, code, history, location, nav])
  function discard(grant: GuestInviteGrant): boolean {
    if (!forgetGuestInviteGrant(grant)) return false
    if (guestToken() === grant.token) saveGuestToken(null)
    return true
  }

  function forget(grant: GuestInviteGrant) {
    if (!routeIsCurrent.current?.()) return
    cancelRestore()
    setState(discard(grant) || !guestInviteGrantIsCurrent(grant)
      ? { kind: 'forgotten' } : { kind: 'stored', grant, message: tryLater() })
  }

  async function restore(grant: GuestInviteGrant) {
    const route = routeIsCurrent.current
    if (!code || !route?.() || !navigator.onLine || pendingRestore.current) return
    if (!guestInviteGrantIsCurrent(grant)) {
      setState({ kind: 'forgotten' })
      return
    }
    const controller = new AbortController()
    const sameInvitation = captureInvitationAction()
    const isCurrent = () => pendingRestore.current === controller && route() && sameInvitation()
      && guestInviteGrantIsCurrent(grant) && !controller.signal.aborted
    pendingRestore.current = controller
    setChecking(controller)
    setState({ kind: 'stored', grant })
    try {
      await verifyInviteGrant(code.toUpperCase(), grant.token, isCurrent, controller.signal)
      if (!isCurrent() || !navigator.onLine) return
      saveGuestToken(grant.token)
      if (guestToken() === grant.token) nav('/invite', { replace: true })
      else setState({ kind: 'stored', grant, message: tryLater() })
    } catch (error) {
      if (!isCurrent()) return
      if (invalidLink(error)) {
        discard(grant)
        setState({ kind: 'dead' })
      } else {
        setState({ kind: 'stored', grant, message: explainError(error) })
      }
    } finally {
      finishRestore(controller)
    }
  }

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-8 text-center">
      {state.kind === 'loading' && <p role="status" className="text-[13px] text-[var(--soft)]">{t('Открываем приглашение…')}</p>}
      {state.kind === 'dead' && (
        <>
          <p role="alert" className="font-serif-d text-[22px]">{t('Ссылка больше не действует')}</p>
          <p className="text-[12.5px] text-[var(--soft)] mt-3 leading-relaxed">
            {t('Попросите пару прислать новую ссылку.')}
          </p>
        </>
      )}
      {state.kind === 'stored' && (
        <>
          <p className="text-[13px] text-[var(--soft)]">{t('Приглашение сохранено на этом устройстве.')}</p>
          {!online && <p role="status" className="mt-3 text-[12.5px] text-[var(--soft)]">{t('Нет связи с сервером')}</p>}
          {state.message && <p role="alert" className="mt-3 text-[13px] text-[var(--rose-ink)]">{state.message}</p>}
          <button type="button" disabled={!online || checking !== null} onClick={() => void restore(state.grant)}
            className="press mt-4 px-5 min-h-11 rounded-full card-s text-[12.5px] font-semibold disabled:opacity-50">
            {t('Открыть сохранённое приглашение')}
          </button>
          <button type="button" onClick={() => forget(state.grant)} className="press mt-3 px-5 min-h-11 underline text-[12.5px]">
            {t('Забыть')}
          </button>
        </>
      )}
      {state.kind === 'forgotten' && <p role="status" className="text-[13px] text-[var(--soft)]">{t('Приглашение забыто')}</p>}
      {state.kind === 'error' && (
        <>
          <p role="alert" className="text-[13px] text-[var(--rose-ink)] leading-relaxed">{state.message}</p>
          <button type="button" onClick={retry} className="press mt-4 px-5 min-h-11 rounded-full card-s text-[12.5px] font-semibold">{t('Повторить')}</button>
        </>
      )}
    </div>
  )
}
