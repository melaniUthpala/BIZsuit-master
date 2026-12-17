-- D1-backed rate limits; atomic upserts avoid relying on eventually-consistent KV counters.
CREATE TABLE IF NOT EXISTS auth_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_started_at INTEGER NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS ix_auth_rate_limits_window
  ON auth_rate_limits(window_started_at);
