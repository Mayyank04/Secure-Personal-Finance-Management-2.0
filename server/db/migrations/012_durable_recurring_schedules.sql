-- Migration 012: Durable Recurring Schedules & Idempotent Occurrence Ledger
-- Adds timezone, anchor_day, and reminder_days_before to bills and subscriptions,
-- plus durable tenant-isolated recurring_occurrences table with deterministic uniqueness.

ALTER TABLE bills ADD COLUMN IF NOT EXISTS anchor_day INTEGER;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS timezone VARCHAR(64) NOT NULL DEFAULT 'UTC';
ALTER TABLE bills ADD COLUMN IF NOT EXISTS reminder_days_before INTEGER NOT NULL DEFAULT 3;

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS anchor_day INTEGER;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS timezone VARCHAR(64) NOT NULL DEFAULT 'UTC';
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS reminder_days_before INTEGER NOT NULL DEFAULT 3;

CREATE TABLE IF NOT EXISTS recurring_occurrences (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  source_type VARCHAR(24) NOT NULL,
  source_id VARCHAR(64) NOT NULL,
  occurrence_key VARCHAR(128) NOT NULL,
  scheduled_date VARCHAR(32) NOT NULL,
  amount NUMERIC(18,2) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PLANNED',
  linked_transaction_id VARCHAR(64),
  settled_at VARCHAR(64),
  created_at VARCHAR(64) NOT NULL,
  updated_at VARCHAR(64) NOT NULL,
  CONSTRAINT uq_recurring_occ_user_key UNIQUE (user_id, occurrence_key),
  CONSTRAINT chk_recurring_occ_source CHECK (source_type IN ('BILL', 'SUBSCRIPTION')),
  CONSTRAINT chk_recurring_occ_amount CHECK (amount > 0),
  CONSTRAINT chk_recurring_occ_status CHECK (status IN ('PLANNED', 'REMINDER_SENT', 'OVERDUE', 'MISSED', 'PAID', 'SKIPPED', 'CANCELLED')),
  CONSTRAINT fk_recurring_occ_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_recurring_occ_user_date
  ON recurring_occurrences(user_id, scheduled_date ASC);

CREATE INDEX IF NOT EXISTS idx_recurring_occ_source
  ON recurring_occurrences(user_id, source_type, source_id);

ALTER TABLE recurring_occurrences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_recurring_occurrences ON recurring_occurrences;
CREATE POLICY tenant_isolation_recurring_occurrences ON recurring_occurrences
  USING (
    current_setting('app.current_user_id', true) IS NULL
    OR current_setting('app.current_user_id', true) = ''
    OR user_id = current_setting('app.current_user_id', true)
  )
  WITH CHECK (
    current_setting('app.current_user_id', true) IS NULL
    OR current_setting('app.current_user_id', true) = ''
    OR user_id = current_setting('app.current_user_id', true)
  );
