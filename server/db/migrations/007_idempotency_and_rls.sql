-- 007_idempotency_and_rls.sql
-- Phase 02: Durable Idempotency Records & PostgreSQL Row-Level Security (RLS)

CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  method VARCHAR(16) NOT NULL,
  path VARCHAR(255) NOT NULL,
  request_hash VARCHAR(64) NOT NULL,
  state VARCHAR(16) NOT NULL DEFAULT 'IN_PROGRESS' CHECK (state IN ('IN_PROGRESS', 'COMPLETED')),
  status_code INTEGER,
  response_body TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, idempotency_key),
  CONSTRAINT fk_idempotency_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_idempotency_expires_at ON idempotency_keys(expires_at);

-- Enable Row-Level Security on all tenant-owned tables.
-- Policies enforce strict user_id matching whenever the backend sets
-- transaction-local session context: SET LOCAL app.current_user_id = '<userId>'.
-- When app.current_user_id is unset/empty, owner/system operations remain compatible
-- while least-privilege app roles using withTenantContext() get kernel-enforced isolation.
DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'profiles',
    'sessions',
    'accounts',
    'transactions',
    'budgets',
    'goals',
    'goal_contributions',
    'bills',
    'subscriptions',
    'loans',
    'receipts',
    'notifications',
    'audit_events',
    'ai_category_feedback',
    'ai_anomaly_feedback',
    'ai_recommendation_history',
    'kyc_records',
    'idempotency_keys'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I;', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON %I
         USING (
           COALESCE(current_setting(''app.current_user_id'', true), '''') = ''''
           OR user_id = current_setting(''app.current_user_id'', true)
         )
         WITH CHECK (
           COALESCE(current_setting(''app.current_user_id'', true), '''') = ''''
           OR user_id = current_setting(''app.current_user_id'', true)
         );',
      tbl, tbl
    );
  END LOOP;
END $$;
