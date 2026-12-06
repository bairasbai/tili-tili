import { useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { Upload } from 'lucide-react'
import { explainError } from '@/lib/api/useApi'
import type { getGuests } from '@/lib/api/weddingData'
import type { GuestImportRow, importGuests } from '@/lib/api/weddingWrite'
import { GUEST_IMPORT_FILE_MAX, GUEST_IMPORT_MAX, parseBulkGuestList, previewBulkGuests } from '@/lib/guestBulkImport'
import { t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { cn, plural } from '@/lib/utils'

type ImportResult = Awaited<ReturnType<typeof importGuests>>
type ImportReceipt = { createdCount: number; skipped: ImportResult['skipped'] }

type Props = {
  weddingId: string | null
  guests: Awaited<ReturnType<typeof getGuests>> | null
  canImportPhone: boolean
  onImport: (rows: GuestImportRow[], assertCurrent: () => void) => Promise<ImportResult>
  onClose: () => void
  onInvitations?: () => void
}

const secondaryAction = 'press min-h-10 rounded-xl px-3 text-[12px] font-semibold text-[var(--soft)]'

export function GuestBulkImportAndInviteCard(props: Props) {
  const scope = useLegacySessionKey(JSON.stringify([props.weddingId, props.canImportPhone]))
  return <GuestBulkImportPanel key={scope} scope={scope} {...props} />
}

function GuestBulkImportPanel({ weddingId, guests, canImportPhone, onImport, onClose, onInvitations, scope }: Props & { scope: string }) {
  const capture = useLegacyActionScope(scope, weddingId)
  const [text, setText] = useState('')
  const [csvFile, setCsvFile] = useState(false)
  const [reading, setReading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [result, setResult] = useState<ImportReceipt | null>(null)
  const pendingRead = useRef<FileReader | null>(null)
  const pendingImport = useRef<symbol | null>(null)

  useLayoutEffect(() => () => {
    const reader = pendingRead.current
    pendingRead.current = null
    reader?.abort()
    pendingImport.current = null
  }, [])

  const draft = useMemo(() => parseBulkGuestList(text, csvFile), [text, csvFile])
  const preview = useMemo(() => previewBulkGuests(draft.rows, guests, canImportPhone), [draft.rows, guests, canImportPhone])
  const clean = preview.filter(row => !row.error && !row.duplicate && !row.phoneRestricted)
  const tooMany = clean.length > GUEST_IMPORT_MAX

  function stopReading() {
    const reader = pendingRead.current
    pendingRead.current = null
    reader?.abort()
    setReading(false)
  }

  function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || pendingImport.current) return
    stopReading()
    setFailure(null)
    setResult(null)
    if (!/\.(csv|txt)$/i.test(file.name) || file.size > GUEST_IMPORT_FILE_MAX) {
      setFailure('Выберите файл CSV или TXT размером до 256 КиБ.')
      return
    }

    const session = capture()
    const reader = new FileReader()
    pendingRead.current = reader
    setReading(true)
    reader.onloadend = () => {
      if (pendingRead.current !== reader || !session.isCurrent()) return
      pendingRead.current = null
      setReading(false)
      try {
        if (!(reader.result instanceof ArrayBuffer)) throw new Error('Missing file')
        setText(new TextDecoder('utf-8', { fatal: true }).decode(reader.result))
        setCsvFile(/\.csv$/i.test(file.name))
      } catch {
        setFailure('Не удалось прочитать файл. Сохраните его в UTF-8 и повторите.')
      }
    }
    reader.readAsArrayBuffer(file)
  }

  async function submit() {
    if (pendingImport.current || pendingRead.current || !clean.length || tooMany || draft.error) return
    if (!weddingId) {
      setFailure('Сначала создайте свадьбу — гости живут в ней')
      return
    }
    const session = capture()
    const token = Symbol()
    const assertCurrent = () => {
      session.assertCurrent()
      if (pendingImport.current !== token) throw new Error('Guest import panel closed')
    }
    pendingImport.current = token
    setImporting(true)
    setFailure(null)
    setResult(null)
    try {
      const rows: GuestImportRow[] = clean.map(row => ({
        name: row.name,
        ...(row.phone ? { phone: row.phone } : {}),
        ...(row.plusOne ? { plusOne: true } : {}),
      }))
      const response = await onImport(rows, assertCurrent)
      assertCurrent()
      if (!Array.isArray(response?.created) || !Array.isArray(response.skipped) ||
        response.created.length + response.skipped.length !== clean.length ||
        response.created.some(guest => typeof guest?.id !== 'string' || !guest.id) ||
        new Set(response.skipped.map(row => row?.index)).size !== response.skipped.length ||
        response.skipped.some(row => !Number.isInteger(row?.index) || !clean[row.index] ||
          typeof row.name !== 'string' || (row.reason !== 'duplicate' && row.reason !== 'invalid'))) {
        throw new Error('Invalid guest import response')
      }
      const invalid = new Set(response.skipped.filter(row => row.reason === 'invalid').map(row => clean[row.index]!.index))
      const retained = preview.filter(row => row.error || row.phoneRestricted || invalid.has(row.index)).map(row => row.raw)
      setResult({ createdCount: response.created.length, skipped: response.skipped })
      setText(retained.length ? [draft.header, ...retained].filter(row => row !== undefined).join('\n') : '')
      if (!retained.length) setCsvFile(false)
    } catch (error) {
      if (pendingImport.current === token && session.isCurrent()) setFailure(explainError(error))
    } finally {
      if (pendingImport.current === token && session.isCurrent()) {
        pendingImport.current = null
        setImporting(false)
      }
    }
  }

  function close() {
    pendingImport.current = null
    stopReading()
    onClose()
  }

  const parseFailure = draft.error === 'csv' ? 'Не удалось разобрать CSV. Проверьте разделители и кавычки.'
    : draft.error === 'columns' ? 'Поддерживаются только столбцы «Имя», «Телефон» и «+1». Удалите лишние или повторяющиеся столбцы.'
    : draft.error === 'nameColumn' ? 'Добавьте в CSV столбец «Имя».' : null

  return (
    <div className="card space-y-2.5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12.5px] font-semibold">{t('Добавить списком')}</p>
        <label className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--line)] px-3 text-[12px] font-semibold focus-within:ring-2 focus-within:ring-[var(--rose-deep)] has-[:disabled]:opacity-50">
          <Upload size={14} aria-hidden="true" />{t('Выбрать CSV или TXT')}
          <input type="file" accept=".csv,.txt" className="sr-only" disabled={importing} onChange={readFile} />
        </label>
      </div>
      <textarea autoFocus value={text} disabled={importing} onChange={event => {
        stopReading()
        setText(event.target.value)
        if (!event.target.value) setCsvFile(false)
        setFailure(null)
        setResult(null)
      }} rows={5} aria-label={t('Список гостей')}
        placeholder={t('Каждый гость — с новой строки. В строке через запятую: имя, телефон, +1')}
        className="w-full resize-y rounded-2xl bg-[var(--bg)] px-4 py-3 text-[13px] placeholder:text-[var(--soft2)]" />
      <p className="text-[10.5px] text-[var(--soft2)]">{t('Например: Анна Петрова, +7 917 000-11-22, +1')}</p>
      {reading && <p role="status" className="text-[11.5px] text-[var(--soft)]">{t('Читаем файл…')}</p>}
      {preview.length > 0 && (
        <ul className="max-h-60 space-y-1 overflow-y-auto">
          {preview.map(row => (
            <li key={row.index} className="flex items-center gap-2 text-[12px]">
              <span className={cn('min-w-0 flex-1 break-words', (row.error || row.duplicate || row.phoneRestricted) && 'text-[var(--soft)]')}>
                {row.error ? row.raw : [row.name, row.phone, row.plusOne ? t('с +1') : null].filter(Boolean).join(' · ')}
              </span>
              {row.error === 'name' && <span className="text-[10px] font-bold text-[var(--rose-ink)]">{t('нет имени')}</span>}
              {row.error === 'phone' && <span className="text-[10px] font-bold text-[var(--rose-ink)]">{t('телефон не распознан')}</span>}
              {row.error === 'field' && <span className="text-[10px] font-bold text-[var(--rose-ink)]">{t('Проверьте лишние поля в строке')}</span>}
              {row.error === 'plusOne' && <span className="text-[10px] font-bold text-[var(--rose-ink)]">{t('Проверьте значение «+1»')}</span>}
              {row.phoneRestricted && <span className="text-[10px] font-bold text-[var(--rose-ink)]">{t('Телефоны может импортировать только пара')}</span>}
              {row.duplicate && <span className="text-[10px] font-bold text-[var(--honey-ink)]">{t('уже в списке')}</span>}
            </li>
          ))}
        </ul>
      )}
      {tooMany && <p className="text-[11px] text-[var(--rose-ink)]">{t('За раз — не больше 300 гостей: разделите список')}</p>}
      {(failure || parseFailure) && <p role="alert" className="text-[11.5px] leading-relaxed text-[var(--rose-ink)]">{t(failure ?? parseFailure ?? '')}</p>}
      {result && (
        <div role="status" className="text-[11.5px] leading-relaxed text-[var(--ink2)]">
          <p className="font-semibold">{t('Добавлено')} {result.createdCount} · {t('пропущено')} {result.skipped.length}</p>
          {result.skipped.map(row => (
            <p key={row.index} className="text-[var(--soft)]">{row.name} — {row.reason === 'duplicate' ? t('уже в списке') : t('строка не прошла проверку')}</p>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {result && result.createdCount > 0 && onInvitations && (
          <button type="button" className={`${secondaryAction} mr-auto`} onClick={() => {
            if (capture().isCurrent()) onInvitations()
          }}>{t('К именным приглашениям')}</button>
        )}
        <button type="button" onClick={close} className={secondaryAction}>{t('Закрыть')}</button>
        <button type="button" disabled={importing || reading || !clean.length || tooMany || !!draft.error} onClick={() => void submit()}
          className="press grad min-h-10 rounded-full px-5 text-[12px] font-bold text-[var(--on-grad)] disabled:opacity-50">
          {importing ? t('Добавляем…') : `${t('Добавить')} ${clean.length} ${plural(clean.length, t('гостя'), t('гостей'), t('гостей'))}`}
        </button>
      </div>
    </div>
  )
}
