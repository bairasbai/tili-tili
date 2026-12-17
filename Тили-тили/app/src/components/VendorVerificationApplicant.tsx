import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, newIdempotencyKey } from '@/lib/api/client'
import { explainError } from '@/lib/api/useApi'
import { applicantVerificationContentType, completeApplicantVerification, submitApplicantVerification, uploadApplicantVerification,
  type ApplicantVerificationFields } from '@/lib/api/vendorVerificationApplicant'
import { t } from '@/lib/i18n'
import { useLegacyActionScope } from '@/lib/useLegacyActionScope'

type Attempt = {
  file: File
  contentType: ReturnType<typeof applicantVerificationContentType>
  fields: ApplicantVerificationFields
  uploadKey: string
  submitKey: string
  uploadId?: string
  ready?: boolean
}

const input = 'block w-full min-w-0 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-2'
const action = 'press card-s px-3 py-2 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2'
const steps = {
  upload: 'Загружаем файл…',
  check: 'Проверяем файл…',
  submit: 'Отправляем заявку…',
} as const

export function VendorVerificationApplicant({ vendorId, enabled, onSubmitted, recheck }: {
  vendorId: string
  enabled: boolean
  onSubmitted: (ownsFocus: boolean) => void
  recheck: () => void
}) {
  const capture = useLegacyActionScope('verification-applicant:' + vendorId)
  const fileRequirementsId = useId()
  const formPanel = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const progressStatus = useRef<HTMLParagraphElement>(null)
  const errorStatus = useRef<HTMLParagraphElement>(null)
  const retryButton = useRef<HTMLButtonElement>(null)
  const ownsFocus = useRef(false)
  const active = useRef(false)
  const intent = useRef<Attempt | null>(null)
  const operation = useRef<AbortController | null>(null)
  const [step, setStep] = useState<keyof typeof steps | null>(null)
  const [retry, setRetry] = useState(false)
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    active.current = enabled
    if (!enabled) operation.current?.abort()
  }, [enabled])
  useLayoutEffect(() => () => { operation.current?.abort(); intent.current = null }, [])
  useLayoutEffect(() => {
    const releaseFocus = (event: Event) => {
      if (!(event.target instanceof Node) || !formPanel.current?.contains(event.target)) ownsFocus.current = false
    }
    const releaseOnWindowBlur = () => { ownsFocus.current = false }
    document.addEventListener('focusin', releaseFocus)
    document.addEventListener('pointerdown', releaseFocus)
    window.addEventListener('blur', releaseOnWindowBlur)
    return () => {
      document.removeEventListener('focusin', releaseFocus)
      document.removeEventListener('pointerdown', releaseFocus)
      window.removeEventListener('blur', releaseOnWindowBlur)
    }
  }, [])
  useLayoutEffect(() => {
    if (!enabled || !ownsFocus.current || !document.hasFocus()) return
    const focused = document.activeElement
    if (focused !== document.body && !formPanel.current?.contains(focused)) return
    const feedback = step ? progressStatus.current : errorStatus.current
    const target = !step && retry ? retryButton.current : feedback
    target?.focus()
  }, [enabled, error, retry, step])

  async function perform(attempt: Attempt) {
    if (!active.current || !navigator.onLine || operation.current) return
    const session = capture(), controller = new AbortController()
    const assertCurrent = () => {
      session.assertCurrent()
      controller.signal.throwIfAborted()
      if (!active.current || !navigator.onLine) throw new Error('Verification access changed')
    }
    if (!session.isCurrent()) return
    operation.current = controller
    ownsFocus.current = formPanel.current?.contains(document.activeElement) === true
    setError('')
    setRetry(false)
    try {
      if (!attempt.uploadId) {
        setStep('upload')
        attempt.uploadId = await uploadApplicantVerification(attempt.file, attempt.contentType, attempt.uploadKey,
          { assertCurrent, signal: controller.signal })
      }
      if (!attempt.ready) {
        setStep('check')
        const media = await completeApplicantVerification(attempt.uploadId, { assertCurrent, signal: controller.signal })
        assertCurrent()
        if (media.uploadId !== attempt.uploadId || media.state === 'expired' || media.state === 'deleted' ||
            (media.state === 'failed' && !media.retryable)) {
          throw new ApiError('http', 422, 'verification_document_unavailable', 'Документ не прошёл проверку. Выберите другой файл.')
        }
        if (media.state !== 'ready') {
          throw new ApiError('http', 409, 'verification_document_retry', 'Проверка документа ещё не завершена. Повторите отправку.')
        }
        attempt.ready = true
      }
      assertCurrent()
      setStep('submit')
      const receipt = await submitApplicantVerification({ ...attempt.fields, uploadId: attempt.uploadId },
        attempt.submitKey, { assertCurrent, signal: controller.signal })
      assertCurrent()
      if (receipt.status !== 'pending') throw new Error('Verification submission receipt unavailable')
      intent.current = null
      onSubmitted(ownsFocus.current && document.hasFocus())
    } catch (cause) {
      if (!session.isCurrent()) return
      if (controller.signal.aborted || !active.current || !navigator.onLine) {
        setRetry(true)
        return
      }
      const draftEnded = cause instanceof ApiError && ['media_upload_expired', 'media_retry_limit', 'verification_file_unavailable'].includes(cause.code ?? '')
      if (draftEnded || (cause instanceof ApiError && cause.status === 422)) {
        intent.current = null
      } else {
        setRetry(true)
      }
      const fieldError = cause instanceof ApiError
        ? cause.field('inn') ?? cause.field('declaredLegalName') ?? cause.field('uploadId') : null
      setError(draftEnded ? t('Начните новую загрузку документа.') : fieldError ? t(fieldError) : explainError(cause))
      if (cause instanceof ApiError && (cause.code === 'verification_pending' || cause.code === 'verification_already_approved' || cause.code === 'storage_not_configured' ||
          (cause.status === 403 && cause.code !== 'media_storage_unavailable') || cause.status === 404 || cause.isDown)) recheck()
    } finally {
      if (operation.current === controller) operation.current = null
      if (session.isCurrent()) setStep(null)
    }
  }

  function showValidationError(message: string) {
    if (message === error && ownsFocus.current && document.hasFocus()) errorStatus.current?.focus()
    setError(message)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!active.current || !navigator.onLine || operation.current || intent.current) return
    ownsFocus.current = formPanel.current?.contains(document.activeElement) === true
    const payload = new FormData(event.currentTarget)
    const file = fileInput.current?.files?.[0]
    const kind = payload.get('kind')
    if (!(file instanceof File) || file.size === 0) { showValidationError(t('Выберите документ для верификации')); return }
    if (kind !== 'passport' && kind !== 'ip' && kind !== 'company') return
    const fields: ApplicantVerificationFields = { kind }
    const inn = String(payload.get('inn') ?? '').trim()
    const legalName = String(payload.get('legalName') ?? '').trim()
    const entity = payload.get('entity')
    if (inn) fields.inn = inn
    if (legalName) fields.declaredLegalName = legalName
    if (entity === 'self_employed' || entity === 'ip' || entity === 'ooo') fields.declaredEntityType = entity
    try {
      const attempt = { file, contentType: applicantVerificationContentType(file), fields,
        uploadKey: newIdempotencyKey(), submitKey: newIdempotencyKey() }
      intent.current = attempt
      void perform(attempt)
    } catch (cause) {
      showValidationError(explainError(cause))
    }
  }

  return (
    <div ref={formPanel} className="card p-4 space-y-3" hidden={!enabled}>
      <h2 className="font-semibold">{t('Заявка на проверку документов')}</h2>
      <form onSubmit={submit} autoComplete="off">
        <fieldset className="space-y-3" disabled={!enabled || step !== null || retry}>
          <label className="block">{t('Вид документа')}
            <select name="kind" className={input} required defaultValue="passport">
              <option value="passport">{t('Паспорт')}</option>
              <option value="ip">{t('Выписка из ЕГРИП')}</option>
              <option value="company">{t('Выписка из ЕГРЮЛ')}</option>
            </select>
          </label>
          <label className="block">{t('Документ для верификации')}
            <input ref={fileInput} className={input} type="file" required aria-describedby={fileRequirementsId}
              accept="application/pdf,image/jpeg,image/png,image/webp,.pdf,.jpg,.jpeg,.png,.webp" />
          </label>
          <p id={fileRequirementsId} className="text-sm text-[var(--soft)]">{t('PDF, JPEG, PNG или WebP до 10 МиБ')}</p>
          <label className="block">{t('Форма деятельности (необязательно)')}
            <select name="entity" className={input} defaultValue="">
              <option value="">{t('Не указана')}</option>
              <option value="self_employed">{t('Самозанятый')}</option>
              <option value="ip">{t('ИП')}</option>
              <option value="ooo">{t('ООО')}</option>
            </select>
          </label>
          <label className="block">{t('Юридическое имя или наименование (необязательно)')}
            <input name="legalName" className={input} maxLength={200} />
          </label>
          <label className="block">{t('ИНН (необязательно)')}
            <input name="inn" className={input} inputMode="numeric" maxLength={12} pattern="[0-9]{10}|[0-9]{12}" autoComplete="off" />
          </label>
          <button type="submit" className={action}>{t('Отправить заявку на верификацию')}</button>
        </fieldset>
      </form>
      {retry && <button ref={retryButton} type="button" className={action} disabled={!enabled || step !== null}
        onClick={() => { if (intent.current) void perform(intent.current) }}>{t('Повторить отправку заявки')}</button>}
      <p ref={progressStatus} role="status" tabIndex={-1} className="empty:sr-only">{step && t(steps[step])}</p>
      {error && <p ref={errorStatus} role="alert" tabIndex={-1} className="text-[var(--rose-ink)]">{error}</p>}
    </div>
  )
}
