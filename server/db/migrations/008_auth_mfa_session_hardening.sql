-- 008_auth_mfa_session_hardening.sql
-- Phase 03: Authentication, MFA, Recovery & Session Security Hardening
-- 1. Durable encrypted pending MFA setup state and atomic TOTP replay counter on users
-- 2. Session revocation/rotation metadata and composite lookup indexes
-- 3. In-place SHA-256 hashing of any legacy plaintext session/recovery/MFA tokens

ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_mfa_secret TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_mfa_recovery_codes_json TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_mfa_expires_at BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_last_used_step BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at VARCHAR(64);

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS revoked_at VARCHAR(64);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS rotated_from_session_id VARCHAR(64);

CREATE INDEX IF NOT EXISTS idx_sessions_user_active ON sessions(user_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_email_verif_user ON email_verification_tokens(user_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_pwd_reset_user ON password_reset_tokens(user_id, expires_at);

-- Hash any pre-existing unhashed tokens in place so plaintext opaque tokens never remain at rest
UPDATE sessions
SET token = 'sha256:' || encode(sha256(convert_to(token, 'UTF8')), 'hex')
WHERE token IS NOT NULL AND token NOT LIKE 'sha256:%';

UPDATE revoked_tokens
SET token = 'sha256:' || encode(sha256(convert_to(token, 'UTF8')), 'hex')
WHERE token IS NOT NULL AND token NOT LIKE 'sha256:%'
  AND NOT EXISTS (
    SELECT 1 FROM revoked_tokens r2
    WHERE r2.token = 'sha256:' || encode(sha256(convert_to(revoked_tokens.token, 'UTF8')), 'hex')
  );

UPDATE email_verification_tokens
SET token = 'sha256:' || encode(sha256(convert_to(token, 'UTF8')), 'hex')
WHERE token IS NOT NULL AND token NOT LIKE 'sha256:%';

UPDATE password_reset_tokens
SET token = 'sha256:' || encode(sha256(convert_to(token, 'UTF8')), 'hex')
WHERE token IS NOT NULL AND token NOT LIKE 'sha256:%';

UPDATE mfa_challenge_tickets
SET ticket = 'sha256:' || encode(sha256(convert_to(ticket, 'UTF8')), 'hex')
WHERE ticket IS NOT NULL AND ticket NOT LIKE 'sha256:%';
