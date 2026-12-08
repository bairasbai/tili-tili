import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { OwnedPdfButton } from './OwnedPdfButton'
import { canPrepareDayXBrief, dayXBriefPages, type BriefMaterial, type BriefParts } from '@/lib/dayXBrief'
import { getI18nLang, t } from '@/lib/i18n'

export function DayXMasterPdfCard({ weddingId, material, revision, ready, readable, readFresh, invalidate }: {
  weddingId: string
  material: BriefMaterial
  revision: string | null
  ready: BriefParts
  readable: BriefParts
  readFresh: (parts: BriefParts) => Promise<{ material: BriefMaterial; revision: string | null }>
  invalidate: (parts: BriefParts) => void
}) {
  // A printout can leave the device. Including team phone numbers is opt-in.
  const [parts, setParts] = useState<BriefParts>({ timeline: true, contacts: false })
  const [needsRetry, setNeedsRetry] = useState(false)
  const language = getI18nLang()
  const pages = useMemo(() => dayXBriefPages(material, parts, language, t), [material, parts, language])
  const selectedRevision = parts.timeline ? revision : null
  const snapshot = useMemo(() => JSON.stringify([selectedRevision, language, parts, pages]), [selectedRevision, language, parts, pages])
  const panel = useRef<HTMLDivElement>(null)
  const current = useRef<{ weddingId: string; snapshot: string } | null>(null)
  useLayoutEffect(() => {
    current.current = { weddingId, snapshot }
    return () => { current.current = null }
  }, [weddingId, snapshot])
  function failed() {
    if (current.current?.weddingId !== weddingId || current.current.snapshot !== snapshot) return
    setNeedsRetry(true)
    invalidate(parts)
  }
  async function verifyAccess() {
    setNeedsRetry(false)
    try {
      const fresh = await readFresh(parts)
      if (fresh.revision === selectedRevision && getI18nLang() === language &&
        JSON.stringify(dayXBriefPages(fresh.material, parts, language, t)) === JSON.stringify(pages)) return
    } catch (cause) {
      failed()
      throw cause
    }
    failed()
    throw new Error('Day X brief changed')
  }

  return <div ref={panel} className="rounded-[26px] p-5 bg-[var(--card)] space-y-2">
    <h2 className="text-[13.5px] font-semibold">{t('Папка Дня X')}</h2>
    <p className="text-[11px] opacity-70">{t('PDF создаётся на устройстве. Флажок управляет только разделом контактов. Номера и другие контакты, введённые вручную в название или адрес, остаются в PDF. Проверьте файл перед отправкой.')}</p>
    <div className="flex flex-wrap gap-x-4">
      <label className="min-h-11 inline-flex items-center gap-1.5">
        <input type="checkbox" checked={parts.timeline} onChange={() => setParts(p => ({ ...p, timeline: !p.timeline }))} />
        {t('Тайминг')}
      </label>
      <label className="min-h-11 inline-flex items-center gap-1.5">
        <input type="checkbox" checked={parts.contacts} onChange={() => setParts(p => ({ ...p, contacts: !p.contacts }))} />
        {t('Контакты команды и подрядчиков')}
      </label>
    </div>
    {needsRetry && <p role="status" className="text-[12px] opacity-75">
      {t('Папка не скачана. Проверьте данные и повторите.')}
    </p>}
    <OwnedPdfButton weddingId={weddingId} snapshot={snapshot}
      disabled={!canPrepareDayXBrief(parts, readable) || pages.length === 0} startDisabled={!canPrepareDayXBrief(parts, ready)}
      label={t('Скачать PDF Дня X')} canExport={() => navigator.onLine && !!panel.current && !panel.current.closest('[hidden]')} verifyAccess={verifyAccess}
      createDocument={() => ({ filename: 'tili-day-x.pdf', title: t('Папка Дня X'), body: pages, pageSize: 'A4' })} />
  </div>
}
