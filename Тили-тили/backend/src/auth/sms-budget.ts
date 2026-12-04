import { isIP } from 'node:net'
import type { FastifyRequest } from 'fastify'
import { TooManyRequests } from '../errors.js'
import { uuidv7 } from '../ids.js'
import type { Queryable } from '../plugins/db.js'
import { CODE_LENGTH, CODE_TTL_SECONDS, RECOVERY_PHONE_CODE_LENGTH, RESEND_AFTER_SECONDS, generateCode } from './otp.js'

const SMS_BUDGET_LOCK = 4_210_007

// Expired codes are unusable. Their send records still count in the daily window.
export const DELETE_OLD_SMS_RESERVATIONS =
  "delete from otp_codes where expires_at < now() and created_at < now() - interval '24 hours'"

/**
 * Адрес клиента — только если это адрес. При `TRUST_PROXY` больше числа прокси
 * Fastify берёт значение из `X-Forwarded-For` как есть, и мусор оттуда уходил
 * в `::inet` — 500 вместо ответа, а лимиты по адресу обходились подставным
 * адресом (ревью 015). Не адрес — считаем неизвестным: лимиты по номеру и общий
 * потолок остаются.
 */
export function clientIp(request: FastifyRequest): string | null {
  const ip = request.ip
  if (!ip) return null
  /* Зона интерфейса отрезается до проверки: `net.isIP` считает
   * `fe80::1%eth0` валидным IPv6 (возвращает 6), а PostgreSQL тип `inet`
   * такую строку не принимает и отвечает 22P02 — заголовок
   * `X-Forwarded-For` с таким значением давал 500 на `POST /auth/otp` и
   * на записи согласия (F-RL-1-01, ревью 016). Сам адрес без зоны —
   * ровно то, что нужно для счётчика лимитов; остаток без адреса — не адрес. */
  const zone = ip.indexOf('%')
  const bare = zone === -1 ? ip : ip.slice(0, zone)
  return isIP(bare) ? bare : null
}

/**
 * Через сколько секунд окно лимита освободится хотя бы на одну выдачу.
 *
 * `ages` — возраст выдач в окне в секундах, свежие первыми. Окно откроет
 * выход самой старой из «лишних» строк: при пределе `max` это `max`-я по
 * свежести. «Через час» наугад клиенту не годится: таймер на экране входа
 * читает заголовок и показывает человеку именно это число.
 */
export function windowFreesIn(ages: number[], windowSeconds: number, max: number): number {
  const blocking = ages[Math.max(0, Math.min(max, ages.length) - 1)] ?? 0
  return Math.max(1, Math.ceil(windowSeconds - blocking))
}

/** The caller holds the OTP phone lock. Recovery reservations count in every
 * existing budget and start consumed so the ordinary login verifier skips them. */
export async function reserveSmsCode(
  client: Queryable,
  request: FastifyRequest,
  phone: string,
  purpose: 'login' | 'recovery',
  fingerprint: (code: string) => string,
) {
  const ip = clientIp(request)
  // The caller already holds the number lock. This short second lock covers
  // budgets shared by different numbers and is released before sending SMS.
  await client.query('select pg_advisory_xact_lock($1::int, 0)', [SMS_BUDGET_LOCK])
  const { rows: [clock] } = await client.query<{ at: Date }>('select clock_timestamp() as at')
  const issuedAt = clock!.at

  const { rows: sends } = await client.query<{ age_s: string; same_ip: boolean | null }>(
    `select extract(epoch from ($3::timestamptz - created_at))::text as age_s, (ip = $2::inet) as same_ip
       from otp_codes
      where phone = $1 and created_at > $3::timestamptz - interval '24 hours'
      order by created_at desc`,
    [phone, ip, issuedAt],
  )
  const ages = sends.map((r) => ({ age: Number(r.age_s), sameIp: r.same_ip === true }))

  const newest = ages[0]
  if (newest && newest.age < RESEND_AFTER_SECONDS) {
    throw new TooManyRequests(Math.ceil(RESEND_AFTER_SECONDS - newest.age), 'Код уже отправлен. Подождите немного.')
  }

  const HOUR = 3600
  const DAY = 24 * HOUR
  const windows = [
    {
      seconds: HOUR,
      max: request.server.appConfig.otpMaxPerPhoneIpHour,
      ages: ages.filter((a) => a.sameIp && a.age < HOUR),
      message: 'Слишком много запросов кода на этот номер с вашего адреса. Попробуйте позже.',
    },
    {
      seconds: HOUR,
      max: request.server.appConfig.otpMaxPerPhoneHour,
      ages: ages.filter((a) => a.age < HOUR),
      message: 'Слишком много запросов кода на этот номер. Попробуйте позже.',
    },
    {
      seconds: DAY,
      max: request.server.appConfig.otpMaxPerPhoneDay,
      ages,
      message: 'Слишком много запросов кода на этот номер за сутки. Попробуйте позже.',
    },
  ]
  for (const w of windows) {
    if (w.ages.length >= w.max) {
      throw new TooManyRequests(
        windowFreesIn(
          w.ages.map((a) => a.age),
          w.seconds,
          w.max,
        ),
        w.message,
      )
    }
  }

  // Потолок на все отправки: лимиты на номер и на адрес обходятся списком
  // номеров и ботнетом, а счёт за SMS приходит нам. Срабатывание — авария,
  // а не обычный отказ: в норме до него не доходит.
  const { rows: total } = await client.query<{ sends: string }>(
    `select count(*)::text as sends from otp_codes where created_at > $1::timestamptz - interval '1 hour'`,
    [issuedAt],
  )
  if (Number(total[0]?.sends ?? 0) >= request.server.appConfig.otpMaxPerHourTotal) {
    request.log.error(
      { sends: Number(total[0]!.sends), limit: request.server.appConfig.otpMaxPerHourTotal },
      'достигнут часовой потолок отправки кодов — похоже на перебор номеров',
    )
    throw new TooManyRequests(3600, 'Сервис временно не отправляет коды. Попробуйте позже.')
  }

  if (ip) {
    // Лимит на номер не мешает перебирать номера: по одному коду на тысячу
    // чужих телефонов. Платим мы, а сообщения получают незнакомые люди.
    const { rows: byIp } = await client.query<{ sends: string }>(
      `select count(*)::text as sends from otp_codes
        where ip = $1 and created_at > $2::timestamptz - interval '1 hour'`,
      [ip, issuedAt],
    )
    if (Number(byIp[0]?.sends ?? 0) >= request.server.appConfig.otpMaxPerIpHour) {
      throw new TooManyRequests(3600, 'Слишком много запросов кода. Попробуйте через час.')
    }
  }

  const code = generateCode(purpose === 'recovery' ? RECOVERY_PHONE_CODE_LENGTH : CODE_LENGTH)
  const codeId = uuidv7()
  const codeHash = fingerprint(code)
  await client.query(
    `insert into otp_codes (id, phone, code_hash, expires_at, ip, created_at, consumed_at)
     values ($1, $2, $3, $6::timestamptz + make_interval(secs => $4::double precision), $5, $6, case when $7 then $6 end)`,
    [codeId, phone, codeHash, CODE_TTL_SECONDS, ip, issuedAt, purpose === 'recovery'],
  )
  return { code, codeId, codeHash, issuedAt }
}
