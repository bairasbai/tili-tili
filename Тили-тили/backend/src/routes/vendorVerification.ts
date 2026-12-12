import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { components } from '../contract/api.generated.js'
import { ref } from '../contract/schemas.generated.js'
import { readKeyHeader, withIdempotency } from '../deals/idempotency.js'
import { AppError, conflict, forbidden, validationFailed } from '../errors.js'
import { UUID_ID, uuidv7 } from '../ids.js'
import { mediaStorageIdentity } from '../media/config.js'
import type { VerificationMediaScope } from '../media/service.js'
import { lockOrderPrincipal } from '../orders/context.js'
import { isUniqueViolation, type Queryable } from '../plugins/db.js'
import { hasValidInnChecksum } from '../vendor/inn.js'

type LegacySubmission = components['schemas']['VerificationSubmit']
type ManagedSubmission = components['schemas']['VerificationManagedSubmit']
type Submission = LegacySubmission | ManagedSubmission
type UploadInput = components['schemas']['VerificationUploadWrite']
const route = '/vendor/verification'
const uploads = `${route}/uploads`
const noStore = 'private, no-store'
const unavailable = () => conflict('verification_file_unavailable', 'Выберите проверенный файл для этой заявки')

export function registerVendorVerification(app: FastifyInstance, myVendorId: (userId: string) => Promise<string>) {
  const db = () => {
    if (!app.db) throw new AppError(503, 'db_unavailable', 'База недоступна')
    return app.db
  }
  const media = () => {
    if (!app.managedMedia) throw new AppError(503, 'db_unavailable', 'Хранилище недоступно')
    return app.managedMedia
  }
  const canUpload = () => app.managedMedia?.canUploadVerification(app.appConfig.env) === true

  async function lockApplicant(q: Queryable, request: FastifyRequest, vendorId: string, write = false) {
    const caller = request.caller!
    await lockOrderPrincipal(q, { ...caller, policyVersion: app.appConfig.policyVersion })
    const current = await q.query(`select id from vendors where id=$1 and user_id=$2 and blocked_at is null
      for ${write ? 'update' : 'share'}`, [vendorId, caller.userId])
    if (!current.rowCount) throw forbidden('Анкета подрядчика недоступна')
  }

  async function latest(q: Queryable, vendorId: string) {
    return (await q.query<{ kind: string; status: string; created_at: Date; checked_at: Date | null }>(
      `select kind,status,created_at,checked_at from vendor_verifications
        where vendor_id=$1 order by created_at desc,id desc limit 1`, [vendorId])).rows[0]
  }

  async function assertCanSubmit(q: Queryable, vendorId: string, managed: boolean) {
    const pending = await q.query("select 1 from vendor_verifications where vendor_id=$1 and status='pending'", [vendorId])
    if (pending.rowCount) throw conflict('verification_pending', 'Заявка уже на проверке')
    if (managed && (await latest(q, vendorId))?.status === 'approved') {
      throw conflict('verification_already_approved', 'Документы уже проверены')
    }
  }

  async function scope(request: FastifyRequest, issuing = false): Promise<VerificationMediaScope> {
    const authorId = request.caller!.userId
    const vendorId = await myVendorId(authorId)
    return { vendorId, authorId, assertCurrent: async (q, write) => {
      const check = async (client: Queryable) => {
        await lockApplicant(client, request, vendorId, write)
        if (issuing) await assertCanSubmit(client, vendorId, true)
      }
      if (q) await check(q)
      else await db().tx(check)
    } }
  }

  app.get(route, { preHandler: app.requireConsent }, async (request, reply) => {
    const vendorId = await myVendorId(request.caller!.userId)
    const last = await latest(db(), vendorId)
    const active = canUpload() && (await db().query(
      'select 1 from vendors where id=$1 and user_id=$2 and blocked_at is null', [vendorId, request.caller!.userId])).rowCount === 1
    return reply.header('Cache-Control', noStore).send({
      status: last?.status ?? 'none', kind: last?.kind ?? null,
      submittedAt: last?.created_at.toISOString() ?? null, checkedAt: last?.checked_at?.toISOString() ?? null,
      ...(active ? { managedUploadEnabled: true } : {}),
    })
  })

  app.post(uploads, { preHandler: app.requireConsent, schema: { body: ref('VerificationUploadWrite') } }, async (request, reply) => {
    const key = readKeyHeader(request, true)!
    const result = await media().requestVerificationUpload(await scope(request, true), request.body as UploadInput, key, app.appConfig.env)
    return reply.code(201).header('Cache-Control', noStore).send(result)
  })

  const uploadOptions = { preHandler: app.requireConsent, schema: { params: { type: 'object' as const,
    required: ['uploadId'], properties: { uploadId: UUID_ID } } } }
  app.get<{ Params: { uploadId: string } }>(`${uploads}/:uploadId`, uploadOptions, async (request, reply) => {
    const result = await media().getVerificationUpload(await scope(request), request.params.uploadId)
    return reply.header('Cache-Control', noStore).send(result)
  })
  app.post<{ Params: { uploadId: string } }>(`${uploads}/:uploadId/complete`, uploadOptions, async (request, reply) => {
    const result = await media().completeVerificationUpload(await scope(request), request.params.uploadId)
    return reply.code(result.state === 'processing' ? 202 : 200).header('Cache-Control', noStore).send(result)
  })

  async function submit(q: Queryable, request: FastifyRequest, body: Submission, vendorId: string) {
    const uploadId = 'uploadId' in body ? body.uploadId : null
    if (uploadId) await lockApplicant(q, request, vendorId, true)
    await assertCanSubmit(q, vendorId, uploadId !== null)
    if (body.inn !== undefined && !hasValidInnChecksum(body.inn)) {
      throw validationFailed({ inn: 'Проверьте контрольные цифры ИНН' })
    }
    if (uploadId) {
      const config = app.appConfig.mediaStorage
      const storageId = config && app.managedMedia ? mediaStorageIdentity(config) : null
      const ready = await q.query(`select id from media_uploads a where a.id=$1 and a.verification_vendor_id=$2
        and a.verification_author_id=$3 and a.storage_id=$4 and a.state='ready'
        and a.ready_at+interval '24 hours'>clock_timestamp()
        and not exists(select 1 from vendor_verifications v where v.verification_upload_id=a.id) for update of a`,
      [uploadId, vendorId, request.caller!.userId, storageId])
      if (!ready.rowCount) throw unavailable()
    }
    try {
      await q.query(
        `insert into vendor_verifications
          (id,vendor_id,kind,file_url,inn,declared_entity_type,declared_legal_name,verification_upload_id)
          values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [uuidv7(), vendorId, body.kind, 'fileUrl' in body ? body.fileUrl : null, body.inn ?? null,
          body.declaredEntityType ?? null, body.declaredLegalName?.trim() ?? null, uploadId],
      )
    } catch (error) {
      if (isUniqueViolation(error)) {
        if ((error as { constraint?: string }).constraint === 'vendor_verifications_upload_single_use') throw unavailable()
        throw conflict('verification_pending', 'Заявка уже на проверке')
      }
      throw error
    }
    return { status: 201, body: { status: 'pending' as const } }
  }

  async function validateSubmissionFields(request: FastifyRequest) {
    const body = request.body as { inn?: unknown; declaredLegalName?: unknown; uploadId?: unknown } | null
    if (body?.inn !== undefined && typeof body.inn !== 'string') {
      throw validationFailed({ inn: 'Укажите ИНН строкой из цифр' })
    }
    if (body?.declaredLegalName !== undefined && typeof body.declaredLegalName !== 'string') {
      throw validationFailed({ declaredLegalName: 'Укажите юридическое имя текстом' })
    }
    if (body?.uploadId !== undefined && typeof body.uploadId !== 'string') {
      throw validationFailed({ uploadId: 'Выберите проверенный файл для этой заявки' })
    }
  }

  const submissionOptions = { preValidation: validateSubmissionFields, preHandler: app.requireConsent }
  app.post(route, { ...submissionOptions, schema: { body: ref('VerificationSubmit') } }, async (request, reply) => {
    const vendorId = await myVendorId(request.caller!.userId)
    const result = await submit(db(), request, request.body as LegacySubmission, vendorId)
    return reply.code(result.status).header('Cache-Control', noStore).send(result.body)
  })
  app.post('/vendor/verification/submissions',
    { ...submissionOptions, schema: { body: ref('VerificationManagedSubmit') } },
    async (request, reply) => {
      reply.header('Cache-Control', noStore)
      const vendorId = await myVendorId(request.caller!.userId)
      const body = request.body as ManagedSubmission
      return withIdempotency(db(), request, reply, 'vendor.verification.submit',
        run => run(q => submit(q, request, body, vendorId)), true,
        q => lockApplicant(q, request, vendorId))
    })
}
