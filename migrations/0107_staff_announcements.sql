-- Team announcements board. Extends the internal staff communicator
-- (migration 0106) so the shared Team channel (scope = 'team') can also carry
-- professional announcements. Nothing here is ever shown to tenants, realtors,
-- or handymen. Record threads (tenant/property/maintenance/task) are untouched:
-- the two new flags simply default to 0 for every existing and future row.

-- An announcement is a normal staff_messages row with is_announcement = 1.
-- Announcements start pinned (pinned = 1); unpinning drops them out of the
-- pinned area into the normal chronological feed but keeps the badge.
ALTER TABLE staff_messages ADD COLUMN is_announcement INTEGER NOT NULL DEFAULT 0;
ALTER TABLE staff_messages ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;

-- One "Got it" acknowledgment per user per announcement. The unique index makes
-- a repeated tap idempotent. Seen by X of Y reads straight off this table.
CREATE TABLE IF NOT EXISTS staff_message_acks (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES staff_messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_acks_unique
  ON staff_message_acks(message_id, user_id);

-- The unread query: announcements this user has not acknowledged yet.
CREATE INDEX IF NOT EXISTS idx_staff_acks_user
  ON staff_message_acks(user_id);

-- A lightweight emoji reaction on a staff message. One row per user per emoji,
-- enforced unique so a toggle is a plain insert or delete.
CREATE TABLE IF NOT EXISTS staff_message_reactions (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES staff_messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_reactions_unique
  ON staff_message_reactions(message_id, user_id, emoji);

CREATE INDEX IF NOT EXISTS idx_staff_reactions_message
  ON staff_message_reactions(message_id);
