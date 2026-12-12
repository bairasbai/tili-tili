import { calendarNativeError } from './resources/calendar-errors.js'
import Fastify, { type FastifyError, type FastifyInstance, type FastifyPluginAsync } from 'fastify'
import cors from '@fastify/cors'
import websocket from '@fastify/websocket'
import { loadConfig, type Config } from './config.js'
import { AppError, TooManyRequests, toErrorBody } from './errors.js'
import { maskUrl } from './redact.js'
import { isCheckViolation, registerDb } from './plugins/db.js'
import { registerRedis } from './plugins/redis.js'
import { registerRateLimit } from './plugins/ratelimit.js'
import { registerSentry } from './plugins/sentry.js'
import { CONTRACT_SCHEMAS } from './contract/schemas.generated.js'
import { registerAuth } from './plugins/auth.js'
import { authRoutes } from './routes/auth.js'
import { recoverySetupRoutes } from './routes/recoverySetup.js'
import { recoveryRequestRoutes } from './routes/recoveryRequest.js'
import { recoveryRestoreRoutes } from './routes/recoveryRestore.js'
import type { SmsSender } from './auth/sms.js'
import { paymentScheduleRoutes } from './routes/paymentSchedule.js'
import { budgetRoutes } from './routes/budget.js'
import { weddingItemSetRoutes } from './routes/weddingItemSets.js'
import { weddingPurchaseRoutes } from './routes/weddingPurchases.js'
import { prePartyRoutes } from './routes/preParty.js'
import { catalogRoutes } from './routes/catalog.js'
import { dayRoutes } from './routes/day.js'
import { dealRoutes } from './routes/deals.js'
import { documentRoutes } from './routes/documents.js'
import { guestRoutes } from './routes/guests.js'
import { seatingHallImportRoutes } from './routes/seatingHallImport.js'
import { guestThanksRoutes } from './routes/thanks.js'
import { receivedGiftRoutes } from './routes/receivedGifts.js'
import { guestTelegramRoutes } from './routes/guestTelegram.js'
import { invitationDesignRoutes } from './routes/invitationDesign.js'
import { slotRoutes } from './routes/slots.js'
import { shortlistRoutes } from './routes/shortlist.js'
import { offerRoutes } from './routes/offers.js'
import { weddingLifecycleRoutes } from './routes/weddingLifecycle.js'
import { chatRoutes } from './routes/chats.js'
import { realtimeRoutes } from './routes/realtime.js'
import { vendorCabinetRoutes } from './routes/vendorCabinet.js'
import { vendorStaffRoutes } from './routes/vendorStaff.js'
import { vendorProgramRoutes } from './vendor/program.js'
import { externalProgramRoutes } from './vendor/external-program.js'
import { timelineAcknowledgmentRoutes } from './routes/timelineAcknowledgments.js'
import { reviewRoutes } from './routes/reviews.js'
import { adminRoutes } from './routes/admin.js'
import { supportRoutes } from './routes/support.js'
import { complaintAppealsRoutes } from './routes/complaintAppeals.js'
import { RealtimeHub } from './realtime/hub.js'
import { registerJobs } from './jobs/index.js'
import { ManagedMediaService } from './media/service.js'
import { mediaRoutes } from './media/routes.js'
import { dayxRoutes } from './routes/dayx.js'
import { eventRoutes } from './routes/events.js'
import { eventMoveRoutes } from './routes/eventMoves.js'
import { geoRoutes } from './routes/geo.js'
import { notificationRoutes } from './routes/notifications.js'
import { noteRoutes } from './routes/notes.js'
import { giftRoutes } from './routes/gifts.js'
import { healthRoutes } from './routes/health.js'
import { legalRoutes } from './routes/legal.js'
import { inspirationRoutes } from './routes/inspiration.js'
import { inviteRoutes } from './routes/invites.js'
import { vendorRoutes } from './routes/vendor.js'
import { weddingRoutes } from './routes/weddings.js'
import { weddingMicrositeRoutes } from './routes/weddingMicrosite.js'
import { vendorLinkPreviewRoutes } from './routes/vendorLinkPreview.js'
import { vendorHallPlanRoutes } from './routes/vendorHallPlans.js'
import { micrositeContentSecurityPolicy } from './wedding/micrositeHtml.js'
import { coupleDecisionRoutes } from './routes/coupleDecisions.js'
import { taskDelegationRoutes } from './routes/taskDelegations.js'
import { attentionRoutes } from './routes/attention.js'
import { orderRoutes } from './routes/orders.js'
import type { SafeDealProvider } from './safe-deal/provider.js'
import { createYooKassaSafeDealProvider } from './safe-deal/yooKassaSandbox.js'
import { safeDealConnection } from './safe-deal/activation.js'
import { resourceRoutes } from './routes/resources.js'
import { legacyCalendarRoutes } from './routes/legacyCalendar.js'
import { weddingAccessHook } from './wedding/access.js'
import { weddingPlanAccessHook } from './service-plans/access.js'
import { userRoutes } from './routes/users.js'
import { servicePlanRoutes } from './routes/servicePlans.js'
import { servicePlanBillingRoutes } from './routes/servicePlanBilling.js'
import type { ServicePaymentProvider } from './service-plans/provider.js'
import { createSberSandboxProvider } from './service-plans/sberSandbox.js'
import { createYooKassaSandboxProvider } from './service-plans/yooKassaSandbox.js'
import { makeNotImplementedRoutes, routeKey } from './routes/not-implemented.js'
import { createTillyModel, type TillyModel } from './tilly/model.js'
import { TillyService } from './tilly/service.js'
import { tillyActionRoutes } from './tilly/actions.js'

