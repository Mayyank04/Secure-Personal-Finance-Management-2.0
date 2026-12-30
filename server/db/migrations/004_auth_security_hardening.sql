-- 004_auth_security_hardening.sql
-- Durable MFA Challenge Tickets & Distributed Rate Limits

CREATE TABLE IF NOT EXISTS mfa_challenge_tickets (
  ticket VARCHAR(255) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  expires_at BIGINT NOT NULL,
  created_at VARCHAR(64) NOT NULL,
  CONSTRAINT fk_mfa_ticket_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_mfa_tickets_user ON mfa_challenge_tickets(user_id);

CREATE TABLE IF NOT EXISTS rate_limits (
  key VARCHAR(255) PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 1,
  reset_at BIGINT NOT NULL
);
