import type { FastifyInstance, FastifyRequest } from 'fastify'
import { CODE_TTL_SECONDS, MAX_ATTEMPTS, RECOVERY_PHONE_CODE_LENGTH, RESEND_AFTER_SECONDS, lockOtpPhonePair, normalizePhone } from '../auth/otp.js'
import { recoveryHash } from '../auth/recovery-proofs.js'
import { reserveSmsCode } from '../auth/sms-budget.js'
import { SmsDeliveryError, type SmsSender } from '../auth/sms.js'
import { hashRefreshToken, safeEqual } from '../auth/tokens.js'
import { AppError, TooManyRequests, conflict, unauthorized } from '../errors.js'
import { UUID_ID, uuidv7 } from '../ids.js'
import type { Queryable } from '../plugins/db.js'

const PATH = '/auth/recovery/:attemptId'
const VERIFY_WINDOW_MS = 15 * 60_000
const factorProperties = {
  emailProof: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  recoveryKey: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' },
  phone: { type: 'string', minLength: 1, maxLength: 32 },
} as const
interface Factors { emailProof: string; recoveryKey: string; phone: string }

interface RestoreAttempt {
  id: string
  user_id: string
  revision: string
  email: string
  phone: string | null
  expires_at: Date
  key_verified_at: Date | null
  sms_code_hash: string | null
  sms_expires_at: Date | null
  recovery_key_hash: string
}

type Budget = 'restore_key' | 'restore_phone'

function invalidProof() {
  return unauthorized('Подтверждение недействительно или истекло. Проверьте данные или начните восстановление заново.')
}

function phoneUnavailable() {
  return conflict('recovery_phone_unavailable', 'Укажите другой номер для восстановления.')
}

async function readBudget(client: Queryable, scope: Budget, subject: string, at: Date) {
  const { rows: [budget] } = await client.query<{ attempts: number; window_start: Date; expires_at: Date }>(
    `select attempts, window_start, expires_at from account_recovery_limits
       where bucket = $1 and subject_hash = $2 and expires_at > $3
       order by window_start desc limit 1`, [scope, subject, at],
  )
  if (budget && budget.attempts >= MAX_ATTEMPTS) {
    throw new TooManyRequests(Math.ceil((budget.expires_at.getTime() - at.getTime()) / 1000),
      'Слишком много попыток. Попробуйте позже.')
  }
  return budget
}

// The account row lock serializes the budget across all links for this account.
async function checkFactor(
  client: Queryable, scope: Budget, secret: string, userId: string, at: Date, expected: string, actual: string,
) {
  const subject = recoveryHash(secret, scope, userId)
  const budget = await readBudget(client, scope, subject, at)
  if (safeEqual(expected, actual)) return true
  await client.query(
    `insert into account_recovery_limits (bucket, subject_hash, user_id, window_start, expires_at, attempts)
     values ($1,$2,$3,$4,$5,1)
     on conflict (bucket, subject_hash, window_start) do update set attempts = account_recovery_limits.attempts + 1`,
    [scope, subject, userId, budget?.window_start ?? at, budget?.expires_at ?? new Date(at.getTime() + VERIFY_WINDOW_MS)],
  )
  return false
}

async function lockAttempt(client: Queryable, id: string, proof: string, next: string) {
  const proofHash = hashRefreshToken(proof)
  const { rows: [pointer] } = await client.query<{ user_id: string; phone: string }>(
    `select u.id as user_id, u.phone from account_recovery_challenges c
       join users u on u.id = c.user_id
       where c.id = $1 and c.purpose = 'recover' and c.email_token_hash = $2 and u.deleted_at is null`,
    [id, proofHash],
  )
  if (!pointer) throw invalidProof()

  // Login, setup and erasure hold a number lock before making account changes.
  await lockOtpPhonePair(client, pointer.phone, next)
  const { rowCount } = await client.query(
    'select 1 from users where id = $1 and phone = $2 and deleted_at is null for update', [pointer.user_id, pointer.phone],
  )
  if (rowCount !== 1) throw invalidProof()
  const { rows: [attempt] } = await client.query<RestoreAttempt>(
    `select c.id, c.user_id, c.revision, c.email, c.phone, c.expires_at, c.key_verified_at,
            c.sms_code_hash, c.sms_expires_at, s.recovery_key_hash
       from account_recovery_challenges c join account_recovery_settings s on s.user_id = c.user_id
       where c.id = $1 and c.user_id = $2 and c.purpose = 'recover' and c.closed_at is null
         and c.email_token_hash = $3 and c.revision = s.revision and c.email = s.verified_email
         and s.recovery_key_hash is not null
       for update of c`, [id, pointer.user_id, proofHash],
  )
  const { rows: [clock] } = await client.query<{ at: Date }>('select clock_timestamp() as at')
  const at = clock!.at
  if (!attempt || attempt.expires_at <= at) throw invalidProof()
  return { attempt, at, current: pointer.phone }
}

