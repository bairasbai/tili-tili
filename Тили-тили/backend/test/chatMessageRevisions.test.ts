import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { signAccessToken } from '../src/auth/tokens.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const policyVersion = '2026-09-02'
const secret = 'chat-revisions-test-only-ABCDEFGHIJKLMNOPQRSTUVWXYZ-12345'
type Actor = { id: string; headers: { authorization: string } }

describe.skipIf(!databaseUrl)('message edits and complaint-only history', () => {
  let app: FastifyInstance
  let owner: Actor
  let vendor: Actor
  let staff: Actor
  let weddingId = ''
  const users: string[] = []
  const complaints: string[] = []

  async function actor(name: string, isStaff = false): Promise<Actor> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const id = randomUUID()
      const inserted = await app.db!.query(
        'insert into users(id,phone,name,is_staff) values($1,$2,$3,$4) on conflict(phone) do nothing',
        [id, '+79' + randomInt(100_000_000, 999_999_999), name, isStaff],
      )
      if (!inserted.rowCount) continue
      users.push(id)
      const sid = randomUUID()
      await app.db!.query('insert into sessions(id,user_id,refresh_hash) values($1,$2,$3)', [sid, id, randomUUID()])
      await app.db!.query('insert into consents(id,user_id,policy_version,adult) values($1,$2,$3,true)', [randomUUID(), id, policyVersion])
      return { id, headers: { authorization: 'Bearer ' + await signAccessToken(secret, { sub: id, sid }) } }
    }
    throw new Error('Could not allocate a synthetic account')
  }

  beforeAll(async () => {
    const target = new URL(databaseUrl!)
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(target.hostname)
    app = await buildApp({ env: 'test', databaseUrl, redisUrl: null, corsOrigins: [], policyVersion,
      jwtAccessSecret: secret, jwtRefreshSecret: secret + '-refresh' }, [], { tillyModel: null })
    await app.ready()
    owner = await actor('Pair')
    vendor = await actor('Vendor')
    staff = await actor('Moderator', true)
    const { rows: [calendar] } = await app.db!.query<{ date: string }>(
      "select to_char((clock_timestamp() at time zone 'Europe/Moscow')::date, 'YYYY-MM-DD') as date",
    )
    const created = await app.inject({ method: 'POST', url: '/weddings', headers: owner.headers, payload: {
      partnerName: 'Partner', date: calendar!.date, city: { name: 'Казань', region: 'Татарстан' },
      budgetTotal: { amount: 20_000_000, currency: 'RUB' },
    } })
    expect(created.statusCode, created.body).toBe(201)
    weddingId = created.json().id
  })

  afterAll(async () => {
    if (!app) return
    try {
      await app.db!.query('delete from complaints where id=any($1::uuid[])', [complaints])
      if (weddingId) await app.db!.query('delete from weddings where id=$1', [weddingId])
      await app.db!.query('delete from users where id=any($1::uuid[])', [users])
    } finally {
      await app.close()
    }
  })

  it('looks up team messages by id without a read receipt or access to a foreign chat', async () => {
    await app.db!.query("insert into chats(id,wedding_id,kind) values($1,$2,'team') on conflict do nothing", [randomUUID(), weddingId])
    const { rows: [team] } = await app.db!.query<{ id: string }>(
      "select id from chats where wedding_id=$1 and kind='team'", [weddingId],
    )
    expect(team).toBeDefined()
    const path = '/chats/' + team!.id + '/messages'
    const sent = await app.inject({ method: 'POST', url: path, headers: owner.headers, payload: { text: 'Командное сообщение' } })
    expect(sent.statusCode, sent.body).toBe(201)
    const id = sent.json().id as string
    const reads = async () => (await app.db!.query(
      'select read_at from chat_reads where chat_id=$1 and user_id=$2', [team!.id, owner.id],
    )).rows
    const before = await reads()
    const selected = await app.inject({ method: 'GET', url: path + '?ids=' + id, headers: owner.headers })
    expect(selected.statusCode, selected.body).toBe(200)
    expect(selected.json()).toMatchObject({ items: [{ id, text: 'Командное сообщение', editableUntil: null }], nextCursor: null })
    expect(await reads()).toEqual(before)

    await app.db!.query('delete from messages where id=$1', [id])
    const removed = await app.inject({ method: 'GET', url: path + '?ids=' + id, headers: owner.headers })
    expect(removed.statusCode).toBe(200)
    expect(removed.json()).toEqual({ items: [], nextCursor: null })
    const outsider = await actor('Outsider')
    const hidden = await app.inject({ method: 'GET', url: path + '?ids=' + id, headers: outsider.headers })
    expect(hidden.statusCode).toBe(404)
    expect(await reads()).toEqual(before)
  })

  it('keeps one message across a lost reply, version conflict and a recipient read of a saved ID', async () => {
    const profile = await app.inject({ method: 'PUT', url: '/vendor/profile', headers: vendor.headers, payload: {
      name: 'Synthetic message editor vendor', categoryId: 'photo', city: { name: 'Казань', region: 'Татарстан' },
      priceFrom: { amount: 500_000, currency: 'RUB' },
    } })
    expect(profile.statusCode, profile.body).toBe(200)
    const published = await app.inject({ method: 'POST', url: '/vendor/profile/publish', headers: vendor.headers })
    expect(published.statusCode, published.body).toBe(200)
    const chat = await app.inject({ method: 'POST', url: `/chats/vendor/${profile.json().id}`, headers: owner.headers })
    expect(chat.statusCode, chat.body).toBe(200)
    const path = `/chats/${chat.json().id}/messages`
    const original = 'synthetic original message'
    const sent = await app.inject({ method: 'POST', url: path, headers: owner.headers, payload: { text: original } })
    expect(sent.statusCode, sent.body).toBe(201)
    const { id, sentAt } = sent.json()
    const duplicate = await app.inject({ method: 'POST', url: path, headers: owner.headers, payload: { text: original } })
    expect(duplicate.statusCode, duplicate.body).toBe(201)
    const duplicateEdit = await app.inject({ method: 'PATCH', url: `${path}/${duplicate.json().id}`, headers: owner.headers,
      payload: { text: 'correction to the second message only', expectedRevision: 0, editKey: randomUUID() } })
    expect(duplicateEdit.statusCode, duplicateEdit.body).toBe(200)
    const lead = () => app.db!.query<{ message: string; initial_chat_message_id: string }>(
      'select message,initial_chat_message_id from leads where vendor_id=$1 and wedding_id=$2', [profile.json().id, weddingId],
    )
    expect((await lead()).rows).toEqual([{ message: original, initial_chat_message_id: id }])
    const url = `${path}/${id}`
    const payload = { text: 'new text', expectedRevision: 0, editKey: randomUUID() }
    const patch = (body: typeof payload, caller = owner) => app.inject({ method: 'PATCH', url, headers: caller.headers, payload: body })
    expect((await patch(payload, vendor)).statusCode).toBe(404)
    await app.db!.tx(async client => {
      await client.query('select id from leads where vendor_id=$1 and wedding_id=$2 for update', [profile.json().id, weddingId])
      const busy = await patch(payload)
      expect(busy.statusCode, busy.body).toBe(409)
      expect(busy.json().error.code).toBe('chat_lead_busy')
      const retained = await client.query<{ text: string; edit_version: number }>(
        'select text,edit_version from messages where id=$1', [id],
      )
      expect(retained.rows).toEqual([{ text: original, edit_version: 0 }])
    })
    const { rows: [leadForDecline] } = await app.db!.query<{ id: string }>(
      'select id from leads where vendor_id=$1 and wedding_id=$2', [profile.json().id, weddingId],
    )
    const decline = () => app.inject({ method: 'POST', url: '/vendor/leads/' + leadForDecline.id,
      headers: { ...vendor.headers, 'idempotency-key': declineKey }, payload: { action: 'decline' } })
    const declineKey = randomUUID()
    const declineReceipt = await decline()
    expect(declineReceipt.statusCode).toBe(200)
    expect(declineReceipt.json()).toMatchObject({ id: leadForDecline.id, status: 'declined', message: original })
    const { rows: [savedDecline] } = await app.db!.query<{ body: object }>(
      "select body from idempotency_keys where user_id=$1 and route='vendor.lead-decline'", [vendor.id],
    )
    expect(savedDecline.body).not.toHaveProperty('message')

    const [first, second] = await Promise.all([patch(payload), patch(payload)])
    expect(first.statusCode, first.body).toBe(200)
    expect(second.json()).toEqual(first.json())
    expect(first.json()).toMatchObject({ id, text: 'new text', revision: 1, editedAt: expect.any(String) })
    expect((await lead()).rows).toEqual([{ message: 'new text', initial_chat_message_id: id }])
    const declineReplay = await decline()
    expect(declineReplay.statusCode).toBe(200)
    expect(declineReplay.headers['idempotent-replay']).toBe('true')
    expect(declineReplay.json()).toEqual({ ...declineReceipt.json(), message: 'new text' })
    const stale = await patch({ ...payload, text: 'different tab', editKey: randomUUID() })
    expect(stale.statusCode, stale.body).toBe(409)
    expect(stale.json().error.code).toBe('message_revision_changed')
    const wrongRetry = await patch({ ...payload, text: 'different retry' })
    expect(wrongRetry.json().error.code).toBe('idempotency_key_reused')

    const seen = await app.inject({ method: 'GET', url: `${path}?ids=${id}`, headers: vendor.headers })
    expect(seen.statusCode, seen.body).toBe(200)
    expect(seen.json().items).toEqual([expect.objectContaining({ id, sentAt, text: 'new text', revision: 1, editableUntil: null })])
    expect(seen.body).not.toContain(original)
    const notifications = await app.db!.query<{ body: string }>('select body from notifications where user_id=$1 and link=$2', [vendor.id, path.replace('/messages', '')])
    expect(notifications.rows).not.toHaveLength(0)
    expect(notifications.rows.every(row => !row.body.includes(original))).toBe(true)

    const raised = await app.inject({ method: 'POST', url: '/complaints', headers: vendor.headers,
      payload: { category: 'spam', targetKind: 'message', targetId: id } })
    expect(raised.statusCode, raised.body).toBe(201)
    const { rows: [complaint] } = await app.db!.query<{ id: string }>(
      "select id from complaints where target_kind='message' and target_id=$1 and reporter_id=$2",
      [id, vendor.id],
    )
    complaints.push(complaint!.id)
    const historyUrl = `/admin/complaints/${complaint!.id}/message-revisions`
    expect((await app.inject({ method: 'GET', url: historyUrl, headers: vendor.headers })).statusCode).toBe(403)
    expect((await app.inject({ method: 'GET', url: `/admin/complaints/${randomUUID()}/message-revisions`, headers: staff.headers })).statusCode).toBe(404)
    const history = await app.inject({ method: 'GET', url: historyUrl, headers: staff.headers })
    expect(history.statusCode, history.body).toBe(200)
    expect(history.headers['cache-control']).toBe('private, no-store')
    expect(history.json().items).toEqual([{ revision: 0, text: original, replacedAt: first.json().editedAt }])
    await app.db!.query("update chat_message_revisions set edited_at=clock_timestamp() - interval '720 hours' where message_id=$1", [id])
    const expired = await app.inject({ method: 'GET', url: historyUrl, headers: staff.headers })
    expect(expired.json()).toEqual({ items: [] })
    const revised = await app.db!.query('select revision from chat_message_revisions where message_id=$1', [id])
    expect(revised.rows).toEqual([{ revision: 1 }])
    await app.db!.query("update messages set created_at=clock_timestamp() - interval '24 hours' where id=$1", [id])
    const missed = await patch({ expectedRevision: 1, editKey: randomUUID(), text: 'too late' })
    expect(missed.statusCode, missed.body).toBe(409)
    expect(missed.json().error.code).toBe('message_edit_window_closed')
    const resolved = await app.inject({ method: 'POST', url: `/admin/complaints/${complaint!.id}`, headers: staff.headers,
      payload: { action: 'dismiss', publicReason: 'Synthetic review complete' } })
    expect(resolved.statusCode, resolved.body).toBe(200)
    expect((await app.inject({ method: 'GET', url: historyUrl, headers: staff.headers })).statusCode).toBe(404)
  })

  it('keeps the first link available only through its automatic moderation complaint', async () => {
    const author = await actor('Second vendor')
    const profile = await app.inject({ method: 'PUT', url: '/vendor/profile', headers: author.headers, payload: {
      name: 'Synthetic first link vendor', categoryId: 'video', city: { name: 'Казань', region: 'Татарстан' },
      priceFrom: { amount: 400_000, currency: 'RUB' },
    } })
    expect(profile.statusCode, profile.body).toBe(200)
    const published = await app.inject({ method: 'POST', url: '/vendor/profile/publish', headers: author.headers })
    expect(published.statusCode, published.body).toBe(200)
    const opened = await app.inject({ method: 'POST', url: `/chats/vendor/${profile.json().id}`, headers: owner.headers })
    expect(opened.statusCode, opened.body).toBe(200)
    const path = `/chats/${opened.json().id}/messages`
    const original = 'Пример https://example.invalid/first-link'
    const sent = await app.inject({ method: 'POST', url: path, headers: author.headers, payload: { text: original } })
    expect(sent.statusCode, sent.body).toBe(201)
    const { id } = sent.json()
    const { rows: [complaint] } = await app.db!.query<{ id: string; text: string }>(
      "select id,text from complaints where target_kind='vendor' and category='spam' and chat_message_id=$1",
      [id],
    )
    expect(complaint?.text).toBe('Ссылка в первом сообщении подрядчика')
    complaints.push(complaint!.id)
    const [edited, next] = await Promise.all([
      app.inject({ method: 'PATCH', url: `${path}/${id}`, headers: author.headers,
        payload: { text: 'Текущий текст', expectedRevision: 0, editKey: randomUUID() } }),
      app.inject({ method: 'POST', url: path, headers: author.headers, payload: { text: 'Другая реплика' } }),
    ])
    expect(edited.statusCode, edited.body).toBe(200)
    expect(next.statusCode, next.body).toBe(201)
    const seen = await app.inject({ method: 'GET', url: path, headers: owner.headers })
    expect(seen.body).not.toContain(original)
    expect(seen.json().items).toEqual(expect.arrayContaining([expect.objectContaining({ id, text: 'Текущий текст' })]))
    const historyUrl = `/admin/complaints/${complaint!.id}/message-revisions`
    expect((await app.inject({ method: 'GET', url: historyUrl, headers: owner.headers })).statusCode).toBe(403)
    const history = await app.inject({ method: 'GET', url: historyUrl, headers: staff.headers })
    expect(history.statusCode, history.body).toBe(200)
    expect(history.json()).toEqual({
      current: { revision: 1, text: 'Текущий текст' },
      items: [{ revision: 0, text: original, replacedAt: edited.json().editedAt }],
    })
  })

  it('binds a guest edit to the current invitation and original guest', async () => {
    const guest = await app.inject({ method: 'POST', url: `/weddings/${weddingId}/guests`, headers: owner.headers,
      payload: { name: 'Synthetic RSVP recipient' } })
    expect(guest.statusCode, guest.body).toBe(201)
    const { id: guestId } = guest.json()
    const link = await app.inject({ method: 'POST', url: `/weddings/${weddingId}/guests/${guestId}/invite-link`, headers: owner.headers })
    expect(link.statusCode, link.body).toBe(200)
    const code = (link.json().url as string).split('/').pop()
    const exchange = await app.inject({ method: 'GET', url: `/invite/${code}` })
    expect(exchange.statusCode, exchange.body).toBe(200)
    const { guestToken } = exchange.json()
    const path = `/join/${guestToken}/day-chat/messages`
    const sent = await app.inject({ method: 'POST', url: path, payload: { text: 'old guest text' } })
    expect(sent.statusCode, sent.body).toBe(201)
    const { id, chatId } = sent.json()
    const payload = { text: 'new guest text', expectedRevision: 0, editKey: randomUUID() }
    const patch = () => app.inject({ method: 'PATCH', url: `${path}/${id}`, payload })
    const edited = await patch()
    expect(edited.statusCode, edited.body).toBe(200)
    const read = await app.inject({ method: 'GET', url: `/chats/${chatId}/messages`, headers: owner.headers })
    expect(read.json().items).toEqual(expect.arrayContaining([expect.objectContaining({ id, text: 'new guest text', revision: 1 })]))
    const revoked = await app.inject({ method: 'DELETE', url: `/weddings/${weddingId}/guests/${guestId}`, headers: owner.headers })
    expect(revoked.statusCode, revoked.body).toBe(204)
    expect((await patch()).statusCode).toBe(410)
    const denied = await app.inject({ method: 'POST', url: path, payload: { text: 'after invitation removal' } })
    expect(denied.statusCode).toBe(410)
    expect((await app.db!.query('select id from messages where chat_id=$1 and text=$2',
      [chatId, 'after invitation removal'])).rowCount).toBe(0)
  })

  it('replays an unchanged external send receipt after an edit and preserves link authorship', async () => {
    const prefix = `/weddings/${weddingId}/slots`
    const slots = await app.inject({ method: 'GET', url: prefix, headers: owner.headers })
    expect(slots.statusCode, slots.body).toBe(200)
    const slotId = slots.json().find((slot: { categoryId: string }) => slot.categoryId === 'photo').id as string
    const booked = await app.inject({ method: 'POST', url: `${prefix}/${slotId}/external`, headers: owner.headers,
      payload: { vendorName: 'Synthetic external sender', price: { amount: 200_000, currency: 'RUB' } } })
    expect(booked.statusCode, booked.body).toBe(200)
    const invite = async () => {
      const res = await app.inject({ method: 'POST', url: `${prefix}/${slotId}/external/invite`, headers: owner.headers })
      expect(res.statusCode, res.body).toBe(201)
      return res.json().token as string
    }
    const token = await invite()
    const path = `/guest-vendor/${token}/messages`
    const sendKey = randomUUID()
    const send = (text = 'external original') => app.inject({ method: 'POST', url: path, headers: { 'idempotency-key': sendKey }, payload: { text } })
    const sent = await send()
    expect(sent.statusCode, sent.body).toBe(201)
    const { id } = sent.json()
    const patch = (link: string) => app.inject({ method: 'PATCH', url: `/guest-vendor/${link}/messages/${id}`,
      payload: { expectedRevision: 0, editKey: randomUUID(), text: 'external current' } })
    const edited = await patch(token)
    expect(edited.statusCode, edited.body).toBe(200)
    const replay = await send()
    expect(replay.statusCode, replay.body).toBe(201)
    expect(replay.json()).toEqual(sent.json())
    const current = await app.inject({ method: 'GET', url: path })
    expect(current.statusCode).toBe(200)
    expect(current.json().items).toEqual([expect.objectContaining({ id, revision: 1, text: 'external current' })])
    const wrongRequest = await send('external different')
    expect(wrongRequest.statusCode).toBe(409)
    expect(wrongRequest.json().error.code).toBe('idempotency_key_reused')
    const replacement = await invite()
    expect((await patch(replacement)).statusCode).toBe(404)
    const read = await app.inject({ method: 'GET', url: `/guest-vendor/${replacement}/messages` })
    expect(read.json().items).toEqual([expect.objectContaining({ id, text: 'external current', editableUntil: null })])
    await app.db!.query('update external_invites set revoked_at=clock_timestamp() where token=$1', [token])
    expect((await patch(token)).statusCode).toBe(410)
    expect((await send()).statusCode).toBe(410)
  })
})
