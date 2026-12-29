import type { FastifyInstance } from 'fastify'
import { AppError, conflict, forbidden, notFound, validationFailed } from '../errors.js'
import { UUID_ID, uuidv7, isUuid } from '../ids.js'
import { isUniqueViolation } from '../plugins/db.js'
import { lockGuestInvitation, readGuestToken } from '../guests/access.js'
import { recomputeRating } from '../reviews/rating.js'
import { guestReviewTeam } from '../reviews/guest-team.js'
import { readWeddingCompletion } from '../wedding/completion.js'
import { buildPage, encodeCursor, parsePageQuery, timestampKey } from '../pagination.js'
import { assertVendorLive } from '../catalog/vendors.js'
import { chatForUser } from '../chats/access.js'
import { listOwnComplaints } from '../reviews/complaint-history.js'
import { lockOrderPrincipal } from '../orders/context.js'
import { assertSeatingToken } from '../wedding/access.js'
import { ref } from '../contract/schemas.generated.js'
import type { components } from '../contract/api.generated.js'

/** Окно на отзыв после завершения сделки (План §18.2). */
const REVIEW_WINDOW_DAYS = 14

// The read and both write paths use the same choice among unreviewed orders.
const coupleReviewCandidate = `select d.id, d.wedding_id,
                (coalesce(d.done_at, d.created_at) < now() - make_interval(days => $3)) as too_late
           from deals d
           join wedding_members m on m.wedding_id = d.wedding_id
          where d.vendor_id = $1 and m.user_id = $2 and m.role = 'couple' and d.state = 'done'
            and not exists (select 1 from reviews r where r.deal_id = d.id)
          order by coalesce(d.done_at, d.created_at) desc, d.id desc limit 1`
type CoupleReviewCandidate = { id: string; wedding_id: string; too_late: boolean }
const reviewEligibilityChanged = () => conflict('review_eligibility_changed', 'Доступность отзыва изменилась. Проверьте заказ ещё раз.')

type ComplaintReasonDetail = components['schemas']['ComplaintReasonDetail']
const complaintReasonRules: Record<ComplaintReasonDetail, { category: string; targets: readonly string[] }> = {
  fake_profile: { category: 'content', targets: ['vendor'] },
  fake_review: { category: 'content', targets: ['review'] },
  inappropriate_content: { category: 'content', targets: ['vendor', 'review'] },
  scam_prepayment: { category: 'fraud', targets: ['vendor', 'review'] },
}

