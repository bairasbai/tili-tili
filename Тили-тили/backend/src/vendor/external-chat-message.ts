import { createHash } from 'node:crypto'
import { conflict } from '../errors.js'
import { uuidv7 } from '../ids.js'
import type { Queryable } from '../plugins/db.js'
import { assertExternalLinkNotExpired, type lockExternalProgramAccess } from './external-program-access.js'

type ExternalChatAccess = Awaited<ReturnType<typeof lockExternalProgramAccess>>

interface StoredMessage {
  id: string
  created_at: Date
  text: string
  external_send_text_digest: string | null
  external_author_identity: string | null
  edited_at: Date | null
  edit_version: number
}

export async function recordExternalChatMessage(
  client: Queryable,
  access: ExternalChatAccess,
  chatId: string,
  text: string,
  key: string | null,
) {
  const digest = key === null ? null : createHash('sha256').update(JSON.stringify([
    'external-chat-message', access.weddingId, access.inviteId, access.dealId, key,
  ])).digest('hex')
  const textDigest = key === null ? null : createHash('sha256').update(JSON.stringify([key, text])).digest('hex')
  const { rows: [inserted] } = await client.query<StoredMessage>(
    `insert into messages (id, chat_id, sender_id, text, created_at, external_send_digest,
       external_author_identity, external_send_text_digest)
     values ($1,$2,null,$3,clock_timestamp(),$4,$5,$6)
     on conflict (chat_id, external_send_digest) where external_send_digest is not null do nothing
     returning id, created_at, text, edited_at, edit_version, external_author_identity, external_send_text_digest`,
    [uuidv7(), chatId, text, digest, access.inviteId, textDigest],
  )
  if (inserted) return { row: inserted, inserted: true }

  const { rows: [original] } = await client.query<StoredMessage>(
    `select id, created_at, text, external_send_text_digest, edited_at, edit_version, external_author_identity
       from messages where chat_id=$1 and external_send_digest=$2`,
    [chatId, digest],
  )
  await assertExternalLinkNotExpired(client, access.expiresAt)
  if (!original) throw new Error('Квитанция сообщения подрядчика не найдена')
  const matches = original.external_send_text_digest === null
    ? original.text === text
    : original.external_send_text_digest === textDigest
  if (!matches) throw conflict('idempotency_key_reused', 'Ключ использован с другим запросом')
  return { row: original, inserted: false }
}
