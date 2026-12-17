-- Single-use, short-lived password-reset challenges for the Cloudflare auth flow.
-- Store only an HMAC digest of the OTP; never store the six-digit code itself.
-- The consume_id is a per-attempt nonce used to guard every password/session write
-- in the same D1 batch, preventing concurrent requests from reusing one code.

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES global_users(id) ON DELETE CASCADE,
  email_normalized TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  consume_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS ix_password_reset_tokens_user_created
  ON password_reset_tokens(user_id, created_at);

CREATE INDEX IF NOT EXISTS ix_password_reset_tokens_email_created
  ON password_reset_tokens(email_normalized, created_at);

CREATE INDEX IF NOT EXISTS ix_password_reset_tokens_expiry
  ON password_reset_tokens(expires_at);
