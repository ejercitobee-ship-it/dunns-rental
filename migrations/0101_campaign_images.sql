-- Images uploaded for email campaigns. Each row registers one Google Drive
-- file as a PUBLICLY-servable campaign image. The public serve endpoint
-- (/api/email/img/:id) only streams Drive files that have a row here, so the
-- no-login endpoint can never be used to fetch arbitrary Drive files (leases,
-- receipts, tenant photos, etc.). Ids are UUIDs and go into the email HTML as
-- https://mhdunnproperty.net/api/email/img/<id>.
CREATE TABLE IF NOT EXISTS campaign_images (
  id TEXT PRIMARY KEY,
  drive_file_id TEXT NOT NULL,
  content_type TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_campaign_images_created ON campaign_images(created_at);
