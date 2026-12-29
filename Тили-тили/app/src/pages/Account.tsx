import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { ChevronLeft, Shield, Smartphone, ChevronRight, Eye, HelpCircle, LogOut, MapPin, MonitorSmartphone, Moon } from 'lucide-react'
import { TopBar, Tile } from '@/components/chrome'
import { AsyncState, ready } from '@/components/AsyncState'
import { CityPicker } from '@/components/CityPicker'
import { AttentionSettings } from '@/components/AttentionSettings'
import { AccountDataExport } from '@/components/AccountDataExport'
import { AccountRemovalNotice } from '@/components/AccountRemovalNotice'
import { ConsentDocuments } from '@/components/ConsentDocuments'
import { PrivateReturnNotice } from '@/components/PrivateReturnNotice'
import { resolvePrivateReturn } from '@/lib/api/privateReturn'
import { PRIVATE_RETURN_UNAVAILABLE, privateReturnState, readPrivateReturn } from '@/lib/privateReturn'
import { ServicePlans } from '@/components/ServicePlans'
import { useStore } from '@/lib/store'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { getI18nLang, t, reloadToRoot } from '@/lib/i18n'
import { api, ApiError, beginLocalSessionAction, clearConsentOutdated, isAuthorized, onSessionChanged, onSessionExpired, saveTokens, SESSION_EXPIRED } from '@/lib/api/client'
import { explainError, useApi } from '@/lib/api/useApi'
import { getPolicy } from '@/lib/api/legal'
import { useProgramOnline } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { useVendorReturn } from './useVendorReturn'
import { useInlineFormFocus } from '@/lib/useInlineFormFocus'
import { LEGAL_TEXT_VERSION } from '@/lib/legal'
import { endSession, getMe, getPushSubscriptions, getSessions, patchMe, signOutEverywhere, signOutHere, forgetLocally, withdrawConsent, JOIN_CODE_KEY, SESSION_EXPIRED_STATE } from '@/lib/api/auth'
import { cateringNoticeWedding, getNotificationChannels, getNotifications, isExplicitDealNotice, markAllNotificationsRead, markNotificationRead, notificationRoute, unscopedCateringNoticePath, type NotificationPush } from '@/lib/api/notifications'
import { getVendorProfile } from '@/lib/api/vendor'
import { cancelWedding, listMyWeddings, pickMyWedding } from '@/lib/api/wedding'
import { getWedding } from '@/lib/api/weddingData'
import { devicePushState, disableDevicePush, disableAllDevicePush, enableDevicePush, pushSupported, type DevicePushState } from '@/lib/push'
import type { components } from '@/lib/api/schema'

/** Профиль пользователя — как его отдаёт и принимает сервер. */
type Profile = components['schemas']['UserProfile']
/** Часть профиля: пропущенное поле сервер оставляет как было. */
type ProfilePatch = Parameters<typeof patchMe>[0]
const SupportCases = lazy(() => import('@/pages/SupportCases').then(module => ({ default: module.SupportCases })))

/** «Вход 12 мая» у чужого устройства: точнее «2 дня назад» и не врёт. */
const sessionSince = (iso?: string): string => {
  if (!iso) return ''
  const d = new Date(iso)
  const locale = getI18nLang() === 'en' ? 'en-GB' : 'ru-RU'
  return `${t('вход')} ${d.toLocaleDateString(locale, { day: 'numeric', month: 'short' })}`
}

