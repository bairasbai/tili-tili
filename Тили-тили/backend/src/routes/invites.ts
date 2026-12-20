import type { FastifyInstance } from 'fastify'
import { AppError, conflict, gone, notFound } from '../errors.js'
import { assertSeatingToken, lockGuestReadAccess, lockSeatingAccess, requireRole, type Role } from '../wedding/access.js'
import { inviteCode, normalizeCode, referralCode } from '../wedding/codes.js'
import { lockOrderPrincipal } from '../orders/context.js'
import { prepareLegacyCalendarScope } from '../resources/legacy-calendar-scope.js'
import { assertCanAddCoupleMember } from '../wedding/team-capacity.js'
import { revokePendingTeamInvites } from '../wedding/team-invites.js'

const INVITE_TTL_DAYS = 7
const inactiveInvite = () => gone('Ссылка недействительна: истекла, отозвана или уже использована')
const alreadyMember = () => conflict('already_member', 'Вы уже в команде этой свадьбы')
const LIVE_ISSUER = `exists (
  select 1 from wedding_members issuer join users account on account.id = issuer.user_id
    where issuer.wedding_id = i.wedding_id and issuer.user_id = i.created_by
      and issuer.role = 'couple' and account.deleted_at is null and issuer.joined_at <= i.created_at
      and not exists (
        select 1 from audit_log loss
        where loss.entity = 'user' and loss.entity_id = issuer.user_id and loss.at > i.created_at
          and loss.action in ('user.deleted', 'consent.withdrawn')
      )
      and not exists (
        select 1 from audit_log promotion
        where promotion.entity = 'wedding' and promotion.entity_id = issuer.wedding_id
          and promotion.actor_id = issuer.user_id and promotion.at > i.created_at
          and promotion.action = 'member.role_changed' and promotion.diff->>'role' = 'couple'
      )
)`

