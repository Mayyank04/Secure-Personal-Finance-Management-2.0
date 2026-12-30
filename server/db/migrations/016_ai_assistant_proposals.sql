-- Migration 016: Durable Per-User AI Action Proposals (Explicit Confirmation Gate)
-- Ensures assistant-proposed financial mutations are strictly user-scoped,
-- short-lived, single-use, and protected by PostgreSQL Row-Level Security.

CREATE TABLE IF NOT EXISTS ai_action_proposals (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  action_type VARCHAR(48) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  executed_record_id VARCHAR(64),
  created_at VARCHAR(64) NOT NULL,
  expires_at VARCHAR(64) NOT NULL,
  confirmed_at VARCHAR(64),
  CONSTRAINT fk_ai_action_proposals_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT chk_ai_action_type CHECK (action_type IN ('CREATE_TRANSACTION', 'UPDATE_TRANSACTION_CATEGORY')),
  CONSTRAINT chk_ai_action_status CHECK (status IN ('PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED'))
);

CREATE INDEX IF NOT EXISTS idx_ai_action_proposals_user_created
  ON ai_action_proposals(user_id, created_at DESC);

ALTER TABLE ai_action_proposals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_ai_action_proposals ON ai_action_proposals;
CREATE POLICY tenant_isolation_ai_action_proposals ON ai_action_proposals
  USING (
    COALESCE(current_setting('app.current_user_id', true), '') = ''
    OR user_id = current_setting('app.current_user_id', true)
  )
  WITH CHECK (
    COALESCE(current_setting('app.current_user_id', true), '') = ''
    OR user_id = current_setting('app.current_user_id', true)
  );
