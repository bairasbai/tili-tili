import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export const CHAT_MESSAGE_REVISIONS_LATEST = 1765900000000
export const CHAT_MESSAGE_REVISIONS_MIGRATION = '1765900000000_chat_message_revisions'

export async function runChatMessageRevisionsCycle({ migrate, snapshot, write, expectAtomicRefusal }) {
  const { rows: [chat] } = await write(`select id, vendor_id, wedding_id from chats
    where kind='vendor' and vendor_id is not null order by id limit 1`)
  assert(chat, 'The rollback guard needs a synthetic vendor chat')
  await write(`insert into leads (id, vendor_id, wedding_id, message)
    values ($1, $2, $3, 'Synthetic legacy lead') on conflict (vendor_id, wedding_id) do nothing`,
  [randomUUID(), chat.vendor_id, chat.wedding_id])
  const before = await snapshot()
  assert(before.data.messages.length > 0, 'The upgrade must carry existing chat messages')
  const lead = before.data.leads.find(row => row.vendor_id === chat.vendor_id && row.wedding_id === chat.wedding_id)
  assert(lead, 'The upgrade must carry the legacy lead')

  const checkUpgrade = ({ data }) => {
    const { chat_message_revisions: revisions, complaints, leads, messages, pgmigrations, ...otherTables } = data
    assert.deepEqual(revisions, [])
    assert.equal(pgmigrations.filter(row => row.name === CHAT_MESSAGE_REVISIONS_MIGRATION).length, 1)
    const previousMessages = messages.map(({ edited_at, edit_version, external_author_identity, external_send_text_digest, ...message }) => {
      assert.deepEqual([edited_at, edit_version, external_author_identity, external_send_text_digest], [null, 0, null, null])
      return message
    })
    assert.deepEqual({
      ...otherTables,
      complaints: complaints.map(({ chat_message_id, ...complaint }) => {
        assert.equal(chat_message_id, null)
        return complaint
      }),
      leads: leads.map(({ initial_chat_message_id, ...previousLead }) => {
        assert.equal(initial_chat_message_id, null)
        return previousLead
      }),
      messages: previousMessages,
      pgmigrations: pgmigrations.filter(row => row.name !== CHAT_MESSAGE_REVISIONS_MIGRATION),
    }, before.data)
  }

  await migrate('up', CHAT_MESSAGE_REVISIONS_LATEST)
  const applied = await snapshot()
  checkUpgrade(applied)
  await migrate('up', CHAT_MESSAGE_REVISIONS_LATEST)
  assert.deepEqual(await snapshot(), applied)
  await migrate('down', CHAT_MESSAGE_REVISIONS_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', CHAT_MESSAGE_REVISIONS_LATEST)
  checkUpgrade(await snapshot())

  const messageId = randomUUID()
  const complaintId = randomUUID()
  const assertGuarded = () => expectAtomicRefusal(
    'Chat message revision data exists. Roll back application code while preserving the schema.',
    CHAT_MESSAGE_REVISIONS_MIGRATION,
    true,
  )
  await write("insert into messages (id, chat_id, text) values ($1, $2, 'Synthetic rewritten message')", [messageId, chat.id])
  await write(`insert into complaints (id, target_kind, target_id, category, chat_message_id)
    values ($1, 'vendor', $2, 'spam', $3)`, [complaintId, chat.vendor_id, messageId])
  await assertGuarded()
  await write('update complaints set chat_message_id=null where id=$1', [complaintId])

  await write('update leads set initial_chat_message_id=$2 where id=$1', [lead.id, messageId])
  await assertGuarded()
  await write('update leads set initial_chat_message_id=null where id=$1', [lead.id])

  await write('update messages set external_author_identity=$2 where id=$1', [messageId, randomUUID()])
  await assertGuarded()

  await write(`update messages set external_author_identity=null, edit_version=1, edited_at=clock_timestamp()
    where id=$1`, [messageId])
  await assertGuarded()

  await write('update messages set edit_version=0, edited_at=null where id=$1', [messageId])
  await write(`insert into chat_message_revisions (message_id, revision, edit_key, request_digest, previous_text, edited_at)
    values ($1, 1, $2, $3, 'Synthetic previous text', clock_timestamp())`, [messageId, randomUUID(), 'a'.repeat(64)])
  await assertGuarded()
  await write(`update messages m set edit_version=r.revision, edited_at=r.edited_at
    from chat_message_revisions r where m.id=$1 and r.message_id=m.id`, [messageId])
  await write('update complaints set chat_message_id=$2 where id=$1', [complaintId, messageId])
}
