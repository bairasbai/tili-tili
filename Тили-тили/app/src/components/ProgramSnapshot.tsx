import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, RefreshCw } from 'lucide-react'
import { ApiError } from '@/lib/api/client'
import type { VendorProgram, VendorProgramAck } from '@/lib/api/vendor'
import { explainError } from '@/lib/api/useApi'
import { getI18nLang, t } from '@/lib/i18n'
import { formatWeddingDate } from '@/lib/weddingDate'

function moment(iso: string | null, zone: string | null): string {
  if (!iso) return t('Время не задано')
  try {
    if (!zone) throw new RangeError('Unknown zone')
    const date = new Date(iso), locale = getI18nLang() === 'en' ? 'en-GB' : 'ru-RU'
    return `${date.toLocaleDateString(locale, { timeZone: zone })} · ${new Intl.DateTimeFormat(locale, { timeZone: zone, hour: '2-digit', minute: '2-digit', second: '2-digit', ...(date.getMilliseconds() ? { fractionalSecondDigits: 3 as const } : {}) }).format(date)}`
  } catch { return `${t('Часовой пояс неизвестен')} · ${iso}` }
}

function formatProgramUpdatedAt(value: string): string {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return t('Неизвестно')
  return new Intl.DateTimeFormat(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU', {
    dateStyle: 'long', timeStyle: 'short',
  }).format(time)
}

