import type { FastifyInstance } from 'fastify'
import { AppError, conflict, notFound, validationFailed } from '../errors.js'
import type { Queryable } from '../plugins/db.js'
import { uuidv7, isUuid, UUID_ID } from '../ids.js'
import { withIdempotency } from '../deals/idempotency.js'
import { expireHolds } from '../deals/repo.js'
import { computeTips } from '../wedding/tips.js'
import { BUDGET_CATEGORIES } from '../wedding/templates.js'
import { changeBudgetItemLink, createBudgetItem, loadBudget } from '../wedding/budget.js'
import { assertSeatingToken, lockGuestReadAccess, lockSeatingAccess, weddingAccessHook } from '../wedding/access.js'
import { lockFinanceAccess } from '../payments/model.js'
import { listFamilyContributions, readFamilyContributionHistory, saveFamilyContribution } from '../wedding/family-contributions.js'
import { ref } from '../contract/schemas.generated.js'
import type { components } from '../contract/api.generated.js'

const MONEY_MAX = Number.MAX_SAFE_INTEGER
const rub = (amount: number) => ({ amount, currency: 'RUB' })
const staleLimit = () => conflict('stale_budget_limit', 'Лимит категории уже изменён на другом устройстве')
const unknownCategory = () => validationFailed({ categoryId: 'Неизвестная категория бюджета' })
type TipDecision = { state: 'resolved' | 'not_applicable' | null; revision: number }
const OPEN_TIP: TipDecision = { state: null, revision: 0 }

/**
 * Запись настроек бюджета: свадьба — первой и эксклюзивно, права — после (ревью 018, BB-05).
 *
 * Эксклюзивная блокировка свадьбы сериализует первую запись строки, которой ещё нет
 * (версия 0 → 1). Проверка прав (`lockFinanceAccess`) повторяется под блокировками:
 * роль могли снять между проверкой в хуке и записью. Порядок важен: `lockFinanceAccess`
 * берёт свадьбу FOR SHARE, и две записи, взявшие сначала её, а потом FOR UPDATE,
 * ждали бы друг друга до срабатывания детектора взаимных блокировок.
 */
async function lockBudgetWrite(tx: Queryable, weddingId: string, userId: string) {
  await tx.query('select id from weddings where id=$1 for update', [weddingId])
  await lockFinanceAccess(tx, weddingId, userId)
}