export async function reviewRoutes(app: FastifyInstance): Promise<void> {
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }

  /* ── публичная лента отзывов ──────────────────────────────────────── */
  app.get(
    '/catalog/vendors/:vendorId/reviews',
    {
      preHandler: app.requireConsent,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            source: { type: 'string', enum: ['couple', 'guest', 'all'], default: 'all' },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
            cursor: { type: 'string', maxLength: 200 },
          },
        },
      },
    },
    async (request) => {
      const { vendorId } = request.params as { vendorId: string }
      if (!isUuid(vendorId)) throw notFound('Подрядчик не найден')
      const query = request.query as { source?: string }
      const page = parsePageQuery(request.query as { limit?: unknown; cursor?: unknown })
      const source = query.source ?? 'all'

      /* Лента — часть анкеты, и живость у неё та же, что у карточки
       * (`GET /catalog/vendors/{id}`): заблокированная, снятая или удалённая
       * анкета не читается и по прямой ссылке, неизвестный id — 404, а не
       * `200 []` (D5-20). */
      await assertVendorLive(db(), vendorId)

      /* Столбец `guest_token` не читается: у отзыва гостя видно, что он
       * гостевой, но не кто его оставил (§15 и §9 — одно и то же правило).
       * Скрытые модератором не отдаются и в рейтинг не входят. */
      const { rows } = await db().query<{
        id: string
        source: string
        stars: number
        text: string | null
        reply: string | null
        replied_at: Date | null
        created_at: Date
        key: string
      }>(
        `select id, source, stars, text, reply, replied_at, created_at, ${timestampKey('created_at')} as key
           from reviews
          where vendor_id = $1 and hidden_at is null
            and ($2 = 'all' or source = $2)
            and ($3::text is null or (created_at, id) < ($3::timestamptz, $4::uuid))
          order by created_at desc, id desc
          limit $5`,
        [vendorId, source, page.cursor?.sort ?? null, page.cursor?.id ?? null, page.limit + 1],
      )

      // Ключ курсора — с микросекундами (`timestampKey`, ревью 015): усечённый пропускал отзывы той же миллисекунды.
      const paged = buildPage(rows, page.limit, (r) => encodeCursor(r.key, r.id))
      return {
        items: paged.items.map((r) => ({
          id: r.id,
          source: r.source,
          // Бейдж рисуется по источнику: у пары договор, у гостя впечатление.
          authorName: r.source === 'guest' ? 'Гость свадьбы' : 'Пара со сделкой',
          rating: r.stars,
          text: r.text ?? '',
          createdAt: r.created_at.toISOString(),
          reply: r.reply ? { text: r.reply, createdAt: (r.replied_at ?? r.created_at).toISOString() } : null,
        })),
        nextCursor: paged.nextCursor,
      }
    },
  )

  app.get('/deals/:dealId/review-eligibility', { preHandler: app.requireConsent }, async (request) => {
    const { dealId } = request.params as { dealId: string }
    if (!isUuid(dealId)) throw notFound('Сделка не найдена')
    const userId = request.caller!.userId
    const { rows: [order] } = await db().query<{
      id: string; vendor_id: string | null; state: string; reviewed: boolean; too_late: boolean; deadline: Date
    }>(
      `select d.id, d.vendor_id, d.state,
              exists (select 1 from reviews r where r.deal_id = d.id) as reviewed,
              (coalesce(d.done_at, d.created_at) < now() - make_interval(days => $3)) as too_late,
              coalesce(d.done_at, d.created_at) + make_interval(days => $3) as deadline
           from deals d
           join wedding_members m on m.wedding_id = d.wedding_id and m.user_id = $2 and m.role = 'couple'
          where d.id = $1`,
      [dealId, userId, REVIEW_WINDOW_DAYS],
    )
    if (!order) throw notFound('Сделка не найдена')
    if (order.reviewed) return { status: 'already_reviewed', deadline: null }
    if (order.state !== 'done' || !order.vendor_id) return { status: 'unavailable', deadline: null }
    if (order.too_late) return { status: 'expired', deadline: order.deadline.toISOString() }
    const { rows: [selected] } = await db().query<CoupleReviewCandidate>(coupleReviewCandidate,
      [order.vendor_id, userId, REVIEW_WINDOW_DAYS])
    if (selected?.id !== order.id || selected.too_late) return { status: 'unavailable', deadline: null }
    return { status: 'available', deadline: order.deadline.toISOString() }
  })

  /* ── отзыв пары ───────────────────────────────────────────────────── */
  app.post(
    '/catalog/vendors/:vendorId/reviews',
    {
      preHandler: app.requireConsent,
      schema: {
        body: {
          type: 'object',
          required: ['rating', 'text'],
          additionalProperties: false,
          properties: {
            rating: { type: 'integer', minimum: 1, maximum: 5 },
            text: { type: 'string', minLength: 1, maxLength: 4000 },
            dealId: UUID_ID,
          },
        },
      },
    },
    async (request, reply) => {
      const { vendorId } = request.params as { vendorId: string }
      if (!isUuid(vendorId)) throw notFound('Подрядчик не найден')
      const body = request.body as { rating: number; text: string; dealId?: string }
      const expectedDealId = body.dealId?.toLowerCase()
      const userId = request.caller!.userId

      /* Подрядчика нет вовсе — 404; есть, но права на отзыв нет — 403 ниже.
       * До ревью 015 несуществующий id тоже получал 403 «только по
       * завершённой сделке» — про сделку с тем, кого нет. Публикация не
       * требуется: анкету могли снять после свадьбы, а работа была. */
      const { rows: vendor } = await db().query('select 1 from vendors where id = $1', [vendorId])
      if (vendor.length === 0) throw notFound('Подрядчик не найден')

      /* Право на отзыв — это завершённая сделка, а не желание высказаться.
       * Ищем её сразу с проверкой окна: «отзыв через год» — это уже
       * не впечатление, а сведение счётов (§18.2).
       *
       * Берётся свежайшая завершённая сделка БЕЗ отзыва: у фотографа с двумя
       * слотами (фото + видео) вторая `done`-сделка иначе упиралась в 409
       * «отзыв уже оставлен» по первой, хотя по ней отзыва нет (ревью 015). */
      const { rows } = await db().query<CoupleReviewCandidate>(coupleReviewCandidate, [vendorId, userId, REVIEW_WINDOW_DAYS])
      const deal = rows[0]
      /* 403, а не 404: подрядчик существует, права на отзыв нет. Сделка есть,
       * но отзыв по ней уже оставлен — 409, как и при гонке двух отправок. */
      if (!deal) {
        const { rows: reviewed } = await db().query(
          `select 1 from deals d
             join wedding_members m on m.wedding_id = d.wedding_id and m.user_id = $2 and m.role = 'couple'
            where d.vendor_id = $1 and d.state = 'done' and exists (select 1 from reviews r where r.deal_id = d.id)
            limit 1`,
          [vendorId, userId],
        )
        if (reviewed.length > 0) throw conflict('review_exists', 'По этой сделке отзыв уже оставлен')
        throw forbidden('Отзыв можно оставить только по завершённой сделке')
      }
      if (expectedDealId && deal.id !== expectedDealId) throw reviewEligibilityChanged()
      if (deal.too_late) {
        throw forbidden(`Отзыв принимается ${REVIEW_WINDOW_DAYS} дней после завершения сделки`)
      }

      try {
        if (expectedDealId) {
          // Recheck selection and permission in the same statement as the exact-order write.
          const result = await db().query(
            `insert into reviews (id, vendor_id, wedding_id, deal_id, source, stars, text, author_user_id)
             select $4::uuid, $1, candidate.wedding_id, candidate.id, 'couple', $5::integer, $6::text, $2
             from (${coupleReviewCandidate}) candidate
             where candidate.id = $7::uuid and not candidate.too_late`,
            [vendorId, userId, REVIEW_WINDOW_DAYS, uuidv7(), body.rating, body.text, expectedDealId],
          )
          if (result.rowCount !== 1) throw reviewEligibilityChanged()
        } else {
          await db().query(
            `insert into reviews (id, vendor_id, wedding_id, deal_id, source, stars, text, author_user_id)
             values ($1,$2,$3,$4,'couple',$5,$6,$7)`,
            [uuidv7(), vendorId, deal.wedding_id, deal.id, body.rating, body.text, userId],
          )
        }
      } catch (error) {
        // Один отзыв на сделку держит уникальный индекс, а не проверка:
        // две одновременные отправки прошли бы обе.
        if (isUniqueViolation(error)) throw conflict('review_exists', 'По этой сделке отзыв уже оставлен')
        throw error
      }
      await recomputeRating(db(), vendorId)
      return reply.code(201).send({ vendorId, rating: body.rating })
    },
  )

  /* ── отзывы гостей ────────────────────────────────────────────────── */
  app.get('/weddings/:weddingId/guest-reviews', async (request) => {
    /* Пара видит звёзды и текст, но не автора: столбец `guest_token`
     * не читается вовсе — та же граница, что у резервов подарков (§9). */
    const { rows } = await db().query<{
      id: string
      vendor_id: string
      vendor_name: string | null
      stars: number
      text: string | null
      created_at: Date
    }>(
      `select r.id, r.vendor_id, v.name as vendor_name, r.stars, r.text, r.created_at
         from reviews r left join vendors v on v.id = r.vendor_id
        where r.wedding_id = $1 and r.source = 'guest' and r.hidden_at is null
        order by r.created_at desc`,
      [request.member!.weddingId],
    )
    return rows.map((r) => ({
      id: r.id,
      vendorId: r.vendor_id,
      vendorName: r.vendor_name,
      authorName: 'Гость свадьбы',
      rating: r.stars,
      text: r.text ?? '',
      createdAt: r.created_at.toISOString(),
    }))
  })

  app.post(
    '/weddings/:weddingId/guest-reviews',
    {
      schema: {
        body: {
          type: 'object',
          required: ['vendorId', 'stars'],
          additionalProperties: false,
          properties: {
            vendorId: UUID_ID,
            stars: { type: 'integer', minimum: 1, maximum: 5 },
            text: { type: 'string', maxLength: 4000 },
          },
        },
      },
    },
    async (request, reply) => {
      const guestToken = readGuestToken(request)
      if (!guestToken) throw new AppError(401, 'unauthorized', 'Нужна ссылка-приглашение')
      const body = request.body as { vendorId: string; stars: number; text?: string }
      const { weddingId } = request.params as { weddingId: string }
      await db().tx(async client => {
        const guest = await lockGuestInvitation(client, guestToken)
        if (guest.weddingId !== weddingId) throw notFound('Свадьба не найдена')
        const completion = await readWeddingCompletion(client, weddingId)
        if (completion?.state !== 'ready') {
          throw new AppError(403, 'guest_review_not_open', 'Отзыв можно оставить после последнего мероприятия')
        }
        if (!(await guestReviewTeam(client, weddingId, body.vendorId)).length) {
          throw notFound('Этот подрядчик на вашей свадьбе не работал')
        }
        // The guest identity survives link rotation. A repeat edits the same review.
        await client.query(
          `insert into reviews (id, vendor_id, wedding_id, source, guest_id, guest_token, stars, text)
           values ($1,$2,$3,'guest',$4,$5,$6,$7)
           on conflict (guest_id, vendor_id) where guest_id is not null
           do update set stars = excluded.stars, text = excluded.text`,
          [uuidv7(), body.vendorId, weddingId, guest.guestId, guestToken, body.stars, body.text ?? null],
        )
      })
      await recomputeRating(db(), body.vendorId)
      return reply.code(201).send({ vendorId: body.vendorId, stars: body.stars })
    },
  )

  /* ── жалобы ───────────────────────────────────────────────────────── */
  app.get('/complaints', { preHandler: app.requireConsent, schema: { response: { 200: ref('OwnComplaintPage') } } },
    request => db().tx(async client => {
      const { userId, sessionId } = request.caller!
      await lockOrderPrincipal(client, { userId, sessionId, policyVersion: app.appConfig.policyVersion })
      const page = parsePageQuery(request.query as { limit?: unknown; cursor?: unknown })
      const result = await listOwnComplaints(client, userId, page)
      await assertSeatingToken(request)
      return result
    }))
  app.post(
    '/complaints',
    {
      preHandler: app.requireConsent,
      schema: {
        body: {
          type: 'object',
          required: ['targetKind', 'targetId', 'category'],
          additionalProperties: false,
          properties: {
            targetKind: { type: 'string', enum: ['vendor', 'review', 'message', 'deal'] },
            targetId: { type: 'string', maxLength: 40 },
            category: { type: 'string', enum: ['fraud', 'content', 'no_show', 'spam'] },
            reasonDetail: ref('ComplaintReasonDetail'),
            text: { type: 'string', maxLength: 4000 },
          },
        },
      },
    },
    async (request, reply) => {
      const body = request.body as {
        targetKind: string; targetId: string; category: string; reasonDetail?: ComplaintReasonDetail; text?: string
      }
      if (!isUuid(body.targetId)) throw notFound('Объект жалобы не найден')

      /* Цель жалобы существует, и жаловаться на сделку вправе только её
       * сторона. Без этого очередь модератора принимала мусор по случайным
       * идентификаторам и чужие сделки, к которым жалобщик доступа не имеет
       * (D5-21). Сторона сделки — участник её свадьбы или её подрядчик:
       * «пара не пришла» жалуется подрядчик, «подрядчик пропал» — пара. */
      /* Анкета — только опубликованная, отзыв — только не скрытый: жалуются
       * на то, что видно. Иначе по коду ответа (404 или 201) перебором
       * узнавали бы, существует ли чужой черновик или скрытый модератором
       * отзыв (ревью 015, тот же класс, что 404 на чужой черновик в каталоге). */
      const targetSql = {
        vendor: 'select 1 from vendors where id = $1 and published_at is not null',
        review: 'select 1 from reviews where id = $1 and hidden_at is null',
        message: 'select 1 from messages where id = $1',
        deal: 'select 1 from deals where id = $1',
      }[body.targetKind]!
      const { rows: target } = await db().query(targetSql, [body.targetId])
      if (target.length === 0) throw notFound('Объект жалобы не найден')
      if (body.targetKind === 'deal') {
        const { rows: party } = await db().query(
          `select 1 from deals d
            where d.id = $1
              and (exists (select 1 from wedding_members m where m.wedding_id = d.wedding_id and m.user_id = $2)
                   or exists (select 1 from vendors v where v.id = d.vendor_id and v.user_id = $2))`,
          [body.targetId, request.caller!.userId],
        )
        if (party.length === 0) throw forbidden('Жаловаться на сделку может только её сторона')
      }
      /* Жалоба на сообщение — только из чата, который жалобщик видит сам:
       * иначе по идентификатору из чужого уведомления или перебора модератор
       * открывал бы чужую переписку (ревью фиксов, RF-BE-05). Та же матрица,
       * что и доступ к чату: чужой чат — 404, не своя роль — 403. */
      if (body.targetKind === 'message') {
        const { rows: msg } = await db().query<{ chat_id: string }>('select chat_id from messages where id = $1', [
          body.targetId,
        ])
        await chatForUser(db(), msg[0]!.chat_id, request.caller!.userId)
      }

      if (body.reasonDetail !== undefined) {
        const { category, targets } = complaintReasonRules[body.reasonDetail]
        if (category !== body.category || !targets.includes(body.targetKind)) {
          throw validationFailed({ reasonDetail: 'Уточнение не подходит к выбранной причине или объекту жалобы' })
        }
      }

      const res = await db().query(
        `insert into complaints (id, reporter_id, target_kind, target_id, category, text, reason_detail)
         values ($1,$2,$3,$4,$5,$6,$7)
         on conflict (reporter_id, target_kind, target_id) where reporter_id is not null do nothing`,
        [uuidv7(), request.caller!.userId, body.targetKind, body.targetId, body.category, body.text ?? null, body.reasonDetail ?? null],
      )
      /* Повтор — то же 201: человек нажал ещё раз, а не подал вторую жалобу.
       * Отказ здесь выглядел бы как «вас не услышали». */
      return reply.code(201).send({ status: 'new', duplicate: res.rowCount === 0 })
    },
  )
}