export async function inviteRoutes(app: FastifyInstance): Promise<void> {
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }

  const publicUrl = (code: string) => `https://tili-tili.ru/join/${encodeURIComponent(code)}`

  /* ── выдать ссылку ────────────────────────────────────────────────── */
  app.post(
    '/weddings/:weddingId/invites',
    {
      schema: {
        body: {
          type: 'object',
          required: ['role'],
          additionalProperties: false,
          properties: {
            role: { type: 'string', enum: ['couple', 'helper', 'coordinator', 'vendor'] },
            label: { type: 'string', maxLength: 120 },
          },
        },
      },
    },
    async (request, reply) => {
      requireRole(request, 'couple')
      const weddingId = request.member!.weddingId
      const { role, label } = request.body as { role: Role; label?: string }

      // Коллизия кода почти невозможна, но «почти» на уникальном ключе — это
      // 500 у живого человека. Три попытки закрывают вопрос.
      const issued = await db().tx(async client => {
        await lockSeatingAccess(client, request)
        if (role === 'couple') await assertCanAddCoupleMember(client, weddingId)
        for (let attempt = 0; attempt < 3; attempt++) {
          const code = inviteCode(role)
          const { rows } = await client.query<{ expires_at: Date }>(
            `insert into invites (code, wedding_id, role, label, created_by, created_at, expires_at)
             values ($1, $2, $3, $4, $5, statement_timestamp(), statement_timestamp() + ($6 || ' days')::interval)
             on conflict (code) do nothing returning expires_at`,
            [code, weddingId, role, label ?? null, request.caller!.userId, String(INVITE_TTL_DAYS)],
          )
          const saved = rows[0]
          if (saved) {
            await assertSeatingToken(request)
            return { code, url: publicUrl(code), role, label: label ?? null, expiresAt: saved.expires_at.toISOString(), used: false }
          }
        }
        throw new AppError(503, 'code_collision', 'Не удалось выдать код, попробуйте ещё раз')
      })
      return reply.code(201).send(issued)
    },
  )

  /* ── список активных ──────────────────────────────────────────────── */
  app.get('/weddings/:weddingId/invites', async request => db().tx(async client => {
    const currentRole = await lockGuestReadAccess(client, request)
    const { rows } = await client.query<{
      code: string
      role: Role
      label: string | null
      expires_at: Date
      accepted_at: Date | null
    }>(
      `select i.code, i.role, i.label, i.expires_at, i.accepted_at from invites i
        where i.wedding_id = $1 and i.revoked_at is null and i.expires_at > now()
          and (i.accepted_at is not null or ${LIVE_ISSUER})
        order by i.created_at desc`,
      [request.member!.weddingId],
    )
    // Код — это не «сведения о приглашении», а сам ключ: кто его видит, тот
    // может им воспользоваться. Приглашение с ролью couple в руках помощника
    // означает, что он в один клик становится парой и видит все деньги.
    // Матрица разрешает ему СМОТРЕТЬ список — значит, из списка убран ключ.
    const seesCodes = currentRole === 'couple'
    await assertSeatingToken(request)
    return rows.map((r) => ({
      ...(seesCodes ? { code: r.code, url: publicUrl(r.code) } : {}),
      role: r.role,
      label: r.label,
      expiresAt: r.expires_at.toISOString(),
      used: r.accepted_at !== null,
    }))
  }))

  /* ── просмотр приглашения (экран /join/:code) ─────────────────────── */
  app.get('/invites/:code', async request => {
    const code = normalizeCode((request.params as { code: string }).code)
    const { rows } = await db().query<{
      code: string
      role: Role
      title: string
      inviter: string | null
      expires_at: Date
      accepted_at: Date | null
      revoked_at: Date | null
    }>(
      `select i.code, i.role, w.title, u.name as inviter, i.expires_at, i.accepted_at, i.revoked_at
         from invites i
         join weddings w on w.id = i.wedding_id and w.archived_at is null
         left join users u on u.id = i.created_by
        where i.code = $1 and ${LIVE_ISSUER}`,
      [code],
    )
    const invite = rows[0]
    // Один и тот же ответ на «нет такого кода», «отозван», «истёк», «уже
    // использован» и «свадьба отменена»: иначе перебором выясняется, какие
    // коды существовали. Приглашение в архивную свадьбу до 2026-09-11 звало
    // «в команду», а после приёма человек получал 404 на всём (D1-26).
    if (!invite || invite.revoked_at || invite.accepted_at || invite.expires_at.getTime() < Date.now()) {
      throw inactiveInvite()
    }
    return {
      code: invite.code,
      role: invite.role,
      weddingTitle: invite.title,
      inviterName: invite.inviter ?? '',
      expiresAt: invite.expires_at.toISOString(),
    }
  })

  app.delete('/invites/:code', { preHandler: app.requireConsent }, async (request, reply) => {
    const code = normalizeCode((request.params as { code: string }).code)
    // Отозвать может только пара этой свадьбы. Проверка запросом, а не хуком:
    // путь не содержит weddingId, матрица доступа его не покрывает.
    const res = await db().query(
      `update invites i set revoked_at = now()
         where i.code = $1 and i.revoked_at is null
           and exists (select 1 from wedding_members m
                        where m.wedding_id = i.wedding_id and m.user_id = $2 and m.role = 'couple')`,
      [code, request.caller!.userId],
    )
    if (res.rowCount === 0) throw notFound('Приглашение не найдено')
    return reply.code(204).send()
  })

  // Восстановить результат POST после потери ответа. Публичная ссылка остаётся одноразовой.
  app.get('/invites/:code/acceptance', { preHandler: app.requireConsent }, async (request) => {
    const code = normalizeCode((request.params as { code: string }).code)
    const actor = { ...request.caller!, policyVersion: app.appConfig.policyVersion }

    return db().tx(async client => {
      const target = (await client.query<{ wedding_id: string; created_by: string }>(
        `select wedding_id, created_by from invites
          where code = $1 and accepted_by = $2 and accepted_at is not null and created_by is not null`,
        [code, actor.userId],
      )).rows[0]
      if (!target) throw inactiveInvite()

      const wedding = await client.query(
        'select id from weddings where id = $1 and archived_at is null and cancelled_at is null for share',
        [target.wedding_id],
      )
      if (!wedding.rowCount) throw inactiveInvite()

      // Порядок записи команды: свадьба, аккаунты, сессия и согласие, членство, приглашение.
      const participants = [actor.userId, target.created_by]
      await client.query('select id from users where id = any($1::uuid[]) order by id for share', [participants])
      await lockOrderPrincipal(client, actor)
      const memberships = await client.query<{ user_id: string; role: Role }>(
        `select user_id, role from wedding_members where wedding_id = $1 and user_id = any($2::uuid[])
          order by user_id for share`,
        [target.wedding_id, participants],
      )
      const member = memberships.rows.find(row => row.user_id === actor.userId)
      if (!member) throw inactiveInvite()

      await client.query('select code from invites where code = $1 for share', [code])
      const receipt = await client.query(
        `select 1 from invites i where i.code = $1 and i.accepted_by = $2 and i.wedding_id = $3
          and i.created_by = $4 and i.revoked_at is null
          and i.accepted_at > statement_timestamp() - interval '1 day'
          and ${LIVE_ISSUER}`,
        [code, actor.userId, target.wedding_id, target.created_by],
      )
      if (!receipt.rowCount) throw inactiveInvite()
      await assertSeatingToken(request)
      return { weddingId: target.wedding_id, role: member.role }
    })
  })

  /* ── принять приглашение ──────────────────────────────────────────── */
  app.post('/invites/:code/accept', { preHandler: app.requireConsent }, async (request) => {
    const code = normalizeCode((request.params as { code: string }).code)
    const userId = request.caller!.userId

    /* Гашение кода и вступление в команду — одна транзакция (R-122).
     * Код одноразовый: погашенный без записи в `wedding_members` — это
     * человек, которого приглашение уже не пустит, а второго кода у него
     * нет. До 2026-09-06 шаги шли тремя отдельными запросами. */
    return db().tx(async (client) => {
      const located = (await client.query<{ wedding_id: string }>(`select i.wedding_id from invites i
        join weddings w on w.id = i.wedding_id and w.archived_at is null
        where i.code=$1 and i.accepted_at is null and i.revoked_at is null and i.expires_at>now()
          and ${LIVE_ISSUER}`, [code])).rows[0]
      if (!located) throw inactiveInvite()
      const actor = { ...request.caller!, policyVersion: app.appConfig.policyVersion }
      const calendar = await prepareLegacyCalendarScope(client, { weddingIds: [located.wedding_id], actor })
      await lockOrderPrincipal(client, actor)
      // Одноразовость держится условием `accepted_at is null` прямо в UPDATE:
      // два одновременных перехода по ссылке иначе добавили бы в команду двоих.
      // Архивная (отменённая) свадьба приглашений не принимает: членство в ней
      // даёт «Вы в команде!» и 404 на всём (D1-26).
      const claimed = await client.query<{ wedding_id: string; role: Role }>(
        `update invites i set accepted_by = $2, accepted_at = now()
          where i.code = $1 and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
            and exists (select 1 from weddings w where w.id = i.wedding_id and w.archived_at is null)
            and ${LIVE_ISSUER}
          returning i.wedding_id, i.role`,
        [code, userId],
      )
      const invite = claimed.rows[0]
      if (!invite) throw inactiveInvite()
      if (invite.wedding_id !== located.wedding_id) throw conflict('calendar_scope_changed', 'Состав приглашения изменился — откройте ссылку заново')

      if (invite.role === 'couple') {
        await assertSeatingToken(request)
        const current = await client.query(
          "select 1 from wedding_members where wedding_id=$1 and user_id=$2 and role='couple'", [invite.wedding_id, userId],
        )
        if (current.rowCount) throw alreadyMember()
        await assertCanAddCoupleMember(client, invite.wedding_id)
      }

      /* Уже в команде — роль меняется на роль приглашения, если она другая и
       * человек не «пара»: ПАРА-ссылка помощнику — единственный в приложении
       * способ повысить его. До 2026-09-11 здесь стояло `do nothing`: код
       * сгорал, роль оставалась прежней, у пары в списке — `used` (D1-13).
       * Паре по ссылке помощника и участнику с той же ролью — 409, и код
       * не гасится: исключение откатывает транзакцию вместе с `accepted_at`,
       * ссылка остаётся годной тому, кому её выдали. */
      const upserted = await client.query<{ role: Role; joined_at: Date; inserted: boolean }>(
        `insert into wedding_members as m (wedding_id, user_id, role) values ($1, $2, $3)
         on conflict (wedding_id, user_id) do update set role = excluded.role
           where m.role <> 'couple' and m.role <> excluded.role
         returning m.role, m.joined_at, (xmax = 0) as inserted`,
        [invite.wedding_id, userId, invite.role],
      )
      const membership = upserted.rows[0]
      if (!membership) throw alreadyMember()
      if (membership.role === 'couple') {
        // A returning member cannot regain links they issued before they lost authority.
        await revokePendingTeamInvites(client, userId, invite.wedding_id)
      }

      await client.query(
        `insert into audit_log (actor_id, action, entity, entity_id, diff)
         values ($1, $2, 'wedding', $3, $4)`,
        [userId, membership.inserted ? 'invite.accepted' : 'member.role_changed', invite.wedding_id, JSON.stringify({ role: invite.role })],
      )
      await calendar.assertCurrent(); await assertSeatingToken(request)
      const { rows } = await client.query<{ name: string | null }>('select name from users where id = $1', [userId])
      return { user: { id: userId, name: rows[0]?.name ?? '' }, role: membership.role,
        joinedAt: membership.joined_at.toISOString(), weddingId: invite.wedding_id }
    })
  })

  /* ── реферальная программа ────────────────────────────────────────── */
  app.get('/users/me/referral', { preHandler: app.requireConsent }, async (request) => {
    const userId = request.caller!.userId
    const { rows: existing } = await db().query<{ code: string }>('select code from referrals where owner_id = $1', [
      userId,
    ])

    let code = existing[0]?.code
    if (!code) {
      const { rows: user } = await db().query<{ name: string | null }>('select name from users where id = $1', [userId])
      for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = referralCode(user[0]?.name ?? null, attempt)
        const res = await db().query(
          'insert into referrals (code, owner_id) values ($1, $2) on conflict do nothing',
          [candidate, userId],
        )
        if (res.rowCount === 1) {
          code = candidate
          break
        }
      }
      if (!code) throw new AppError(503, 'code_collision', 'Не удалось выдать реферальный код')
    }

    const { rows: stats } = await db().query<{ invited: string; earned: string }>(
      `select count(*)::text as invited, coalesce(sum(earned), 0)::text as earned
         from referral_uses where code = $1`,
      [code],
    )
    return {
      code,
      invited: Number(stats[0]!.invited),
      earned: { amount: Number(stats[0]!.earned), currency: 'RUB' },
    }
  })

  app.post('/referral/:code/apply', { preHandler: app.requireConsent }, async (request) => {
    const code = normalizeCode((request.params as { code: string }).code)
    const userId = request.caller!.userId

    const { rows } = await db().query<{ owner_id: string }>('select owner_id from referrals where code = $1', [code])
    const owner = rows[0]
    if (!owner) throw notFound('Такого кода не существует')
    if (owner.owner_id === userId) {
      throw new AppError(409, 'own_code', 'Свой код применить нельзя')
    }

    // «Один раз на аккаунт» — первичный ключ, а не проверка перед вставкой:
    // два одновременных запроса иначе начислили бы бонус дважды.
    const res = await db().query(
      'insert into referral_uses (invited_id, code) values ($1, $2) on conflict (invited_id) do nothing',
      [userId, code],
    )
    if (res.rowCount === 0) throw new AppError(409, 'referral_used', 'Реферальный код уже применён')

    // Начисление идёт после первой сделки приглашённой пары (§3.15) —
    // это этап 4. Здесь только фиксируется, кто кого привёл.
    await db().query(
      `insert into audit_log (actor_id, action, entity, entity_id, diff)
       values ($1, 'referral.applied', 'user', $1, $2)`,
      [userId, JSON.stringify({ code })],
    )
    return { ok: true }
  })
}
