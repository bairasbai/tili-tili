import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'
import { ArrowLeft, Check, Download, FileText } from 'lucide-react'
import { ready } from '@/components/AsyncState'
import { OwnedPdfButton } from '@/components/OwnedPdfButton'
import { Tile, TopBar } from '@/components/chrome'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { ApiError } from '@/lib/api/client'
import { explainError, noWeddingText, useApi } from '@/lib/api/useApi'
import { getDocuments, getWedding } from '@/lib/api/weddingData'
import { createContract } from '@/lib/api/weddingWrite'
import { contractTemplates } from '@/lib/contractTemplates'
import { contractDateHeader, contractPdfBody, type ContractPdfFacts } from '@/lib/documentPdf'
import { getI18nLang, t } from '@/lib/i18n'
import { legacyCommandAttempt, uncertainLegacyCommand, type LegacyCommandAttempt } from '@/lib/legacyCommandAttempt'
import { fmt } from '@/lib/money'
import { slotEventContext } from '@/lib/slotEventContext'
import { useStore } from '@/lib/store'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { cn, escapeHtml, goBack } from '@/lib/utils'
import { formatWeddingDate } from '@/lib/weddingDate'

export type ContractFacts = ContractPdfFacts

const documentsPath = '/wedding/documents'
const actionColors = 'bg-[#7b2031] text-[#fffaf5] dark:bg-[#f5e0bd] dark:text-[#280d18]'
const inputClass = 'mt-1 w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] px-4 py-3 text-sm'
const retryWindow = 24 * 60 * 60 * 1000

type ContractRequest = {
  dealId: string
  templateCode: string
  fields: Readonly<Record<string, string>>
  name: string
  facts: Readonly<ContractFacts>
}
type PendingContract = { attempt: LegacyCommandAttempt<ContractRequest>; startedAt: number }
type SavedContract = { id: string; version: number; name: string; facts: ContractFacts; generatedAt: Date }

function savedFacts(fields: Record<string, unknown> | undefined, fallback: ContractFacts): ContractFacts {
  if (!fields) return fallback
  const text = (value: unknown, missing: string) => typeof value === 'string' ? value : missing
  const unknown = t('уточняется')
  return {
    city: 'city' in fields ? (typeof fields.city === 'string' && fields.city ? t('Город: ') + fields.city : '') : fallback.city,
    customer: text(fields.customerFullName, fallback.customer),
    passport: text(fields.customerPassport, fallback.passport),
    vendor: text(fields.performerFullName, fallback.vendor),
    date: 'weddingDate' in fields ? (typeof fields.weddingDate === 'string' ? formatWeddingDate(fields.weddingDate) || unknown : unknown) : fallback.date,
    amount: 'amount' in fields ? (typeof fields.amount === 'number' && Number.isSafeInteger(fields.amount) && fields.amount >= 0 && fields.currency === 'RUB' ? fmt(fields.amount) : unknown) : fallback.amount,
  }
}

function downloadDocx(saved: SavedContract) {
  const { name, facts, generatedAt } = saved
  const customer = facts.passport ? facts.customer + ', ' + facts.passport : facts.customer
  const blocks = [
    '<h1>' + escapeHtml(name) + '</h1>',
    '<p>' + escapeHtml(contractDateHeader(facts.city, generatedAt.toLocaleDateString('ru-RU'))) + '</p>',
    '<p><b>' + t('Заказчик:') + '</b> ' + escapeHtml(customer) + '<br><b>' + t('Исполнитель:') + '</b> ' + escapeHtml(facts.vendor) + '</p>',
    '<p>' + t('1. Предмет договора: услуги на свадебное торжество ') + escapeHtml(facts.date) + '.</p>',
    '<p>' + t('2. Стоимость услуг: ') + escapeHtml(facts.amount) + '.</p>',
    '<p>' + t('3. Ответственность сторон и форс-мажор — по ГК РФ.') + '</p>',
    '<p>' + t('4. Сформировано в приложении «Тили-тили» (tili-tili.ru).') + '</p>',
  ]
  const html = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"></head><body style="font-family:Georgia,serif">' + blocks.join('') + '</body></html>'
  const anchor = document.createElement('a')
  anchor.href = URL.createObjectURL(new Blob(['\uFEFF', html], { type: 'application/msword' }))
  anchor.download = 'dogovor-tili-tili.doc'
  anchor.click()
  URL.revokeObjectURL(anchor.href)
}

