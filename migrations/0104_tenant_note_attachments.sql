-- File attachments for tenant (agent) notes, mirroring property_note_attachments.
-- Each row points at a file stored in the tenant's Google Drive folder.
CREATE TABLE IF NOT EXISTS tenant_note_attachments (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL,
  name TEXT NOT NULL,
  drive_file_id TEXT NOT NULL,
  content_type TEXT,
  size INTEGER DEFAULT 0,
  uploaded_by TEXT,
  uploaded_by_name TEXT,
  uploaded_at INTEGER DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_tenant_note_attachments_note ON tenant_note_attachments(note_id);
