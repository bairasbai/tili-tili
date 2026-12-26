import { useLayoutEffect, useRef, useState } from 'react'
import { staffCopyOutcome } from './staffCopyOutcome'
import { copyText } from './utils'

type Feedback = { id: string; status: 'pending' | 'copied' | 'failed' }

// The state belongs to the list, not the modal or every row at once.
export function useRowCopyFeedback() {
  const active = useRef(false)
  const running = useRef(false)
  const generation = useRef(0)
  const abandoned = useRef(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  useLayoutEffect(() => {
    active.current = true
    if (abandoned.current) {
      const retired = generation.current
      // A preserved-state layout-effect restart retires the old copy; do not clear a newer attempt.
      queueMicrotask(() => {
        if (active.current && generation.current === retired && !running.current) {
          abandoned.current = false
          setFeedback(previous => previous?.status === 'pending' ? null : previous)
        }
      })
    }
    return () => {
      abandoned.current = abandoned.current || running.current
      active.current = false
      generation.current += 1
      running.current = false
    }
  }, [])

  async function copy(id: string, value: string) {
    if (!active.current || running.current) return
    abandoned.current = false
    const attempt = ++generation.current
    const isCurrent = () => active.current && generation.current === attempt
    running.current = true
    setFeedback({ id, status: 'pending' })
    const outcome = await staffCopyOutcome(() => copyText(value, isCurrent))
    if (isCurrent()) {
      running.current = false
      setFeedback({ id, status: outcome })
    }
  }

  return { feedback, busy: feedback?.status === 'pending', copy }
}
