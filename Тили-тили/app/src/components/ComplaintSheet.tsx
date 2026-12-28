import { useLayoutEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Link } from 'react-router'
import { ApiError } from '@/lib/api/client'
import { Check, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { explainError } from '@/lib/api/useApi'
import { sendComplaint, type ComplaintCategory, type ComplaintReasonDetail, type ComplaintTarget } from '@/lib/api/reviews'
import { complaintReasonDetailLabels, complaintReasonDetails } from '@/lib/complaintReasonDetails'

/*
 * Шторка жалобы (§18.2) — одна на четыре места: анкета подрядчика, отзыв в
 * кабинете, сообщение в чате, жалоба на сделку. До сверки планов 2026-09-18
 * `POST /complaints` жил только на сервере: очередь `/admin/complaints` в
 * панели стояла без единого источника из приложения, а «Открыть спор» на
 * сделке вёл на почту поддержки.
 *
 * Причина — из четырёх, которые знает модерация; свободный текст — по
 * желанию. Ответ 201 и на повтор по той же цели — «ещё раз нажал», не вторая
 * жалоба. Сроков ответа здесь не обещаем: SLA модерации — вопрос дежурного
 * человека (RELEASE-BLOCKERS №18), не кода (R-174).
 */
const CATEGORIES: { id: ComplaintCategory; label: string; hint: string }[] = [
  { id: 'fraud', label: 'Обман или вымогательство', hint: 'просят оплату мимо договора, требуют лишнее, обещают то, чего нет' },
  { id: 'no_show', label: 'Не пришёл или не выполнил', hint: 'сорвал дату, не сделал оговорённое' },
  { id: 'content', label: 'Неприемлемое содержание', hint: 'оскорбления, чужие фото, недостоверная анкета или отзыв' },
  { id: 'spam', label: 'Спам', hint: 'реклама, массовые сообщения, навязывание услуг' },
]

const primaryAction = 'bg-[#7b2031] text-[#fffaf5] dark:bg-[#f5e0bd] dark:text-[#280d18]'

type SourceCheck = 'available' | 'removed' | 'changed'
type MessageSource = {
  author: string
  excerpt: string
  check: (assertCurrent: () => void) => Promise<SourceCheck>
  assertCurrent: () => void
  onAccessDenied: (error: ApiError) => void
  showOwnComplaints?: boolean
}

export function ComplaintSheet({ target, targetId, title, onClose, message }: {
  target: ComplaintTarget
  targetId: string
  title: string
  onClose: () => void
  message?: MessageSource
}) {
  const [category, setCategory] = useState<ComplaintCategory | null>(null)
  const [detail, setDetail] = useState<ComplaintReasonDetail>()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const [sourceProblem, setSourceProblem] = useState<Exclude<SourceCheck, 'available'> | null>(null)
  const open = useRef(false)
  const submitting = useRef(false)
  const opener = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    open.current = true
    return () => { open.current = false }
  }, [])
  const close = () => {
    open.current = false
    onClose()
  }
  const assertCurrent = () => {
    if (!open.current) throw new Error('Complaint form closed')
    message?.assertCurrent()
  }
  const details = complaintReasonDetails(target, category)
  const reasonDetail = details.find(reason => reason === detail)

  const submit = () => void (async () => {
    if (!category || !open.current || submitting.current || sourceProblem) return
    submitting.current = true
    setBusy(true)
    setErr(null)
    try {
      assertCurrent()
      if (message) {
        const result = await message.check(assertCurrent)
        assertCurrent()
        if (result !== 'available') {
          setSourceProblem(result)
          return
        }
      }
      await sendComplaint(target, targetId, category, text, reasonDetail, { assertCurrent })
      assertCurrent()
      setSent(true)
    } catch (error) {
      if (!open.current) return
      if (message && error instanceof ApiError) {
        if (error.status === 401 || error.status === 403) {
          message.onAccessDenied(error)
          return
        }
        if (error.status === 404 || error.status === 410) {
          setSourceProblem('removed')
          return
        }
      }
      setErr(explainError(error))
    } finally {
      submitting.current = false
      if (open.current) setBusy(false)
    }
  })()

  return (
    <Dialog.Root open onOpenChange={shown => { if (!shown) close() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content
          className="fixed inset-x-0 bottom-0 z-50 mx-auto w-full max-w-[430px] flex max-h-dvh flex-col overflow-hidden rounded-t-[32px] bg-[var(--bg)] fade-up"
          aria-describedby={undefined}
          onOpenAutoFocus={() => {
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
          }}
          onCloseAutoFocus={event => {
            event.preventDefault()
            if (opener.current?.isConnected && !opener.current.closest('[inert]')) opener.current.focus({ preventScroll: true })
          }}
        >
          <div className="flex shrink-0 items-center gap-3 px-6 pb-3 pt-5">
            <div className="flex-1 min-w-0">
              <Dialog.Title className="font-serif-d text-[19px] block">{t(message ? 'Жалоба на сообщение' : 'Пожаловаться')}</Dialog.Title>
              <p className="text-[10.5px] text-[var(--soft)] truncate">{title}</p>
            </div>
            <button type="button" onClick={close} className="press w-11 h-11 shrink-0 rounded-full bg-[var(--card)] flex items-center justify-center focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)] focus-visible:outline-offset-2" aria-label={t('Закрыть')}><X size={15} /></button>
          </div>


          {sent ? (
            <div className="min-h-0 overflow-y-auto px-6 pt-2 pb-[max(24px,env(safe-area-inset-bottom))]">
              <p role="status" className="text-[13px] font-semibold">{t('Жалоба принята')}</p>
              <p className="text-[11.5px] text-[var(--soft)] leading-relaxed mt-1">
                {message ? t('Модерация рассмотрит выбранное сообщение.') : t('Модерация её рассмотрит. Переписка и сделка остаются в приложении — им есть на что опереться.')}
              </p>
              <button type="button" onClick={close} className={cn('press mt-4 min-h-12 w-full rounded-full text-[13px] font-semibold', primaryAction)}>{t('Готово')}</button>
              {message?.showOwnComplaints && <Link to="/support/complaints" className="mt-2 min-h-11 flex items-center justify-center text-sm underline">{t('Мои жалобы')}</Link>}
            </div>
          ) : (
            <>
              <div className="min-h-0 overflow-y-auto px-6 pb-4">
                {message && !sourceProblem && (
                  <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] px-4 py-3">
                    <p className="text-xs font-semibold break-words">{message.author}</p>
                    <blockquote className="mt-1 text-sm leading-relaxed text-[var(--ink2)] [overflow-wrap:anywhere]">{message.excerpt}</blockquote>
                  </div>
                )}
                {target === 'deal' && <p className="mt-4 text-[11.5px] text-[var(--soft)]">
                  {t('Финансовый спор по безопасной сделке открывается в «Материалах по сделке».')}
                </p>}
                <div className="space-y-2 mt-4" role="radiogroup" aria-label={t('Причина')}>
                  {CATEGORIES.map(c => (
                    <button
                      key={c.id}
                      type="button"
                      role="radio"
                      aria-checked={category === c.id}
                      onClick={() => {
                        if (category !== c.id) setDetail(undefined)
                        setCategory(c.id)
                      }}
                      className={cn('press w-full card-s border border-transparent p-3.5 text-left focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)]',
                        category === c.id && 'border-[var(--rose-ink)]')}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <b className="block text-[12.5px]">{t(c.label)}</b>
                        {category === c.id && <Check size={16} aria-hidden="true" className="shrink-0 text-[var(--rose-ink)]" />}
                      </span>
                      <span className="text-[10.5px] text-[var(--soft)] leading-relaxed">{t(c.hint)}</span>
                    </button>
                  ))}
                </div>
                {details.length > 0 && (
                  <label className="mt-3 block space-y-1 text-[11.5px]">
                    <span>{t('Уточнение причины (необязательно)')}</span>
                    <select
                      value={reasonDetail ?? ''}
                      onChange={event => setDetail(details.find(reason => reason === event.target.value))}
                      className="w-full rounded-[18px] bg-[var(--card)] px-4 py-3 text-[13px]"
                    >
                      <option value="">{t('Без уточнения')}</option>
                      {details.map(reason => <option key={reason} value={reason}>{t(complaintReasonDetailLabels[reason])}</option>)}
                    </select>
                  </label>
                )}
                <textarea
                  value={text}
                  onChange={e => setText(e.target.value.slice(0, 4000))}
                  aria-label={t('Что случилось — по желанию')}
                  placeholder={t('Что случилось — по желанию')}
                  className="w-full mt-3 rounded-[18px] bg-[var(--card)] px-4 py-3 text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-[var(--rose-ink)] focus-visible:outline-offset-2 min-h-[84px] placeholder:text-[var(--soft2)]"
                  style={{ boxShadow: 'var(--shadow)' }}
                />
              </div>
              <div className="shrink-0 border-t border-[var(--line)] px-6 pt-3 pb-[max(12px,env(safe-area-inset-bottom))]">
                {sourceProblem && <p role="alert" className="mb-2 text-sm leading-relaxed text-[var(--rose-ink)]">
                  {sourceProblem === 'changed'
                    ? t('Текст сообщения изменился. Закройте форму и проверьте реплику.')
                    : t('Сообщение больше недоступно. Жалоба не отправлена.')}
                </p>}
                {err && <p role="alert" className="mb-2 text-[11.5px] leading-relaxed text-[var(--rose-ink)]">{err}</p>}
                <button
                  type="button"
                  disabled={!category || busy || !!sourceProblem}
                  onClick={submit}
                  className={cn('press min-h-[52px] w-full rounded-full px-4 py-2.5 text-sm font-semibold disabled:opacity-50', primaryAction)}
                >
                  {busy ? t('Отправляем…') : t('Отправить жалобу')}
                </button>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
