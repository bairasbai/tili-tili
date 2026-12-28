import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { copyText } from '@/lib/utils'

type Props = { weddingId: string; guestId: string; url: string; onCopyStarted?: (reset: () => void) => void }

export function GuestInviteCopy({ weddingId, guestId, url, onCopyStarted }: Props) {
  const scope = useLegacySessionKey(JSON.stringify([weddingId, guestId, url]))
  return <CopyButton key={scope} scope={scope} url={url} onCopyStarted={onCopyStarted} />
}

function CopyButton({ scope, url, onCopyStarted }: Pick<Props, 'url' | 'onCopyStarted'> & { scope: string }) {
  const capture = useLegacyActionScope(scope)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pending = useRef(false)
  const [state, setState] = useState<'idle' | 'pending' | 'copied' | 'failed'>('idle')

  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current) }, [])

  async function copy() {
    if (pending.current) return
    const action = capture()
    let cancelled = false
    const isCurrent = () => !cancelled && navigator.onLine && action.isCurrent()
    if (!isCurrent()) return
    onCopyStarted?.(() => {
      cancelled = true
      if (!action.isCurrent()) return
      if (timer.current !== null) clearTimeout(timer.current)
      pending.current = false
      setState('idle')
    })
    if (timer.current !== null) clearTimeout(timer.current)
    pending.current = true
    setState('pending')
    try {
      const copied = await copyText(url, isCurrent)
      if (!isCurrent()) return
      setState(copied ? 'copied' : 'failed')
      if (copied) timer.current = setTimeout(() => {
        if (isCurrent()) setState('idle')
      }, 1600)
    } catch {
      if (isCurrent()) setState('failed')
    } finally {
      if (!cancelled) pending.current = false
    }
  }

  return (
    <div className={state === 'failed' ? 'min-w-0 basis-full space-y-1' : 'shrink-0'}>
      <button type="button" disabled={state === 'pending'} onClick={() => void copy()} className="press min-h-11 min-w-11 text-[11px] font-bold px-3 py-1.5 rounded-full bg-[var(--bg)] flex items-center gap-1.5">
        {state === 'copied' ? <><Check size={12} aria-hidden="true" className="text-[var(--sage-deep)]" />{t('Скопировано')}</> : <><Copy size={12} aria-hidden="true" />{t('Копировать')}</>}
      </button>
      <span className="sr-only" role="status">{state === 'copied' ? t('Ссылка скопирована') : ''}</span>
      {state === 'failed' && <>
        <p role="alert" className="text-[11px] text-[var(--rose-ink)]">{t('Не получилось скопировать ссылку')}</p>
        <label className="block text-[11px] text-[var(--ink2)]">
          {t('Скопируйте именную ссылку вручную')}
          <input type="text" value={url} readOnly spellCheck={false} autoComplete="off"
            onFocus={event => event.currentTarget.select()}
            onClick={event => event.currentTarget.select()}
            className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2 text-[12px]" />
        </label>
      </>}
    </div>
  )
}