async function requireFreeNumber(client: Queryable, phone: string) {
  // Includes softly deleted accounts. PostgreSQL's unique constraint is the last guard.
  if ((await client.query('select 1 from users where phone = $1', [phone])).rowCount) throw phoneUnavailable()
}

async function protectRestoreDetails<T>(request: FastifyRequest, action: () => Promise<T>) {
  try {
    return await action()
  } catch (error) {
    if (error instanceof AppError) throw error
    const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown }
    if (code === '23505' && constraint === 'users_phone_key') throw phoneUnavailable()
    const sqlState = typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined
    request.log.error({ sqlState }, 'необработанная ошибка восстановления доступа')
    throw new AppError(500, 'recovery_failed', 'Не удалось завершить восстановление доступа.')
  }
}

export async function recoveryRestoreRoutes(app: FastifyInstance, options: {
  secret: string | undefined
  sms: Pick<SmsSender, 'send'> | undefined
}) {
  app.get('/auth/recovery/availability', (_request, reply) =>
    reply.header('Cache-Control', 'no-store').send({
      enabled: Boolean(options.secret && options.secret.length >= 32 && options.sms && app.db),
    }))

  function dependencies() {
    if (!options.secret || options.secret.length < 32 || !options.sms || !app.db) {
      throw new AppError(503, 'not_configured', 'Резервное восстановление пока недоступно')
    }
    return { secret: options.secret, db: app.db, sender: options.sms }
  }

  const params = { type: 'object', required: ['attemptId'], properties: { attemptId: UUID_ID } } as const
  app.post(`${PATH}/send-sms`, { schema: {
    params,
    body: {
      type: 'object', additionalProperties: false, required: ['emailProof', 'recoveryKey', 'phone'],
      properties: factorProperties,
    },
  } }, (request, reply) => protectRestoreDetails(request, async () => {
    const { secret, db, sender } = dependencies()
    const { attemptId } = request.params as { attemptId: string }
    const { emailProof, recoveryKey, phone: inputPhone } = request.body as Factors
    const phone = normalizePhone(inputPhone)
    const sms = await db.tx(async (client) => {
      const { attempt, at } = await lockAttempt(client, attemptId, emailProof, phone)
      if (!await checkFactor(client, 'restore_key', secret, attempt.user_id, at,
        attempt.recovery_key_hash, hashRefreshToken(recoveryKey))) return null
      await requireFreeNumber(client, phone)
      // Resending to a different number uses the same per-account attempt budget.
      await readBudget(client, 'restore_phone', recoveryHash(secret, 'restore_phone', attempt.user_id), at)
      if (attempt.sms_code_hash && attempt.sms_expires_at) {
        const sentAt = attempt.key_verified_at
        const retry = sentAt && Math.ceil((sentAt.getTime() + RESEND_AFTER_SECONDS * 1000 - at.getTime()) / 1000)
        if (retry && retry > 0) throw new TooManyRequests(retry, 'Код уже отправлен. Подождите немного.')
      }
      const reservation = await reserveSmsCode(client, request, phone, 'recovery',
        (code) => recoveryHash(secret, 'phone-code', `${attemptId}/${phone}/${code}`))
      if (attempt.expires_at <= reservation.issuedAt) throw invalidProof()
      const expiresAt = new Date(Math.min(attempt.expires_at.getTime(), reservation.issuedAt.getTime() + CODE_TTL_SECONDS * 1000))
      await client.query(
        `update account_recovery_challenges set phone = $2, key_verified_at = $3,
           email_verified_at = $3, sms_code_hash = $4, sms_expires_at = $5
           where id = $1`, [attemptId, phone, reservation.issuedAt, reservation.codeHash, expiresAt],
      )
      return { ...reservation, expiresAt }
    })
    if (!sms) throw invalidProof()
    try {
      await sender.send(phone, `Тили-тили: код смены номера ${sms.code}. Никому его не сообщайте.`)
    } catch (error) {
      await db.tx(async (client) => {
        const canceled = await client.query(
          `update account_recovery_challenges set phone = null, key_verified_at = null,
             email_verified_at = null, sms_code_hash = null, sms_expires_at = null
             where id = $1 and phone = $2 and sms_code_hash = $3 and sms_expires_at = $4`,
          [attemptId, phone, sms.codeHash, sms.expiresAt],
        )
        if (canceled.rowCount && error instanceof SmsDeliveryError && error.rejected) {
          await client.query('delete from otp_codes where id = $1', [sms.codeId])
        }
      }).catch(() => undefined)
      request.log.error('не удалось отправить SMS восстановления доступа')
      throw new AppError(502, 'sms_failed', 'Не удалось отправить SMS. Попробуйте ещё раз.')
    }
    const expiresIn = Math.ceil((sms.expiresAt.getTime() - sms.issuedAt.getTime()) / 1000)
    return reply.header('Cache-Control', 'no-store').send({ expiresIn, resendAfter: RESEND_AFTER_SECONDS })
  }))

  app.post(`${PATH}/verify-sms`, { schema: {
    params,
    body: {
      type: 'object', additionalProperties: false, required: ['emailProof', 'recoveryKey', 'phone', 'code'],
      properties: { ...factorProperties, code: { type: 'string', pattern: `^[0-9]{${RECOVERY_PHONE_CODE_LENGTH}}$` } },
    },
  } }, (request, reply) => protectRestoreDetails(request, async () => {
    const { secret, db } = dependencies()
    const { attemptId } = request.params as { attemptId: string }
    const { emailProof, recoveryKey, phone: inputPhone, code } = request.body as Factors & { code: string }
    const phone = normalizePhone(inputPhone)
    const changed = await db.tx(async (client) => {
      const { attempt, at, current } = await lockAttempt(client, attemptId, emailProof, phone)
      if (!await checkFactor(client, 'restore_key', secret, attempt.user_id, at,
        attempt.recovery_key_hash, hashRefreshToken(recoveryKey))) return false
      if (attempt.phone !== phone || !attempt.key_verified_at || !attempt.sms_code_hash ||
        !attempt.sms_expires_at || attempt.sms_expires_at <= at) throw invalidProof()
      if (!await checkFactor(client, 'restore_phone', secret, attempt.user_id, at, attempt.sms_code_hash,
        recoveryHash(secret, 'phone-code', `${attemptId}/${phone}/${code}`))) return false
      await requireFreeNumber(client, phone)
      await client.query('update users set phone = $2 where id = $1', [attempt.user_id, phone])
      await client.query(`update otp_codes set consumed_at = $3
        where phone in ($1,$2) and consumed_at is null`, [current, phone, at])
      // Other accounts can have a pending recovery to a number that was free.
      // Keep their email links, but no earlier SMS can authorize either number.
      await client.query(`update account_recovery_challenges
         set phone = null, key_verified_at = null, email_verified_at = null, sms_code_hash = null, sms_expires_at = null
         where purpose = 'recover' and user_id <> $1 and phone in ($2,$3)`, [attempt.user_id, current, phone])
      await client.query('update sessions set revoked_at = $2 where user_id = $1 and revoked_at is null', [attempt.user_id, at])
      await client.query(`update account_recovery_settings set revision = revision + 1, recovery_key_hash = null
        where user_id = $1`, [attempt.user_id])
      await client.query('delete from account_recovery_challenges where user_id = $1', [attempt.user_id])
      await client.query(`insert into account_recovery_mail (id,user_id,revision,kind,recipient,expires_at)
        values ($1,$2,$3::bigint + 1,'phone_changed',$4,statement_timestamp() + interval '1 day')`,
      [uuidv7(), attempt.user_id, attempt.revision, attempt.email])
      await client.query(`insert into audit_log (actor_id,action,entity,entity_id)
        values ($1,'auth.phone_recovered','user',$1)`, [attempt.user_id])
      return true
    })
    if (!changed) throw invalidProof()
    return reply.header('Cache-Control', 'no-store').code(204).send()
  }))
}
