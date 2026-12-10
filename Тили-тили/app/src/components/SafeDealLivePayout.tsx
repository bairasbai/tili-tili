import { useCallback, useEffect, useRef, useState } from 'react'
import { getI18nLang, t } from '@/lib/i18n'
import { claimYooKassaPayoutWidget, loadYooKassaPayoutWidget, type YooKassaPayoutWidget } from '@/lib/yookassaPayoutWidget'

type Attempt = {
  controller: AbortController
  node: HTMLDivElement
  release: () => void
  widget?: YooKassaPayoutWidget
}

type Stage = 'idle' | 'loading' | 'card' | 'ready' | 'error'
let mountSequence = 0
const button = 'press card-s px-3 py-2 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2'
const isPayoutToken = (token: unknown): token is string =>
  typeof token === 'string' && /^[A-Za-z0-9_:.=+/-]{1,2048}$/.test(token) && !/^[\d-]+$/.test(token)

function clearWidget(widget?: YooKassaPayoutWidget) {
  try { widget?.clearListeners() } catch { /* The mount is removed even if the SDK fails. */ }
}

export function SafeDealLivePayout({ accountId, busy, onPayout }: {
  accountId: string
  busy: boolean
  onPayout: (payoutToken: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const operation = useRef<Attempt | null>(null)
  const token = useRef<string | null>(null)
  const [stage, setStage] = useState<Stage>('idle')

  const dispose = useCallback(() => {
    const current = operation.current
    if (!current) return
    operation.current = null
    current.controller.abort()
    try { clearWidget(current.widget) } finally {
      current.node.remove()
      current.release()
    }
  }, [])

  useEffect(() => () => {
    token.current = null
    dispose()
  }, [dispose])

  async function open() {
    if (!host.current || busy || !navigator.onLine || operation.current || !/^\d{3,20}$/.test(accountId)) return
    const release = claimYooKassaPayoutWidget()
    if (!release) { setStage('error'); return }
    const node = document.createElement('div')
    node.id = 'safe-deal-payout-card-' + ++mountSequence
    host.current.append(node)
    const attempt: Attempt = { controller: new AbortController(), node, release }
    operation.current = attempt
    token.current = null
    setStage('loading')

    function fail() {
      if (operation.current !== attempt) return
      dispose()
      setStage('error')
    }

    try {
      const Widget = await loadYooKassaPayoutWidget(attempt.controller.signal)
      if (operation.current !== attempt) return
      const widget = new Widget({
        type: 'safedeal',
        account_id: accountId,
        lang: getI18nLang() === 'en' ? 'en_US' : 'ru_RU',
        success_callback: result => {
          if (operation.current !== attempt) return
          const payoutToken = result?.payout_token
          if (!isPayoutToken(payoutToken)) { fail(); return }
          dispose()
          token.current = payoutToken
          setStage('ready')
        },
        error_callback: fail,
      })
      if (operation.current !== attempt) { clearWidget(widget); return }
      attempt.widget = widget
      if (typeof widget.render !== 'function' || typeof widget.clearListeners !== 'function') { fail(); return }
      await widget.render(node.id)
      if (operation.current === attempt) setStage('card')
    } catch {
      fail()
    }
  }

  function cancel() {
    token.current = null
    dispose()
    setStage('idle')
  }

  function submit() {
    if (busy || !navigator.onLine || !token.current) return
    const payoutToken = token.current
    token.current = null
    setStage('idle')
    onPayout(payoutToken)
  }

  return (
    <div className="space-y-2">
      {stage === 'error' && <p role="alert">{t('Не удалось открыть или подтвердить форму ЮKassa')}</p>}
      {stage === 'loading' && <p role="status">{t('Загружаем форму ЮKassa…')}</p>}
      {(stage === 'idle' || stage === 'error') && <button type="button" className={button} disabled={busy}
        onClick={() => void open()}>{t('Открыть форму карты в ЮKassa')}</button>}
      <div ref={host} hidden={stage !== 'card' && stage !== 'loading'} />
      {stage === 'ready' && <p role="status">{t('Карта готова к выплате. Подтвердите отправку.')}</p>}
      {stage === 'ready' && <button type="button" className={button} disabled={busy} onClick={submit}>{t('Отправить выплату')}</button>}
      {(stage === 'loading' || stage === 'card' || stage === 'ready') &&
        <button type="button" className={button} disabled={busy} onClick={cancel}>{t('Отмена')}</button>}
    </div>
  )
}
