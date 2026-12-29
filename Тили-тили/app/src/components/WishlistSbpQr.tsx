import { useEffect, useState, type FormEvent } from 'react'
import { useApi } from '@/lib/api/useApi'
import { listMyWeddings } from '@/lib/api/wedding'
import { loadQrPngRenderer } from '@/lib/qrPng'
import { t } from '@/lib/i18n'
import { parseSbpGiftLink } from '@/lib/sbpGiftLink'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

function storedLink(key: string): string | null {
  try { return parseSbpGiftLink(localStorage.getItem(key) ?? '') }
  catch { return null }
}

export function WishlistSbpAccess({ weddingId }: { weddingId: string }) {
  const session = useLegacySessionKey(weddingId)
  return <WishlistSbpAccessCheck key={session} weddingId={weddingId} />
}

function WishlistSbpAccessCheck({ weddingId }: { weddingId: string }) {
  const capture = useLegacyActionScope(weddingId, weddingId)
  const membership = useApi(() => listMyWeddings({ assertCurrent: capture().assertCurrent }), [capture])
  const { reload } = membership

  useEffect(() => {
    const onVisibility = () => { if (document.visibilityState === 'visible') reload() }
    window.addEventListener('focus', reload)
    window.addEventListener('online', reload)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', reload)
      window.removeEventListener('online', reload)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [reload])

  if (membership.loading || membership.refreshing || !membership.data?.some(wedding => wedding.id === weddingId && wedding.role === 'couple')) return null
  return <WishlistSbpQr weddingId={weddingId} canUse={() => {
    try { return capture().isCurrent() } catch { return false }
  }} />
}

function WishlistSbpQr({ weddingId, canUse }: { weddingId: string; canUse: () => boolean }) {
  const key = `tt_sbp_url_${weddingId}`
  const [saved, setSaved] = useState(() => storedLink(key))
  const [input, setInput] = useState(saved ?? '')
  const [pageOnly, setPageOnly] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const render = useApi(async () => saved ? (await loadQrPngRenderer())(saved) : null, [saved])
  const confirmedLink = saved === input.trim() ? saved : null

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.storageArea !== localStorage || (event.key !== key && event.key !== null)) return
      const incoming = storedLink(key)
      setSaved(incoming)
      setInput(incoming ?? '')
      setPageOnly(false)
      setError(null)
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key])

  function store(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canUse()) return
    const link = parseSbpGiftLink(input)
    if (!link) {
      setError(t('Введите ссылку СБП с qr.nspk.ru.'))
      return
    }
    try {
      localStorage.setItem(key, link)
      setPageOnly(false)
      setError(null)
    } catch {
      setPageOnly(true)
      setError(t('Ссылка доступна до закрытия страницы.'))
    }
    setInput(link)
    setSaved(link)
  }

  function remove() {
    if (!canUse()) return
    try {
      localStorage.removeItem(key)
      setError(null)
    } catch {
      setError(t('Удалить ссылку из памяти устройства не удалось.'))
    }
    setSaved(null)
    setPageOnly(false)
    setInput('')
  }

  function openBank() {
    if (!confirmedLink || !canUse()) return
    const incoming = pageOnly ? confirmedLink : storedLink(key)
    if (incoming !== confirmedLink) {
      setSaved(incoming)
      setInput(incoming ?? '')
      setError(t('Ссылка СБП изменилась в другой вкладке. Проверьте её.'))
      return
    }
    window.open(confirmedLink, '_blank', 'noopener,noreferrer')
  }

  return <section className="card p-4 space-y-3">
    <h2 className="font-semibold">{t('QR СБП для денежного подарка')}</h2>
    <p className="text-sm leading-relaxed">{t('Покажите QR дарителю на этом устройстве. В приглашении он не появится.')}</p>
    <p className="text-sm text-[var(--soft)]">{t('Ссылка хранится на этом устройстве. Перевод подтверждается в банке.')}</p>
    <form onSubmit={store} className="space-y-2">
      <label className="block text-sm">
        {t('Ссылка СБП')}
        <input inputMode="url" maxLength={512} value={input} onChange={event => setInput(event.target.value)}
          className="block min-h-11 w-full rounded-xl bg-[var(--bg)] px-3" />
      </label>
      <button className="press min-h-11 px-3 rounded-xl border border-[var(--line)]" type="submit">{t('Создать QR СБП')}</button>
    </form>
    {error && <p role="alert" className="text-sm text-[var(--rose-ink)]">{error}</p>}
    {confirmedLink && <div className="space-y-2">
      {render.error && <p role="alert">{t('Сформировать QR не удалось.')}</p>}
      {render.data && !render.refreshing && <img src={render.data} width={180} height={180} alt={t('QR-код для перевода СБП')} />}
      <button type="button" onClick={openBank} className="press min-h-11 underline">
        {t('Открыть ссылку в банке')}
      </button>
    </div>}
    {saved && <button type="button" className="press min-h-11 underline" onClick={remove}>{t('Удалить ссылку СБП')}</button>}
  </section>
}
