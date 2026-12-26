import { useLayoutEffect, useRef, useState } from 'react'
import { t } from '@/lib/i18n'
import { copyText } from '@/lib/utils'

type Status = 'idle' | 'pending' | 'copied' | 'failed'

export function ReferralCopyButton({ value, isOriginCurrent }: { value: string; isOriginCurrent: () => boolean }) {
  const [status, setStatus] = useState<Status>('idle')
  const active = useRef(false)
  const running = useRef(false)
  const generation = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  function clearFeedbackTimer() {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
  }
  useLayoutEffect(() => {
    active.current = true
    const setup = generation.current
    // A resumed layout effect may preserve an old pending state.
    queueMicrotask(() => {
      if (active.current && generation.current === setup) setStatus('idle')
    })
    return () => {
      active.current = false
      generation.current += 1
      running.current = false
      if (timer.current !== null) clearTimeout(timer.current)
      timer.current = null
    }
  }, [])
  async function copy() {
    if (!active.current || running.current || !isOriginCurrent()) return
    clearFeedbackTimer()
    const attempt = ++generation.current
    const isLocalCurrent = () => active.current && generation.current === attempt
    const isCurrent = () => isLocalCurrent() && isOriginCurrent()
    running.current = true
    setStatus('pending')
    let copied = false
    try { copied = await copyText(value, isCurrent) } catch { /* show a failed result */ }
    if (!isLocalCurrent()) return
    running.current = false
    if (!isCurrent()) { setStatus('idle'); return }
    setStatus(copied ? 'copied' : 'failed')
    if (copied) {
      timer.current = setTimeout(() => {
        if (isLocalCurrent()) {
          timer.current = null
          setStatus('idle')
        }
      }, 1500)
    }
  }
  return <div className="min-w-0 max-w-[48%] text-right">
    <button type="button" disabled={status === 'pending'} aria-busy={status === 'pending'} onClick={() => void copy()}
      className="press min-h-[44px] px-5 py-2 rounded-full grad text-[var(--on-grad)] text-[12px] font-semibold disabled:opacity-50 break-words">
      {t(status === 'copied' ? '✓ Скопировано' : 'Копировать')}
    </button>
    <p role="status" className={status === 'failed' ? 'text-xs break-words mt-1' : 'sr-only'}>
      {status === 'copied' ? t('Скопировано') : status === 'failed' ? t('Копирование недоступно. Выделите текст и скопируйте вручную.') : ''}
    </p>
  </div>
}
