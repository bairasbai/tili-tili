exports.up = (pgm) => {
  pgm.addColumns('messages', { external_send_digest: { type: 'text' } })
  pgm.createIndex('messages', ['chat_id', 'external_send_digest'], {
    name: 'messages_external_send_digest_idx',
    unique: true,
    where: 'external_send_digest is not null',
  })
}

exports.down = (pgm) => {
  pgm.dropIndex('messages', ['chat_id', 'external_send_digest'], { name: 'messages_external_send_digest_idx' })
  pgm.dropColumns('messages', ['external_send_digest'])
}
