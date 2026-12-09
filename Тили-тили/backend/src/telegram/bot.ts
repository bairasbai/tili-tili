import { createHash, timingSafeEqual } from 'node:crypto'

export interface TelegramGuestConfig {
  username: string
  botToken: string
  webhookSecret: string
  linkSecret: string
}

export type TelegramDelivery =
  | { outcome: 'accepted' | 'rejected' | 'unknown' }
  | { outcome: 'rate_limited'; retryAfterSeconds: number }

export type SendTelegramMessage = (chatId: string, text: string) => Promise<TelegramDelivery>

export const secretHash = (value: string) => createHash('sha256').update(value).digest('hex')

export function telegramWebhookAuthorized(provided: string | string[] | undefined, secret: string): boolean {
  return typeof provided === 'string' && timingSafeEqual(Buffer.from(secretHash(provided), 'hex'), Buffer.from(secretHash(secret), 'hex'))
}

export function telegramPrivateCommand(body: unknown): { updateId: number; chatId: string; text: string } | null {
  const { update_id: updateId, message } = (body ?? {}) as {
    update_id?: unknown
    message?: { chat?: { id?: unknown; type?: unknown }; from?: { id?: unknown; is_bot?: unknown }; text?: unknown }
  }
  const chat = message?.chat, from = message?.from, text = message?.text
  if (typeof updateId !== 'number' || !Number.isSafeInteger(updateId) || updateId < 0
    || chat?.type !== 'private' || typeof chat.id !== 'number' || !Number.isSafeInteger(chat.id)
    || chat.id < 1 || chat.id > 4503599627370495 || from?.id !== chat.id || from.is_bot !== false
    || typeof text !== 'string' || text.length > 180) return null
  return { updateId, chatId: String(chat.id), text: text.trim() }
}

export function createTelegramSender(config: TelegramGuestConfig, sendRequest = fetch): SendTelegramMessage {
  return async (chatId, text) => {
    try {
      const response = await sendRequest(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      })
      const result = await response.json() as { ok?: boolean; parameters?: { retry_after?: number } }
      if (response.ok && result.ok === true) return { outcome: 'accepted' }
      const seconds = result.parameters?.retry_after
      if (response.status === 429 && Number.isSafeInteger(seconds) && seconds! > 0 && seconds! <= 3600) {
        return { outcome: 'rate_limited', retryAfterSeconds: seconds! }
      }
      return { outcome: response.status >= 400 && response.status < 500 && result.ok === false ? 'rejected' : 'unknown' }
    } catch {
      // Fetch errors can contain the provider URL with the bot token.
      return { outcome: 'unknown' }
    }
  }
}
