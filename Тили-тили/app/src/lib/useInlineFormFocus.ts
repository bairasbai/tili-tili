import { useCallback, useLayoutEffect, useRef } from 'react'

function focusWasLost(doc: Document) {
  return doc.activeElement === null || doc.activeElement === doc.body || doc.activeElement === doc.documentElement
}

function isVisible(element: HTMLElement) {
  if (!element.isConnected || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  const collapsed = element.closest('details:not([open])')
  return !collapsed || Boolean(collapsed.querySelector(':scope > summary')?.contains(element))
}

/** Focus the first field when an inline form opens and recover focus if it vanishes on close. */
export function useInlineFormFocus<Field extends HTMLElement = HTMLInputElement>(open: boolean, formKey?: string | number | null) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const fallbackRef = useRef<HTMLElement>(null)
  const firstField = useRef<Field | null>(null)
  const wasOpen = useRef(false)
  const previousKey = useRef(formKey)
  const openedFrom = useRef<Element | null | undefined>(undefined)
  const restorePending = useRef(false)

  const focusField = useCallback(() => {
    const field = firstField.current
    if (openedFrom.current === undefined || !field || !isVisible(field)) return
    const doc = field.ownerDocument
    const active = doc.activeElement
    if (!focusWasLost(doc) && active !== openedFrom.current && active !== triggerRef.current) {
      openedFrom.current = undefined
    } else if (!field.matches(':disabled')) {
      field.focus()
      if (doc.activeElement === field) openedFrom.current = undefined
    }
  }, [])

  const fieldRef = useCallback((node: Field | null) => {
    firstField.current = node
    focusField()
  }, [focusField])

  useLayoutEffect(() => {
    const trigger = triggerRef.current
    const doc = trigger?.ownerDocument ?? firstField.current?.ownerDocument ?? document
    if (open) {
      if (!wasOpen.current || previousKey.current !== formKey) openedFrom.current = doc.activeElement
      focusField()
      restorePending.current = false
    } else {
      openedFrom.current = undefined
      if (wasOpen.current) restorePending.current = true
      if (restorePending.current) {
        if (!focusWasLost(doc)) {
          // A later user action, such as opening another form, already moved focus.
          restorePending.current = false
        } else if (trigger?.isConnected && !trigger.disabled) {
          const target = isVisible(trigger) ? trigger : fallbackRef.current
          if (target && isVisible(target)) {
            target.focus()
            if (doc.activeElement === target) restorePending.current = false
          }
        }
      }
    }
    wasOpen.current = open
    previousKey.current = formKey
    if (openedFrom.current === undefined && !restorePending.current) return
    const onFocusIn = (event: FocusEvent) => {
      if (event.target === triggerRef.current || event.target === firstField.current) return
      if (event.target !== openedFrom.current) openedFrom.current = undefined
      restorePending.current = false
    }
    doc.addEventListener('focusin', onFocusIn)
    return () => doc.removeEventListener('focusin', onFocusIn)
  })

  return { triggerRef, fieldRef, fallbackRef }
}
