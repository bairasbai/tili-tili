import type { FastifyInstance } from 'fastify'
import { normalizeRecoveryEmail, RECOVERY_EMAIL_MAX_LENGTH } from '../auth/recovery-email.js'
import { recoveryHash } from '../auth/recovery-proofs.js'
import { enqueueRecoveryRequest } from '../auth/recovery-request-queue.js'
import { clientIp } from '../auth/sms-budget.js'
import { AppError } from '../errors.js'
import type { Queryable } from '../plugins/db.js'

const MAX_PER_ADDRESS_HOUR = 3
const MAX_PER_IP_HOUR = 20

function canonicalSource(ip: string | null): string {
  if (!ip) return 'unknown'
  if (!ip.includes(':')) return ip
  const address = new URL(`http://[${ip}]/`).hostname.slice(1, -1)
  const mapped = address.match(/^::ffff:([0-9a-f]+):([0-9a-f]+)$/)
  if (!mapped) return address
  const high = Number.parseInt(mapped[1]!, 16)
  const low = Number.parseInt(mapped[2]!, 16)
  return [high >> 8, high & 255, low >> 8, low & 255].join('.')
}

async function reserveRequest(
  client: Queryable, bucket: 'request_ip' | 'request_email', fingerprint: string, maximum: number, at: Date,
): Promise<boolean> {
  const result = await client.query(
    `with request_window as (
       select date_trunc('hour', $4::timestamptz, 'UTC') as start_at
     )
     insert into account_recovery_limits (bucket, subject_hash, window_start, expires_at, attempts)
       select $1, $2, start_at, start_at + interval '1 hour', 1 from request_window
     on conflict (bucket, subject_hash, window_start) do update
       set attempts = account_recovery_limits.attempts + 1
       where account_recovery_limits.attempts < $3`,
    [bucket, fingerprint, maximum, at],
  )
  return result.rowCount === 1
}

export async function recoveryRequestRoutes(app: FastifyInstance, options: { secret: string | undefined }) {
  app.post('/auth/recovery/request', {
    schema: {
      body: {
        type: 'object', required: ['email'], additionalProperties: false,
        properties: { email: { type: 'string', minLength: 3, maxLength: RECOVERY_EMAIL_MAX_LENGTH } },
      },
    },
  }, async (request, reply) => {
    const secret = options.secret
    if (!secret || secret.length < 32 || !app.db) {
      throw new AppError(503, 'not_configured', 'Резервное восстановление пока недоступно')
    }
    const email = normalizeRecoveryEmail((request.body as { email: string }).email)
    const source = canonicalSource(clientIp(request))
    try {
      await app.db.tx(async (client) => {
        const { rows: [clock] } = await client.query<{ at: Date }>('select statement_timestamp() as at')
        const at = clock!.at
        if (!await reserveRequest(client, 'request_ip', recoveryHash(secret, 'rate-ip', source), MAX_PER_IP_HOUR, at)) return
        if (!await reserveRequest(client, 'request_email', recoveryHash(secret, 'rate-email', email), MAX_PER_ADDRESS_HOUR, at)) return

        await enqueueRecoveryRequest(client, secret, email)
      })
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      const sqlState = typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined
      request.log.error({ sqlState }, 'не удалось зарегистрировать запрос резервного восстановления')
    }
    return reply.code(202).header('Cache-Control', 'no-store').send()
  })
}
