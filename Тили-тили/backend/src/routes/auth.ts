import type { FastifyInstance } from 'fastify'
import { AppError, TooManyRequests, unauthorized } from '../errors.js'
import { uuidv7 } from '../ids.js'
import { consentState } from '../auth/consent.js'
import {
  CODE_TTL_SECONDS,
  MAX_ATTEMPTS,
  RESEND_AFTER_SECONDS,
  RESTORE_WINDOW_DAYS,
  hashCode,
  lockOtpPhone,
  maskPhone,
  normalizePhone,
} from '../auth/otp.js'
import { codeMessage, SmsDeliveryError } from '../auth/sms.js'
import { DELETE_OLD_SMS_RESERVATIONS, reserveSmsCode } from '../auth/sms-budget.js'
import { eraseUser } from '../jobs/index.js'
import type { Queryable } from '../plugins/db.js'
import { revokeUnacceptedInvites } from '../wedding/invite-authority.js'
import {
  ACCESS_TTL_SECONDS,
  REFRESH_TTL_SECONDS,
  createRefreshToken,
  hashRefreshToken,
  safeEqual,
  signAccessToken,
} from '../auth/tokens.js'

export { clientIp, windowFreesIn } from '../auth/sms-budget.js'

interface Tokens {
  accessToken: string
  refreshToken: string
  expiresIn: number
  user: { id: string; name: string | null; phone: string }
}

/**
 * Сколько после обмена прежний refresh считается «второй вкладкой», а не
 * кражей. Вкладки одного браузера расходятся на миллисекунды; десяти секунд
 * хватает с запасом, а вору за это окно достаётся только 401.
 */
