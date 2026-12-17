exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE messages
      ADD COLUMN edited_at timestamptz,
      ADD COLUMN edit_version integer NOT NULL DEFAULT 0,
      ADD COLUMN external_author_identity uuid,
      ADD COLUMN external_send_text_digest text,
      ADD CONSTRAINT messages_edit_version_check
        CHECK ((edited_at IS NULL AND edit_version = 0) OR (edited_at IS NOT NULL AND edit_version > 0)),
      ADD CONSTRAINT messages_external_author_check
        CHECK (external_author_identity IS NULL OR (sender_id IS NULL AND guest_id IS NULL));

    CREATE TABLE chat_message_revisions (
      message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      revision integer NOT NULL CHECK (revision > 0),
      edit_key uuid NOT NULL,
      request_digest text NOT NULL,
      previous_text text NOT NULL,
      edited_at timestamptz NOT NULL,
      PRIMARY KEY (message_id, revision),
      UNIQUE (message_id, edit_key)
    );
    CREATE INDEX chat_message_revisions_edited_at_idx ON chat_message_revisions (edited_at);

    ALTER TABLE complaints ADD COLUMN chat_message_id uuid REFERENCES messages(id) ON DELETE SET NULL;
    CREATE INDEX complaints_chat_message_idx ON complaints (chat_message_id) WHERE chat_message_id IS NOT NULL;

    ALTER TABLE leads ADD COLUMN initial_chat_message_id uuid REFERENCES messages(id) ON DELETE SET NULL;
    CREATE INDEX leads_initial_chat_message_idx ON leads (initial_chat_message_id) WHERE initial_chat_message_id IS NOT NULL;

    -- Keep decline receipts and the lead; remove only duplicated previews before enabling message edits.
    UPDATE idempotency_keys SET body = body - 'message'
      WHERE route = 'vendor.lead-decline' AND jsonb_typeof(body) = 'object' AND body ? 'message';
  `)
}

exports.down = (pgm) => {
  pgm.sql(`
    LOCK TABLE messages, chat_message_revisions, complaints, leads IN ACCESS EXCLUSIVE MODE;
    DO $rollback$
    BEGIN
      IF EXISTS (SELECT 1 FROM chat_message_revisions)
         OR EXISTS (SELECT 1 FROM messages WHERE edit_version > 0 OR external_author_identity IS NOT NULL)
         OR EXISTS (SELECT 1 FROM complaints WHERE chat_message_id IS NOT NULL)
         OR EXISTS (SELECT 1 FROM leads WHERE initial_chat_message_id IS NOT NULL)
      THEN
        RAISE EXCEPTION 'Chat message revision data exists. Roll back application code while preserving the schema.';
      END IF;
    END;
    $rollback$;

    DROP INDEX leads_initial_chat_message_idx;
    ALTER TABLE leads DROP COLUMN initial_chat_message_id;
    DROP INDEX complaints_chat_message_idx;
    ALTER TABLE complaints DROP COLUMN chat_message_id;
    DROP TABLE chat_message_revisions;
    ALTER TABLE messages
      DROP CONSTRAINT messages_external_author_check,
      DROP CONSTRAINT messages_edit_version_check,
      DROP COLUMN external_send_text_digest,
      DROP COLUMN external_author_identity,
      DROP COLUMN edit_version,
      DROP COLUMN edited_at;
  `)
}
