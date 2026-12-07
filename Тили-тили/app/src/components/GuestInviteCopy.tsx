import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'
import { copyText } from '@/lib/utils'

type Props = { weddingId: string; guestId: string; url: string }

export function GuestInviteCopy({ weddingId, guestId, url }: Props) {
  const scope = useLegacySessionKey(JSON.stringify([weddingId, guestId, url]))
  return <CopyButton key={scope} scope={scope} url={url} />
}

function CopyButton({ scope, url }: { scope: string; url: string }) {
  const capture = useLegacyActionScope(scope)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pending = useRef(false)
  const [state, setState] = useState<'idle' | 'pending' | 'copied' | 'failed'>('idle')

  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current) }, [])

  async function copy() {
    if (pending.current) return
    const action = capture()
    if (!action.isCurrent()) return
    if (timer.current !== null) clearTimeout(timer.current)
    pending.current = true
    setState('pending')
    try {
      const copied = await copyText(url, action.isCurrent)
      if (!action.isCurrent()) return
      setState(copied ? 'copied' : 'failed')
      if (copied) timer.current = setTimeout(() => {
        if (action.isCurrent()) setState('idle')
      }, 1600)
    } catch {
      if (action.isCurrent()) setState('failed')
    } finally {
      pending.current = false
    }
  }

  return (
    <div>
      <button type="button" disabled={state === 'pending'} onClick={() => void copy()} className="press text-[11px] font-bold px-3 py-1.5 rounded-full bg-[var(--bg)] flex items-center gap-1.5">
        {state === 'copied' ? <><Check size={12} aria-hidden="true" className="text-[var(--sage-deep)]" />{t('Скопировано')}</> : <><Copy size={12} aria-hidden="true" />{t('Копировать')}</>}
      </button>
      {state === 'failed' && <p role="alert" className="mt-1 text-[11px] text-[var(--rose-ink)]">{t('Не получилось скопировать ссылку')}</p>}
    </div>
  )
}
