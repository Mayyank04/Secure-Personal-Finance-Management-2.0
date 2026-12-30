-- 003_revoked_tokens.sql
-- Durable Session Token Revocation Table

CREATE TABLE IF NOT EXISTS revoked_tokens (
  token VARCHAR(255) PRIMARY KEY,
  user_id VARCHAR(64),
  revoked_at VARCHAR(64) NOT NULL,
  reason VARCHAR(255)
);

CREATE INDEX IF NOT EXISTS idx_revoked_tokens_user ON revoked_tokens(user_id);
