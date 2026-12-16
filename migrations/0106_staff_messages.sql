-- Internal staff communicator. Fully separate from the tenant-facing `messages`
-- table (migration 0024): nothing here is ever shown to tenants, realtors, or
-- handymen. Two shapes share one table:
--   1. Context threads attached to a record (a tenant, property, maintenance
--      request, or task), keyed by (scope, record_id).
--   2. One shared office-wide "Team" channel (scope = 'team', record_id NULL).
CREATE TABLE IF NOT EXISTS staff_messages (
  id TEXT PRIMARY KEY,
  -- Which surface this message belongs to.
  scope TEXT NOT NULL CHECK (scope IN ('tenant', 'property', 'maintenance', 'task', 'team')),
  -- The id of the tenant/property/maintenance_request/task the thread hangs
  -- off. NULL only for the single shared 'team' channel.
  record_id TEXT,
  author_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  -- Set when the author edits their message; NULL means never edited.
  updated_at INTEGER
);

-- One thread is read as (scope, record_id); the team channel as (scope='team').
CREATE INDEX IF NOT EXISTS idx_staff_messages_thread
  ON staff_messages(scope, record_id, created_at);

-- An @mention of an internal user inside a staff message. The unread badge is
-- driven entirely by these: read_at IS NULL means the mentioned user has not
-- opened the thread/channel it lives in yet.
CREATE TABLE IF NOT EXISTS staff_mentions (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES staff_messages(id) ON DELETE CASCADE,
  mentioned_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  read_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- The nav badge query: unread mentions for one user.
CREATE INDEX IF NOT EXISTS idx_staff_mentions_unread
  ON staff_mentions(mentioned_user_id, read_at);

CREATE INDEX IF NOT EXISTS idx_staff_mentions_message
  ON staff_mentions(message_id);