/**
 * Внешние службы, которые тест подменяет своей реализацией того же интерфейса.
 * `tillyModel`: не задано — модель из конфигурации (`TILLY_*`); `null` — Тиль
 * без модели (заглушка); объект — подставная модель (фича 010).
 */
export interface AppServices {
  tillyModel?: TillyModel | null
  servicePayments?: ServicePaymentProvider
  safeDealProvider?: SafeDealProvider
  /** Injected only on the local test stand until live mail delivery is configured. */
  recoverySetupSecret?: string
  recoverySms?: Pick<SmsSender, 'send'>
}

/**
 * Ошибки разбора тела, которые Fastify выдаёт до обработчика, — в формате
 * контракта. Ключ — внутренний код Fastify (`FST_ERR_CTP_*`).
 */
const BODY_PARSE_ERRORS: Record<string, { status: number; code: string; message: string }> = {
  FST_ERR_CTP_BODY_TOO_LARGE: { status: 413, code: 'payload_too_large', message: 'Тело запроса слишком большое' },
  FST_ERR_CTP_INVALID_MEDIA_TYPE: {
    status: 415,
    code: 'unsupported_media_type',
    message: 'Такой тип содержимого не принимается — нужен application/json',
  },
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: {
    status: 400,
    code: 'bad_content_length',
    message: 'Длина тела запроса не совпадает с заголовком Content-Length',
  },
}

/**
 * @param overrides    точечная подмена конфигурации (тесты, отладка)
 * @param extraRoutes  модули с РЕАЛИЗОВАННЫМИ маршрутами. Регистрируются до
 *                     заглушек, поэтому путь контракта, у которого появился
 *                     обработчик, заглушку не получает. Сюда этап 1 и дальше
 *                     складывают свои маршруты.
 */
