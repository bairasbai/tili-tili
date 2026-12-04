import { describe, expect, it, vi } from 'vitest'
import { createRecoveryMailGateway } from '../src/jobs/recovery-mail-gateway.js'

const gateway = {
  url: 'https://mail-gateway.example.invalid/deliver',
  token: 'synthetic-mail-token'.repeat(3),
}
const message = {
  deliveryId: '2c709002-9bce-4d87-82e3-9979cc48be25',
  to: 'test@example.invalid',
  subject: 'Восстановление',
  text: 'Синтетическое письмо',
}

describe('HTTPS-шлюз восстановления', () => {
  it('повторяет письмо с тем же ключом и завершает только после подтверждения шлюза', async () => {
    const request = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('Потерян ответ шлюза'))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const send = createRecoveryMailGateway(gateway, request)
    const signal = new AbortController().signal
    await expect(send(message, signal)).rejects.toThrow()
    await expect(send(message, signal)).resolves.toBeUndefined()
    expect(request.mock.calls).toEqual(Array.from({ length: 2 }, () => [
      gateway.url, {
        method: 'POST', redirect: 'error', signal,
        headers: {
          'Authorization': `Bearer ${gateway.token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': message.deliveryId,
        },
        body: JSON.stringify({ to: message.to, subject: message.subject, text: message.text }),
      },
    ]))
  })

  it.each([302, 401, 429, 503])('не подтверждает ответ %i и скрывает тело ответа', async (status) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(message.to, { status }))
    const send = createRecoveryMailGateway(gateway, request)
    await expect(send(message, new AbortController().signal)).rejects.toThrow('Шлюз не принял письмо восстановления')
  })
})
