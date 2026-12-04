import type { SendRecoveryMail } from './recovery-mail.js'

export interface RecoveryMailGateway {
  url: string
  token: string
}

/** A configured gateway acknowledges an accepted delivery with 2xx.
 * It must persistently deduplicate Idempotency-Key before acknowledging it. */
export function createRecoveryMailGateway(
  gateway: RecoveryMailGateway, request: typeof fetch = fetch,
): SendRecoveryMail {
  return async ({ deliveryId, to, subject, text }, signal) => {
    const response = await request(gateway.url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'Authorization': `Bearer ${gateway.token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': deliveryId,
      },
      body: JSON.stringify({ to, subject, text }),
    })
    await response.body?.cancel().catch(() => undefined)
    if (!response.ok) throw new Error('Шлюз не принял письмо восстановления')
  }
}