export function ContractWizard() {
  const { weddingId } = useStore()
  const [params] = useSearchParams()
  const dealId = params.get('deal')
  const scope = useLegacySessionKey(JSON.stringify([weddingId, dealId]))
  return <ContractDraft key={scope} scope={scope} dealId={dealId} />
}

function ContractDraft({ scope, dealId }: { scope: string; dealId: string | null }) {
  const { weddingDate, weddingId, slots, slotsState, weddingsState } = useStore()
  const [params, setParams] = useSearchParams()
  const nav = useNavigate()
  const location = useLocation()
  const captureAction = useLegacyActionScope(scope, weddingId)
  const wq = useApi(() => weddingId ? getWedding(weddingId) : Promise.resolve(null), [weddingId])
  const bookedSlots = slots.filter(slot => slot.dealId &&
    (slot.dealState === 'booked' || slot.dealState === 'paid_deposit' || slot.dealState === 'done'))
  const slot = bookedSlots.find(item => item.dealId === dealId)
  const selectedId = params.get('template')
  const selectedTemplate = contractTemplates.find(item => item.id === selectedId)
  const template = selectedTemplate ?? contractTemplates[0]
  const details = !!dealId && params.get('step') === 'details'

  const [customer, setCustomer] = useState('')
  const [performer, setPerformer] = useState<string | null>(null)
  const [passport, setPassport] = useState('')
  const [saved, setSaved] = useState<SavedContract | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [expired, setExpired] = useState(false)
  const [askLeave, setAskLeave] = useState(false)
  const [templateChange, setTemplateChange] = useState<'different' | 'same' | null>(null)
  const pending = useRef<PendingContract | null>(null)
  const inFlight = useRef(false)
  const stepHeading = useRef<HTMLHeadingElement>(null)
  const previousStep = useRef(details)
  useEffect(() => {
    if (previousStep.current !== details || (!details && location.state?.contractDealChosen)) {
      previousStep.current = details
      stepHeading.current?.focus()
    }
  }, [details, location.state?.contractDealChosen])

  const performerName = performer ?? slot?.vendor ?? ''
  const date = slotEventContext(slot, weddingDate).date
  const city = wq.data?.city?.name
  const facts: ContractFacts = {
    city: city ? t('Город: ') + city : '',
    customer: customer.trim(),
    passport: passport.trim(),
    vendor: performerName.trim(),
    date: date ? formatWeddingDate(date) : t('уточняется'),
    amount: slot?.price != null ? fmt(slot.price) : t('уточняется'),
  }

  const canOpenDetails = !!slot && slotsState === 'ready'
  const locked = busy || checking
  const canCreate = canOpenDetails && !!facts.customer && !!facts.vendor

  const chooseTemplate = (id: string) => {
    const nextTemplate = contractTemplates.find(item => item.id === id)
    if (!nextTemplate || locked || id === template.id && selectedTemplate) return
    setTemplateChange(nextTemplate.code === template.code ? 'same' : 'different')
    setError(null)
    const next = new URLSearchParams(params)
    next.set('template', id)
    setParams(next, { replace: true, state: location.state })
  }
  const chooseSlot = (id: string) => {
    const next = new URLSearchParams(params)
    next.set('deal', id)
    next.delete('step')
    setParams(next, { replace: true, state: { contractDealChosen: true } })
  }
  const nextStep = () => {
    if (!canOpenDetails || locked) return
    const next = new URLSearchParams(params)
    next.set('template', template.id)
    next.set('step', 'details')
    setParams(next, { state: { fromContractTemplates: true } })
  }
  const backToTemplates = () => {
    if (locked) return
    if (location.state?.fromContractTemplates === true) {
      nav(-1)
    } else {
      const next = new URLSearchParams(params)
      next.delete('step')
      setParams(next, { replace: true })
    }
  }
  const leave = () => goBack(offset => nav(offset), (path, options) => nav(path, options), documentsPath)
  const back = () => {
    if (locked) return
    if (details) backToTemplates()
    else if (customer || performer !== null || passport || templateChange) setAskLeave(true)
    else leave()
  }

  const generate = async () => {
    if (inFlight.current || expired || (!pending.current && (!canCreate || !dealId))) return
    const action = captureAction()
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      action.assertCurrent()
      if (!pending.current) {
        const fields = Object.freeze({
          customerFullName: facts.customer,
          performerFullName: facts.vendor,
          ...(facts.passport ? { customerPassport: facts.passport } : {}),
        })
        pending.current = {
          attempt: legacyCommandAttempt(scope, {
            dealId: dealId!, templateCode: template.code, fields, name: t(template.name), facts: Object.freeze({ ...facts }),
          }, undefined, action),
          startedAt: performance.now(),
        }
      }
      const { attempt, startedAt } = pending.current
      if (performance.now() - startedAt >= retryWindow) {
        setExpired(true)
        return
      }
      const { body } = attempt
      const doc = await createContract(body.dealId, body.templateCode, body.fields, {
        idempotencyKey: attempt.key, assertCurrent: action.assertCurrent,
      })
      action.assertCurrent()
      if (typeof doc?.id !== 'string' || !doc.id || typeof doc.version !== 'number' || !Number.isSafeInteger(doc.version) || doc.version < 1 ||
        (doc.dealId && doc.dealId !== body.dealId) || (doc.templateCode && doc.templateCode !== body.templateCode)) {
        throw new Error('Missing or mismatched draft receipt')
      }
      const createdAt = doc.createdAt ? new Date(doc.createdAt) : new Date()
      setSaved({
        id: doc.id, version: doc.version, name: body.name,
        facts: savedFacts(doc.fields, body.facts),
        generatedAt: Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
      })
      pending.current = null
      setChecking(false)
    } catch (problem) {
      if (!action.isCurrent()) return
      if (uncertainLegacyCommand(problem)) {
        setChecking(true)
      } else if (problem instanceof ApiError && problem.code === 'idempotency_key_reused') {
        setChecking(true)
        setExpired(true)
      } else {
        pending.current = null
        setChecking(false)
        setError(explainError(problem))
      }
    } finally {
      inFlight.current = false
      if (action.isCurrent()) setBusy(false)
    }
  }

  if (saved) return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-5 pb-28 pt-8 text-center">
      <div className="flex size-16 items-center justify-center rounded-full bg-[var(--rose-soft)] text-[var(--rose-ink)]"><Check size={28} aria-hidden="true" /></div>
      <h1 className="mt-5 font-serif-d text-[28px]">{t('Черновик сохранён')}</h1>
      <p className="mt-2 break-words text-sm">«{saved.name}» · {t('версия')} {saved.version}</p>
      <p className="mt-3 max-w-md text-sm leading-relaxed text-[var(--ink2)]">{t('Подписанный PDF можно приложить к редакции, если загрузка доступна. Файлы содержат введённые реквизиты.')}</p>
      <div className="mt-6 flex w-full max-w-md gap-3">
        <OwnedPdfButton weddingId={weddingId} snapshot={saved.facts} disabled={!ready(wq)} label="PDF"
          verifyAccess={() => getDocuments(weddingId!)}
          createDocument={() => ({
            title: saved.name, body: contractPdfBody(saved.facts, saved.generatedAt.toLocaleDateString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU')),
            filename: 'tili-contract.pdf',
          })}
          className="press flex min-h-12 flex-1 items-center justify-center rounded-full bg-[var(--card)] text-sm font-semibold disabled:opacity-50" />
        <button type="button" onClick={() => { if (captureAction().isCurrent()) downloadDocx(saved) }}
          className="press flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full bg-[var(--card)] text-sm font-semibold">
          <Download size={16} aria-hidden="true" /> Word (.doc)
        </button>
      </div>
      <Link to={{ pathname: documentsPath, search: '?' + new URLSearchParams({ document: saved.id }).toString() }}
        className={cn('press mt-3 flex min-h-12 w-full max-w-md items-center justify-center rounded-full px-4 text-sm font-semibold', actionColors)}>
        {t('Открыть редакцию')}
      </Link>
    </div>
  )

  return (
    <div className="flex min-h-dvh flex-col pb-28">
      <TopBar back={!locked && back} title={t('Новый договор')} sub={t('Шаг ') + (details ? 2 : 1) + t(' из 2')} wrapTitle />
      <div className="mx-auto w-full max-w-2xl space-y-4 px-5 pt-2">
        {wq.error && <p role="alert" className="text-sm text-[var(--rose-ink)]">{wq.error}</p>}
        {slot ? (
          <section aria-label={t('Выбранная сделка')} className="rounded-2xl border border-[var(--line)] bg-[var(--card)] px-4 py-3">
            <p className="text-xs text-[var(--ink2)]">{t('Выбранная сделка')}</p>
            <p className="mt-1 break-words text-sm font-semibold">{slot.vendor || t('Исполнитель не выбран')}</p>
            <p className="mt-1 break-words text-sm text-[var(--ink2)]">{t(slot.label)} · {facts.amount}</p>
          </section>
        ) : (
          <section aria-label={t('Выберите сделку')} className="space-y-2">
            <p className="text-sm text-[var(--ink2)]">{dealId && slotsState === 'ready'
              ? t('Сделка по ссылке недоступна. Выберите другую.')
              : t('Договор оформляется по сделке — выберите, с кем он:')}</p>
            {slotsState === 'ready' && !bookedSlots.length && <p className="text-sm text-[var(--ink2)]">{t('Забронированных сделок пока нет — договор появится вместе с первой бронью.')}</p>}
            {slotsState === 'error' && <p role="alert" className="text-sm text-[var(--rose-ink)]">{t('Сервер недоступен. Попробуйте позже')}</p>}
            {slotsState === 'loading' && <p role="status" className="text-sm text-[var(--ink2)]">{t('Загружаем…')}</p>}
            {slotsState === 'idle' && <p className="text-sm text-[var(--ink2)]">{noWeddingText(weddingsState)}</p>}
            {bookedSlots.map(item => (
              <button key={item.dealId} type="button" disabled={locked} onClick={() => chooseSlot(item.dealId!)}
                className="press card-s flex min-h-12 w-full items-center gap-3 p-3.5 text-left">
                <div className="min-w-0 flex-1 break-words">
                  <b className="block text-sm">{item.vendor ?? t('Исполнитель не выбран')}</b>
                  <p className="text-xs text-[var(--ink2)]">{t(item.label)}{item.price != null ? ' · ' + fmt(item.price) : ''}</p>
                </div>
                <FileText size={16} aria-hidden="true" className="shrink-0 text-[var(--ink2)]" />
              </button>
            ))}
          </section>
        )}

        {details ? (
          <section aria-labelledby="contract-details" className="card space-y-4 p-4">
            <div className="space-y-1">
              <h2 ref={stepHeading} tabIndex={-1} id="contract-details" className="font-serif-d text-xl">{t('Реквизиты договора')}</h2>
              <p className="break-words text-sm font-semibold">{t(template.name)}</p>
              {template.code === 'universal' && template.id !== 'c6' && <p className="text-sm text-[var(--ink2)]">{t('Используется универсальный шаблон текста.')}</p>}
            </div>
            <label className="block text-sm font-medium">
              {t('Заказчик *')}
              <input className={inputClass} value={customer} disabled={locked} onChange={event => setCustomer(event.target.value)} placeholder={t('ФИО заказчика — как в паспорте')} />
            </label>
            <label className="block text-sm font-medium">
              {t('Исполнитель *')}
              <input className={inputClass} value={performerName} disabled={locked} onChange={event => setPerformer(event.target.value)} placeholder={t('ФИО или название исполнителя')} />
            </label>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div className="min-w-0"><dt className="text-[var(--ink2)]">{t('Дата оказания услуги')}</dt><dd className="mt-1 break-words font-semibold">{facts.date}</dd></div>
              <div className="min-w-0"><dt className="text-[var(--ink2)]">{t('Сумма')}</dt><dd className="mt-1 break-words font-semibold">{facts.amount}</dd></div>
            </dl>
            <div>
              <label className="block text-sm font-medium">
                {t('Паспортные данные заказчика')}
                <input className={inputClass} value={passport} disabled={locked} onChange={event => setPassport(event.target.value)} placeholder={t('Заполните перед подписанием')} aria-describedby="contract-passport-hint" />
              </label>
              <p id="contract-passport-hint" className="mt-1 text-xs text-[var(--ink2)]">{t('Необязательно для черновика.')}</p>
            </div>
          </section>
        ) : (
          <section aria-labelledby="contract-templates" className="space-y-2">
            <h2 ref={stepHeading} tabIndex={-1} id="contract-templates" className="font-serif-d text-xl">{t('Шаблон договора')}</h2>
            {!!selectedId && !selectedTemplate && <p role="status" className="text-sm text-[var(--ink2)]">{t('Шаблон по ссылке недоступен. Выберите подходящий вариант.')}</p>}
            {templateChange && <p role="status" className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-3 text-sm text-[var(--ink2)]">
              {templateChange === 'different'
                ? t('В черновике изменится шаблон текста. Сделка и реквизиты сохранены.')
                : t('У выбранных вариантов общий шаблон текста. Сделка и реквизиты сохранены.')}
            </p>}
            {contractTemplates.map(item => {
              const active = template.id === item.id
              return <button key={item.id} type="button" aria-pressed={active} disabled={locked} onClick={() => chooseTemplate(item.id)}
                className={cn('press card-s flex min-h-12 w-full items-center gap-3 p-3 text-left', active && 'outline outline-1 -outline-offset-1 outline-[var(--rose-ink)]')}>
                <Tile icon={item.icon} tile={item.tile} size={38} />
                <div className="min-w-0 flex-1 break-words">
                  <b className="block text-sm">{t(item.name)}</b>
                  <p className="mt-0.5 text-xs text-[var(--ink2)]">{t(item.desc)}</p>
                </div>
                {active && <Check size={18} aria-hidden="true" className="shrink-0 text-[var(--rose-ink)]" />}
              </button>
            })}
          </section>
        )}

        {details && <p className="text-xs text-[var(--ink2)]">{t('Шаблон — информационный, не заменяет консультацию юриста')}</p>}
        {error && <p role="alert" className="text-sm text-[var(--rose-ink)]">{error}</p>}
      </div>

      <div className={cn(
        'mx-auto mt-auto w-full max-w-2xl space-y-2 px-5 pt-5',
        !details && canOpenDetails && 'sticky bottom-[calc(64px+max(14px,env(safe-area-inset-bottom)))] z-10 bg-[var(--bg)] pb-2 md:static md:bg-transparent md:pb-0',
      )}>
        {checking ? (
          <>
            <p role="status" className="text-sm text-[var(--ink2)]">{expired
              ? t('Срок проверки истёк. Найдите черновик в документах.')
              : t('Сохранение пока не подтверждено. Повторная проверка запрашивает результат той же попытки.')}</p>
            {!expired && <button type="button" disabled={busy} onClick={() => void generate()}
              className={cn('press min-h-12 w-full rounded-full px-4 font-semibold disabled:opacity-50', actionColors)}>
              {busy ? t('Оформляем…') : t('Проверить сохранение')}
            </button>}
            <Link to={documentsPath} className="flex min-h-11 items-center justify-center text-sm underline">{t('Открыть документы')}</Link>
          </>
        ) : details ? (
          <>
            <button type="button" disabled={!canCreate || busy} onClick={() => void generate()}
              className={cn('press min-h-12 w-full rounded-full px-4 font-semibold disabled:opacity-50', actionColors)}>
              {busy ? t('Оформляем…') : t('Создать черновик договора')}
            </button>
            <button type="button" disabled={busy} onClick={backToTemplates} className="flex min-h-11 w-full items-center justify-center gap-2 text-sm underline disabled:opacity-50">
              <ArrowLeft size={16} aria-hidden="true" /> {t('Назад к шаблону')}
            </button>
          </>
        ) : (
          <button type="button" disabled={!canOpenDetails || busy} onClick={nextStep}
            className={cn('press min-h-12 w-full rounded-full px-4 font-semibold disabled:opacity-50', actionColors)}>{t('Далее')}</button>
        )}
      </div>

      <AlertDialog open={askLeave} onOpenChange={setAskLeave}>
        <AlertDialogContent>
          <AlertDialogTitle>{t('Выйти из мастера договора?')}</AlertDialogTitle>
          <AlertDialogDescription>{t('При выходе введённые реквизиты будут удалены. Черновик ещё не создан.')}</AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('Продолжить редактирование')}</AlertDialogCancel>
            <AlertDialogAction onClick={leave}>{t('Выйти')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
