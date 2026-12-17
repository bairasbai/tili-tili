import { createHash } from 'node:crypto'
import { conflict, notFound, validationFailed } from '../errors.js'
import { isUuid, UUID_ID } from '../ids.js'
import type { Queryable } from '../plugins/db.js'
import type { ChatKind } from './access.js'

const EDIT_WINDOW_MS = 24 * 60 * 60 * 1000

export interface EditMessageInput {
  text: string
  expectedRevision: number
  editKey: string
}

export const editMessageSchema = (maxLength: number) => ({
  type: 'object',
  required: ['text', 'expectedRevision', 'editKey'],
  additionalProperties: false,
  properties: {
    text: { type: 'string', minLength: 1, maxLength },
    expectedRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
    editKey: UUID_ID,
  },
})

export function supportsMessageEditing(kind: ChatKind) {
  return kind === 'vendor' || kind === 'external' || kind === 'day'
}

export function parseMessageIds(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  const ids = typeof value === 'string' ? value.split(',') : []
  if (!ids.length || ids.length > 100 || !ids.every(isUuid)) {
    throw validationFailed({ ids: 'Укажите до 100 идентификаторов сообщений' })
  }
  return [...new Set(ids)]
}

export type MessageAuthor =
  | { userId: string }
  | { guestId: string }
  | { externalIdentity: string }

interface EditableMessageRow {
  id: string
  text: string
  created_at: Date
  edited_at: Date | null
  edit_version: number
}

export function messageEditFields(row: Pick<EditableMessageRow, 'created_at' | 'edited_at' | 'edit_version'>, authorCanEdit: boolean) {
  return {
    revision: row.edit_version,
    editedAt: row.edited_at?.toISOString() ?? null,
    editableUntil: authorCanEdit ? new Date(row.created_at.getTime() + EDIT_WINDOW_MS).toISOString() : null,
  }
}

export async function removeOldChatPreview(client: Queryable, chatId: string, oldText: string) {
  const preview = oldText.length > 120 ? `${oldText.slice(0, 119)}…` : oldText
  await client.query(
    "update notifications set body='Откройте переписку' where kind='chat' and link=$1 and body=$2",
    [`/chats/${chatId}`, preview],
  )
}

export async function editChatMessage(
  client: Queryable,
  chatId: string,
  messageId: string,
  author: MessageAuthor,
  input: EditMessageInput,
  recheckAccess?: () => Promise<void>,
) {
  if (!isUuid(messageId)) throw notFound('Сообщение не найдено')
  if (!input.text.trim() || input.text.includes('\0')) throw validationFailed({ text: 'Введите текст сообщения' })

  const authorColumn = 'userId' in author ? 'sender_id' : 'guestId' in author ? 'guest_id' : 'external_author_identity'
  const authorId = 'userId' in author ? author.userId : 'guestId' in author ? author.guestId : author.externalIdentity
  const { rows: [message] } = await client.query<EditableMessageRow>(
    `select id, text, created_at, edited_at, edit_version
       from messages where id=$1 and chat_id=$2 and ${authorColumn}=$3 for update`,
    [messageId, chatId, authorId],
  )
  if (!message) throw notFound('Сообщение не найдено')
  await recheckAccess?.()

  const digest = createHash('sha256').update(JSON.stringify([input.expectedRevision, input.text])).digest('hex')
  const { rows: [prior] } = await client.query<{ request_digest: string }>(
    'select request_digest from chat_message_revisions where message_id=$1 and edit_key=$2',
    [messageId, input.editKey],
  )
  if (prior) {
    if (prior.request_digest !== digest) throw conflict('idempotency_key_reused', 'Ключ использован с другим запросом')
    return { message, previousText: null }
  }

  if (message.edit_version !== input.expectedRevision) {
    throw conflict('message_revision_changed', 'Сообщение уже изменилось. Откройте актуальный текст')
  }
  if (message.text === input.text) throw conflict('message_unchanged', 'Текст сообщения не изменился')

  const { rows: [updated] } = await client.query<EditableMessageRow>(
    `with instant as (select clock_timestamp() as at),
      changed as (
        update messages set text=$2, edit_version=edit_version+1, edited_at=instant.at
        from instant
        where id=$1 and instant.at < created_at + interval '24 hours'
        returning id, text, created_at, edited_at, edit_version
      ), archived as (
        insert into chat_message_revisions (message_id, revision, edit_key, request_digest, previous_text, edited_at)
        select id, edit_version, $3, $4, $5, edited_at from changed
      )
      select * from changed`,
    [messageId, input.text, input.editKey, digest, message.text],
  )
  if (!updated) throw conflict('message_edit_window_closed', 'Сообщение можно изменить в течение 24 часов после отправки')
  await removeOldChatPreview(client, chatId, message.text)
  return { message: updated, previousText: message.text }
}
