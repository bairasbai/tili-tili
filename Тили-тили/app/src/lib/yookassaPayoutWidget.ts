export const YOOKASSA_PAYOUT_WIDGET_URL = 'https://yookassa.ru/payouts-data/3.1.0/widget.js'

export type YooKassaPayoutWidget = {
  render: (containerId: string) => Promise<undefined>
  clearListeners: () => void
}

export type YooKassaPayoutOptions = {
  type: 'safedeal'
  account_id: string
  lang: 'ru_RU' | 'en_US'
  success_callback: (result: { payout_token?: unknown } | null) => void
  error_callback: () => void
}

type WidgetConstructor = new (options: YooKassaPayoutOptions) => YooKassaPayoutWidget
type WidgetWindow = Window & { PayoutsData?: WidgetConstructor }

let widgetInUse = false

export function claimYooKassaPayoutWidget() {
  if (widgetInUse) return null
  widgetInUse = true
  return () => { widgetInUse = false }
}

export function loadYooKassaPayoutWidget(signal: AbortSignal): Promise<WidgetConstructor> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const sdk = window as WidgetWindow
    if (typeof sdk.PayoutsData === 'function') {
      resolve(sdk.PayoutsData)
      return
    }
    const script = document.createElement('script')
    function cleanup() {
      script.onload = null
      script.onerror = null
      script.remove()
      signal.removeEventListener('abort', abort)
    }
    function abort() {
      cleanup()
      reject(signal.reason)
    }
    script.src = YOOKASSA_PAYOUT_WIDGET_URL
    script.async = true
    script.onload = () => {
      cleanup()
      if (typeof sdk.PayoutsData === 'function') resolve(sdk.PayoutsData)
      else reject(new Error('YooKassa payout widget unavailable'))
    }
    script.onerror = () => {
      cleanup()
      reject(new Error('YooKassa payout widget unavailable'))
    }
    signal.addEventListener('abort', abort, { once: true })
    document.head.append(script)
  })
}
