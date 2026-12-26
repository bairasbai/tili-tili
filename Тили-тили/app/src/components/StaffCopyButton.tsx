import { useLayoutEffect, useRef, useState } from 'react'
import { t } from '@/lib/i18n'
import { staffCopyOutcome } from '@/lib/staffCopyOutcome'
import { copyText } from '@/lib/utils'

export function StaffCopyButton({ value, label, className }: { value: string; label: string; className: string }) {
  const active = useRef(false)
  const running = useRef(false)
  const [status, setStatus] = useState<'idle' | 'pending' | 'copied' | 'failed'>('idle')
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  async function copy() {
    if (!active.current || running.current) return
    running.current = true
    setStatus('pending')
    const outcome = await staffCopyOutcome(() => copyText(value, () => active.current))
    running.current = false
    if (active.current) setStatus(outcome)
  }

  return <>
    <button type="button" className={className} disabled={status === 'pending'} aria-busy={status === 'pending'} onClick={() => void copy()}>{label}</button>
    <p role="status" className="text-sm break-words">{status === 'copied' ? t('Скопировано')
      : status === 'failed' ? t('Копирование недоступно. Выделите текст и скопируйте вручную.') : ''}</p>
  </>
}