export async function budgetRoutes(app: FastifyInstance): Promise<void> {
  // Financial routes authorize before schema validation so a restricted role cannot
  // use 400-vs-403 differences to probe the shape of private write APIs.
  app.addHook('preValidation', weddingAccessHook(app))
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }

  /**
   * Бюджет считается на лету и нигде не хранится.
   *
   * Сохранённая сумма расходится с источником на первой же правке — ровно это
   * уже случилось во фронте, где три экрана показывали три разных «потрачено»
   * (ERR-0012). Здесь один расчёт: обязательства по сделкам плюс ручные статьи.
   */
  app.get('/weddings/:weddingId/budget', async (request, reply) => {
    const weddingId = request.member!.weddingId
    reply.header('Cache-Control', 'no-store')
    await expireHolds(db(), weddingId)
    return db().tx(async tx => {
      await lockGuestReadAccess(tx, request)
      const result = await loadBudget(tx, weddingId)
      await assertSeatingToken(request)
      return result
    })
  })

  const familyPath = '/weddings/:weddingId/budget/family-contributions'
  const familyParams = { type: 'object', required: ['weddingId', 'contributionId'],
    properties: { weddingId: UUID_ID, contributionId: UUID_ID } }
  app.get(familyPath, { schema: { response: { 200: ref('FamilyContributionSummary') } } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return db().tx(async tx => {
      await lockGuestReadAccess(tx, request)
      const result = await listFamilyContributions(tx, request.member!.weddingId)
      await assertSeatingToken(request)
      return { ...result, supportsSide: true }
    })
  })
  app.get(familyPath + '/:contributionId/history', { schema: { params: familyParams } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { contributionId } = request.params as { contributionId: string }
    return db().tx(async tx => {
      await lockGuestReadAccess(tx, request)
      const result = await readFamilyContributionHistory(tx, request.member!.weddingId, contributionId)
      await assertSeatingToken(request)
      return result
    })
  })
  app.put(familyPath + '/:contributionId', {
    preValidation: async request => {
      const side = (request.body as { side?: unknown } | null)?.side
      if (side !== undefined && side !== null && (typeof side !== 'string' || side.length === 0)) {
        throw validationFailed({ side: 'Выберите сторону вклада' })
      }
    },
    schema: { params: familyParams, body: ref('FamilyContributionWrite'),
    response: { 200: ref('FamilyContribution') } } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { contributionId } = request.params as { contributionId: string }
    return db().tx(async tx => {
      await lockSeatingAccess(tx, request)
      const result = await saveFamilyContribution(tx, request.member!.weddingId, contributionId, request.caller!.userId,
        request.body as components['schemas']['FamilyContributionWrite'])
      await assertSeatingToken(request)
      return result
    })
  })

  /* Подсказки Тиля по правилам §3.14 — дефицит категории, блокирующий слот,
   * лимит бюджета (`wedding/tips.ts`). Суммы внутри — только паре (матрица §6
   * по умолчанию). Пустой список — честный ответ «поводов нет», а не ошибка. */
  app.get('/weddings/:weddingId/tips', async (request) => {
    const weddingId = request.member!.weddingId
    await expireHolds(db(), weddingId)
    const items = await computeTips(db(), weddingId)
    if ((request.query as { view?: string }).view !== 'home' || items.length === 0) return { items }
    const { rows } = await db().query<TipDecision & { tip_id: string }>(
      'select tip_id,state,revision from home_tip_decisions where wedding_id=$1 and tip_id=any($2::text[])',
      [weddingId, items.map(tip => tip.id)],
    )
    const decisions = new Map(rows.map(({ tip_id, state, revision }) => [tip_id, { state, revision }]))
    return { items: items.map(tip => ({ ...tip, decision: decisions.get(tip.id) ?? OPEN_TIP })) }
  })

  app.put('/weddings/:weddingId/tips/:tipId/decision', {
    schema: { body: { type: 'object', required: ['state', 'revision'], additionalProperties: false, properties: {
      state: { enum: ['resolved', 'not_applicable', null] },
      revision: { type: 'integer', minimum: 0, maximum: 2147483647 },
    } } },
  }, async (request, reply) => {
    const weddingId = request.member!.weddingId
    const { tipId } = request.params as { tipId: string }
    if (!/^[0-9a-f]{64}$/.test(tipId)) throw notFound('Подсказка не найдена')
    const { state, revision } = request.body as TipDecision
    await db().tx(async tx => {
      await lockBudgetWrite(tx, weddingId, request.caller!.userId)
      if (!(await computeTips(tx, weddingId)).some(tip => tip.id === tipId)) throw notFound('Подсказка больше недоступна')
      const { rows } = await tx.query<TipDecision>(
        'select state,revision from home_tip_decisions where wedding_id=$1 and tip_id=$2', [weddingId, tipId],
      )
      const current = rows[0] ?? OPEN_TIP
      if (current.state === state) return
      if (current.revision !== revision) throw conflict('stale_tip_decision', 'Подсказка уже изменена. Проверьте её текущее состояние.')
      await tx.query(`insert into home_tip_decisions(wedding_id,tip_id,state,revision) values($1,$2,$3,$4)
        on conflict(wedding_id,tip_id) do update set state=excluded.state,revision=excluded.revision`,
      [weddingId, tipId, state, revision + 1])
    })
    return reply.code(204).send()
  })

  app.patch('/weddings/:weddingId/budget/settings', {
    schema: { body: { type: 'object', required: ['reserveBps', 'version'], additionalProperties: false, properties: {
      reserveBps: { type: 'integer', minimum: 0, maximum: 5000 }, version: { type: 'integer', minimum: 0 },
    } } },
  }, async request => db().tx(async tx => {
    const weddingId = request.member!.weddingId
    const body = request.body as { reserveBps: number; version: number }
    await lockBudgetWrite(tx, weddingId, request.caller!.userId)
    const { rows } = await tx.query<{ reserve_bps: number; version: number }>(
      'select reserve_bps,version from wedding_budget_settings where wedding_id=$1 for update', [weddingId])
    const current = rows[0]
    const currentVersion = current?.version ?? 0
    if (body.version !== currentVersion) throw conflict('stale_budget_settings', 'Настройки бюджета уже изменены на другом устройстве')
    const nextVersion = currentVersion + 1
    await tx.query(`insert into wedding_budget_settings(wedding_id,reserve_bps,version) values($1,$2,$3)
      on conflict(wedding_id) do update set reserve_bps=excluded.reserve_bps,version=excluded.version,updated_at=now()`,
      [weddingId, body.reserveBps, nextVersion])
    return { reserveBps: body.reserveBps, version: nextVersion }
  }))

  app.put('/weddings/:weddingId/budget/categories/:categoryId/limit', {
    schema: { body: { type: 'object', required: ['amount', 'version'], additionalProperties: false, properties: {
      amount: { type: 'object', required: ['amount','currency'], additionalProperties: false, properties: {
        amount: { type: 'integer', minimum: 0, maximum: MONEY_MAX }, currency: { type: 'string', enum: ['RUB'] },
      } }, version: { type: 'integer', minimum: 0 },
    } } },
  }, async request => db().tx(async tx => {
    const weddingId = request.member!.weddingId
    const { categoryId } = request.params as { categoryId: string }
    const body = request.body as { amount: { amount: number; currency: string }; version: number }
    if (!BUDGET_CATEGORIES.some(c => c.id === categoryId)) throw unknownCategory()
    await lockBudgetWrite(tx, weddingId, request.caller!.userId)
    const { rows } = await tx.query<{ version: number }>(
      'select version from budget_category_limits where wedding_id=$1 and category_id=$2 for update', [weddingId, categoryId])
    const currentVersion = rows[0]?.version ?? 0
    if (body.version !== currentVersion) throw staleLimit()
    const nextVersion = currentVersion + 1
    await tx.query(`insert into budget_category_limits(wedding_id,category_id,amount,currency,version) values($1,$2,$3,'RUB',$4)
      on conflict(wedding_id,category_id) do update set amount=excluded.amount,version=excluded.version,is_custom=true,updated_at=now()`,
      [weddingId, categoryId, body.amount.amount, nextVersion])
    return { categoryId, amount: rub(body.amount.amount), custom: true, version: nextVersion }
  }))

  app.patch('/weddings/:weddingId/budget/categories/:categoryId/limit', {
    schema: { body: { type: 'object', required: ['reset', 'version'], additionalProperties: false, properties: {
      reset: { type: 'boolean', const: true }, version: { type: 'integer', minimum: 1 },
    } } },
  }, async (request, reply) => {
    const weddingId = request.member!.weddingId
    const { categoryId } = request.params as { categoryId: string }
    const body = request.body as { reset: true; version: number }
    // Как у PUT: неизвестная категория — 422 с полем, а не 404 (ревью 018, BB-12).
    if (!BUDGET_CATEGORIES.some(c => c.id === categoryId)) throw unknownCategory()
    await db().tx(async tx => {
      await lockBudgetWrite(tx, weddingId, request.caller!.userId)
      const { rows } = await tx.query<{ version: number }>(
        'select version from budget_category_limits where wedding_id=$1 and category_id=$2 for update', [weddingId, categoryId])
      // Версия ≥ 1 по схеме: строки нет — клиент прочёл то, чего уже нет.
      if (!rows[0] || rows[0].version !== body.version) throw staleLimit()
      // Do not delete the row: its incremented version is a tombstone preventing ABA writes
      // from clients that still hold version=0 from before a custom -> auto cycle.
      await tx.query('update budget_category_limits set is_custom=false,version=version+1,updated_at=now() where wedding_id=$1 and category_id=$2', [weddingId, categoryId])
    })
    // 204 — после коммита: ответ изнутри транзакции уходил клиенту раньше, чем она фиксировалась (ревью 018, BB-03).
    return reply.code(204).send()
  })



  app.post(
    '/weddings/:weddingId/budget/items',
    {
      schema: {
        body: {
          type: 'object',
          required: ['title', 'amount', 'categoryId'],
          additionalProperties: false,
          properties: {
            title: { type: 'string', minLength: 1, maxLength: 200 },
            categoryId: { type: 'string', enum: BUDGET_CATEGORIES.map((c) => c.id) },
            linkedDealId: UUID_ID,
            amount: {
              type: 'object',
              required: ['amount', 'currency'],
              additionalProperties: false,
              properties: {
                amount: { type: 'integer', minimum: 0, maximum: MONEY_MAX },
                currency: { type: 'string', enum: ['RUB'] },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const weddingId = request.member!.weddingId
      const body = request.body as { title: string; categoryId: string; amount: { amount: number }; linkedDealId?: string }
      reply.header('Cache-Control', 'no-store')
      return withIdempotency(db(), request, reply, 'budget.items.create', tx => tx(async client => {
        if (body.linkedDealId) await lockSeatingAccess(client, request)
        else await lockGuestReadAccess(client, request)
        const created = await createBudgetItem(client, weddingId, uuidv7(), request.caller!.userId, body)
        return { status: 201, body: created }
      }, { afterReceipt: () => assertSeatingToken(request) }), Boolean(body.linkedDealId),
      async client => { await lockGuestReadAccess(client, request) })
    },
  )

  app.put('/weddings/:weddingId/budget/items/:itemId/deal-link', {
    schema: { params: { type: 'object', required: ['weddingId','itemId'], properties: { weddingId: UUID_ID, itemId: UUID_ID } },
      body: ref('BudgetDealLinkWrite'), response: { 200: ref('BudgetItem') } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { itemId } = request.params as { itemId: string }
    return db().tx(async client => {
      await lockSeatingAccess(client, request)
      const item = await changeBudgetItemLink(client, request.member!.weddingId, itemId, request.caller!.userId,
        request.body as components['schemas']['BudgetDealLinkWrite'])
      await assertSeatingToken(request)
      return item
    })
  })

  app.delete('/weddings/:weddingId/budget/items/:itemId', async (request, reply) => {
    const { itemId } = request.params as { itemId: string }
    if (!isUuid(itemId)) throw notFound('Статья не найдена')
    // Условие по свадьбе обязательно: без него по чужому идентификатору
    // удаляется чужая статья расхода.
    await db().tx(async client => {
      await lockGuestReadAccess(client, request)
      const res = await client.query('delete from budget_items where id=$1 and wedding_id=$2', [itemId, request.member!.weddingId])
      if (res.rowCount === 0) throw notFound('Статья не найдена')
      await assertSeatingToken(request)
    })
    return reply.code(204).send()
  })
}
