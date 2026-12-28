import { lazy, Suspense, useRef, type MouseEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { t } from '@/lib/i18n'

const PreviewText = lazy(() => import('@/pages/Legal').then(module => ({ default: module.LegalDocumentText })))

const paths = { offer: '/legal/offer', privacy: '/legal/privacy' } as const
type DocumentName = keyof typeof paths

export function ConsentDocumentLinks({ inline, className }: { inline: boolean; className: string }) {
  const location = useLocation()
  const navigate = useNavigate()
  const opener = useRef<HTMLAnchorElement | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const params = new URLSearchParams(location.search)
  const value = inline ? params.get('terms') : null
  const document = value === 'offer' || value === 'privacy' ? value : null

  const open = (event: MouseEvent<HTMLAnchorElement>, name: DocumentName) => {
    if (!inline || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    opener.current = event.currentTarget
    params.set('terms', name)
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { state: location.state })
  }

  const close = () => {
    if (opener.current?.isConnected) {
      navigate(-1)
      return
    }
    params.delete('terms')
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, {
      replace: true, state: location.state,
    })
  }

  const restoreFocus = (event: Event) => {
    if (!opener.current?.isConnected) return
    event.preventDefault()
    opener.current.focus()
    opener.current = null
  }

  const link = (name: DocumentName, label: ReactNode) => (
    <Link to={paths[name]} onClick={event => open(event, name)} className={className}
      aria-haspopup={inline ? 'dialog' : undefined}>{label}</Link>
  )

  return <>
    {link('offer', t('Оферта'))}
    {link('privacy', t('Политика конфиденциальности'))}
    {inline && <Dialog open={document !== null} onOpenChange={isOpen => { if (!isOpen) close() }}>
      {document && <DialogContent aria-describedby={undefined} showCloseButton={false}
        className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-xl"
        onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus() }}
        onCloseAutoFocus={restoreFocus}>
        <DialogTitle ref={heading} tabIndex={-1} className="px-5 py-4 font-serif-d text-xl leading-snug">
          {document === 'offer' ? t('Оферта') : t('Политика конфиденциальности')}
        </DialogTitle>
        <div tabIndex={0} role="region" aria-label={t('Текст документа')} className="overflow-y-auto overscroll-contain px-5 pb-5">
          <Suspense fallback={<p role="status">{t('Загружаем…')}</p>}>
            {document && <PreviewText document={document} />}
          </Suspense>
        </div>
        <div className="border-t border-[var(--line)] px-5 py-3">
          <DialogClose className="press min-h-11 w-full rounded-xl bg-[var(--track)] px-4 font-semibold text-[var(--ink)]">
            {t('Вернуться к форме входа')}
          </DialogClose>
        </div>
      </DialogContent>}
    </Dialog>}
  </>
}
