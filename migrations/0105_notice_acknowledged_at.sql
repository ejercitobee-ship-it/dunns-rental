-- Notices: capture the date a notice was acknowledged (separate from
-- delivered_at). Nullable; set when a notice is marked acknowledged.
ALTER TABLE notices ADD COLUMN acknowledged_at TEXT;
