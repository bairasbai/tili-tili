import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

type ToolTab = { id: string; label: string; content: ReactNode; retireOnHide?: boolean }

export function ToolTabs({ title, tabs }: { title: string; tabs: readonly [ToolTab, ...ToolTab[]] }) {
  const sectionId = useId()
  const [active, setActive] = useState(tabs[0].id)
  const current = tabs.find(tab => tab.id === active)?.id ?? tabs[0].id
  const controls = useRef(new Map<string, HTMLButtonElement>())
  const heading = useRef<HTMLHeadingElement>(null)
  const lastFocused = useRef<HTMLElement | null>(null)
  const tabbed = tabs.length > 1

  if (current !== active) setActive(current)

  useLayoutEffect(() => {
    if (lastFocused.current?.isConnected === false && document.activeElement === document.body) heading.current?.focus()
  }, [tabbed, current])

  function handleKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % tabs.length; break
      case 'ArrowLeft': next = (index - 1 + tabs.length) % tabs.length; break
      case 'Home': next = 0; break
      case 'End': next = tabs.length - 1; break
      default: return
    }
    const tab = tabs[next]
    if (!tab) return
    event.preventDefault()
    setActive(tab.id)
    controls.current.get(tab.id)?.focus()
  }

  return <section className="mt-5 space-y-3" aria-labelledby={`${sectionId}-title`}
    onFocusCapture={event => { if (event.target instanceof HTMLElement) lastFocused.current = event.target }}
    onBlurCapture={event => {
      if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) lastFocused.current = null
    }}>
    <h2 ref={heading} id={`${sectionId}-title`} tabIndex={-1} className="text-sm font-semibold focus-visible:outline-2">{title}</h2>
    {tabbed && <div role="tablist" aria-labelledby={`${sectionId}-title`} className="flex flex-wrap gap-2">
      {tabs.map((tab, index) => <button key={tab.id} id={`${sectionId}-tab-${tab.id}`} type="button" role="tab"
        ref={element => {
          if (element) controls.current.set(tab.id, element)
          else controls.current.delete(tab.id)
        }}
        aria-selected={tab.id === current} aria-controls={`${sectionId}-panel-${tab.id}`} tabIndex={tab.id === current ? 0 : -1}
        className={cn('press min-h-11 rounded-full px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2',
          tab.id === current ? 'grad text-[var(--on-grad)]' : 'card-s text-[var(--ink)]')}
        onClick={() => setActive(tab.id)} onKeyDown={event => handleKey(event, index)}>{tab.label}</button>)}
    </div>}
    {tabs.map(tab => <div key={tab.id} id={`${sectionId}-panel-${tab.id}`} role={tabbed ? 'tabpanel' : undefined}
      aria-labelledby={tabbed ? `${sectionId}-tab-${tab.id}` : undefined} hidden={tab.id !== current} className="space-y-3">{(!tab.retireOnHide || tab.id === current) && tab.content}</div>)}
  </section>
}
