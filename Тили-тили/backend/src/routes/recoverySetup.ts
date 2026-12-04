import type { FastifyInstance, FastifyRequest } from 'fastify'
import { CODE_TTL_SECONDS, MAX_ATTEMPTS, RECOVERY_PHONE_CODE_LENGTH, RESEND_AFTER_SECONDS, lockOtpPhone, maskPhone } from '../auth/otp.js'
import { reserveSmsCode } from '../auth/sms-budget.js'
import { lockProfileMutation } from '../auth/profile-access.js'
import { normalizeRecoveryEmail, RECOVERY_EMAIL_MAX_LENGTH } from '../auth/recovery-email.js'
import { setupEmailProof, setupHash } from '../auth/recovery-proofs.js'
import { SmsDeliveryError, type SmsSender } from '../auth/sms.js'
import { createRefreshToken, hashRefreshToken, safeEqual } from '../auth/tokens.js'
import { AppError, TooManyRequests, conflict, unauthorized } from '../errors.js'
import { UUID_ID, uuidv7 } from '../ids.js'
import { isUniqueViolation, type Queryable } from '../plugins/db.js'

const SETUP_LIFETIME_SECONDS = 15 * 60
const VERIFY_WINDOW_MS = 15 * 60_000
const SETUP_PATH = '/users/me/recovery/setup'

interface SetupAttempt {
  id: string
  user_id: string
  revision: string
  purpose: 'configure' | 'disable'
  email: string | null
  phone: string
  expires_at: Date
  sms_expires_at: Date | null
  sms_code_hash: string | null
  email_token_hash: string | null
  email_verified_at: Date | null
  phone_verified_at: Date | null
  key_issue_id: string | null
  draft_key_hash: string | null
  previous_email: string | null
}

function invalidAttempt() {
  return unauthorized('Подтверждение недействительно или истекло. Начните настройку заново.')
}

async function applyBinding(
  client: Queryable,
  attempt: SetupAttempt,
  binding: { email: string; verifiedAt: Date; keyHash: string } | null,
): Promise<void> {
  await client.query(
    `update account_recovery_settings set revision = revision + 1, verified_email = $2,
            verified_at = $3, recovery_key_hash = $4, binding_xid = pg_current_xact_id()
      where user_id = $1`,
    [attempt.user_id, binding?.email ?? null, binding?.verifiedAt ?? null, binding?.keyHash ?? null],
  )
  await client.query('delete from account_recovery_challenges where user_id = $1', [attempt.user_id])
  if (attempt.previous_email) {
    await client.query(
      `insert into account_recovery_mail (id,user_id,revision,kind,recipient,expires_at)
       values ($1,$2,$3::bigint+1,$4,$5,statement_timestamp()+interval '1 day')`,
      [uuidv7(), attempt.user_id, attempt.revision, binding ? 'address_changed' : 'recovery_disabled', attempt.previous_email],
    )
  }
}

async function protectSetupDetails<T>(request: FastifyRequest, action: () => Promise<T>): Promise<T> {
  try {
    return await action()
  } catch (error) {
    if (error instanceof AppError) throw error
    const code = (error as { code?: unknown } | null)?.code
    const sqlState = typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined
    request.log.error({ sqlState }, 'необработанная ошибка настройки резервного доступа')
    throw new Error('Ошибка настройки резервного доступа')
  }
}

const attemptParams = {
  type: 'object',
  required: ['attemptId'],
  properties: { attemptId: UUID_ID },
} as const

