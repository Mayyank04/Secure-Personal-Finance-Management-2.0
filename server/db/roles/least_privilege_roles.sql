-- ==============================================================================
-- CIPHERLEDGER AI — LEAST-PRIVILEGE POSTGRESQL ROLE PROVISIONING TEMPLATE
-- Run as a database administrator / owner during environment provisioning.
-- Do NOT embed passwords in source control; substitute secrets via DBA tooling.
-- ==============================================================================

-- 1. Lock down default PUBLIC schema creation privileges
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- 2. Application Runtime Role (DML only, NOBYPASSRLS so RLS policies are enforced)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cipherledger_app') THEN
    CREATE ROLE cipherledger_app
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS;
  END IF;
END $$;

-- 3. Schema Migration Role (DDL owner used exclusively by CI/release migrations)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cipherledger_migrator') THEN
    CREATE ROLE cipherledger_migrator
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOREPLICATION;
  END IF;
END $$;

-- 4. Minimal schema & table grants for runtime application role
GRANT USAGE ON SCHEMA public TO cipherledger_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  users,
  profiles,
  sessions,
  accounts,
  transactions,
  budgets,
  goals,
  goal_contributions,
  bills,
  subscriptions,
  loans,
  receipts,
  notifications,
  audit_events,
  ai_category_feedback,
  ai_anomaly_feedback,
  ai_recommendation_history,
  email_verification_tokens,
  password_reset_tokens,
  kyc_records,
  blockchain_blocks,
  blockchain_records,
  revoked_tokens,
  mfa_challenge_tickets,
  rate_limits,
  idempotency_keys
TO cipherledger_app;

-- Read-only visibility on schema_migrations for health/readiness probes
GRANT SELECT ON schema_migrations TO cipherledger_app;

-- Ensure runtime role cannot execute DDL or TRUNCATE
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM cipherledger_app;