export function ProgramSnapshot({ program, etag, reload, acknowledge, onRefused, offlineSavedAt, reloadDisabled = false }: {
  program: VendorProgram
  etag: string | null
  reload: () => void
  acknowledge: (readToken: string, etag: string) => Promise<VendorProgramAck>
  onRefused?: (error: ApiError) => void
  offlineSavedAt?: string
  reloadDisabled?: boolean
}) {
  const [checked, setChecked] = useState(false)
  const versionId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [receipt, setReceipt] = useState<VendorProgramAck | null>(null)
  const inFlight = useRef(false)
  const alive = useRef(true)
  const confirmButton = useRef<HTMLButtonElement>(null)
  const reloadButton = useRef<HTMLButtonElement>(null)
  const restoreReloadFocus = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useLayoutEffect(() => {
    if ((!invalid && !receipt) || busy || !restoreReloadFocus.current) return
    restoreReloadFocus.current = false
    if (document.activeElement === document.body) reloadButton.current?.focus()
  }, [invalid, receipt, busy])
  useEffect(() => {
    if (offlineSavedAt || !program.expiresAt || program.acknowledgedAt || receipt) return
    const timer = window.setTimeout(() => {
      if (confirmButton.current && confirmButton.current === document.activeElement) restoreReloadFocus.current = true
      setInvalid(true); setError(t('Срок просмотра истёк — откройте программу заново'))
    }, Math.max(0, Date.parse(program.expiresAt) - Date.now()))
    return () => window.clearTimeout(timer)
  }, [offlineSavedAt, program.expiresAt, program.acknowledgedAt, receipt])
  const ack = async (button: HTMLButtonElement) => {
    if (offlineSavedAt || !checked || inFlight.current || invalid || !program.readToken || etag !== `"${program.sourceVersion}"`) return
    inFlight.current = true; setBusy(true); setError(null)
    try {
      const result = await acknowledge(program.readToken, etag)
      if (!alive.current) return
      if (document.activeElement === button) restoreReloadFocus.current = true
      if (result.sourceVersion !== program.sourceVersion) { setInvalid(true); setError(t('Версия ответа не совпадает — откройте программу заново')); return }
      setReceipt(result)
    } catch (e) {
      if (!alive.current) return
      const refused = e instanceof ApiError && e.kind === 'http' && e.status >= 400 && e.status < 500
      const stale = refused && e.status === 409
      if (refused) {
        if (stale && document.activeElement === button) restoreReloadFocus.current = true
        setInvalid(true)
      }
      if (e instanceof ApiError && [401, 403, 404, 410].includes(e.status)) onRefused?.(e)
      setError(stale ? t('Программа изменилась или просмотр истёк — откройте её заново') : explainError(e))
    } finally { inFlight.current = false; if (alive.current) setBusy(false) }
  }
  const acknowledgedAt = receipt?.acknowledgedAt ?? program.acknowledgedAt
  const mayAcknowledge = !offlineSavedAt && program.requiresAcknowledgment
  const proofMissing = etag !== `"${program.sourceVersion}"` || !program.readToken || !program.expiresAt
  return <section aria-label={t('Разрешённая программа')} className="break-words">
    {offlineSavedAt && <p role="status" className="text-xs leading-relaxed border-b border-[var(--line)] pb-3 mb-3">{t('Офлайн-копия')} · {new Date(offlineSavedAt).toLocaleString(getI18nLang() === 'en' ? 'en-GB' : 'ru-RU')}. {t('Актуальность и доступ не проверены.')}</p>}
    {error && <p role="alert" className="text-sm text-[var(--rose-ink)] mb-3">{error}</p>}
    {!invalid && <>
      <h1 className="text-lg font-semibold">{program.wedding}</h1>
      <p className="text-xs text-[var(--soft)] mt-1">{t('Версия программы:')} {program.sourceVersion}</p>
      <p className="text-xs text-[var(--soft)] mt-1">{t('Изменено:')} {program.updatedAt ? <time dateTime={program.updatedAt}>{formatProgramUpdatedAt(program.updatedAt)}</time> : t('Неизвестно')}</p>
      {program.blocks.length === 0 && <p className="text-sm mt-4">{t('Назначенных блоков нет')}</p>}
      <ol className="divide-y divide-[var(--line)] mt-3">
        {program.blocks.map(block => {
          const eventLocation = block.event.location?.trim()
          const blockLocation = block.location?.trim()
          return <li key={block.id} className="py-4">
            <h2 className="text-sm font-semibold">{block.name}</h2>
            <p className="text-xs text-[var(--soft)] mt-1">{block.event.name} · {formatWeddingDate(block.event.date) || t('Дата не назначена')} · {block.event.timeZone ?? t('Часовой пояс неизвестен')}</p>
            <dl className="text-xs mt-2 space-y-1">
              <div><dt className="inline font-semibold">{t('Начало:')} </dt><dd className="inline">{moment(block.startsAt, block.event.timeZone)}</dd></div>
              <div><dt className="inline font-semibold">{t('Окончание:')} </dt><dd className="inline">{block.endsAt ? moment(block.endsAt, block.event.timeZone) : t('Окончание неизвестно')}</dd></div>
              {eventLocation && <div><dt className="font-semibold">{t('Место мероприятия')}</dt><dd className="[overflow-wrap:anywhere]">{eventLocation}</dd></div>}
              {blockLocation && blockLocation !== eventLocation && <div><dt className="font-semibold">{t('Место блока')}</dt><dd className="[overflow-wrap:anywhere]">{blockLocation}</dd></div>}
              {!eventLocation && !blockLocation && <div><dt className="font-semibold">{t('Место мероприятия')}</dt><dd>{t('Место пока не указано')}</dd></div>}
              <div><dt className="inline font-semibold">{t('Роль:')} </dt><dd className="inline">{block.roles.map(role => t(role === 'responsible' ? 'Ответственный' : 'Участник')).join(', ')}</dd></div>
              <div><dt className="inline font-semibold">{t('Длительность:')} </dt><dd className="inline">{block.durationMinutes === null ? t('Длительность неизвестна') : `${block.durationMinutes} ${t('мин')}`}</dd></div>
              <div><dt className="inline font-semibold">{t('Переезд:')} </dt><dd className="inline">{block.travelMinutes} {t('мин')} · {t('Запас:')} {block.bufferMinutes} {t('мин')}</dd></div>
            </dl>
            {block.fixed && <p className="text-xs mt-2">{t('Фиксированное начало')}</p>}
            {block.outdoor && <p className="text-xs mt-1">{t('На открытом воздухе')}</p>}
            {block.dependsOn.length > 0 && <p className="text-xs mt-1">{t('После блоков:')} {block.dependsOn.map(id => program.blocks.find(b => b.id === id)?.name ?? t('Неизвестно')).join(', ')}</p>}
          </li>
        })}
      </ol>
      {(acknowledgedAt || mayAcknowledge) && <p role="status" className={acknowledgedAt ? 'text-sm flex items-start gap-2 mt-4' : undefined}>
        {acknowledgedAt && <><Check size={18} className="shrink-0" aria-hidden="true" /><span>{t(offlineSavedAt ? 'Подтверждено в сохранённом снимке' : 'Версия подтверждена')} · {acknowledgedAt}</span></>}
      </p>}
      {!acknowledgedAt && mayAcknowledge && <div className="border-t border-[var(--line)] pt-4 mt-3">
        {proofMissing && <p role="alert" className="text-sm">{t('Данные просмотра неполные — откройте программу заново')}</p>}
        <p id={versionId} className="mb-2 text-sm font-semibold">{t('Версия программы:')} {program.sourceVersion}</p>
        <label className="flex items-start gap-3 text-sm"><input type="checkbox" aria-describedby={versionId} checked={checked} disabled={busy || proofMissing} onChange={e => setChecked(e.target.checked)} className="h-5 w-5 shrink-0 mt-0.5" /><span>{t('Я ознакомился с этой версией программы')}</span></label>
        <button ref={confirmButton} onClick={e => void ack(e.currentTarget)} disabled={!checked || proofMissing} aria-disabled={busy || undefined}
          className="press w-full min-h-12 rounded-[8px] bg-[var(--primary-action)] text-[var(--primary-action-ink)] text-sm font-semibold px-3 py-2 mt-3 disabled:opacity-40 aria-disabled:opacity-40">{busy ? t('Секунду…') : error ? t('Повторить подтверждение') : t('Подтвердить ознакомление')}</button>
      </div>}
    </>}
    <button ref={reloadButton} onClick={reload} disabled={busy || reloadDisabled} className="press flex items-center gap-2 min-h-11 mt-3 text-sm disabled:opacity-40"><RefreshCw size={16} />{t('Открыть заново')}</button>
  </section>
}