export async function recoverySetupRoutes(app: FastifyInstance, options: {
  secret: string | undefined
  sms: Pick<SmsSender, 'send'> | undefined
}) {
  function setupSecret(): string {
    if (!options.secret || options.secret.length < 32 || !options.sms) {
      throw new AppError(503, 'not_configured', 'Настройка резервного доступа пока недоступна')
    }
    return options.secret
  }

  function db() {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }

  app.get(SETUP_PATH, { preHandler: app.requireConsent }, (request, reply) => protectSetupDetails(request, async () => {
    setupSecret()
    const binding = await db().tx(async (client) => {
      await lockProfileMutation(client, request)
      const { rows: [details] } = await client.query<{ email: string | null; keyActive: boolean }>(
        `select verified_email as email, recovery_key_hash is not null as "keyActive"
           from account_recovery_settings where user_id = $1`, [request.caller!.userId],
      )
      return details ?? { email: null, keyActive: false }
    })
    return reply.header('Cache-Control', 'no-store').send(binding)
  }))

  async function openAttempt(client: Queryable, request: FastifyRequest) {
    await lockProfileMutation(client, request)
    const { attemptId } = request.params as { attemptId: string }
    const { userId, sessionId } = request.caller!
    const { rows: [attempt] } = await client.query<SetupAttempt>(
      `select c.id, c.user_id, c.revision, c.purpose, c.email, c.phone, c.expires_at,
              c.sms_expires_at, c.sms_code_hash, c.email_token_hash, c.email_verified_at,
              c.phone_verified_at, c.key_issue_id, c.draft_key_hash, s.verified_email as previous_email
         from account_recovery_challenges c
         join account_recovery_settings s on s.user_id = c.user_id and s.revision = c.revision
         join users u on u.id = c.user_id and u.phone = c.phone
        where c.id = $1 and c.user_id = $2 and c.origin_session_id = $3
          and c.purpose in ('configure', 'disable') and c.closed_at is null
        for update of c`,
      [attemptId, userId, sessionId],
    )
    if (!attempt) throw invalidAttempt()
    const { rows: [clock] } = await client.query<{ at: Date }>('select clock_timestamp() as at')
    const at = clock!.at
    if (attempt.expires_at <= at) throw invalidAttempt()
    return { attempt, at }
  }

  app.post(SETUP_PATH, {
    preHandler: app.requireConsent,
    schema: {
      body: {
        oneOf: [
          {
            type: 'object', required: ['email'], additionalProperties: false,
            properties: { email: { type: 'string', minLength: 3, maxLength: RECOVERY_EMAIL_MAX_LENGTH } },
          },
          {
            type: 'object', required: ['disable'], additionalProperties: false,
            properties: { disable: { type: 'boolean', const: true } },
          },
        ],
      },
    },
  }, (request, reply) => protectSetupDetails(request, async () => {
    const secret = setupSecret()
    const body = request.body as { email: string } | { disable: true }
    const email = 'email' in body ? normalizeRecoveryEmail(body.email) : null

    const { userId, sessionId } = request.caller!
    const { rows: [account] } = await db().query<{ phone: string }>('select phone from users where id = $1', [userId])
    if (!account) throw invalidAttempt()
    const { phone } = account
    const attemptId = uuidv7()
    const { code, codeId } = await db().tx(async (client) => {
      // The normal OTP flow also locks the number before changing the account.
      await lockOtpPhone(client, phone)
      await lockProfileMutation(client, request)
      const current = await client.query('select 1 from users where id = $1 and phone = $2', [userId, phone])
      if (!current.rowCount) throw invalidAttempt()
      if (email === null) {
        const binding = await client.query(
          'select 1 from account_recovery_settings where user_id = $1 and verified_email is not null',
          [userId],
        )
        if (!binding.rowCount) throw conflict('recovery_not_set', 'Резервный доступ ещё не настроен')
      } else {
        await client.query('insert into account_recovery_settings (user_id) values ($1) on conflict do nothing', [userId])
      }
      const reservation = await reserveSmsCode(client, request, phone, 'recovery',
        (issued) => setupHash(secret, 'phone', `${attemptId}/${phone}/${issued}`))
      await client.query(
        `insert into account_recovery_challenges
          (id, user_id, revision, purpose, origin_session_id, email, phone, issued_at, expires_at, sms_code_hash, sms_expires_at)
         select $1, user_id, revision, $10, $2, $3, $4, $5::timestamptz,
                $5::timestamptz + make_interval(secs => $6), $7,
                $5::timestamptz + make_interval(secs => $8)
           from account_recovery_settings where user_id = $9`,
        [
          attemptId, sessionId, email, phone, reservation.issuedAt,
          SETUP_LIFETIME_SECONDS, reservation.codeHash,
          CODE_TTL_SECONDS, userId, email === null ? 'disable' : 'configure',
        ],
      )
      return reservation
    })

    try {
      await options.sms!.send(phone, `Тили-тили: код настройки резервного входа ${code}. Никому его не сообщайте.`)
    } catch (error) {
      await db().tx(async (client) => {
        const canceled = await client.query(
          'delete from account_recovery_challenges where id = $1 and phone_verified_at is null',
          [attemptId],
        )
        // A timeout may occur after acceptance, so only a known rejection
        // frees the SMS reservation. The corresponding proof is canceled either way.
        if (canceled.rowCount && error instanceof SmsDeliveryError && error.rejected) {
          await client.query('delete from otp_codes where id = $1', [codeId])
        }
      }).catch(() => undefined)
      request.log.error({ phone: maskPhone(phone) }, 'не удалось отправить код настройки резервного доступа')
      throw new AppError(502, 'sms_failed', 'Не удалось отправить SMS. Попробуйте ещё раз через минуту.')
    }

    return reply.header('Cache-Control', 'no-store').code(201).send({
      attemptId, expiresIn: CODE_TTL_SECONDS, resendAfter: RESEND_AFTER_SECONDS,
    })
  }))

  app.post(`${SETUP_PATH}/:attemptId/verify-phone`, {
    preHandler: app.requireConsent,
    schema: {
      params: attemptParams,
      body: {
        type: 'object', required: ['code'], additionalProperties: false,
        properties: { code: { type: 'string', pattern: `^[0-9]{${RECOVERY_PHONE_CODE_LENGTH}}$` } },
      },
    },
  }, (request, reply) => protectSetupDetails(request, async () => {
    const secret = setupSecret()
    const { code } = request.body as { code: string }
    const verified = await db().tx(async (client) => {
      const { attempt, at } = await openAttempt(client, request)
      if (!attempt.sms_code_hash || !attempt.sms_expires_at || attempt.sms_expires_at <= at) throw invalidAttempt()
      const subject = setupHash(secret, 'setup-phone-budget', attempt.user_id)
      const { rows: [budget] } = await client.query<{ attempts: number; window_start: Date; expires_at: Date }>(
        `select attempts, window_start, expires_at from account_recovery_limits
          where bucket = 'setup_phone' and subject_hash = $1 and expires_at > $2
          order by window_start desc limit 1`,
        [subject, at],
      )
      if (budget && budget.attempts >= MAX_ATTEMPTS) {
        throw new TooManyRequests(
          Math.ceil((budget.expires_at.getTime() - at.getTime()) / 1000),
          'Слишком много попыток. Попробуйте позже.',
        )
      }
      if (!safeEqual(attempt.sms_code_hash, setupHash(secret, 'phone', `${attempt.id}/${attempt.phone}/${code}`))) {
        // The account lock also covers this counter across different attempts.
        await client.query(
          `insert into account_recovery_limits (bucket, subject_hash, user_id, window_start, expires_at, attempts)
           values ('setup_phone', $1, $2, $3, $4, 1)
           on conflict (bucket, subject_hash, window_start) do update
           set attempts = account_recovery_limits.attempts + 1`,
          [subject, attempt.user_id, budget?.window_start ?? at, budget?.expires_at ?? new Date(at.getTime() + VERIFY_WINDOW_MS)],
        )
        return false
      }
      if (attempt.purpose === 'disable') {
        await applyBinding(client, attempt, null)
        return true
      }
      const emailToken = setupEmailProof(secret, attempt.id)
      await client.query(
        `update account_recovery_challenges
            set phone_verified_at = $2, sms_code_hash = null, sms_expires_at = null, email_token_hash = $3
          where id = $1`,
        [attempt.id, at, hashRefreshToken(emailToken)],
      )
      await client.query(
        `insert into account_recovery_mail
          (id, user_id, revision, kind, recipient, challenge_id, available_at, expires_at)
         values ($1,$2,$3,'challenge_link',$4,$5,$6,$7)`,
        [uuidv7(), attempt.user_id, attempt.revision, attempt.email, attempt.id, at, attempt.expires_at],
      )
      return true
    })
    if (!verified) throw new AppError(422, 'recovery_sms_invalid', 'Код из SMS неверный. Проверьте его и попробуйте ещё раз.')
    return reply.code(204).send()
  }))

  app.post(`${SETUP_PATH}/:attemptId/prepare`, {
    preHandler: app.requireConsent,
    schema: {
      params: attemptParams,
      body: {
        type: 'object', required: ['emailProof'], additionalProperties: false,
        properties: { emailProof: { type: 'string', pattern: '^[0-9a-f]{64}$' } },
      },
    },
  }, (request, reply) => protectSetupDetails(request, async () => {
    setupSecret()
    const { emailProof } = request.body as { emailProof: string }
    const candidate = await db().tx(async (client) => {
      const { attempt, at } = await openAttempt(client, request)
      if (!attempt.phone_verified_at || !attempt.email_token_hash ||
        !safeEqual(attempt.email_token_hash, hashRefreshToken(emailProof))) throw invalidAttempt()
      const recoveryKey = createRefreshToken()
      const issueId = uuidv7()
      await client.query(
        `update account_recovery_challenges set email_verified_at = coalesce(email_verified_at, $2),
          key_issue_id = $3, draft_key_hash = $4 where id = $1`,
        [attempt.id, at, issueId, hashRefreshToken(recoveryKey)],
      )
      return { issueId, recoveryKey }
    })
    return reply.header('Cache-Control', 'no-store').send(candidate)
  }))

  app.post(`${SETUP_PATH}/:attemptId/activate`, {
    preHandler: app.requireConsent,
    schema: {
      params: attemptParams,
      body: {
        type: 'object', required: ['issueId'], additionalProperties: false,
        properties: { issueId: UUID_ID },
      },
    },
  }, (request, reply) => protectSetupDetails(request, async () => {
    setupSecret()
    const { issueId } = request.body as { issueId: string }
    await db().tx(async (client) => {
      const { attempt } = await openAttempt(client, request)
      if (attempt.email === null || !attempt.email_verified_at ||
        issueId !== attempt.key_issue_id || !attempt.draft_key_hash) throw invalidAttempt()
      try {
        await applyBinding(client, attempt, {
          email: attempt.email, verifiedAt: attempt.email_verified_at, keyHash: attempt.draft_key_hash,
        })
      } catch (error) {
        if (isUniqueViolation(error) &&
            (error as { constraint?: string }).constraint === 'account_recovery_settings_verified_email_key') {
          throw conflict('recovery_email_in_use', 'Укажите другой адрес резервной почты')
        }
        throw error
      }
    })
    return reply.code(204).send()
  }))
}
