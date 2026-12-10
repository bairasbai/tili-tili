import { api, url, ApiError } from './client'
import { assertUploadPhoto, awaitMediaProcessing, sendSignedFile, type MediaActionOptions, type MediaUpload } from './media'
import type { components } from './schema'

type Schema = components['schemas']
export type ApplicantVerificationFields = Omit<Schema['VerificationSubmit'], 'fileUrl' | 'uploadId'>
type ApplicantVerificationWrite = ApplicantVerificationFields & { uploadId: string }

const root = '/vendor/verification'
const uploads = '/vendor/verification/uploads'
export async function uploadApplicantVerification(file: File, contentType: MediaUpload['contentType'],
  idempotencyKey: string, options: MediaActionOptions) {
  const grant = await api.post(uploads, { contentType, sizeBytes: file.size }, { ...options, idempotencyKey })
  await sendSignedFile(grant, file, 'material', options)
  return grant.uploadId
}

export async function completeApplicantVerification(uploadId: string, options: MediaActionOptions) {
  const path = `${uploads}/{uploadId}` as const
  const target = { uploadId }
  const snapshot = await api.post(url(`${path}/complete`, target), {}, { ...options, timeoutMs: 120_000 })
  return awaitMediaProcessing(snapshot,
    () => api.get(url(path, target), options), options.assertCurrent)
}

export const submitApplicantVerification = (fields: ApplicantVerificationWrite, idempotencyKey: string, options: MediaActionOptions) =>
  api.post(root, fields, { ...options, idempotencyKey })

export function applicantVerificationContentType(file: File): MediaUpload['contentType'] {
  if (file.type === 'application/pdf' || (!file.type && file.name.toLowerCase().endsWith('.pdf'))) {
    if (file.size < 1 || file.size > 10 * 1024 * 1024) {
      throw new ApiError('http', 422, 'media_invalid_pdf', 'Нужен PDF размером до 10 МиБ')
    }
    return 'application/pdf'
  }
  return assertUploadPhoto(file)
}
