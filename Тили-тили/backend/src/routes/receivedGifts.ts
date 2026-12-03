import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { components } from '../contract/api.generated.js'
import { ref } from '../contract/schemas.generated.js'
import { AppError, conflict, validationFailed } from '../errors.js'
import { UUID_ID } from '../ids.js'
import type { Queryable } from '../plugins/db.js'
import { assertSeatingToken, lockGuestReadAccess, lockSeatingAccess } from '../wedding/access.js'
import { readWeddingCompletion } from '../wedding/completion.js'
import { listReceivedWeddingGifts, saveReceivedWeddingGift } from '../wedding/received-gifts.js'

function assertGiftInput(body: unknown): void {
  if (!body || typeof body !== 'object') return
  const raw = body as Record<string, unknown>
  if (typeof raw.giverName !== 'string') throw validationFailed({ giverName: 'Укажите, от кого подарок' })
  if (raw.giftName !== null && typeof raw.giftName !== 'string') throw validationFailed({ giftName: 'Введите текст одной строкой' })
  if (typeof raw.thanked !== 'boolean' || typeof raw.archived !== 'boolean' || !Number.isInteger(raw.version)) {
    throw validationFailed({ version: 'Проверьте версию и отметки подарка' })
  }
  if (raw.cash !== null && (typeof raw.cash !== 'object' || !raw.cash
    || !Number.isSafeInteger((raw.cash as Record<string, unknown>).amount))) throw validationFailed({ cash: 'Укажите сумму в копейках' })
}

export async function receivedGiftRoutes(app: FastifyInstance) {
  const path = '/weddings/:weddingId/received-gifts'
  const params = { type: 'object', required: ['weddingId'], properties: { weddingId: UUID_ID } }
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }

  async function authorize(client: Queryable, request: FastifyRequest, write = false) {
    await (write ? lockSeatingAccess : lockGuestReadAccess)(client, request)
    const { weddingId } = request.member!
    if ((await readWeddingCompletion(client, weddingId))?.state !== 'ready') {
      throw conflict('received_gifts_not_open', 'Подарки можно записать после последнего мероприятия')
    }
    return weddingId
  }

  app.get(path, { schema: { params, response: { 200: ref('ReceivedWeddingGiftList') } } }, request =>
    db().tx(async client => {
      const weddingId = await authorize(client, request)
      const result = await listReceivedWeddingGifts(client, weddingId)
      await assertSeatingToken(request)
      return result
    }))

  app.put(`${path}/:giftId`, { preValidation: async request => assertGiftInput(request.body), schema: {
    params: { ...params, required: ['weddingId', 'giftId'], properties: { ...params.properties, giftId: UUID_ID } },
    body: ref('ReceivedWeddingGiftWrite'), response: { 200: ref('ReceivedWeddingGift') },
  } }, request => db().tx(async client => {
    const weddingId = await authorize(client, request, true)
    const { giftId } = request.params as { giftId: string }
    const result = await saveReceivedWeddingGift(client, weddingId, giftId.toLowerCase(), request.caller!.userId,
      request.body as components['schemas']['ReceivedWeddingGiftWrite'])
    await assertSeatingToken(request)
    return result
  }))
}
