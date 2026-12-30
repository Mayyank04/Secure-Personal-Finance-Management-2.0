-- Migration 014: Statement Import Batches, Transaction Provenance & Safe Rollback
-- Adds durable import_batches tracking with PostgreSQL RLS and links transactions via import_batch_id.

CREATE TABLE IF NOT EXISTS import_batches (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id VARCHAR(64) REFERENCES accounts(id) ON DELETE SET NULL,
  file_name VARCHAR(255) NOT NULL,
  file_hash VARCHAR(64) NOT NULL,
  detected_currency VARCHAR(12),
  total_rows INTEGER NOT NULL DEFAULT 0,
  imported_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  net_balance_delta NUMERIC(18,2) NOT NULL DEFAULT 0.00,
  status VARCHAR(24) NOT NULL DEFAULT 'COMPLETED',
  errors_json TEXT,
  imported_tx_ids_json TEXT,
  created_at VARCHAR(64) NOT NULL,
  rolled_back_at VARCHAR(64)
);

ALTER TABLE transactions ADD COLUMN IF NOT EXISTS import_batch_id VARCHAR(64);

CREATE INDEX IF NOT EXISTS idx_import_batches_user_created ON import_batches(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_import_batch ON transactions(user_id, import_batch_id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_import_batches_status_valid') THEN
    ALTER TABLE import_batches
      ADD CONSTRAINT chk_import_batches_status_valid
      CHECK (status IN ('COMPLETED', 'ROLLED_BACK', 'FAILED'));
  END IF;
END $$;

ALTER TABLE import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_batches FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS import_batches_tenant_isolation ON import_batches;
CREATE POLICY import_batches_tenant_isolation ON import_batches
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));
