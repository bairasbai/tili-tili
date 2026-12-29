import { lazy, Suspense, useLayoutEffect, useRef, type MouseEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { t } from '@/lib/i18n'

const PreviewText = lazy(() => import('@/pages/Legal').then(module => ({ default: module.LegalDocumentText })))

const paths = { offer: '/legal/offer', privacy: '/legal/privacy' } as const
type DocumentName = keyof typeof paths
const labels: Record<DocumentName, string> = { offer: 'Оферта', privacy: 'Политика конфиденциальности' }

export function ConsentDocumentLinks({ inline, className }: { inline: boolean | 'consent'; className: string }) {
  const location = useLocation()
  const navigate = useNavigate()
  const opener = useRef<HTMLAnchorElement | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const reading = useRef<HTMLDivElement>(null)
  const params = new URLSearchParams(location.search)
  const value: unknown = inline === 'consent' ? location.state?.consentDocument : inline ? params.get('terms') : null
  const document = value === 'offer' || value === 'privacy' ? value : null

  useLayoutEffect(() => {
    if (!document) return
    if (reading.current) reading.current.scrollTop = 0
    heading.current?.focus({ preventScroll: true })
  }, [document])

  const navigatePreview = (name: DocumentName | null, replace: boolean) => {
    const { pathname, search, hash, state } = location
    if (inline === 'consent') {
      const nextState: Record<string, unknown> = { ...state }
      if (name) nextState.consentDocument = name
      else delete nextState.consentDocument
      navigate({ pathname, search, hash }, { replace, state: nextState })
      return
    }
    if (name) params.set('terms', name)
    else params.delete('terms')
    navigate({ pathname, search: params.toString(), hash }, { replace, state })
  }

  const open = (event: MouseEvent<HTMLAnchorElement>, name: DocumentName) => {
    if (!inline || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (!document) opener.current = event.currentTarget
    navigatePreview(name, document !== null)
  }

  const close = () => {
    if (opener.current?.isConnected) {
      navigate(-1)
      return
    }
    navigatePreview(null, true)
  }

  const restoreFocus = (event: Event) => {
    if (!opener.current?.isConnected) return
    event.preventDefault()
    opener.current.focus()
    opener.current = null
  }

  const link = (name: DocumentName) => (
    <Link to={paths[name]} onClick={event => open(event, name)} className={className}
      aria-haspopup={inline && !document ? 'dialog' : undefined}>{t(labels[name])}</Link>
  )

  return <>
    {link('offer')}
    {link('privacy')}
    {inline && <Dialog open={document !== null} onOpenChange={isOpen => { if (!isOpen) close() }}>
      {document && <DialogContent aria-describedby={undefined} showCloseButton={false}
        className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-xl"
        onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus() }}
        onCloseAutoFocus={restoreFocus}>
        <DialogTitle ref={heading} tabIndex={-1} className="px-5 py-4 font-serif-d text-xl leading-snug [overflow-wrap:anywhere]">
          {t(labels[document])}
        </DialogTitle>
        <div ref={reading} tabIndex={0} role="region" aria-label={t('Текст документа')} className="overflow-y-auto overscroll-contain px-5 pb-5">
          <Suspense fallback={<p role="status">{t('Загружаем…')}</p>}>
            <PreviewText key={document} document={document} />
          </Suspense>
          <div>{link(document === 'offer' ? 'privacy' : 'offer')}</div>
        </div>
        <div className="border-t border-[var(--line)] px-5 py-3">
          <DialogClose className="press min-h-11 w-full rounded-[8px] bg-[var(--track)] px-4 font-semibold text-[var(--ink)]">
            {t(inline === 'consent' ? 'Вернуться к согласию' : 'Вернуться к форме входа')}
          </DialogClose>
        </div>
      </DialogContent>}
    </Dialog>}
  </>
}
