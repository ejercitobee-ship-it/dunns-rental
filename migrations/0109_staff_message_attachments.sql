-- Attachments for Team announcements. Extends the announcements board
-- (migration 0107). A staff message, in practice an announcement, can carry one
-- or more files (a PDF or an image) stored in Google Drive, the same place
-- receipts and tenant note attachments live. The row keeps the Drive file id
-- plus enough metadata to list and serve the file without a Drive round trip.
-- Nothing here is ever shown to tenants, realtors, or handymen.
CREATE TABLE IF NOT EXISTS staff_message_attachments (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES staff_messages(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  -- The Google Drive file id. Served back through /api/drive/:fileId.
  drive_file_id TEXT NOT NULL,
  content_type TEXT,
  size INTEGER NOT NULL,
  -- Who uploaded it. Kept as a denormalized name too, so a removed uploader
  -- still reads sensibly.
  uploaded_by TEXT REFERENCES user(id) ON DELETE SET NULL,
  uploaded_by_name TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_staff_attachments_message
  ON staff_message_attachments(message_id);
