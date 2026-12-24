-- 0110: error log. Every server failure (and every page crash reported by the
-- browser) is recorded here with the feature it came from, so a problem can be
-- found and fixed without guessing. Written best-effort; never blocks a request.
CREATE TABLE IF NOT EXISTS error_log (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'server',   -- 'server' or 'page'
  feature TEXT NOT NULL,                   -- friendly area, e.g. 'Payment plans'
  method TEXT,
  path TEXT,
  status INTEGER,
  message TEXT,
  stack TEXT,
  user_id TEXT,
  user_role TEXT,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_error_log_created ON error_log(created_at);
CREATE INDEX IF NOT EXISTS idx_error_log_feature ON error_log(feature, created_at);