/** «60:00», «0:45»: таймер повторной отправки в минутах и секундах — сервер может просить и час. */
const mmss = (sec: number): string => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`

/**
 * Код приглашения в команду, отложенный до входа (ревью D1-21).
 *
 * `/join/:code` открывается без входа, а «Принять» требует его: раньше человек
 * получал «Сначала войдите» без перехода и без памяти о коде — после входа его
 * ждал шаг «Кто вы?», где приглашённому предлагали завести СВОЮ свадьбу.
 * В sessionStorage, не в localStorage: код живёт до конца этого захода.
 */
function takeJoinCode(): string | null {
  try {
    const code = sessionStorage.getItem(JOIN_CODE_KEY)
    if (code) sessionStorage.removeItem(JOIN_CODE_KEY)
    return code
  } catch { return null }
}

/* Вход: телефон → OTP → роль */
export function Auth() {
  const nav = useNavigate()
  const loc = useLocation()
  const destination = readPrivateReturn(loc.state)
  const returnMounted = useRef(false)
  useLayoutEffect(() => {
    returnMounted.current = true
    return () => { returnMounted.current = false }
  }, [])
  const [returnUnavailable, setReturnUnavailable] = useState(false)
  const { adoptWeddings, finishOnboarding } = useStore()
  const recovery = useApi(() => api.get('/auth/recovery/availability', { auth: false }), [])
  const [step, setStep] = useState<0 | 1 | 2>(0)
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const codeInput = useRef<HTMLInputElement>(null)
  useEffect(() => { if (step === 1) codeInput.current?.focus() }, [step])
  const [sec, setSec] = useState(0)
  const [busy, setBusy] = useState(false)
  /* Сюда привёл гейт согласия после смерти сессии (F4-F-G6r5-02): причина — словами `ErrorState`, первое действие её сменит. */
  const [err, setErr] = useState<string | null>(() => ((loc.state as Partial<typeof SESSION_EXPIRED_STATE> | null)?.sessionExpired ? t(SESSION_EXPIRED) : null))
  /*
   * 152-ФЗ: согласие даётся явным действием, галочка не может стоять заранее.
   *
   * Живёт в состоянии экрана, а не в хранилище (ревью D1-12). В `localStorage`
   * она переживала вход и не была привязана ни к человеку, ни к номеру:
   * брошенный вход оставлял её отмеченной следующему на этом устройстве
   * (второй партнёр, мама), а истёкшая сессия возвращала на вход с уже
   * стоящей галочкой — и каждый повторный вход писал новую строку `consents`
   * без явного действия. Доказательство согласия — запись сервера
   * (`POST /users/me/consent`), не дата в чужом браузере. Смена номера и
   * возврат на первый шаг галочку снимают: подпись ставится под конкретным
   * номером, а не под устройством.
   */
  const [consent, setConsent] = useState(false)
  /* «Мне есть 18 лет» — отдельная галочка (план бэкенда §7, 152-ФЗ): версия
     документа покрывает текст, возраст текстом не покрывается. Уходит
     в `POST /users/me/consent` как `adult`. */
  const [adult, setAdult] = useState(false)
  /*
   * Токены и согласие уже на месте, осталось решить, куда идти. Отдельное
   * состояние нужно на случай отказа `GET /weddings`: код из SMS одноразовый,
   * повторить «Войти» нельзя, а повторить выбор пути — можно («Продолжить»).
   */
  const [signedIn, setSignedIn] = useState(false)
  const returnAttempt = useRef<ReturnType<typeof beginLocalSessionAction> | null>(null)
  const restartSignIn = useCallback(() => {
    returnAttempt.current = null
    setBusy(false); setSignedIn(false); setStep(0); setPhone(''); setCode(''); setSec(0)
    setConsent(false); setAdult(false); setReturnUnavailable(false)
    setErr(t('Сессия изменилась. Войдите снова.'))
  }, [])
  useLayoutEffect(() => signedIn ? onSessionChanged(restartSignIn) : undefined, [signedIn, restartSignIn])
  const [joinCodeDraft, setJoinCodeDraft] = useState<string | null>(null)
  /*
   * Действующая редакция — с сервера, и СВЕРЯЕТСЯ с той, что лежит в сборке.
   *
   * Раньше редакцию брали у сервера только в момент отправки согласия: человек
   * читал экран без номера и без даты, а в базу ложилась редакция, о которой он
   * не знал. Если тексты в сборке и редакция на сервере разойдутся — юрист
   * заменил текст, сборку не выкатили, или наоборот, — в согласии окажется
   * номер, под текстом которого никто не подписывался. По 152-ФЗ доказательство
   * согласия это подпись под конкретным текстом; восстановить его будет нечем.
   */
  const policyRead = useRef({ mounted: true, epoch: 0 })
  const [policyRevision, setPolicyRevision] = useState(0)
  const reconnectPolicy = useCallback(() => {
    policyRead.current.epoch++
    setPolicyRevision(value => value + 1)
  }, [])
  const online = useProgramOnline(reconnectPolicy)
  useEffect(() => {
    const reader = policyRead.current
    reader.mounted = true
    const disconnect = () => { reader.epoch++ }
    window.addEventListener('offline', disconnect)
    return () => { reader.mounted = false; reader.epoch++; window.removeEventListener('offline', disconnect) }
  }, [])
  const policy = useApi(async () => {
    if (!online || !navigator.onLine) return null
    const reader = policyRead.current, epoch = ++reader.epoch
    const assertCurrent = () => {
      if (!reader.mounted || !navigator.onLine || reader.epoch !== epoch) throw new Error('Policy read is no longer current')
    }
    const value = await getPolicy({ assertCurrent })
    assertCurrent()
    return { value, revision: policyRevision, epoch }
  }, [online, policyRevision])
  const policyReady = online && !policy.loading && !policy.refreshing && !policy.error && !policy.forbidden
    && policy.data?.revision === policyRevision
  const serverVersion = policyReady ? policy.data?.value?.policyVersion ?? null : null
  /* Расхождение — не ошибка сети: галочку в этом состоянии ставить нельзя. */
  const versionMismatch = !!serverVersion && serverVersion !== LEGAL_TEXT_VERSION
  const canConsent = !!serverVersion && !versionMismatch
  const consentIsCurrent = () => canConsent && navigator.onLine && policyRead.current.mounted
    && policy.data?.epoch === policyRead.current.epoch
  const reloadPolicy = () => { policyRead.current.epoch++; policy.reload() }
  /* Отсчёт идёт и на шаге номера: 429 на «Получить код» называет срок
     (`Retry-After`), и кнопка закрыта до него — иначе повтор уходил в тот же
     отказ (фича 005, T017). На шаге кода — как раньше. */
  useEffect(() => {
    if (step > 1 || sec <= 0) return
    const t = setTimeout(() => setSec(s => s - 1), 1000)
    return () => clearTimeout(t)
  }, [step, sec])

  /** Текст ошибки для человека: сервер лежит и сервер отказал — разные вещи. */
  const explain = (e: unknown): string =>
    e instanceof ApiError
      ? (e.isDown ? t('Сервер недоступен. Попробуйте позже') : e.message)
      : t('Что-то пошло не так')

  const requestCode = async () => {
    if (!consentIsCurrent() || phone.length !== 10 || !consent || !adult || busy) return
    setBusy(true); setErr(null)
    try {
      const r = await api.post('/auth/otp', { phone: `+7${phone}` })
      setCode('')
      setSec(r?.resendAfter ?? 60)
      setStep(1)
    } catch (e) {
      setErr(explain(e))
      /* Ограничитель назвал срок (`Retry-After`, ревью D6-13) — таймер повтора
         считает от него, а не от выдуманных 60 секунд: сервер может просить час. */
      if (e instanceof ApiError && e.status === 429 && e.retryAfter != null) setSec(e.retryAfter)
    } finally {
      setBusy(false)
    }
  }

  /*
   * Куда идти после входа (ревью D1-03, D1-21).
   *
   * Раньше после кода всех ждал один шаг «Кто вы?», а единственный видимый
   * путь дальше — «Мы планируем свадьбу» — вёл в квиз, который создавал
   * ВТОРУЮ свадьбу вернувшемуся на новом устройстве: настоящая, с гостями и
   * сделками, пропадала с экрана. Теперь сначала спрашиваем сервер.
   *
   * Отложенные приглашения имеют приоритет. После сверки свадеб можно
   * вернуться к открытой по ссылке анкете. Обычный вход ведёт на главную
   * своей свадьбы или к выбору роли.
   */
  const afterSignIn = async () => {
    if (returnAttempt.current) return
    setBusy(true); setErr(null); setReturnUnavailable(false)
    const owner = beginLocalSessionAction()
    returnAttempt.current = owner
    const scope = { assertCurrent: () => {
      if (!returnMounted.current || returnAttempt.current !== owner || !isAuthorized()) throw new Error('Sign-in view is no longer current')
      owner.assertCurrent()
    } }
    let weddingCheck = false
    try {
      const vendorStaffCode = (loc.state as { vendorStaffCode?: unknown } | null)?.vendorStaffCode
      if (typeof vendorStaffCode === 'string' && (vendorStaffCode === '' || /^[A-Za-z0-9_-]{43}$/.test(vendorStaffCode))) {
        nav(vendorStaffCode ? '/staff-duties#' + vendorStaffCode : '/staff-duties', { replace: true })
        return
      }
      const delegatedTaskCode = (loc.state as { delegatedTaskCode?: unknown } | null)?.delegatedTaskCode
      if (typeof delegatedTaskCode === 'string' && (delegatedTaskCode === '' || /^[A-Za-z0-9_-]{32}$/.test(delegatedTaskCode))) {
        nav(delegatedTaskCode ? '/delegated-tasks#' + delegatedTaskCode : '/delegated-tasks', { replace: true })
        return
      }
      const joinCode = takeJoinCode()
      if (joinCode) { nav(`/join/${encodeURIComponent(joinCode)}`); return }
      if (destination) {
        const resume = await resolvePrivateReturn(destination, scope)
        scope.assertCurrent()
        if (resume.path) {
          const state = resume.unavailable ? PRIVATE_RETURN_UNAVAILABLE
            : destination.supportMessageId ? privateReturnState(resume.path, destination.supportMessageId) : undefined
          nav(resume.path, { replace: true, state })
          return
        }
        setReturnUnavailable(true)
      }
      weddingCheck = true
      const list = await listMyWeddings(scope)
      scope.assertCurrent()
      /* Список отдаётся стору: он закрывает сверку и выбирает свадьбу, иначе
         после выхода и повторного входа сверка висела бы в `idle` навсегда. */
      adoptWeddings(list)
      const mine = pickMyWedding(list)
      if (mine) finishOnboarding()
      const vendorProfileId = (loc.state as { vendorProfileId?: unknown } | null)?.vendorProfileId
      if (typeof vendorProfileId === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(vendorProfileId)) {
        nav(`/vendor/${vendorProfileId}`, { replace: true })
        return
      }
      if (mine) nav('/home', destination ? { state: PRIVATE_RETURN_UNAVAILABLE, replace: true } : undefined)
      else setStep(2)
    } catch (e) {
      if (!returnMounted.current || returnAttempt.current !== owner) return
      try { scope.assertCurrent() } catch { restartSignIn(); return }
      /* Список не пришёл — не гадаем, есть ли свадьба: показываем причину и
         «Продолжить». Код из SMS уже погашен, повторить можно только этот шаг.
         Стору — «не пришёл», а не «едет»: иначе экраны ждали бы сверку вечно. */
      if (weddingCheck) adoptWeddings(null)
      setErr(explain(e))
    } finally {
      owner.close()
      if (returnAttempt.current === owner) {
        returnAttempt.current = null
        if (returnMounted.current) setBusy(false)
      }
    }
  }

  const submitCode = async () => {
    if (!consentIsCurrent() || !consent || !adult || code.length !== 4 || busy) return
    setBusy(true); setErr(null)
    try {
      const r = await api.post('/auth/otp/verify', {
        phone: `+7${phone}`,
        code,
        device: navigator.userAgent.slice(0, 120),
      })
      if (!r?.accessToken || !r.refreshToken) throw new Error('нет токенов в ответе')
      saveTokens({ accessToken: r.accessToken, refreshToken: r.refreshToken })
      /*
       * Согласие фиксируется на сервере сразу: до входа его некуда привязать,
       * а хранить доказательство только в браузере нельзя.
       *
       * Не удалось — токены снимаем. Иначе человек остаётся ВОШЕДШИМ БЕЗ
       * СОГЛАСИЯ: `requireConsent` стоит на каждом защищённом маршруте, и все
       * экраны отвечают 403 «у вашей роли нет доступа» — при том, что роль ни
       * при чём. Половинчатое состояние он не может ни исправить, ни понять;
       * честнее вернуть его на шаг входа, где всё начинается заново.
       *
       * Редакция — та, которую он видел: галочка недоступна, пока она не
       * совпала с серверной (`lib/legal.ts`).
       */
      if (consent) {
        try {
          await api.post('/users/me/consent', { policyVersion: LEGAL_TEXT_VERSION, adult })
          if (loc.state?.recoveryLogin === true) clearConsentOutdated()
        } catch (e) {
          saveTokens(null)
          throw e
        }
      }
      /*
       * Часовой пояс устройства — в профиль (ревью D4-04). Тихие часы и лимит
       * push сервер считает по `users.tz`, а клиент его никогда не отправлял:
       * пара во Владивостоке получала push ночью и тишину весь рабочий день.
       * Ошибка — молча: пояс не стоит того, чтобы ломать вход.
       */
      void patchMe({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone }).catch(() => undefined)
      setCode('')
      setSignedIn(true)
    } catch (e) {
      setCode('')
      setErr(explain(e))
      setBusy(false)
      return
    }
    await afterSignIn()
  }

  /* Назад с шага кода — на шаг номера; согласие при этом снимается (D1-12). */
  const back = () => {
    if (step === 0) {
      if (destination) nav(destination.path, { replace: true })
      else nav('/')
      return
    }
    setConsent(false); setAdult(false)
    setCode(''); setErr(null)
    setStep((step - 1) as 0 | 1)
  }
  /* Смена уже набранного номера снимает галочку: подпись стояла под другим
     номером. Пока номер только набирается, порядок «галочка, потом цифры»
     не наказывается — это один и тот же человек и одно действие. */
  const changePhone = (value: string) => {
    const digits = value.replace(/[^\d]/g, '').slice(0, 10)
    if (phone.length === 10 && digits !== phone) { setConsent(false); setAdult(false) }
    /* Срок из 429 относится к набранному номеру (лимиты — по номеру и паре
       номер+адрес): другой номер — другой запрос, ждать за него нечего. */
    if (step === 0 && digits !== phone) setSec(0)
    setPhone(digits)
  }
  const openJoin = () => {
    const code = (joinCodeDraft ?? '').trim().toUpperCase()
    if (code) nav(`/join/${encodeURIComponent(code)}`)
  }
  /* Вошли, но не узнали, куда идти (список свадеб не пришёл): кнопка
     повторяет только этот шаг — код из SMS уже погашен. */
  const primaryLocked = busy || (!signedIn && (!canConsent || !consent || !adult || (step === 0 ? phone.length !== 10 || sec > 0 : code.length !== 4)))

  return (
    <div className="min-h-dvh flex flex-col mx-auto w-full max-w-md">
      <div className="flex items-center px-5 pt-7">
        <button onClick={back} disabled={busy} className="press w-11 h-11 rounded-full bg-[var(--card)] flex items-center justify-center" style={{ boxShadow: 'var(--shadow)' }} aria-label={t('Назад')}>
          <ChevronLeft size={18} />
        </button>
      </div>

      {step === 2 && returnUnavailable && <PrivateReturnNotice />}
      {step === 0 && (
        <div className="flex-1 px-7 pt-10 fade-up">
          <div className="w-[72px] h-[72px] rounded-[24px] grad flex items-center justify-center text-[var(--on-grad)] text-[28px] font-serif-d" style={{ boxShadow: '0 16px 36px -12px rgba(201,138,138,.65)' }}>{t('Тт')}</div>
          <h1 className="font-serif-d text-[32px] mt-7">{t('Войти по телефону')}</h1>
          <p className="text-[15px] text-[var(--ink2)] mt-2">{t('Введите номер телефона — пришлём код из SMS')}</p>
          <p className="text-sm text-[var(--ink2)] mt-2">{t('Вы гость? Откройте ссылку от пары. Вход по SMS не нужен.')}</p>
          {destination && <p className="mt-2 text-sm text-[var(--ink)]">{t('После входа проверим доступ к открытой странице.')}</p>}
          <div className="card-s flex items-center gap-3 px-5 py-4 mt-8">
            <Smartphone size={18} className="text-[var(--rose-deep)]" />
            <span className="text-[15px] font-semibold">+7</span>
            <input type="tel" aria-label={t('Телефон')} autoComplete="tel" value={phone} onChange={e => changePhone(e.target.value)}
              inputMode="tel" placeholder="917 123-45-67" className="bg-transparent text-base min-w-0 w-full placeholder:text-[var(--soft2)]" />
          </div>
          <div className="mt-5">
            <ConsentDocuments inline checked={consent} disabled={!canConsent}
              policyVersion={versionMismatch ? null : serverVersion}
              onToggle={() => consentIsCurrent() && setConsent(value => !value)} />
          </div>
          <button
            onClick={() => consentIsCurrent() && setAdult(!adult)}
            disabled={!canConsent}
            className="press w-full flex items-start gap-3 mt-3 min-h-11 text-left disabled:opacity-60"
            role="checkbox"
            aria-checked={adult}
            aria-label={t('Мне есть 18 лет')}
          >
            <span className={cn('w-[22px] h-[22px] rounded-[7px] shrink-0 flex items-center justify-center mt-0.5 border-[1.5px]', adult ? 'grad border-transparent' : 'border-[var(--line)] bg-[var(--card)]')}>
              {adult && <Check size={13} className="text-[var(--on-grad)]" />}
            </span>
            <span className="text-sm text-[var(--ink2)] leading-relaxed">{t('Мне есть 18 лет')}</span>
          </button>
          {versionMismatch && (
            <p role="alert" className="text-[11.5px] text-[var(--rose-ink)] leading-relaxed mt-2.5">
              {t('Документы обновились. Обновите приложение — подписываться под редакцией, которой вы не видели, нельзя.')}
            </p>
          )}
          {policy.error && (
            <p role="alert" className="text-[11.5px] text-[var(--rose-ink)] leading-relaxed mt-2.5">
              {t('Не удалось проверить редакцию документов. Без неё согласие не зафиксировать.')}
              {/* Повтор — без перезагрузки экрана: до ревью 015 человек с
                  обрывом сети на этом запросе был заперт на входе. */}
              {' '}<button onClick={reloadPolicy} className="press font-semibold underline underline-offset-2">{t('Повторить')}</button>
            </p>
          )}
        </div>
      )}

      {step === 1 && (
        <div className="flex-1 px-7 pt-10 fade-up">
          <h1 className="font-serif-d text-[32px]">{t('Код из SMS')}</h1>
          <p id="otp-phone" className="text-sm text-[var(--ink2)] mt-2">{t('Отправили на +7')}{phone || '··· ···-··-··'}</p>
          <div className="mt-6">
            <label htmlFor="otp-code" className="block text-sm font-semibold">{t('Четыре цифры из SMS')}</label>
            <input ref={codeInput} id="otp-code" type="text" autoComplete="one-time-code" inputMode="numeric"
              value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 4))}
              aria-describedby="otp-phone" disabled={busy || signedIn}
              className="card-s mt-2 w-full min-h-14 px-4 text-2xl font-semibold tracking-widest" />
          </div>
          <button type="button" onClick={back} disabled={busy || signedIn}
            className="press min-h-11 mt-3 text-sm font-semibold text-[var(--rose-ink)] underline underline-offset-2 disabled:opacity-50">
            {t('Изменить номер телефона')}
          </button>
          <button type="button" onClick={() => void requestCode()} disabled={busy || signedIn || sec > 0 || !canConsent || !consent || !adult}
            className="press ml-3 min-h-11 mt-3 text-sm font-semibold text-[var(--rose-ink)] disabled:text-[var(--ink2)]">
            {sec > 0 ? `${t('Отправить код повторно · ')}${mmss(sec)}` : t('Отправить код повторно')}
          </button>
        </div>
      )}

      {step === 2 && (
        <div className="flex-1 px-7 pt-10 fade-up">
          <h1 className="font-serif-d text-[32px]">{t('Кто вы?')}</h1>
          <p className="text-[13.5px] text-[var(--soft)] mt-2 font-light">{t('Роль можно добавить второй позже')}</p>
          <div className="space-y-3 mt-8 stagger">
            <button onClick={() => nav('/quiz')} className="press w-full card p-5 flex items-center gap-4 text-left fade-up">
              <div className="w-[52px] h-[52px] rounded-[18px] bg-[var(--rose-soft)] flex items-center justify-center text-[24px]">💍</div>
              <div className="flex-1"><b className="text-[15px]">{t('Мы планируем свадьбу')}</b><p className="text-[11.5px] text-[var(--soft)] mt-0.5">{t('Конструктор, бюджет, гости, день X')}</p></div>
              <ChevronRight size={18} className="text-[var(--soft2)]" />
            </button>
            {/* Приглашённому в чужую свадьбу заводить свою незачем (D1-21):
                код из ссылки ДРУГ/КООРД/ПАРА ведёт на приём приглашения. */}
            {joinCodeDraft === null ? (
              <button onClick={() => setJoinCodeDraft('')} className="press w-full card p-5 flex items-center gap-4 text-left fade-up">
                <div className="w-[52px] h-[52px] rounded-[18px] bg-[var(--lav)] flex items-center justify-center text-[24px]">🤝</div>
                <div className="flex-1"><b className="text-[15px]">{t('У меня есть приглашение в команду')}</b><p className="text-[11.5px] text-[var(--soft)] mt-0.5">{t('Код из ссылки, которую прислала пара')}</p></div>
                <ChevronRight size={18} className="text-[var(--soft2)]" />
              </button>
            ) : (
              <div className="card p-5 fade-up">
                <b className="text-[15px]">{t('У меня есть приглашение в команду')}</b>
                <div className="card-s flex items-center gap-3 px-4 py-3 mt-3">
                  <input value={joinCodeDraft} onChange={e => setJoinCodeDraft(e.target.value)} onKeyDown={e => e.key === 'Enter' && openJoin()} autoFocus
                    placeholder="ДРУГ-7F3K" className="bg-transparent outline-none text-[15px] w-full tracking-[.12em] placeholder:text-[var(--soft2)]" />
                </div>
                <button onClick={openJoin} disabled={!joinCodeDraft.trim()} className="press w-full h-[44px] rounded-full grad text-[var(--on-grad)] font-semibold text-[13px] mt-3 disabled:opacity-40">
                  {t('Открыть приглашение')}
                </button>
              </div>
            )}
            <button onClick={() => nav('/vendor-app/profile')} className="press w-full card p-5 flex items-center gap-4 text-left fade-up">
              <div className="w-[52px] h-[52px] rounded-[18px] bg-[var(--sage-soft)] flex items-center justify-center text-[24px]">✨</div>
              <div className="flex-1"><b className="text-[15px]">{t('Я подрядчик')}</b><p className="text-[11.5px] text-[var(--soft)] mt-0.5">{t('Анкета-витрина, заявки, календарь, сделки')}</p></div>
              <ChevronRight size={18} className="text-[var(--soft2)]" />
            </button>
            <button onClick={() => nav('/invite')} className="press w-full card p-5 flex items-center gap-4 text-left fade-up">
              <div className="w-[52px] h-[52px] rounded-[18px] bg-[var(--honey)] flex items-center justify-center text-[24px]">💌</div>
              <div className="flex-1"><b className="text-[15px]">{t('Я гость')}</b><p className="text-[11.5px] text-[var(--soft)] mt-0.5">{t('У меня есть ссылка-приглашение')}</p></div>
              <ChevronRight size={18} className="text-[var(--soft2)]" />
            </button>
          </div>
        </div>
      )}

      <div className="px-7 pb-[max(28px,env(safe-area-inset-bottom))]">
        {step === 0 && !signedIn && recovery.data?.enabled && (
          <Link to="/auth/recovery" className="press mb-4 block text-center text-sm font-semibold text-[var(--rose-ink)] underline underline-offset-2">
            {t('Потеряли доступ к номеру?')}
          </Link>
        )}
        {err && step < 2 && (
          <p role="alert" className="text-[12px] text-[var(--rose-ink)] text-center mb-3 leading-relaxed">{err}</p>
        )}
        {step < 2 && (
          <button
            onClick={() => void (signedIn ? afterSignIn() : step === 0 ? requestCode() : submitCode())}
            disabled={primaryLocked}
            className={cn('press w-full h-[54px] rounded-full grad text-[var(--on-grad)] font-semibold text-[14px]', primaryLocked && 'opacity-40')}
            style={{ boxShadow: '0 16px 36px -12px rgba(201,138,138,.65)' }}
          >
            {busy ? (signedIn && destination ? t('Проверяем доступ…') : t('Секунду…')) : signedIn ? t('Продолжить') : step === 0 ? (sec > 0 ? `${t('Получить код')} · ${mmss(sec)}` : t('Получить код')) : t('Войти')}
          </button>
        )}
      </div>
    </div>
  )
}

/*
 * Центр уведомлений.
 *
 * Экран был витриной из пяти выдуманных строк: «Артём Краснов получил
 * 30 000 ₽», «Ольга и Денис Соколовы подтвердили приезд с +1», «Студия «Пион»:
 * мягкая бронь истекает через 12 часов». Ни этих людей, ни этих событий не
 * существовало, а «прочитано» копилось в `tt_notif_read` номерами строк: на
 * другом устройстве всё снова горело непрочитанным, а после перестановки строк
 * прочитанным оказывалось не то.
 *
 * Теперь список ведёт сервер. Отметка о прочтении уходит туда же, поэтому
 * второе устройство её видит.
 */
const NOTIF_LOOK: Record<string, { icon: string; tile: string }> = {
  deal: { icon: '💰', tile: 'bg-[var(--honey)]' },
  chat: { icon: '💬', tile: 'bg-[var(--rose-soft)]' },
  task: { icon: '⏳', tile: 'bg-[var(--sage-soft)]' },
  guest: { icon: '💌', tile: 'bg-[var(--lav)]' },
  system: { icon: '🔔', tile: 'bg-[var(--blue)]' },
}

const PUSH_STATUS_LABEL: Record<NotificationPush['state'], string> = {
  inbox_only: 'Только в приложении',
  queued: 'Push в очереди',
  provider_accepted: 'Принято push-сервисом, доставка не подтверждена',
  unconfirmed: 'Доставка push не подтверждена',
}

export function Notifications() {
  const { pathname } = useLocation()
  const sessionKey = useLegacySessionKey(pathname)
  return <SessionNotifications key={sessionKey} inCabinet={pathname === '/vendor-app/notifications'} />
}

function SessionNotifications({ inCabinet }: { inCabinet: boolean }) {
  const capture = useLegacyActionScope('notifications')
  const q = useApi(() => getNotifications(capture()), [capture])
  const items = q.data ?? []
  /*
   * Роль решает ответ сервера, а не отсутствие свадьбы (ERR-0278/R-278):
   * подрядчик без своей заявки и пара до квиза (или ещё не дождавшаяся
   * /weddings) выглядели бы одинаково по `!weddingId`, а маршруты
   * уведомлений у них разные — сделка подрядчика открывала бронь пары.
   * Проба анкеты уже стоит у карточек подрядчика (Search.tsx, VendorApp.tsx)
   * — тот же вызов, один раз на экран, а не на каждую строку списка.
   *
   * 404 — единственный ответ контракта (TR-1 §7 FL-8 (c)) за «не подрядчик»:
   * любой другой отказ (403/5xx/сеть) — не факт «не подрядчик», а
   * неизвестность, и `catch` её не проглатывает (fix round 1, G5-S3-1/
   * G6-S3-1) — `ready(vendorProbe)` ниже держит маршрут за уведомлением,
   * пока ответ не пришёл, вместо того чтобы читать «висит» как «пара».
   */
  const vendorProbe = useApi(() => getVendorProfile(capture()).catch(e => {
    if (e instanceof ApiError && e.status === 404) return null
    throw e
  }), [capture])
  const isVendor = !!vendorProbe.data
  const { reload: reloadInbox } = q
  const { reload: reloadRole } = vendorProbe
  const refreshInbox = useCallback(() => { reloadInbox(); reloadRole() }, [reloadInbox, reloadRole])
  const online = useProgramOnline(inCabinet ? reloadInbox : refreshInbox, !inCabinet)
  const roleReady = ready(vendorProbe) && !vendorProbe.refreshing
  const { region: inboxRegion, row: inboxRow, open: openInbox } = useVendorReturn(inCabinet ? 'inbox' : 'pair-inbox',
    online && ready(q) && !q.refreshing && (inCabinet || roleReady))
  // Прямая карточка и меню проверяют права самостоятельно. Обычные ссылки зависят от роли.
  const allowed = (to: string | null) => !!to && (roleReady || isExplicitDealNotice(to)
    || !!cateringNoticeWedding(to) || to === unscopedCateringNoticePath)
  const waitingForRole = !roleReady && items.some(n => {
    const to = notificationRoute(n.link, { vendor: inCabinet }) ?? notificationRoute(n.link)
    return to && !allowed(to)
  })
  /* Отметка уже ушла на сервер, но список перечитывается не мгновенно.
     Держим её здесь, чтобы точка гасла под пальцем, а не через круг. */
  const [readNow, setReadNow] = useState<string[]>([])
  const [markErr, setMarkErr] = useState<string | null>(null)
  const isRead = (n: { id?: string; read?: boolean }) => !!n.read || readNow.includes(n.id ?? '')

  const openNotice = (id: string | undefined, to: string | null) => {
    const origin = capture()
    if (!origin.isCurrent()) return
    if (online && navigator.onLine && id && !readNow.includes(id)) {
      setMarkErr(null)
      setReadNow(r => [...r, id])
      void markNotificationRead(id, origin).catch(e => {
        if (!origin.isCurrent()) return
        setReadNow(r => r.filter(x => x !== id))
        setMarkErr(explainError(e))
      })
    }
    if (to && allowed(to)) openInbox(id, to)
  }

  /* «Прочитать все» — один запрос `POST /notifications/read-all` (план
     миграции §2.3; до сверки планов 2026-09-18 список обходился поштучно, и
     обрыв посередине оставлял половину непрочитанной).

     Отказ — точки возвращаются и причина называется: до ревью 015
     `catch(() => undefined)` глотал отказ, точки гасли навсегда, а на сервере
     уведомления оставались непрочитанными (FA3). */
  const [marking, setMarking] = useState(false)
  const markAll = () => {
    const rest = items.filter(n => !isRead(n)).map(n => n.id).filter((x): x is string => !!x)
    const origin = capture()
    if (!online || !navigator.onLine || !rest.length || marking || !origin.isCurrent()) return
    setMarkErr(null)
    setMarking(true)
    setReadNow(r => [...r, ...rest])
    void markAllNotificationsRead(origin)
      .then(() => { if (origin.isCurrent()) q.reload() })
      .catch(e => {
        if (!origin.isCurrent()) return
        setReadNow(r => r.filter(id => !rest.includes(id)))
        setMarkErr(explainError(e))
      })
      .finally(() => { if (origin.isCurrent()) setMarking(false) })
  }

  /* Время снимается один раз при монтировании: конструктор даты без аргументов
     в теле компонента — то же нарушение чистоты рендера, что и `Date.now()`
     (D4-22); линт ловит только второе. */
  const [today] = useState(() => new Date().toDateString())
  const isToday = (iso?: string) => !!iso && new Date(iso).toDateString() === today
  const when = (iso?: string) => {
    if (!iso) return ''
    const d = new Date(iso)
    const locale = getI18nLang() === 'en' ? 'en-GB' : 'ru-RU'
    return isToday(iso)
      ? d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString(locale, { day: 'numeric', month: 'short' })
  }

  const groups: [string, typeof items][] = [
    [t('Сегодня'), items.filter(n => isToday(n.createdAt))],
    [t('Ранее'), items.filter(n => !isToday(n.createdAt))],
  ]
  const unread = items.filter(n => !isRead(n)).length
  return (
    <div ref={inboxRegion} tabIndex={-1} className="pb-28">
      <TopBar back fallback={inCabinet ? '/vendor-app' : undefined} title={t('Уведомления')} right={unread > 0 || marking ? (
        <button type="button" onClick={markAll} aria-disabled={marking || !online} className="press min-h-11 px-2 text-sm font-bold text-[var(--rose-deep)] aria-disabled:opacity-50">{t('Прочитать все')}</button>
      ) : undefined} />
      <AsyncState q={q} />
      {!online && <p role="status" className="px-6 mt-3 text-[12px]">{t('Нет связи с сервером')}</p>}
      {waitingForRole && online && <div className="px-5 mt-3 text-sm text-[var(--ink2)]">
        {vendorProbe.loading || vendorProbe.refreshing ? <p role="status">{t('Проверяем, какие разделы вам доступны…')}</p>
          : <><p>{t('Для перехода по части уведомлений нужно проверить доступ.')}</p>
            <AsyncState q={vendorProbe} forbiddenText={vendorProbe.forbiddenText} /></>}
      </div>}
      {markErr && <p role="alert" className="text-[11.5px] text-[var(--rose-ink)] leading-relaxed px-6 mt-3">{markErr}</p>}
      {ready(q) && !items.length && (
        <p className="text-[12px] text-[var(--soft)] text-center py-10 px-8 leading-relaxed">{t('Пока тихо. Здесь появятся новости по сделкам, задачам и гостям.')}</p>
      )}
      {groups.filter(([, list]) => list.length > 0).map(([label, list]) => (
        <div key={label}>
          <div className="px-5 mt-3">
            <h2 className="px-1 text-sm font-semibold text-[var(--ink2)]">{label}</h2>
          </div>
          <div className="px-5 mt-2 space-y-2.5 stagger">
            {list.map(n => {
              const look = NOTIF_LOOK[n.kind ?? 'system'] ?? NOTIF_LOOK.system!
              /* Постоянные серверные строки переводим на устройстве. Текст
                 чата — слова человека, его переводить нельзя (019, FR-017). */
              const title = n.kind === 'chat' ? n.title : t(n.title ?? '')
              const body = n.kind === 'chat' ? n.body : t(n.body ?? '')
              /* Сервер называет место смыслом (`/guests`, `/deal/{id}`), а
                 не маршрутом приложения — переводим. Незнакомое место никуда
                 не ведёт: уведомление просто отмечается прочитанным. */
              const to = notificationRoute(n.link, { vendor: isVendor })
              const canOpen = allowed(to)
              const pushLabel = n.push?.confirmedDeliveryAt ? 'Доставка push подтверждена'
                : n.push && PUSH_STATUS_LABEL[n.push.state]
              return (
                <button key={n.id} type="button" ref={button => inboxRow(n.id, button)} onClick={() => openNotice(n.id, to)} className="press w-full card-s p-4 flex gap-3 fade-up relative text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose)]">
                  {!isRead(n) && <span aria-hidden="true" className="absolute top-4 right-4 w-2 h-2 rounded-full bg-[var(--rose)]" />}
                  <Tile icon={look.icon} tile={look.tile} size={42} />
                  <div className="min-w-0">
                    <b className="text-[13px]">{title}</b>
                    <p className="text-[11.5px] text-[var(--soft)] leading-relaxed mt-0.5 pr-4">{body}</p>
                    <span className="text-[10px] text-[var(--soft2)]">{when(n.createdAt)}</span>
                    {pushLabel && <p className="mt-0.5 text-[10px] text-[var(--soft)]">{t(pushLabel)}</p>}
                    {canOpen && <span className="mt-2 flex items-center gap-1 text-sm font-semibold text-[var(--rose-ink)]">
                      {to === '/vendor-app/deals' ? t('Открыть сделки') : to?.startsWith('/vendor-app/deals/') ? t('Открыть заказ') : t('Открыть')}
                      <ChevronRight aria-hidden="true" size={16} />
                    </span>}
                    <span className={inCabinet ? 'sr-only' : 'mt-1 block text-xs text-[var(--ink2)]'}>{isRead(n) ? t('Прочитано') : t('Не прочитано')}</span>
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}

/* Тумблер настроек. Объявлен на уровне модуля: компонент, созданный внутри
   рендера, — новый тип на каждой перерисовке, из-за чего React размонтирует и
   монтирует поддерево заново (теряется фокус в полях, срываются анимации). */
function Row({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between py-3.5 border-b border-[var(--track)] last:border-none">
      <span className="text-[13px] font-medium">{label}</span>
      <button type="button" role="switch" aria-checked={value} onClick={() => onChange(!value)} className="w-[46px] min-h-[44px] shrink-0 flex items-center justify-center rounded-full" aria-label={label}>
        <span aria-hidden="true" className={cn('block w-[46px] h-[27px] rounded-full transition-colors relative', value ? 'grad' : 'bg-[var(--track)]')}>
          <span className={cn('absolute top-[3px] w-[21px] h-[21px] rounded-full bg-[var(--card)] shadow transition-all', value ? 'left-[22px]' : 'left-[3px]')} />
        </span>
      </button>
    </div>
  )
}

/*
 * Настройки.
 *
 * Экран был устройством в себе: имя «Алина Валеева», телефон
 * «+7 917 ···-45-67», два устройства «iPhone · Safari» и «Android · Chrome ·
 * 2 дня назад», а тумблеры push и тихих часов копились в `tt_settings`. Push
 * рассылает сервер по СВОИМ настройкам — выключенный на телефоне канал
 * продолжал звонить, а «Завершить» у чужого устройства просто убирало строку
 * с экрана.
 *
 * Теперь всё это профиль (`/users/me`) и сессии (`/users/me/sessions`).
 * Устройство помнит только тему и язык интерфейса — это и правда его дело.
 */
/*
 * Push на это устройство.
 *
 * Отдельно от видов уведомлений: те — про сервер (какие новости писать),
 * это — про браузер (разрешение и подписка). Состояние берётся у самого
 * браузера, а не хранится: подписка могла исчезнуть с очисткой данных сайта.
 */
/**
 * Адрес подписки этого устройства — его знает только браузер. По нему сервер
 * помечает строку списка как `mine`; нет воркера или подписки — null, и
 * «это устройство» экран не называет.
 */
async function thisDeviceEndpoint(): Promise<string | null> {
  if (!pushSupported()) return null
  try {
    const reg = await navigator.serviceWorker.getRegistration()
    const sub = await reg?.pushManager.getSubscription()
    return sub?.endpoint ?? null
  } catch { return null }
}

/** Дата подписки словами; пусто — сервер её не прислал. */
function subscribedSince(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'short' })
}

/** `top` — рисовать ли верхнюю границу: её нет, когда строка в карточке первая. */
type SettingsOrigin = { assertOrigin: () => void; isOriginCurrent: () => boolean }
/** Local dismissal of an inline confirmation; never performs the confirmed action. */
function useInlineConfirmCancel(open: boolean, busy: boolean, close: () => void) {
  const trigger = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const restore = useRef(false)
  useLayoutEffect(() => {
    if (open) cancel.current?.focus()
    else if (restore.current) {
      restore.current = false
      trigger.current?.focus()
    }
  }, [open])
  const dismiss = () => {
    if (busy) return
    restore.current = true
    close()
  }
  return { trigger, cancel, dismiss }
}

function DevicePushRow({ top = true, inbox, assertOrigin, isOriginCurrent }: { top?: boolean; inbox: string } & SettingsOrigin) {
  const [state, setState] = useState<DevicePushState | 'loading'>('loading')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const channels = useApi(async () => pushSupported() ? getNotificationChannels(assertOrigin) : null, [assertOrigin])
  const webPush = channels.data?.webPush
  const key = !channels.refreshing && webPush?.state === 'configured' ? webPush.applicationServerKey : null
  useEffect(() => {
    let alive = true
    void devicePushState().then(s => { if (alive) setState(s) }).catch(() => { if (alive) setState('unsupported') })
    return () => { alive = false }
  }, [])
  /*
   * На каких устройствах push включён — с сервера (`GET /users/me/push-subscriptions`,
   * контракт v0.29.0): хост push-службы, дата и «это устройство». До фичи 005
   * человек видел только тумблер этого браузера и не знал, что ноутбук в
   * офисе продолжает получать push. Снять чужую по одной нельзя — её адрес
   * знает только то устройство (D4-10); «снять на всех» — `DELETE` без параметра.
   */
  const list = useApi(() => thisDeviceEndpoint().then(endpoint => { assertOrigin(); return getPushSubscriptions(endpoint, { assertCurrent: assertOrigin }) }), [])
  const [confirmAll, setConfirmAll] = useState(false)
  const cancelAllConfirmation = useInlineConfirmCancel(confirmAll, busy, () => setConfirmAll(false))
  const toggle = () => void (async () => {
    if (!isOriginCurrent() || busy) return
    setBusy(true)
    setErr(null)
    try {
      if (state === 'on' || state === 'unverified') {
        await disableDevicePush({ confirmServerFirst: true, onConfirmed: () => { if (isOriginCurrent()) { setState('off'); list.reload() } } })
      } else if (key) { await enableDevicePush(key); if (isOriginCurrent()) { setState('on'); list.reload() } }
    } catch (e) {
      if (!isOriginCurrent()) return
      if (e instanceof ApiError && (e.code === 'push_not_configured' || e.code === 'push_configuration_changed')) channels.reload()
      setErr(e instanceof ApiError ? explainError(e) : e instanceof Error ? e.message : t('Что-то пошло не так'))
    } finally { if (isOriginCurrent()) setBusy(false) }
  })()
  /* Сохраняем исходную подписку до ответа сервера; старое действие
     не снимает подписку нового аккаунта или заменившего её устройства. */
  const removeAll = () => void (async () => {
    if (!isOriginCurrent() || busy) return
    setBusy(true)
    setErr(null)
    try {
      await disableAllDevicePush(() => {
        if (!isOriginCurrent()) return
        if (state === 'on' || state === 'unverified') setState('off')
        list.reload()
      })
    } catch (e) { if (isOriginCurrent()) setErr(e instanceof ApiError ? explainError(e) : e instanceof Error ? e.message : t('Что-то пошло не так')) } finally {
      if (isOriginCurrent()) {
        setBusy(false)
        // Подтверждение снимается и при отказе — следующий тап снова спрашивает (ревью 015, FA5).
        setConfirmAll(false)
      }
    }
  })()
  const text = state === 'loading' ? t('Загружаем…')
    : state === 'unsupported' ? t('Этот браузер не умеет push — уведомления остаются в приложении')
    : state === 'denied' ? t('Уведомления запрещены в настройках браузера')
    : channels.loading || channels.refreshing ? t('Загружаем…')
    : channels.error || channels.forbidden || !webPush ? t('Не удалось проверить доступность Web Push. Уведомления доступны в приложении.')
    : webPush.state === 'unavailable' ? t(webPush.reason === 'invalid_configuration'
      ? 'Настройки Web Push требуют исправления. Уведомления доступны в приложении.'
      : 'Push появится, когда будут подключены ключи Web Push — уведомления пока в приложении')
    : state === 'on' ? t('Push включён на этом устройстве')
    /* Подписка в браузере есть, а привязана ли она к этому аккаунту, сервер не
       сообщает (ревью D4-06): на общем устройстве она может быть чужой. */
    : state === 'unverified' ? t('В браузере подписка есть, но привязана ли она к вашему аккаунту, проверить нельзя. Чтобы push точно приходили сюда, выключите и включите заново.')
    : t('Push на этом устройстве выключен')
  const canToggle = state === 'on' || state === 'unverified' || (state === 'off' && Boolean(key))
  const looksOn = state === 'on' || state === 'unverified'
  const showInbox = inbox === '/notifications' || state === 'unsupported' || state === 'denied' || (!channels.loading && !channels.refreshing && !key)
  return (
    <div className={cn('py-3.5', top && 'border-t border-[var(--track)]')}>
      <div className="flex items-center gap-3">
        <Smartphone size={16} className="text-[var(--ink2)]" />
        <span className="flex-1 text-[13px] font-medium">{t('Push на этом устройстве')}</span>
        {canToggle && (
          <button type="button" disabled={busy} onClick={toggle} className={cn('w-[46px] h-[27px] rounded-full transition-colors relative disabled:opacity-50', looksOn ? 'grad' : 'bg-[var(--track)]')} aria-label={t('Push на этом устройстве')} aria-pressed={state === 'unverified' ? 'mixed' : looksOn}>
            <span className={cn('absolute top-[3px] w-[21px] h-[21px] rounded-full bg-[var(--card)] shadow transition-all', looksOn ? 'left-[22px]' : 'left-[3px]')} />
          </button>
        )}
      </div>
      <p className="text-[10.5px] text-[var(--soft)] mt-1">{text}</p>
      {showInbox && <Link to={inbox} className="text-[10.5px] underline text-[var(--rose-deep)]">{t('Открыть уведомления')}</Link>}
      {channels.error && state !== 'unsupported' && (
        <button type="button" onClick={channels.reload} className="press text-[10.5px] font-bold text-[var(--rose-deep)] mt-1">
          {t('Проверить Web Push снова')}
        </button>
      )}
      {err && <p role="alert" className="text-[11px] text-[var(--rose-ink)] mt-1">{err}</p>}
      <AsyncState q={list} />
      {ready(list) && (
        <div className="mt-2">
          {(list.data ?? []).length ? (list.data ?? []).map(sub => (
            <div key={sub.id} className="flex items-center gap-2 py-1.5 text-[11px]">
              <MonitorSmartphone size={13} className="text-[var(--ink2)] shrink-0" />
              <span className="flex-1 min-w-0 truncate">{sub.endpointHost ?? t('Неизвестное устройство')}</span>
              {sub.mine && <span className="text-[9.5px] font-bold text-[var(--sage-deep)] shrink-0">{t('это устройство')}</span>}
              <span className="text-[10px] text-[var(--soft)] shrink-0">{subscribedSince(sub.createdAt)}</span>
            </div>
          )) : <p className="text-[10.5px] text-[var(--soft)]">{t('Push не включён ни на одном устройстве')}</p>}
          {!!(list.data ?? []).length && (
            <>
              <button ref={cancelAllConfirmation.trigger} type="button" disabled={busy} onClick={() => (confirmAll ? removeAll() : setConfirmAll(true))} className="press min-h-11 text-[10.5px] font-bold text-[var(--rose-deep)] mt-1 disabled:opacity-50">
                {confirmAll ? t('Снять на всех устройствах?') : t('Снять push на всех устройствах')}
              </button>
              {confirmAll && <button ref={cancelAllConfirmation.cancel} type="button" disabled={busy} onClick={cancelAllConfirmation.dismiss}
                aria-label={`${t('Отмена')} · ${t('Снять push на всех устройствах')}`}
                className="press block w-full min-h-11 text-[12px] font-semibold text-[var(--ink2)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">{t('Отмена')}</button>}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/*
 * Режим подрядчика (`vendor`, фича 007): тот же экран по адресу
 * `/vendor-app/settings`. Тема, язык, push на устройстве и подписки, сессии,
 * выход и удаление аккаунта — общие для обеих ролей. Блоки свадьбы — город,
 * отмена, всё, что читает `weddingId`, — скрыты: подрядчик может быть и парой,
 * но в кабинете он подрядчик. Виды уведомлений «сообщения» и «сделки» и тихие
 * часы — обеим ролям (фича 014, A4): подрядчику приходят те же `chat` и `deal`,
 * и те же `notification_prefs` их держат; «дедлайны задач» — про чек-лист пары,
 * подрядчику не показываются. Своё в кабинете — строка «Посмотреть анкету
 * глазами пары». Выход только с этого устройства — тоже обеим (A5): раньше у
 * пары была лишь кнопка «со всех устройств», и уйти с чужого ноутбука, не
 * выкинув свой телефон, было нечем.
 */
export function Settings({ vendor = false }: { vendor?: boolean }) {
  const nav = useNavigate()
  const [retired, setRetired] = useState(false)
  const origin = useRef<ReturnType<typeof beginLocalSessionAction> | null>(null)
  const assertOrigin = useCallback(() => {
    if (!origin.current) throw new Error(t(SESSION_EXPIRED))
    origin.current.assertCurrent()
  }, [])
  const isOriginCurrent = useCallback(() => { try { assertOrigin(); return true } catch { return false } }, [assertOrigin])
  useLayoutEffect(() => {
    if (retired) return
    const action = beginLocalSessionAction(); origin.current = action
    const changed = onSessionChanged(() => setRetired(true)), expired = onSessionExpired(() => setRetired(true))
    return () => { origin.current = null; action.close(); changed(); expired() }
  }, [retired])
  // The old origin is never rebound to B, including observed A→B→A.
  if (retired) return <div className="pb-28"><TopBar back title={t('Настройки')} /><p role="alert" className="px-5 mt-6 text-[13px] text-[var(--soft)]">{t('Доступ и данные требуют нового чтения')}</p><button className="press mx-5 mt-4 px-5 py-3 rounded-full grad text-[var(--on-grad)]" onClick={() => nav('/auth')}>{t('Войти')}</button></div>
  return <SessionSettings vendor={vendor} assertOrigin={assertOrigin} isOriginCurrent={isOriginCurrent} />
}

function SessionSettings({ vendor, assertOrigin, isOriginCurrent }: { vendor: boolean } & SettingsOrigin) {
  const nav = useNavigate()
  const { hash } = useLocation()
  const removalNoticeId = useId()
  const archiveNoticeId = useId()
  const sessionLabelId = useId()
  useEffect(() => {
    if (vendor || !['#profile', '#notifications', '#devices'].includes(hash)) return
    const frame = requestAnimationFrame(() => {
      const heading = document.getElementById(hash.slice(1))
      heading?.focus({ preventScroll: true })
      heading?.scrollIntoView?.({ block: 'start' })
    })
    return () => cancelAnimationFrame(frame)
  }, [hash, vendor])
  const options = { assertCurrent: assertOrigin }
  const me = useApi(() => getMe(options), [])
  const sessions = useApi(() => getSessions(options), [])
  const recovery = useApi(() => api.get('/auth/recovery/availability', { auth: false }), [])
  /* Своя анкета — только в кабинете и только ради ссылки «глазами пары»:
     404 здесь — «анкеты ещё нет», ссылки не будет; остальные отказы тоже
     не роняют настройки — они не про анкету. */
  const profile = useApi(
    () => (vendor ? getVendorProfile(options).catch(() => null) : Promise.resolve(null)),
    [vendor],
  )
  const vendorReturn = useVendorReturn('vendor-settings', vendor && ready(me) && !me.refreshing && !profile.loading && !profile.refreshing)
  const rememberVendorLink = (event: MouseEvent<HTMLAnchorElement>, id: string) => {
    if (vendor && !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey) {
      vendorReturn.remember(id)
    }
  }
  const [leavingHere, setLeavingHere] = useState(false)
  /* Тумблер отзывается сразу, запрос уходит следом: ждать круга до сервера,
     чтобы переключатель сдвинулся, — это не отзывчиво. Отказ возвращает
     прежнее значение и называет причину. */
  const [draft, setDraft] = useState<Profile | null>(null)
  const prof = draft ?? me.data ?? null
  const [saveErr, setSaveErr] = useState<string | null>(null)

  const save = (patch: ProfilePatch, optimistic: (p: Profile) => Profile) => {
    if (!prof || !isOriginCurrent()) return
    const before = prof
    setDraft(optimistic(prof))
    setSaveErr(null)
    void patchMe(patch, options)
      .then(fresh => { if (fresh && isOriginCurrent()) setDraft(fresh) })
      .catch(e => { if (isOriginCurrent()) { setDraft(before); setSaveErr(explainError(e)) } })
  }

  /* Сервер отдаёт каналы по отдельности и может не прислать ни одного —
     до первой правки строки в `notification_prefs` нет. Умолчание там
     `true`, и здесь оно должно совпадать, иначе тумблер покажет
     выключенным то, что на сервере включено. */
  const push = {
    tasks: prof?.push?.tasks ?? true,
    chats: prof?.push?.chats ?? true,
    deals: prof?.push?.deals ?? true,
    tips: prof?.push?.tips ?? true,
  }
  const setPush = (key: 'tasks' | 'chats' | 'deals' | 'tips', v: boolean) =>
    save({ push: { [key]: v } }, p => ({ ...p, push: { ...p.push, [key]: v } }))

  /* Тихие часы выключаются пустым окном: сервер считает `22:00–22:00`
     отсутствием тишины (`deliverAfter`). Отдельного «выключено» в контракте
     нет, и придумывать его на клиенте нельзя. */
  const quiet = (prof?.quietHours?.from ?? '22:00') !== (prof?.quietHours?.to ?? '09:00')
  const setQuiet = (v: boolean) => {
    const hours = v ? { from: '22:00', to: '09:00' } : { from: '22:00', to: '22:00' }
    save({ quietHours: hours }, p => ({ ...p, quietHours: hours }))
  }

  const name = prof?.name ?? ''
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const editName = nameDraft !== null
  const nameFocus = useInlineFormFocus(editName)
  const cancelName = () => setNameDraft(null)
  const commitName = () => {
    const v = (nameDraft ?? '').trim()
    setNameDraft(null)
    if (!v || v === name) return
    save({ name: v }, p => ({ ...p, name: v }))
  }
  const [confirmDelete, setConfirmDelete] = useState(false)

  /*
   * Выход и удаление идут на сервер, а не чистят хранилище.
   *
   * `localStorage.clear()` убирает следы в этом браузере и ничего не делает с
   * сессией: украденный refresh продолжает работать, а «выйти со всех
   * устройств» не выполняет своего обещания. Локальное состояние чистим после
   * ответа сервера — если запрос не прошёл, человек остаётся там, где был,
   * и видит причину.
   *
   * Сам выход — `signOutEverywhere()` в `lib/api/auth.ts`: он общий с
   * «Выйти из аккаунта» на экране «Мы» (D1-20/D4-05) и снимает push этого
   * устройства до очистки токенов (D4-06).
   *
   * После очистки устройства — память стора (RF-01): переход на вход не
   * перезагружает страницу, и свадьба с мозаикой жила в памяти дальше — её
   * открывал «Назад» без токена. То же у удаления и отзыва согласия ниже.
   */
  const { forgetSession } = useStore()
  /* Отказ сервера по делу (4xx) — словами под кнопками, токены на месте:
     выход не состоялся, и делать вид, что состоялся, нельзя (ревью 015, FA2).
     Сервер не ответил — `signOut*` уходит сам, см. `lib/api/auth.ts`. */
  const [signOutErr, setSignOutErr] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const signOut = async () => {
    if (leaving || !isOriginCurrent()) return
    setLeaving(true)
    setSignOutErr(null)
    try {
      await signOutEverywhere(options)
    } catch (e) {
      if (!isOriginCurrent()) return
      setSignOutErr(explainError(e))
      setLeaving(false)
      return
    }
    // The helper intentionally cleared A. A new login before this continuation
    // owns its own tokens and navigation; do not clear its store.
    if (isAuthorized()) return
    forgetSession()
    nav('/auth')
  }
  /* «Выйти» в кабинете — только это устройство: гасится своя сессия по
     идентификатору из списка (ERR-0233), чужие остаются. */
  const signOutThisDevice = async () => {
    if (leavingHere || !isOriginCurrent()) return
    setLeavingHere(true)
    setSignOutErr(null)
    try {
      await signOutHere(options)
    } catch (e) {
      if (!isOriginCurrent()) return
      setSignOutErr(explainError(e))
      setLeavingHere(false)
      return
    }
    if (isAuthorized()) return
    forgetSession()
    nav('/auth')
  }

  const removalPending = useRef(false)
  const [removing, setRemoving] = useState<'delete' | 'withdraw' | null>(null)
  const [deleteErr, setDeleteErr] = useState<string | null>(null)
  /* 409 `active_deals`: удаление держат сделки, а отзыв согласия их не
     проверяет — предлагаем его (D1-23). */
  const [offerWithdraw, setOfferWithdraw] = useState(false)
  const deleteAccount = async () => {
    if (removalPending.current || !isOriginCurrent()) return
    removalPending.current = true
    setRemoving('delete')
    setDeleteErr(null)
    try {
      await api.delete('/users/me', options)
      assertOrigin()
    } catch (e) {
      if (!isOriginCurrent()) return
      /* Не удалили на сервере — не делаем вид, что удалили: данные остаются,
         а причина показывается словами сервера. Молчащий catch здесь прятал
         409 `active_deals` («сначала завершите сделки») — кнопка выглядела
         сломанной (R-128). */
      setDeleteErr(
        e instanceof ApiError
          ? (e.isDown ? t('Сервер недоступен. Попробуйте позже') : e.message)
          : t('Что-то пошло не так'),
      )
      if (e instanceof ApiError && e.status === 409) setOfferWithdraw(true)
      // Подтверждение снимается: второй тап должен снова спросить, а не стереть по инерции (ревью 015, FA5).
      setConfirmDelete(false)
      removalPending.current = false
      setRemoving(null)
      return
    }
    /* Аккаунт помечен удалённым, сессии погашены — подписка push этого
       устройства не должна пережить его (тот же случай, что D4-06). */
    await disableDevicePush().catch(() => undefined)
    if (!isOriginCurrent()) return
    forgetLocally()
    forgetSession()
    nav('/')
  }

  /*
   * Отзыв согласия (D1-23). Политика обещает «отозвать можно в любой момент —
   * это то же действие, что удаление аккаунта», а в приложении пути к
   * `DELETE /users/me/consent` не было: человек с забронированным фотографом
   * упирался в 409 удаления и отозвать согласие не мог. Два шага одной
   * кнопкой, как у удаления; второй называет, что именно сделает сервер.
   */
  const [confirmWithdraw, setConfirmWithdraw] = useState(false)
  const [withdrawErr, setWithdrawErr] = useState<string | null>(null)
  const withdraw = async () => {
    if (removalPending.current || !isOriginCurrent()) return
    removalPending.current = true
    setRemoving('withdraw')
    setWithdrawErr(null)
    try {
      await withdrawConsent(options)
      assertOrigin()
    } catch (e) {
      if (!isOriginCurrent()) return
      setWithdrawErr(explainError(e))
      setConfirmWithdraw(false)
      removalPending.current = false
      setRemoving(null)
      return
    }
    await disableDevicePush().catch(() => undefined)
    if (!isOriginCurrent()) return
    forgetLocally()
    forgetSession()
    nav('/auth')
  }

  /* Отказ завершения чужой сессии — словами под списком (D1-18): раньше
     `then` без `catch` молчал, и строка оставалась как ни в чём не бывало. */
  const [sessionErr, setSessionErr] = useState<string | null>(null)
  const endOther = (id: string) => {
    if (!isOriginCurrent()) return
    setSessionErr(null)
    void endSession(id, options).then(() => { if (isOriginCurrent()) sessions.reload() }).catch((e: unknown) => { if (isOriginCurrent()) setSessionErr(explainError(e)) })
  }
  const [cityPick, setCityPick] = useState(false)
  const { weddingId, setWeddingId, city, cityRegion, setCity, theme, setTheme, lang, setLang } = useStore()

  /*
   * Отмена свадьбы (фича 003).
   *
   * Кнопка только у пары. Роль берём из `members` свадьбы, а не из наличия
   * идентификатора: он есть и у помощника, которого позвали в проект, а
   * отменять чужую свадьбу ему нечем. Пока роль не пришла, блока нет вовсе:
   * показать «Отменить свадьбу» до ответа сервера значит предложить действие,
   * права на которое ещё не известны.
   *
   * Два шага на одной кнопке — как у удаления аккаунта ниже: второе нажатие
   * называет цену вслух. Но второй шаг не всегда подтверждение: если отмену
   * уже запросил партнёр, сервер ИСПОЛНИТ её сразу, и человек должен знать
   * это до нажатия (FR-002).
   */
  /* В кабинете свадьбу не читаем вовсе: блока отмены там нет, и запрос о
     чужой для этого экрана роли был бы холостым. */
  const wedding = useApi(() => (weddingId && !vendor ? getWedding(weddingId, options) : Promise.resolve(null)), [weddingId, vendor])
  const iAmCouple = !vendor && !!prof?.id && wedding.data?.members?.some(m => m.user?.id === prof.id && m.role === 'couple')
  const archiveRetentionDays = wedding.data?.archiveRetentionDays
  const requestedBy = wedding.data?.cancelRequestedBy ?? null
  /* Свой же запрос предупреждением не считается: человек и так помнит, что
     нажимал. Предупреждение — только про партнёра. */
  const partnerAsked = !!requestedBy && !!prof?.id && requestedBy !== prof.id
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [cancelBusy, setCancelBusy] = useState(false)
  const cancelWeddingConfirmation = useInlineConfirmCancel(confirmCancel, cancelBusy, () => setConfirmCancel(false))
  const cancelDeleteConfirmation = useInlineConfirmCancel(confirmDelete, removing !== null, () => setConfirmDelete(false))
  const cancelWithdrawConfirmation = useInlineConfirmCancel(confirmWithdraw, removing !== null, () => setConfirmWithdraw(false))
  const [cancelErr, setCancelErr] = useState<string | null>(null)
  /* Чем кончился запрос: ждём второго партнёра или свадьбы больше нет. */
  const [cancelDone, setCancelDone] = useState<'waiting' | 'cancelled' | null>(null)

  const cancelOurWedding = async () => {
    if (!weddingId || cancelBusy || !isOriginCurrent()) return
    setCancelBusy(true)
    setCancelErr(null)
    try {
      const res = await cancelWedding(weddingId)
      assertOrigin()
      if (res?.state === 'cancelled') {
        /* Свадьбы больше нет — телефон забывает её сразу. Иначе каждый экран
           до следующего запуска получает «не найдено» по идентификатору,
           которого на сервере уже нет (FR-004). */
        setWeddingId(null)
        setCancelDone('cancelled')
      } else {
        /* `confirmation_required`: свадьба на месте, ждём второго. */
        setCancelDone('waiting')
        setConfirmCancel(false)
      }
    } catch (e) {
      if (!isOriginCurrent()) return
      /* Отказ сервера — его словами: 403 «не пара» и лежащий сервер читаются
         по-разному, а свадьба в обоих случаях остаётся. */
      setCancelErr(explainError(e))
      /* И шаг подтверждения начинается заново. Взведённая кнопка рядом с
         сообщением об отказе — необратимое действие, оставленное под пальцем:
         человек читает ошибку, жмёт туда же «ещё раз» — и при удачном ответе
         свадьбы нет, а второго предупреждения он не видел. */
      setConfirmCancel(false)
    } finally {
      if (isOriginCurrent()) setCancelBusy(false)
    }
  }
  return (
    <div className="pb-28">
      <TopBar back title={t('Настройки')} sub={vendor ? t('Кабинет подрядчика') : undefined} fallback={vendor ? '/vendor-app' : '/us'} />
      <div ref={vendor ? vendorReturn.region : undefined} tabIndex={vendor ? -1 : undefined} className="px-5 mt-3 space-y-3.5">
        <Link to="/delegated-tasks" ref={vendor ? node => vendorReturn.row('delegated-tasks', node) : undefined}
          onClick={event => rememberVendorLink(event, 'delegated-tasks')} className="press card flex items-center justify-between gap-3 px-4 py-3.5 text-sm font-semibold">
          {t(vendor ? 'Поручения организатора свадьбы' : 'Мои поручения')}
          <ChevronRight size={16} className="text-[var(--soft)]" />
        </Link>
        <Link to="/staff-duties" ref={vendor ? node => vendorReturn.row('staff-duties', node) : undefined}
          onClick={event => rememberVendorLink(event, 'staff-duties')} className="press card flex items-center justify-between gap-3 px-4 py-3.5 text-sm font-semibold">
          {t(vendor ? 'Назначения от компании' : 'Мои рабочие назначения')}
          <ChevronRight size={16} className="text-[var(--soft)]" />
        </Link>
        {/* Своя анкета так, как её откроет пара, — и неопубликованной тоже:
            владельца сервер пускает (контракт v0.30.1). Без анкеты строки нет. */}
        {vendor && ready(profile) && !profile.refreshing && profile.data?.id && (
          <button ref={node => vendorReturn.row('profile', node)} type="button" onClick={() => vendorReturn.open('profile', `/vendor/${profile.data?.id ?? ''}`)} className="press w-full card px-4 py-3.5 flex items-center gap-3 text-left">
            <Eye size={16} className="text-[var(--rose-deep)]" />
            <span className="flex-1 text-[13px] font-medium">{t('Посмотреть анкету глазами пары')}</span>
            <ChevronRight size={16} className="text-[var(--soft)]" />
          </button>
        )}
        <div className="card px-4 py-1.5">
          <h2 className="pt-2 text-sm font-semibold">{t('Экран и язык')}</h2>
          <Row label={t('🌙 Тёмная тема')} value={theme === 'dark'} onChange={v => setTheme(v ? 'dark' : 'light')} />
          <div className="flex items-center justify-between py-3.5">
            <span className="text-[13px] font-medium">{t('Язык интерфейса')}</span>
            <div className="flex bg-[var(--track)] rounded-full p-[3px]">
              {(['ru', 'en'] as const).map(l => (
                <button key={l} type="button" aria-pressed={lang === l} onClick={() => { if (l !== lang) { setLang(l); reloadToRoot() } }}
                  className={cn('press px-3.5 py-1.5 rounded-full text-[11px] font-bold transition-all', lang === l ? 'grad text-[var(--on-grad)] shadow' : 'text-[var(--soft)]')}>
                  {l === 'ru' ? 'Русский' : 'English'}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="card px-4 py-1.5">
          <h2 id="profile" tabIndex={-1} className="scroll-mt-4 pt-2 text-sm font-semibold">{t('Профиль')}</h2>
          <AsyncState q={me} />
          {/* Профиль и тумблеры — только по ответу сервера. До него «Имя не
              указано» и включённые push — утверждения о профиле, которого
              экран не видел; тумблер при этом ещё и отправлял бы правку. */}
          {ready(me) && <>
          <div className="flex items-center gap-3 py-3.5 border-b border-[var(--track)] last:border-none"
            onKeyDown={event => {
              if (editName && event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                cancelName()
              }
            }}>
            <div className="w-10 h-10 rounded-full bg-[var(--rose)] text-[var(--on-grad)] font-serif-d text-[16px] flex items-center justify-center">{name[0] ?? '·'}</div>
            <div className="flex-1 min-w-0">
              {editName ? (
                <label className="block">
                  <span className="block text-xs font-medium text-[var(--soft)] mb-1">{t('Ваше имя')}</span>
                  <input ref={nameFocus.fieldRef} value={nameDraft ?? ''} onChange={e => setNameDraft(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') commitName() }}
                    autoFocus className="w-full bg-[var(--bg)] rounded-lg px-3 py-2 text-[13px]" />
                </label>
              ) : <b className="text-[13px]">{name || t('Имя не указано')}</b>}
              {/* Телефон — тот, по которому вошли. Раньше здесь у любого
                  человека стояло «+7 917 ···-45-67». */}
              <p className="text-[10px] text-[var(--soft)]">{prof?.phone ?? ''}</p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <button ref={nameFocus.triggerRef} type="button" onClick={() => (editName ? commitName() : setNameDraft(name))} className="min-h-11 px-2 text-xs font-bold text-[var(--rose-deep)] press">{editName ? t('Готово') : t('Изменить')}</button>
              {editName && <button type="button" onClick={cancelName} className="min-h-11 px-2 text-xs font-semibold text-[var(--ink)] press">{t('Отмена')}</button>}
            </div>
          </div>
          {saveErr && <p role="alert" className="text-[11px] text-[var(--rose-ink)] py-2">{saveErr}</p>}
          </>}
          {!vendor && (
          <button onClick={() => setCityPick(true)} className="press w-full flex items-center justify-between py-3.5 border-b border-[var(--track)] last:border-none text-left">
            <span className="text-[13px] font-medium">{t('Город свадьбы')}</span>
            <span className="flex items-center gap-1.5 text-[12px] text-[var(--soft)]"><MapPin size={13} className="text-[var(--rose-deep)]" />{t(city)} · {t(cityRegion)}</span>
          </button>
          )}
        </div>
        <div className="card px-4 py-1.5">
          <h2 id="notifications" tabIndex={-1} className="scroll-mt-4 pt-2 text-sm font-semibold">{t('Уведомления')}</h2>
          <DevicePushRow top={false} inbox={vendor ? '/vendor-app/notifications' : '/notifications'} assertOrigin={assertOrigin} isOriginCurrent={isOriginCurrent} />
          {ready(me) && <>
            {!vendor && <Row label={t('Push: дедлайны задач')} value={push.tasks} onChange={v => setPush('tasks', v)} />}
            <Row label={t('Push: сообщения')} value={push.chats} onChange={v => setPush('chats', v)} />
            <Row label={t('Push: сделки и оплаты')} value={push.deals} onChange={v => setPush('deals', v)} />
            <p className="py-2 text-xs text-[var(--ink2)]">{t('Эти переключатели управляют push. Новости остаются во входящих; отправка на устройство требует включённой подписки.')}</p>
          </>}
          {/* Тихие часы — обеим ролям (фича 014, A4): сервер держит их у
              человека, а не у роли, и подрядчика ночью будит то же уведомление. */}
          <div className="flex items-center gap-3 py-3.5 border-b border-[var(--track)]">
            <Moon size={16} className="text-[var(--ink2)]" />
            <span className="flex-1 text-[13px] font-medium">{t('Тихие часы')}</span>
            {/* Тумблер — тоже утверждение: «22:00–09:00» из значений по
                умолчанию при лежащем сервере выдавалось за настройку человека. */}
            {ready(me) && (
              <button type="button" role="switch" aria-checked={quiet} onClick={() => setQuiet(!quiet)} className="w-[46px] min-h-[44px] shrink-0 flex items-center justify-center rounded-full" aria-label={t('Тихие часы')}>
                <span aria-hidden="true" className={cn('block w-[46px] h-[27px] rounded-full transition-colors relative', quiet ? 'grad' : 'bg-[var(--track)]')}>
                  <span className={cn('absolute top-[3px] w-[21px] h-[21px] rounded-full bg-[var(--card)] shadow transition-all', quiet ? 'left-[22px]' : 'left-[3px]')} />
                </span>
              </button>
            )}
          </div>
          <p className="text-[10.5px] text-[var(--soft)] py-3">
            {!ready(me)
              ? (me.loading ? t('Загружаем…') : t('Настройки не загрузились'))
              : quiet
                ? [prof?.quietHours?.from && prof.quietHours.to ? `${prof.quietHours.from}–${prof.quietHours.to}` : null,
                  t('тихие часы действуют и в день свадьбы.')].filter(Boolean).join(' · ')
                : t('Тихих часов нет: уведомления приходят в любое время суток.')}
          </p>
          {ready(me) && <Row label={t('Срочные проблемы моего события вне тихих часов')}
            value={prof?.urgentIncidents ?? false}
            onChange={v => save({ urgentIncidents: v }, p => ({ ...p, urgentIncidents: v }))} />}
          <p className="text-[10.5px] text-[var(--soft)] py-2">{t('Только подтверждённые проблемы. Отключённые каналы остаются выключенными.')}</p>
        </div>
        {weddingId && iAmCouple && ready(wedding) && ready(me) && <AttentionSettings weddingId={weddingId}
          coordinators={(wedding.data?.members ?? []).flatMap(member => member.role==='coordinator' && member.user?.id
            ? [{id:member.user.id,name:member.user.name ?? ''}] : [])} />}
        <ServicePlans vendor={vendor} assertOrigin={assertOrigin} targetId={vendor
          ? ready(profile) && !profile.refreshing ? profile.data?.id : null
          : ready(wedding) && ready(me) && !wedding.refreshing && iAmCouple && wedding.data?.id === weddingId
            ? weddingId : null} />
        {ready(me) && recovery.data?.enabled && (
          <Link to="/settings/recovery" className="press card flex items-center gap-3 px-4 py-3.5 text-[13px] font-medium">
            <Shield size={16} aria-hidden="true" />
            <span className="flex-1">{t('Резервная почта и восстановление')}</span>
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
        )}
        <div className="card px-4 py-1.5">
          <h2 id="devices" tabIndex={-1} className="scroll-mt-4 pt-2 text-sm font-semibold">{t('Доступ и устройства')}</h2>
          <AsyncState q={sessions} />
          {/* Раньше здесь всегда стояли «iPhone · Safari» и «Android · Chrome ·
              2 дня назад», а «Завершить» убирало строку с экрана и ничего не
              делало с сессией. Теперь список настоящий, и кнопка гасит доступ. */}
          {[...(sessions.data ?? [])].sort((a, b) => Number(!!b.current) - Number(!!a.current)).map(d => (
            <div key={d.id} className="flex items-center gap-3 py-3.5 border-b border-[var(--track)] last:border-none">
              <MonitorSmartphone size={16} className="text-[var(--ink2)]" />
              <div className="flex-1 min-w-0">
                <b id={d.id ? `${sessionLabelId}-${d.id}` : undefined} className="text-[13px]">{d.device ?? t('Неизвестное устройство')}</b>
                <p className={cn('text-[10px]', d.current ? 'text-[var(--sage-deep)]' : 'text-[var(--soft)]')}>
                  {d.current ? t('● текущая сессия') : sessionSince(d.createdAt)}
                </p>
              </div>
              {!d.current && d.id && (
                <button type="button" aria-describedby={`${sessionLabelId}-${d.id}`} onClick={() => endOther(d.id!)} className="press min-h-11 px-2 text-xs font-bold text-[var(--rose-deep)]">{t('Завершить')}</button>
              )}
            </div>
          ))}
          {sessionErr && <p role="alert" className="text-[11px] text-[var(--rose-ink)] py-2">{sessionErr}</p>}
        </div>
        {/* Выход только с этого устройства — обеим ролям (фича 014, A5): гасит
            одну сессию, чужие остаются; со всех устройств — кнопкой ниже. В
            кабинете это и есть «Выйти» (экрана «Мы» там нет), у пары «Выйти из
            аккаунта» стоит на экране «Мы» и гасит всё — здесь второй, точный вариант. */}
        <button onClick={() => void signOutThisDevice()} disabled={leavingHere} className="press w-full card-s py-4 text-[13px] font-semibold text-[var(--rose-deep)] flex items-center justify-center gap-2 disabled:opacity-50">
          <LogOut size={15} />{leavingHere ? t('Секунду…') : vendor ? t('Выйти на этом устройстве') : t('Выйти только с этого устройства')}
        </button>
        <button onClick={() => void signOut()} disabled={leaving} className="press w-full card-s py-4 text-[13px] font-semibold text-[var(--rose-deep)] flex items-center justify-center gap-2 disabled:opacity-50"><LogOut size={15} />{leaving ? t('Секунду…') : t('Выйти со всех устройств')}</button>
        {signOutErr && <p role="alert" className="text-[11.5px] text-[var(--rose-ink)] leading-relaxed px-1">{signOutErr}</p>}
        <h2 className="text-sm font-semibold">{t('Договоры')}</h2>
        <Link to={vendor ? '/vendor-app/archived-contracts' : '/archived-contracts'}
          className="press flex min-h-11 items-center justify-between card-s px-4 text-[13px] font-semibold">
          {t('Архив договоров')}<ChevronRight size={16} aria-hidden="true" />
        </Link>
        {!vendor && <h2 className="text-sm font-semibold">{t('Свадьба и аккаунт')}</h2>}
        {/* Отмена свадьбы: только паре и только по ответу сервера о роли. */}
        {cancelDone === 'cancelled' ? (
          <div className="card px-4 py-5 text-center">
            <b className="text-[13px]">{t('Свадьба отменена')}</b>
            <p className="text-[11.5px] text-[var(--soft)] mt-1.5 leading-relaxed">{t('Брони сняты, подрядчики узнают об этом.')}</p>
            <button onClick={() => nav('/quiz')} className="press mt-4 w-full h-[46px] rounded-full grad text-[var(--on-grad)] font-semibold text-[13px]">
              {t('Начать новую свадьбу')}
            </button>
          </div>
        ) : iAmCouple ? (
          <div className="card px-4 py-4">
            {partnerAsked && (
              <p className="text-[11.5px] text-[var(--rose-ink)] leading-relaxed mb-3">
                {t('Партнёр уже запросил отмену — ваше нажатие исполнит её: брони снимутся, даты уйдут подрядчикам')}
              </p>
            )}
            {confirmCancel ? (
              <>
                <div id={archiveNoticeId} className="space-y-1 text-[11.5px] leading-relaxed text-[var(--ink2)]">
                  <p>{t('После отмены свадьба исчезнет из активного списка. Сохранённые редакции и PDF будут доступны сторонам в архиве договоров до очистки.')}</p>
                  <p>{archiveRetentionDays == null
                    ? t('Срок хранения архива сейчас недоступен.')
                    : t('Срок хранения архива — {days} дн.').replace('{days}', new Intl.NumberFormat(getI18nLang()).format(archiveRetentionDays))}</p>
                </div>
                <button aria-describedby={archiveNoticeId} disabled={cancelBusy} onClick={() => void cancelOurWedding()} className="press w-full min-h-11 py-2 text-[12px] font-bold text-[var(--rose-deep)] disabled:opacity-50">
                  {t('Подтвердить отмену — брони снимутся, даты уйдут подрядчикам')}
                </button>
                <button ref={cancelWeddingConfirmation.cancel} type="button" disabled={cancelBusy} onClick={cancelWeddingConfirmation.dismiss}
                  aria-label={`${t('Отмена')} · ${t('Отменить свадьбу')}`}
                  className="press w-full min-h-11 text-[12px] font-semibold text-[var(--ink2)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">{t('Отмена')}</button>
              </>
            ) : (
              <button ref={cancelWeddingConfirmation.trigger} type="button" disabled={cancelBusy} onClick={() => setConfirmCancel(true)} className="press w-full min-h-11 py-2 text-[12px] font-semibold text-[var(--soft2)] disabled:opacity-50">
                {t('Отменить свадьбу')}
              </button>
            )}
            {cancelBusy && <p className="text-[11px] text-center text-[var(--soft)] mt-2">{t('Загружаем…')}</p>}
            {/* Запрос создан: свадьба на месте, дальше слово за вторым. */}
            {cancelDone === 'waiting' && <p className="text-[11.5px] text-center text-[var(--soft)] mt-2 leading-relaxed">{t('Ждём подтверждения партнёра — запрос действует 72 часа')}</p>}
            {cancelErr && <p role="alert" className="text-[11px] text-center text-[var(--rose-ink)] mt-2">{cancelErr}</p>}
          </div>
        ) : null}
        <AccountDataExport buttonClassName="press w-full py-3 text-[11.5px] font-semibold text-[var(--soft2)] disabled:opacity-50" />
        {confirmDelete ? (
          <div className="card px-4 py-4 text-center">
            <AccountRemovalNotice id={removalNoticeId} />
            <button aria-describedby={removalNoticeId} disabled={removing !== null} onClick={() => void deleteAccount()} className="press w-full min-h-11 py-3 text-[12px] font-bold text-[var(--rose-deep)] disabled:opacity-50">
              {removing === 'delete' ? t('Секунду…') : t('Подтвердить удаление')}
            </button>
            <button ref={cancelDeleteConfirmation.cancel} type="button" disabled={removing !== null} onClick={cancelDeleteConfirmation.dismiss}
              aria-label={`${t('Отмена')} · ${t('Удалить аккаунт')}`}
              className="press w-full min-h-11 text-[12px] font-semibold text-[var(--ink2)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">{t('Отмена')}</button>
          </div>
        ) : (
          <button ref={cancelDeleteConfirmation.trigger} type="button" disabled={removing !== null} onClick={() => setConfirmDelete(true)} className="press w-full min-h-11 py-3 text-[11.5px] font-semibold text-[var(--soft2)] disabled:opacity-50">{t('Удалить аккаунт')}</button>
        )}
        {deleteErr && <p role="alert" className="text-[11px] text-center text-[var(--rose-deep)]">{deleteErr}</p>}
        {offerWithdraw && (
          <p className="text-[11px] text-center text-[var(--soft)] leading-relaxed px-4">
            {t('Удаление держат сделки. Отозвать согласие можно и с ними — это тоже удалит аккаунт, кнопка ниже.')}
          </p>
        )}
        {confirmWithdraw ? (
          <div className="card px-4 py-4 text-center">
            <AccountRemovalNotice id={`${removalNoticeId}-withdrawal`} withdrawal />
            <button aria-describedby={`${removalNoticeId}-withdrawal`} disabled={removing !== null} onClick={() => void withdraw()} className="press w-full min-h-11 py-3 text-[12px] font-bold text-[var(--rose-deep)] disabled:opacity-50">
              {removing === 'withdraw' ? t('Секунду…') : t('Подтвердить отзыв согласия')}
            </button>
            <button ref={cancelWithdrawConfirmation.cancel} type="button" disabled={removing !== null} onClick={cancelWithdrawConfirmation.dismiss}
              aria-label={`${t('Отмена')} · ${t('Отозвать согласие на обработку данных')}`}
              className="press w-full min-h-11 text-[12px] font-semibold text-[var(--ink2)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rose-ink)]">{t('Отмена')}</button>
          </div>
        ) : (
          <button ref={cancelWithdrawConfirmation.trigger} type="button" disabled={removing !== null} onClick={() => setConfirmWithdraw(true)} className="press w-full min-h-11 py-3 text-[11.5px] font-semibold text-[var(--soft2)] disabled:opacity-50">{t('Отозвать согласие на обработку данных')}</button>
        )}
        {withdrawErr && <p role="alert" className="text-[11px] text-center text-[var(--rose-deep)]">{withdrawErr}</p>}
        <p className="flex items-center justify-center gap-1.5 text-[10px] text-[var(--soft2)]"><Shield size={11} />{t('Данные защищены по 152-ФЗ · удаление аккаунта — по запросу')}</p>
      </div>
      {cityPick && <CityPicker onClose={() => setCityPick(false)} onPick={(c) => { setCity(c.n, c.r); setCityPick(false) }} />}
    </div>
  )
}

export function Support() {
  const faqId = useId()
  const [open, setOpen] = useState<number | null>(0)
  const faq = [
    [t('Как работает бронирование даты?'), t('Мягкая бронь (hold) держит дату 72 часа. После подтверждения подрядчиком и отметки об авансе дата закрывается для других пар.')],
    [t('Платформа берёт комиссию?'), t('Нет. Сейчас «Тили-тили» полностью бесплатна и для пар, и для подрядчиков.')],
    [t('Деньги проходят через приложение?'), t('Нет, оплата — напрямую подрядчику по договору. Мы агрегатор и не являемся стороной сделки.')],
    /* Ни «пожарного» слота, ни автоматической задачи, ни подбора замен ИИ в
       коде нет: слот просто освобождается. Отвечаем тем, что правда. */
    [t('Что если подрядчик отменит бронь?'), t('Слот снова станет пустым, а дата — свободной. В каталоге сразу видно, кто свободен на ваш день: замену можно искать в тот же час.')],
    /* Про QR здесь было сказано зря: генератора кодов в приложении нет,
       гость приходит по именной ссылке. */
    [t('Как гость отвечает на приглашение?'), t('По именной ссылке — без установки приложения. RSVP занимает около минуты.')],
  ]
  return (
    <div className="pb-28">
      <TopBar back title={t('Поддержка')} sub={t('Ответы на частые вопросы и связь с нами')} />
      <div className="px-5 mt-3 space-y-2.5 stagger">
        <Suspense fallback={<div role="status" className="card-s min-h-11 p-4 text-[13px] text-[var(--soft)]">{t('Загружаем…')}</div>}>
          <SupportCases />
        </Suspense>
        <Link to="/support/complaints" className="press card-s flex items-center justify-between gap-3 p-4 text-[13px] font-semibold">
          {t('Мои жалобы')} <ChevronRight size={16} aria-hidden />
        </Link>
        <Link to="/support/moderation" className="press card-s flex items-center justify-between gap-3 p-4 text-[13px] font-semibold">
          {t('Решения модерации')} <ChevronRight size={16} aria-hidden />
        </Link>
        {faq.map(([q, a], k) => {
          const expanded = open === k
          const panelId = `${faqId}-answer-${k}`
          return (
            <div key={k} className="card-s fade-up">
              <button type="button" aria-expanded={expanded} aria-controls={panelId}
                onClick={() => setOpen(open === k ? null : k)}
                className={cn('press w-full flex items-center justify-between gap-3 px-4 pt-4 text-left', !expanded && 'pb-4')}>
                <b className="text-[13px]">{q}</b>
                <HelpCircle size={15} aria-hidden className={cn('shrink-0 transition-colors', expanded ? 'text-[var(--rose-deep)]' : 'text-[var(--soft2)]')} />
              </button>
              <p id={panelId} hidden={!expanded} className="mx-4 text-[12px] text-[var(--soft)] leading-relaxed mt-2.5 pb-4 fade-in">{a}</p>
            </div>
          )
        })}
        <a href="mailto:hello@tili-tili.ru" className="press w-full h-[52px] rounded-full grad text-[var(--on-grad)] font-semibold text-[13.5px] mt-2 flex items-center justify-center" style={{ boxShadow: '0 16px 36px -12px rgba(201,138,138,.65)' }}>
          {t('Написать на почту')}
        </a>
        <a href="https://t.me/tilitili_help" target="_blank" rel="noreferrer" className="press w-full h-[48px] rounded-full card-s font-semibold text-[13px] flex items-center justify-center">
          {t('Написать в Telegram')}
        </a>
        <p className="text-center text-[10px] text-[var(--soft2)]">hello@tili-tili.ru · Telegram @tilitili_help</p>
      </div>
    </div>
  )
}
