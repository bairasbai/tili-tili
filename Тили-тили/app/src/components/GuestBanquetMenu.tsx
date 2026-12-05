import { useId, useRef, useState } from 'react'
import { getGuestBanquetMenu, saveGuestBanquetDish } from '@/lib/api/banquetMenus'
import { explainError, useApi } from '@/lib/api/useApi'
import { t } from '@/lib/i18n'
import { useLiveAccess } from '@/lib/offlineProgramHooks'
import { useLegacyActionScope } from '@/lib/useLegacyActionScope'

export function GuestBanquetMenu({ token, eventId, participation, checking }: {
  token: string; eventId: string; participation: string; checking: boolean
}) {
  const capture = useLegacyActionScope(token + '/' + eventId)
  const q = useApi(() => getGuestBanquetMenu(token, eventId, capture()), [capture, token, eventId, participation])
  const online = useLiveAccess(q.reload, true)
  const heading = useId()
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const current = q.data
  if (!online || checking) return null
  if (q.loading || q.refreshing || busy) return <p role="status">{t(busy ? 'Отправляем…' : 'Проверяем доступ…')}</p>
  if (q.error || q.forbidden) return <div>
    <p role="alert">{q.error ?? q.forbiddenText}</p>
    <button type="button" onClick={q.reload} className="press min-h-11 underline">{t('Повторить')}</button>
  </div>
  if (!current?.revision || !current.options.length) return null
  const menuRevision = current.revision
  const people = current.people.filter(person => person.attending)

  async function choose(guestId: string, optionId: string | null, expectedRevision: string | null) {
    if (saving.current || !navigator.onLine) return
    const access = capture()
    saving.current = true
    setBusy(true)
    setError(null)
    try {
      await saveGuestBanquetDish(token, eventId, { guestId, optionId, menuRevision, expectedRevision }, access)
    } catch (failure) {
      if (access.isCurrent()) setError(explainError(failure))
    } finally {
      saving.current = false
      if (access.isCurrent()) { q.reload(); setBusy(false) }
    }
  }

  return <section className="space-y-2 border-t border-current/15 pt-3" aria-labelledby={heading}>
    <h4 id={heading} className="font-semibold">{t('Меню банкета')}</h4>
    {error && <p role="alert">{error}</p>}
    {!people.length && <p>{t('Подтвердите участие, чтобы выбрать блюдо.')}</p>}
    {current.closed && people.length > 0 && <p>{t('Срок выбора блюда прошёл.')}</p>}
    {people.map(person => <label key={person.guestId} className="block">
      <span>{person.name}</span>
      <select value={person.choice.optionId ?? ''} disabled={current.closed}
        onChange={event => void choose(person.guestId, event.target.value || null, person.choice.revision)}
        className="card-s block w-full min-h-11 rounded-lg p-2">
        <option value="">{t('Без выбора')}</option>
        {current.options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
      </select>
    </label>)}
  </section>
}