export async function buildApp(
  overrides: Partial<Config> = {},
  extraRoutes: FastifyPluginAsync[] = [],
  services: AppServices = {},
): Promise<FastifyInstance> {
  const config = { ...loadConfig(), ...overrides }
  const sberSandbox = config.servicePlanSberSandbox
  const yooKassaSandbox = config.servicePlanYooKassaSandbox
  const safeDealSandbox = config.safeDealSandbox
  const safeDealLive = config.safeDealLive
  if (sberSandbox && yooKassaSandbox) throw new Error('Only one sandbox payment provider can be configured')
  if (sberSandbox || yooKassaSandbox || safeDealSandbox || services.safeDealProvider) {
    const db = config.databaseUrl ? URL.parse(config.databaseUrl) : null
    if (config.env !== 'test' || !db || !['postgres:', 'postgresql:'].includes(db.protocol) ||
      db.hostname !== '127.0.0.1' || !['15432', '55432'].includes(db.port) ||
      !/^\/[a-zA-Z0-9_]+_test$/.test(db.pathname) || db.search || db.hash) {
      throw new Error(`${sberSandbox ? 'Sber' : 'YooKassa'} sandbox requires an isolated local test database`)
    }
  }
  const servicePayments = config.env === 'test'
    ? services.servicePayments ?? (sberSandbox ? createSberSandboxProvider(sberSandbox)
      : yooKassaSandbox ? createYooKassaSandboxProvider(yooKassaSandbox) : undefined)
    : undefined

  if (safeDealLive && (config.env !== 'production' || !config.databaseUrl || safeDealLive.returnOrigin !== config.publicWebOrigin)) {
    throw new Error('Live Safe Deal requires production PostgreSQL and the configured public return origin')
  }
  const safeDealProfile = safeDealLive ? { ...safeDealLive, mode: 'live' as const }
    : safeDealSandbox ? { ...safeDealSandbox, mode: 'sandbox' as const } : undefined
  const safeDeal = services.safeDealProvider
    ? safeDealConnection('sandbox', 'sandbox-test-double', config.publicWebOrigin, services.safeDealProvider)
    : safeDealProfile ? safeDealConnection(safeDealProfile.mode, safeDealProfile.shopId, safeDealProfile.returnOrigin,
      createYooKassaSafeDealProvider(safeDealProfile)) : undefined

  const app = Fastify({
    logger:
      config.env === 'test'
        ? false
        : {
            level: config.env === 'production' ? 'info' : 'debug',
            serializers: {
              // Гостевой токен стоит в адресе, а адрес пишется в лог каждого
              // запроса. Без маскировки лог — это список рабочих ключей от
              // чужих страниц и готовый ответ на «кто что подарил» (§9).
              req: (request) => ({
                method: request.method,
                url: maskUrl(request.url),
                host: request.host,
                remoteAddress: request.ip,
                remotePort: request.socket?.remotePort ?? 0,
              }),
            },
          },
    // Идентификатор запроса попадает и в лог, и в тело ошибки 500 — по нему
    // жалоба пользователя находится в логах за один grep.
    requestIdHeader: false,
    genReqId: () => crypto.randomUUID(),
    // Не `true`: безусловное доверие X-Forwarded-For позволяет любому клиенту
    // назначить себе адрес и обойти ограничитель. За балансировщиком Timeweb
    // в TRUST_PROXY ставится число прыжков; функция ниже — ровно эта семантика
    // («доверяю первым N звеньям цепочки»), потому что типы Fastify числа
    // не принимают, хотя proxy-addr его понимает.
    trustProxy:
      typeof config.trustProxy === 'number'
        ? (_address: string, hop: number) => hop < (config.trustProxy as number)
        : config.trustProxy,
    bodyLimit: 1_048_576,
    /* Ждать тело запроса вечно нельзя: соединение, которое присылает по
     * байту в минуту, занимает место в пуле и не платит за это ничем.
     * По умолчанию у Fastify таймаута нет вовсе.
     *
     * Таймаут соединения (`connectionTimeout`) здесь НЕ ставится: он режет
     * сокет целиком, а живой канал чата молчит между сообщениями минутами
     * и был бы разорван как «зависший». */
    requestTimeout: 30_000,
    ajv: {
      customOptions: {
        // Fastify по умолчанию МОЛЧА выбрасывает неописанные поля. Для нас это
        // хуже отказа: опечатка `quiteHours` вместо `quietHours` просто ничего
        // не сделает, и искать её придётся по факту «настройка не сохраняется».
        // Пусть лучше приходит 422 с именем поля.
        removeAdditional: false,
        // Параметры строки запроса приходят строками — без приведения
        // `?lat=54.7` не пройдёт проверку `type: number`.
        coerceTypes: true,
      },
    },
  })

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Request-ID', request.id)
  })

  await app.register(cors, {
    origin: config.corsOrigins.length > 0 ? config.corsOrigins : false,
    // The browser must preflight the same write methods as the public API.
    // CORS defaults permit only GET/HEAD/POST and would block draft PATCH,
    // existing PUT and DELETE even for an explicitly allowed app origin.
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    credentials: true,
    exposedHeaders: ['ETag', 'X-Timeline-Updated-At', 'X-Timeline-Updated-By', 'X-Request-ID'],
  })

  /* Заголовки безопасности — своим хуком, а не пакетом.
   *
   * Здесь отдаётся только JSON, и из всего набора helmet осмысленны пять
   * заголовков. Отдельная зависимость ради пяти строк — это ещё один
   * пакет в цепочке поставки и ещё одно обновление раз в квартал.
   *
   * `no-store` важнее прочего: гость ходит по личному токену В АДРЕСЕ,
   * и ответ, осевший в кеше промежуточного узла, — это чужие данные,
   * выданные следующему за тем же адресом. */
  app.addHook('onSend', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('X-Frame-Options', 'DENY')
    // Токен гостя стоит в адресе: без этого он уедет в Referer чужому сайту.
    reply.header('Referrer-Policy', 'no-referrer')
    const route = request.routeOptions.url
    const privateFile = reply.statusCode === 200 && (route === '/media/photos/:uploadId'
      || route === '/weddings/:weddingId/album/:photoId/content' || route === '/join/:guestToken/album/:photoId/content'
      || route === '/deals/:dealId/documents/:documentId/attachments/:uploadId/content'
      || route === '/deals/:dealId/order/delivery/files/:uploadId/content'
      || route === '/admin/verifications/:requestId/document')
    const csp = route === '/w/:pageToken' ? micrositeContentSecurityPolicy
      : "default-src 'none'; frame-ancestors 'none'" + (privateFile ? '; sandbox' : '')
    reply.header('Content-Security-Policy', csp)
    reply.header('Cache-Control', privateFile ? 'private, no-store' : 'no-store')
    if (config.env === 'production' && request.protocol === 'https') {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    }
  })

  // Схемы контракта — тот же документ, что и openapi.yaml, а не вторая копия
  // правил рядом. Обработчик пишет ref('Wedding'), и при правке контракта
  // валидатор меняется вместе с ним.
  app.addSchema(CONTRACT_SCHEMAS)

  // Раньше базы и маршрутов: падение при старте — тоже инцидент.
  registerSentry(app, config)

  await registerDb(app, config)
  await registerRedis(app, config)
  await app.register(websocket)
  // Ограничитель ставится ДО маршрутов и до разбора тела: смысл в том,
  // чтобы поток запросов не доходил до работы, а не в том, чтобы
  // отказывать после неё.
  await registerRateLimit(app, config)

  /* Один хаб на процесс. Если Redis есть, событие идёт через него: за
   * балансировщиком процессов несколько, и без общего канала сообщение
   * доходило бы только тем, кто попал на тот же сервер. */
  const realtime = new RealtimeHub()
  app.decorate('realtime', realtime)
  if (app.redis) {
    // Подписчику нужен ОТДЕЛЬНЫЙ клиент: соединение в режиме подписки
    // обычных команд больше не принимает.
    const subscriber = app.redis.duplicate()
    subscriber.on('error', (err: Error) => app.log.error({ err }, 'redis подписка'))
    realtime.bridge(app.redis, subscriber)
    app.addHook('onClose', async () => {
      await subscriber.quit()
    })
  }
  await registerAuth(app, config)
  const managedMedia = app.db ? new ManagedMediaService(app.db, config.mediaStorage) : null
  app.decorate('managedMedia', managedMedia)
  app.addHook('onClose', async () => { managedMedia?.close() })

  /* Тиль (фича 010): модель — из конфигурации или подставная из теста; без
   * неё служба отвечает честной заглушкой. Остановка сервера дожидается
   * фоновых ответов — иначе реплика Тиля терялась бы вместе с процессом. */
  const tillyModel = services.tillyModel === undefined ? createTillyModel(config.tilly, app.log) : services.tillyModel
  app.decorate('tilly', new TillyService(app, tillyModel, config.tilly))
  if (!tillyModel) app.log.warn('TILLY_PROVIDER не задан — Тиль отвечает без ИИ честной заглушкой (см. .env.example)')
  else app.log.info({ provider: tillyModel.provider, model: tillyModel.model }, 'Тиль: модель подключена')
  app.addHook('onClose', async () => {
    await app.tilly.settle()
  })

  // Всё, что нельзя разобрать, обязано выглядеть одинаково — иначе фронт
  // разбирает три разных формы ошибки вместо одной.
  const integrationFailures = new Map([
    ['sms_failed', 'sms'],
    ['media_storage_unavailable', 'storage'],
    ['media_scanner_unavailable', 'scanner'],
  ])
  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (isCheckViolation(error, 'vendor_safe_deal_legacy_write')) {
      return reply.code(409).send(toErrorBody('safe_deal_in_progress',
        'Цена, подрядчик и обычная отметка оплаты защищены до завершения безопасной сделки'))
    }
    // Named calendar business refusals also arise from deferred COMMIT guards.
    // Unexpected CHECK/FK/proof corruption remains an internal integrity failure.
    const calendarError = calendarNativeError(error)
    if (calendarError instanceof AppError) error = calendarError
    if (error instanceof AppError) {
      const opsIntegration = integrationFailures.get(error.code)
      if (opsIntegration) request.log.warn({ opsIntegration }, 'отказ интеграции')
      // Контракт обещает Retry-After при 429 — без него клиент не знает,
      // когда повторить, и либо долбится, либо ждёт наугад.
      if (error instanceof TooManyRequests) reply.header('retry-after', String(error.retryAfter))
      return reply.code(error.statusCode).send(toErrorBody(error.code, error.message, error.fields))
    }
    if (error.validation) {
      const fields: Record<string, string> = {}
      for (const v of error.validation) {
        fields[v.instancePath.replace(/^\//, '') || (v.params['missingProperty'] as string) || '_'] = v.message ?? 'неверное значение'
      }
      return reply.code(422).send(toErrorBody('validation_failed', 'Запрос не прошёл проверку', fields))
    }
    /* Отказы Fastify на разборе тела — своими кодами и по-русски.
     *
     * `FST_ERR_CTP_BODY_TOO_LARGE` и «Request body is too large» уходили
     * клиенту как есть: фронт показывает `message` человеку, а `code`
     * разбирает по своему словарю, в котором внутренних кодов Fastify нет. */
    const parsed = BODY_PARSE_ERRORS[error.code ?? '']
    if (parsed) return reply.code(parsed.status).send(toErrorBody(parsed.code, parsed.message))
    const status = error.statusCode ?? 500
    if (status >= 500) {
      request.log.error({ err: error }, 'необработанная ошибка')
      return reply.code(status).send(toErrorBody('internal', `Внутренняя ошибка. Идентификатор запроса: ${request.id}`))
    }
    return reply.code(status).send(toErrorBody(error.code ?? 'error', error.message))
  })

  /**
   * Пустое тело у POST без тела — не ошибка.
   *
   * Контракт объявляет `POST …/invite-link` и `POST …/reserve` без
   * requestBody, но клиент, который ставит `content-type: application/json`
   * на все запросы подряд (обычная настройка axios/fetch-обёртки), получал
   * от Fastify 400 FST_ERR_CTP_EMPTY_JSON_BODY — отказ за то, чего мы
   * не просили. Найдено живым HTTP-прогоном: app.inject заголовок
   * не подставляет и потому молчал.
   */
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    const raw = (body as string).trim()
    if (raw === '') return done(null, undefined)
    try {
      done(null, JSON.parse(raw))
    } catch {
      done(new AppError(422, 'invalid_json', 'Тело запроса — не JSON'), undefined)
    }
  })

  /**
   * NUL-байт (`\u0000`) — единственный символ, который PostgreSQL не принимает
   * ни в одной текстовой колонке: драйвер отвечает «invalid byte sequence»,
   * обработчик переводит это в 500 и пишет в лог как о падении сервера.
   * Прилететь он может откуда угодно — телом, строкой запроса, сегментом
   * адреса (`/rsvp/a%00b`), и ни одна схема поля его не отсекает: для JSON
   * Schema это обычная строка. Одна проверка на входе вместо шаблона
   * в каждом из трёхсот строковых полей (R-111: формат проверяется ДО базы).
   */
  app.addHook('preValidation', async (request) => {
    const hasNul = (value: unknown): boolean => {
      if (typeof value === 'string') return value.includes('\u0000')
      if (Array.isArray(value)) return value.some(hasNul)
      /* Ключи обходятся наравне со значениями: там, где объект — это словарь,
       * слово стоит именно КЛЮЧОМ (`synonyms` в справочнике категорий), и такое
       * тело доходило до `insert` и падало 500-й в обход этого сторожа. */
      if (value && typeof value === 'object') {
        return Object.entries(value as Record<string, unknown>).some(
          ([key, item]) => key.includes('\u0000') || hasNul(item),
        )
      }
      return false
    }
    if (hasNul(request.params) || hasNul(request.query) || hasNul(request.body)) {
      throw new AppError(422, 'invalid_character', 'В запросе недопустимый символ (NUL)')
    }
  })

  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send(toErrorBody('not_found', `Нет такого адреса: ${request.method} ${maskUrl(request.url)}`)),
  )

  // Занятые маршруты собираются хуком, а не списком в коде: список пришлось бы
  // держать в согласии с реальностью руками, а хук не забудет.
  const taken = new Set<string>()
  app.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method]
    for (const m of methods) taken.add(routeKey(m, route.url))
  })

  // Матрица доступа — один хук на все пути со свадьбой в адресе, включая те,
  // обработчиков у которых ещё нет. Иначе путь следующего этапа открывается
  // помощнику просто потому, что про проверку забыли.
  app.addHook('preHandler', weddingAccessHook(app))
  if (config.servicePlanAccessEnforced) app.addHook('preHandler', weddingPlanAccessHook(app))

  await app.register(healthRoutes)
  // Редакция политики — до входа: галочку согласия человек видит раньше токенов.
  await app.register(legalRoutes)
  await app.register(authRoutes)
  const recoverySms = config.env === 'test' ? services.recoverySms : config.accountRecovery ? app.sms : undefined
  const recoverySecret = recoverySms
    ? (config.env === 'test' ? services.recoverySetupSecret : config.accountRecovery?.secret)
    : undefined
  await app.register(recoverySetupRoutes, { secret: recoverySecret, sms: recoverySms })
  await app.register(recoveryRequestRoutes, { secret: recoverySecret })
  await app.register(recoveryRestoreRoutes, { secret: recoverySecret, sms: recoverySms })
  await app.register(userRoutes)
  await app.register(servicePlanRoutes)
  await app.register(servicePlanBillingRoutes, { provider: servicePayments })
  await app.register(geoRoutes)
  await app.register(weddingRoutes)
  await app.register(weddingMicrositeRoutes)
  await app.register(coupleDecisionRoutes)
  await app.register(taskDelegationRoutes)
  await app.register(attentionRoutes)
  await app.register(async instance => orderRoutes(instance, safeDeal))
  await app.register(resourceRoutes)
  await app.register(legacyCalendarRoutes)
  await app.register(inviteRoutes)
  await app.register(inspirationRoutes)
  await app.register(catalogRoutes)
  await app.register(vendorLinkPreviewRoutes)
  await app.register(vendorHallPlanRoutes)
  await app.register(vendorRoutes)
  await app.register(mediaRoutes)
  await app.register(slotRoutes)
  await app.register(shortlistRoutes)
  await app.register(offerRoutes)
  await app.register(dealRoutes)
  await app.register(budgetRoutes)
  await app.register(weddingItemSetRoutes)
  await app.register(weddingPurchaseRoutes)
  await app.register(prePartyRoutes)
  await app.register(paymentScheduleRoutes)
  await app.register(documentRoutes)
  await app.register(weddingLifecycleRoutes)
  await app.register(guestRoutes)
  await app.register(seatingHallImportRoutes)
  await app.register(guestThanksRoutes)
  await app.register(receivedGiftRoutes)
  await app.register(guestTelegramRoutes)
  await app.register(invitationDesignRoutes)
  await app.register(dayRoutes)
  await app.register(giftRoutes)
  await app.register(chatRoutes)
  await app.register(tillyActionRoutes)
  await app.register(notificationRoutes)
  await app.register(noteRoutes)
  await app.register(dayxRoutes)
  await app.register(eventRoutes)
  await app.register(eventMoveRoutes)
  await app.register(realtimeRoutes)
  await app.register(vendorCabinetRoutes)
  await app.register(vendorStaffRoutes)
  await app.register(vendorProgramRoutes)
  await app.register(externalProgramRoutes)
  await app.register(timelineAcknowledgmentRoutes)
  await app.register(reviewRoutes)
  await app.register(adminRoutes)
  await app.register(supportRoutes)
  await app.register(complaintAppealsRoutes)
  for (const routes of extraRoutes) await app.register(routes)
  await app.register(makeNotImplementedRoutes(taken))
  await registerJobs(app)

  return app
}