export const REFRESH_GRACE_MS = 10_000

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }
  const otpSecret = () => {
    const s = app.appConfig.jwtRefreshSecret ?? app.appConfig.jwtAccessSecret
    if (!s) throw new AppError(503, 'not_configured', 'Сервер не настроен: нет секрета для кодов')
    return s
  }

  /** Новая сессия — новое устройство. Обновление токена сессию не заводит. */
  async function issueTokens(client: Queryable, userId: string, device: string | null): Promise<Tokens> {
    const refreshToken = createRefreshToken()
    const sessionId = uuidv7()
    await client.query(
      `insert into sessions (id, user_id, refresh_hash, device, created_at, last_used_at)
       values ($1, $2, $3, $4, now(), now())`,
      [sessionId, userId, hashRefreshToken(refreshToken), device],
    )
    return withUser(client, userId, sessionId, refreshToken)
  }

  /**
   * Обновление токенов внутри существующей сессии: строка та же, меняется
   * только хеш. Прежний сохраняется — по нему ловится повторное предъявление
   * украденного токена.
   *
   * Обмен — сравнение с заменой: строка меняется, только если в ней ещё
   * лежит предъявленный хеш. Без условия две вкладки с одним истёкшим access
   * обменивали один и тот же refresh обе: каждая получала свою пару, в базе
   * оставалась последняя, а первая вкладка держала токен, которого нет
   * нигде, — и следующим обновлением выкидывала из приложения обе (D1-06).
   * Проигравшей отвечаем «уже обменян»: клиент умеет взять свежую пару из
   * общего хранилища.
   */
  async function rotateTokens(client: Queryable, userId: string, sessionId: string, oldHash: string): Promise<Tokens> {
    const refreshToken = createRefreshToken()
    const swapped = await client.query(
      `update sessions
          set refresh_hash = $2, prev_refresh_hash = $3, rotated_at = statement_timestamp(), last_used_at = statement_timestamp()
        where id = $1 and refresh_hash = $3 and revoked_at is null`,
      [sessionId, hashRefreshToken(refreshToken), oldHash],
    )
    if (swapped.rowCount === 0) {
      // Перечитываем, чтобы назвать причину: сессию успели завершить или токен успели обменять.
      const { rows } = await client.query<{ revoked_at: Date | null }>('select revoked_at from sessions where id = $1', [
        sessionId,
      ])
      if (!rows[0] || rows[0].revoked_at) throw unauthorized('Сессия завершена — войдите заново')
      throw new AppError(401, 'refresh_superseded', 'Токен обновления уже обменян — возьмите новый из хранилища')
    }
    return withUser(client, userId, sessionId, refreshToken)
  }

  async function withUser(client: Queryable, userId: string, sessionId: string, refreshToken: string): Promise<Tokens> {
    const accessToken = await signAccessToken(app.appConfig.jwtAccessSecret!, { sub: userId, sid: sessionId })
    const { rows } = await client.query<{ id: string; name: string | null; phone: string }>(
      'select id, name, phone from users where id = $1',
      [userId],
    )
    return { accessToken, refreshToken, expiresIn: ACCESS_TTL_SECONDS, user: rows[0]! }
  }

  /* ── запрос кода ──────────────────────────────────────────────────── */
  app.post(
    '/auth/otp',
    {
      schema: {
        body: {
          type: 'object',
          required: ['phone'],
          properties: { phone: { type: 'string', minLength: 1, maxLength: 32 } },
        },
      },
    },
    async (request, reply) => {
      const phone = normalizePhone((request.body as { phone: string }).phone)

      // Предохранитель на случай недоступности фоновой уборки.
      await db().query(DELETE_OLD_SMS_RESERVATIONS)

      /* Лимиты на номер (фича 005, В3): пара «номер + адрес» — 3 в час,
       * номер — 10 в час и 30 в сутки. Прежний «5 в час на номер» считал
       * всех вместе, и посторонний, знающий чужой номер, пятью запросами
       * закрывал жертве вход на час. Теперь в лимит упирается тот, кто
       * запрашивал: у владельца номера с другого адреса своя пара.
       *
       * Все окна — из одной выборки, возраст выдач считает база: `Retry-After`
       * обязан назвать секунды до освобождения окна по `created_at`, а часы
       * сервера с часами базы для этого лучше не смешивать. Строк на номер
       * за сутки — не больше суточного потолка, выборка маленькая. */
      /*
       * Окно лимитов, потолки и вставка — одной транзакцией под замком на
       * номер (ревью 016, R-271): иначе шесть параллельных запросов видят
       * одно и то же пустое окно и все шесть проходят до вставки — шесть
       * SMS и шесть живых кодов на один номер разом (счёт наш, а «неверных»
       * попыток при проверке впятеро больше положенного). Общие лимиты
       * защищает второй короткий замок в reserveSmsCode.
       */
      const { code, codeId } = await db().tx(async (client) => {
        await lockOtpPhone(client, phone)
        return reserveSmsCode(client, request, phone, 'login', (code) => hashCode(otpSecret(), phone, code))
      })

      try {
        await app.sms.send(phone, codeMessage(code))
      } catch (error) {
        const rejected = error instanceof SmsDeliveryError && error.rejected
        // При потере ответа SMS могла уйти. Учитываем попытку и сохраняем
        // возможность войти по коду, если он всё-таки придёт.
        request.log.error({ phone: maskPhone(phone), rejected }, 'отправка кода не подтверждена')
        if (rejected) {
          await db().query('delete from otp_codes where id = $1', [codeId]).catch(() => undefined)
          throw new AppError(502, 'sms_failed', 'Не удалось отправить SMS. Попробуйте ещё раз через минуту.')
        }
        reply.header('Retry-After', String(RESEND_AFTER_SECONDS))
        throw new AppError(502, 'sms_delivery_unknown', 'Шлюз не подтвердил отправку SMS. Если код придёт, его можно ввести.')
      }

      // Ответ одинаков и для нового номера, и для известного: иначе перебором
      // выясняется, кто зарегистрирован в сервисе.
      return reply.code(200).send({ expiresIn: CODE_TTL_SECONDS, resendAfter: RESEND_AFTER_SECONDS })
    },
  )

  /* ── проверка кода ────────────────────────────────────────────────── */
  app.post(
    '/auth/otp/verify',
    {
      schema: {
        body: {
          type: 'object',
          required: ['phone', 'code'],
          properties: {
            phone: { type: 'string', minLength: 1, maxLength: 32 },
            code: { type: 'string', minLength: 4, maxLength: 8 },
            device: { type: 'string', maxLength: 120 },
          },
        },
      },
    },
    async (request) => {
      const body = request.body as { phone: string; code: string; device?: string }
      const phone = normalizePhone(body.phone)

      const entered = hashCode(otpSecret(), phone, body.code)
      const invalidCode = unauthorized('Код неверный или устарел. Запросите новый.')
      const outcome = await db().tx(async (client) => {
        await lockOtpPhone(client, phone)
        const { rows: [clock] } = await client.query<{ at: Date }>('select clock_timestamp() as at')
        const checkedAt = clock!.at

        // Проверяем все живые коды: повторная отправка не отменяет прежнюю SMS.
        const { rows: alive } = await client.query<{ id: string; code_hash: string; attempts: number }>(
          `select id, code_hash, attempts from otp_codes
            where phone = $1 and consumed_at is null and expires_at > $2`,
          [phone, checkedAt],
        )
        if (!alive.length) return { error: invalidCode }
        const available = alive.filter((row) => row.attempts < MAX_ATTEMPTS)
        if (!available.length) return { error: new TooManyRequests(60, 'Слишком много попыток. Запросите новый код.') }
        const otp = available.find((row) => safeEqual(row.code_hash, entered))
        if (!otp) {
          // Отклонённый ввод должен сохранить счётчик при коммите.
          await client.query(
            `update otp_codes set attempts = attempts + 1
              where phone = $1 and consumed_at is null and expires_at > $2 and attempts < $3`,
            [phone, checkedAt, MAX_ATTEMPTS],
          )
          return { error: invalidCode }
        }

        // Старый аккаунт стирается тем же путём, что и фоновая уборка (A18).
        // Этот путь сам берёт блокировки ресурсов до строки аккаунта.
        const { rows: stale } = await client.query<{ id: string }>(
          `select id from users
            where phone = $1 and deleted_at <= $2::timestamptz - make_interval(days => $3::int)`,
          [phone, checkedAt, RESTORE_WINDOW_DAYS],
        )
        if (stale[0]) await eraseUser(client, stale[0].id, otp.id)

        // UPSERT удерживает строку владельца номера до записи сессии.
        const { rows: [user] } = await client.query<{ id: string; deleted_at: Date | null }>(
          `insert into users (id, phone) values ($1, $2)
           on conflict (phone) do update set phone = excluded.phone
           returning id, deleted_at`,
          [uuidv7(), phone],
        )
        const { id: userId, deleted_at: deletedAt } = user!
        const consumed = await client.query(
          `update otp_codes set consumed_at = clock_timestamp(), attempts = attempts + 1
            where id = $1 and phone = $2 and consumed_at is null and expires_at > clock_timestamp() and attempts < $3`,
          [otp.id, phone, MAX_ATTEMPTS],
        )
        if (consumed.rowCount === 0) throw invalidCode

        // Штатный вход восстанавливает аккаунт только в пределах 30 дней.
        // Прежние сессии остаются закрыты. Отозванное согласие проверяется заново.
        if (deletedAt) {
          const restored = await client.query(
            `update users set deleted_at = null
              where id = $1 and deleted_at > $2::timestamptz - make_interval(days => $3::int)`,
            [userId, checkedAt, RESTORE_WINDOW_DAYS],
          )
          if (!restored.rowCount) throw unauthorized('Аккаунт удалён')
          // Older withdrawals left pending grants behind. Restoring the account
          // must not restore those links along with its existing team seats.
          await revokeUnacceptedInvites(client, userId, null)
          await client.query(
            'update account_recovery_settings set binding_xid = pg_current_xact_id() where user_id = $1',
            [userId],
          )
          await client.query(
            `insert into audit_log (actor_id, action, entity, entity_id) values ($1, 'user.restored', 'user', $1)`,
            [userId],
          )
        }

        await client.query('insert into notification_prefs (user_id) values ($1) on conflict do nothing', [userId])
        await client.query(
          `insert into audit_log (actor_id, action, entity, entity_id) values ($1, 'auth.login', 'user', $1)`,
          [userId],
        )
        const consentRequired = (await consentState(client, userId, app.appConfig.policyVersion)) !== 'current'
        const tokens = await issueTokens(client, userId, body.device ?? request.headers['user-agent'] ?? null)
        return { tokens, consentRequired }
      })
      if (outcome.error) throw outcome.error
      return { ...outcome.tokens, consentRequired: outcome.consentRequired }
    },
  )

  /* ── обновление токенов ───────────────────────────────────────────── */
  app.post(
    '/auth/refresh',
    {
      schema: {
        body: {
          type: 'object',
          required: ['refreshToken'],
          properties: { refreshToken: { type: 'string', minLength: 16, maxLength: 200 } },
        },
      },
    },
    async (request) => {
      const { refreshToken } = request.body as { refreshToken: string }
      const hash = hashRefreshToken(refreshToken)
      const presentedAt = Date.now()

      const { rows: [match] } = await db().query<{ id: string; user_id: string; current: boolean }>(
        'select id, user_id, (refresh_hash = $1) as current from sessions where refresh_hash = $1 or prev_refresh_hash = $1',
        [hash],
      )
      const invalidToken = unauthorized('Токен обновления недействителен')
      if (!match) throw invalidToken
      const { id: sessionId, user_id: userId } = match

      const outcome = await db().tx(async (client) => {
        // Вход, удаление и смена номера сериализуются по строке аккаунта.
        // Состояние сессии читаем отдельным запросом уже после ожидания.
        const { rows: [user] } = await client.query<{ deleted_at: Date | null }>(
          'select deleted_at from users where id = $1 for update',
          [userId],
        )
        if (!user) throw invalidToken
        const { rows: [session] } = await client.query<{
          revoked_at: Date | null
          last_used_at: Date
          rotated_at: Date | null
          current: boolean
          previous: boolean | null
        }>(
          `select revoked_at, last_used_at, rotated_at,
                  (refresh_hash = $2) as current, (prev_refresh_hash = $2) as previous
             from sessions where id = $1`,
          [sessionId, hash],
        )
        if (!session) throw invalidToken

        if (!user.deleted_at && session.revoked_at) throw unauthorized('Сессия завершена — войдите заново')
        const expired = Date.now() - session.last_used_at.getTime() > REFRESH_TTL_SECONDS * 1000
        if (user.deleted_at || expired) {
          await client.query('update sessions set revoked_at = statement_timestamp() where id = $1 and revoked_at is null', [sessionId])
          return { error: unauthorized(user.deleted_at ? 'Аккаунт удалён' : 'Сессия истекла — войдите заново') }
        }
        if (session.current) return { tokens: await rotateTokens(client, userId, sessionId, hash) }

        // Соседняя вкладка может взять свежую пару из общего хранилища.
        const superseded = new AppError(401, 'refresh_superseded', 'Токен обновления уже обменян — возьмите новый из хранилища')
        if (!session.previous) {
          // С момента поиска могло пройти сразу несколько успешных обменов.
          throw match.current ? superseded : invalidToken
        }
        if (session.rotated_at && presentedAt - session.rotated_at.getTime() < REFRESH_GRACE_MS) throw superseded

        // Повтор вне окна завершает все сессии вместе с записью причины.
        await client.query('update sessions set revoked_at = statement_timestamp() where user_id = $1 and revoked_at is null', [userId])
        await client.query(
          `insert into audit_log (actor_id, action, entity, entity_id)
           values ($1, 'auth.refresh_reuse', 'session', $2)`,
          [userId, sessionId],
        )
        return { error: unauthorized('Токен обновления уже использован. Все сессии завершены — войдите заново.') }
      })
      if (outcome.error) throw outcome.error
      return outcome.tokens
    },
  )

  /* ── OAuth ────────────────────────────────────────────────────────── */
  app.get(
    '/auth/oauth/:provider',
    async () => {
      // Не реализовано намеренно, а не забыто: нужны приложения во ВКонтакте,
      // Яндексе, Google и Telegram — их регистрирует владелец. На экране входа
      // во фронте кнопок OAuth сейчас нет вообще, продукт этим путём не ходит.
      throw new AppError(
        501,
        'oauth_not_configured',
        'Вход через соцсети не подключён: нужны приложения провайдеров. Пока вход по коду из SMS.',
      )
    },
  )
}
