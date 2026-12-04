import type { FastifyInstance } from 'fastify'
import { ref } from '../contract/schemas.generated.js'
import { AppError, conflict, unauthorized, validationFailed } from '../errors.js'
import { createTelegramSender, telegramPrivateCommand, telegramWebhookAuthorized } from '../telegram/bot.js'
import {
  abandonTelegramGuestLink, claimTelegramGuestLink, claimTelegramWebhookUpdate, confirmTelegramGuestLink, detachTelegramChat,
  detachTelegramGuest, issueTelegramGuestLink, telegramLinkForInvitation,
} from '../telegram/guest-links.js'

type GuestParams = { Params: { guestToken: string } }
const guestParams = { type: 'object', required: ['guestToken'], properties: { guestToken: { type: 'string', minLength: 1, maxLength: 200 } } }

export async function guestTelegramRoutes(app: FastifyInstance) {
  const path = '/join/:guestToken/telegram'
  const config = app.appConfig.telegramGuest
  const send = config ? createTelegramSender(config) : null
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }
  const bot = () => {
    if (!config || !send) throw new AppError(501, 'telegram_not_configured', 'Уведомления Telegram пока недоступны')
    return { config, send }
  }

  app.get<GuestParams>(path, { schema: { params: guestParams, response: { 200: ref('GuestTelegramStatus') } } }, async request =>
    db().tx(client => telegramLinkForInvitation(client, request.params.guestToken, config !== null)))

  app.post<GuestParams & { Body: { consent: true } }>(path + '/link', {
    preValidation: async request => {
      if (request.body?.consent !== true) throw validationFailed({ consent: 'Подтвердите согласие на уведомления Telegram' })
    },
    schema: { params: guestParams, body: ref('GuestTelegramOptIn'), response: { 201: ref('GuestTelegramLink') } },
  }, async (request, reply) => {
    const { config } = bot()
    const link = await db().tx(client => issueTelegramGuestLink(client, request.params.guestToken, config.username))
    return reply.code(201).send(link)
  })

  app.post<GuestParams & { Body: { code: string } }>(path + '/confirm', {
    preValidation: async request => {
      if (typeof request.body?.code !== 'string') throw validationFailed({ code: 'Введите шестизначный код' })
    },
    schema: { params: guestParams, body: ref('GuestTelegramConfirm') },
  }, async (request, reply) => {
    const { config } = bot()
    const confirmed = await db().tx(client => confirmTelegramGuestLink(client, request.params.guestToken, request.body.code, config.linkSecret))
    if (!confirmed) throw conflict('telegram_confirmation_invalid', 'Код не подошёл. Проверьте его или создайте новую ссылку.')
    return reply.code(204).send()
  })

  app.delete<GuestParams>(path, { schema: { params: guestParams } }, async (request, reply) => {
    await db().tx(client => detachTelegramGuest(client, request.params.guestToken))
    return reply.code(204).send()
  })

  app.post('/integrations/telegram/webhook', {
    bodyLimit: 8192,
    schema: { body: { type: 'object', additionalProperties: true } },
    onRequest: async request => {
      const { config } = bot()
      if (!telegramWebhookAuthorized(request.headers['x-telegram-bot-api-secret-token'], config.webhookSecret)) {
        throw unauthorized('Неверный секрет вебхука Telegram')
      }
    },
  }, async request => {
    const { config, send } = bot()
    const command = telegramPrivateCommand(request.body)
    if (!command) return { ok: true }
    const { updateId, chatId, text } = command
    const start = /^\/start (tt_[a-zA-Z0-9_-]{40})$/.exec(text)?.[1]
    if (start) {
      let code: string | null
      try {
        code = await db().tx(async client => await claimTelegramWebhookUpdate(client, updateId)
          ? claimTelegramGuestLink(client, start, chatId, config.linkSecret) : null)
      } catch (error) {
        if (!(error instanceof AppError) || error.statusCode !== 404) throw error
        code = null
      }
      if (code) {
        const delivery = await send(chatId, `Код подключения уведомлений Тили-тили: ${code}. Введите его в открытом приглашении.`)
        if (delivery.outcome === 'rejected' || delivery.outcome === 'rate_limited') {
          await db().tx(client => abandonTelegramGuestLink(client, start, chatId))
        }
      }
    } else if (text === '/stop') {
      if (await db().tx(async client => await claimTelegramWebhookUpdate(client, updateId) && detachTelegramChat(client, chatId))) {
        await send(chatId, 'Уведомления о свадьбах в этом чате отключены.')
      }
    } else if (['/start', '/help', '/program'].includes(text)) {
      if (await claimTelegramWebhookUpdate(db(), updateId)) {
        await send(chatId, 'Откройте своё приглашение Тили-тили. В нём доступна программа и настройка уведомлений. Команда /stop отключает уведомления.')
      }
    }
    return { ok: true }
  })
}
