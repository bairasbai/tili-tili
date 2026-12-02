import { useRef, useState } from 'react'
import { getSlots, getWedding } from '@/lib/api/weddingData'
import { explainError } from '@/lib/api/useApi'
import { dayXContactCards, dayXContacts, isDayXContactRole } from '@/lib/dayXContacts'
import { t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

type Props = { weddingId: string; actorId: string; role: string }

export function DayXContactDownload(props: Props) {
  const scope = useLegacySessionKey(JSON.stringify([props.weddingId, props.actorId, props.role]))
  return <SessionContactDownload key={scope} scope={scope} {...props} />
}

function SessionContactDownload({ weddingId, actorId, role, scope }: Props & { scope: string }) {
  const capture = useLegacyActionScope(scope, weddingId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pending = useRef(false)

  async function save() {
    if (pending.current || !navigator.onLine || !isDayXContactRole(role)) return
    const action = capture()
    if (!action.isCurrent()) return
    pending.current = true
    setBusy(true)
    setError(null)
    try {
      const currentRole = async () => (await getWedding(weddingId, action)).members?.find(member => member.user?.id === actorId)?.role
      if (await currentRole() !== role) {
        if (action.isCurrent()) setError(t('Доступ к контактам изменился. Обновите экран.'))
        return
      }
      const contacts = dayXContacts(await getSlots(weddingId, action))
      if (await currentRole() !== role) {
        if (action.isCurrent()) setError(t('Доступ к контактам изменился. Обновите экран.'))
        return
      }
      if (!action.isCurrent() || !navigator.onLine) return
      if (!contacts.length) {
        setError(t('В актуальном списке нет телефонов для выгрузки.'))
        return
      }
      const href = URL.createObjectURL(new Blob([dayXContactCards(contacts)], { type: 'text/vcard;charset=utf-8' }))
      const link = document.createElement('a')
      link.href = href
      link.download = 'tili-day-contacts.vcf'
      link.hidden = true
      document.body.appendChild(link)
      try { link.click() } finally {
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(href), 1000)
      }
    } catch (e) {
      if (action.isCurrent()) setError(explainError(e))
    } finally {
      pending.current = false
      if (action.isCurrent()) setBusy(false)
    }
  }

  return (
    <div className="mt-3">
      <button type="button" onClick={() => void save()} disabled={busy} aria-busy={busy}
        className="press min-h-11 rounded-lg bg-[var(--card)] px-3 text-[12px] font-semibold disabled:opacity-50">
        {t(busy ? 'Проверяем контакты…' : 'Скачать контакты (.vcf)')}
      </button>
      {error && <p role="alert" className="mt-2 text-[12px] text-[var(--rose-ink)]">{error}</p>}
    </div>
  )
}
