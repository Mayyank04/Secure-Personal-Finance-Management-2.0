-- 006_exact_monetary_numeric_and_constraints.sql
-- Phase 02: Replace DOUBLE PRECISION monetary columns with exact NUMERIC(18,2),
-- add domain CHECK constraints, composite tenant ownership foreign keys,
-- optimistic concurrency versions, and composite pagination indexes.

-- 1. Convert all monetary columns to exact NUMERIC(18,2) and interest rates to NUMERIC(7,4)
ALTER TABLE accounts
  ALTER COLUMN opening_balance TYPE NUMERIC(18,2) USING ROUND(opening_balance::numeric, 2),
  ALTER COLUMN opening_balance SET DEFAULT 0.00,
  ALTER COLUMN current_balance TYPE NUMERIC(18,2) USING ROUND(current_balance::numeric, 2),
  ALTER COLUMN current_balance SET DEFAULT 0.00,
  ALTER COLUMN available_balance TYPE NUMERIC(18,2) USING ROUND(available_balance::numeric, 2),
  ALTER COLUMN available_balance SET DEFAULT 0.00,
  ALTER COLUMN credit_limit TYPE NUMERIC(18,2) USING CASE WHEN credit_limit IS NULL THEN NULL ELSE ROUND(credit_limit::numeric, 2) END;

ALTER TABLE transactions
  ALTER COLUMN amount TYPE NUMERIC(18,2) USING ROUND(amount::numeric, 2);

ALTER TABLE budgets
  ALTER COLUMN total_budget TYPE NUMERIC(18,2) USING ROUND(total_budget::numeric, 2);

ALTER TABLE goals
  ALTER COLUMN target_amount TYPE NUMERIC(18,2) USING ROUND(target_amount::numeric, 2),
  ALTER COLUMN current_amount TYPE NUMERIC(18,2) USING ROUND(current_amount::numeric, 2),
  ALTER COLUMN current_amount SET DEFAULT 0.00,
  ALTER COLUMN monthly_contribution TYPE NUMERIC(18,2) USING ROUND(monthly_contribution::numeric, 2),
  ALTER COLUMN monthly_contribution SET DEFAULT 0.00;

ALTER TABLE goal_contributions
  ALTER COLUMN amount TYPE NUMERIC(18,2) USING ROUND(amount::numeric, 2);

ALTER TABLE bills
  ALTER COLUMN amount TYPE NUMERIC(18,2) USING ROUND(amount::numeric, 2);

ALTER TABLE subscriptions
  ALTER COLUMN amount TYPE NUMERIC(18,2) USING ROUND(amount::numeric, 2),
  ALTER COLUMN previous_amount TYPE NUMERIC(18,2) USING CASE WHEN previous_amount IS NULL THEN NULL ELSE ROUND(previous_amount::numeric, 2) END;

ALTER TABLE loans
  ALTER COLUMN principal TYPE NUMERIC(18,2) USING ROUND(principal::numeric, 2),
  ALTER COLUMN outstanding_balance TYPE NUMERIC(18,2) USING ROUND(outstanding_balance::numeric, 2),
  ALTER COLUMN interest_rate TYPE NUMERIC(7,4) USING ROUND(interest_rate::numeric, 4),
  ALTER COLUMN emi_amount TYPE NUMERIC(18,2) USING ROUND(emi_amount::numeric, 2);

ALTER TABLE receipts
  ALTER COLUMN amount TYPE NUMERIC(18,2) USING ROUND(amount::numeric, 2),
  ALTER COLUMN tax_amount TYPE NUMERIC(18,2) USING COALESCE(ROUND(tax_amount::numeric, 2), 0.00),
  ALTER COLUMN tax_amount SET DEFAULT 0.00;

-- 2. Optimistic concurrency control version columns on mutable financial entities
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE goals ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE loans ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

-- 3. Sanitize any legacy cross-tenant or dangling optional account references before adding composite FKs
UPDATE transactions t
SET account_id = NULL
WHERE account_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM accounts a WHERE a.id = t.account_id AND a.user_id = t.user_id
  );

UPDATE bills b
SET account_id = NULL
WHERE account_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM accounts a WHERE a.id = b.account_id AND a.user_id = b.user_id
  );

UPDATE subscriptions s
SET account_id = NULL
WHERE account_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM accounts a WHERE a.id = s.account_id AND a.user_id = s.user_id
  );

DELETE FROM goal_contributions gc
WHERE NOT EXISTS (
  SELECT 1 FROM goals g WHERE g.id = gc.goal_id AND g.user_id = gc.user_id
);

-- Normalize currency codes to uppercase 3-letter ISO-4217 before adding checks
UPDATE accounts SET currency = UPPER(TRIM(currency)) WHERE currency IS NOT NULL;
UPDATE receipts SET currency = UPPER(TRIM(currency)) WHERE currency IS NOT NULL;
UPDATE profiles SET preferred_currency = UPPER(TRIM(preferred_currency)) WHERE preferred_currency IS NOT NULL;

-- 4. Add composite ownership unique keys, composite tenant-safe foreign keys, and CHECK constraints
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_accounts_id_user') THEN
    ALTER TABLE accounts ADD CONSTRAINT uq_accounts_id_user UNIQUE (id, user_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_goals_id_user') THEN
    ALTER TABLE goals ADD CONSTRAINT uq_goals_id_user UNIQUE (id, user_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_bills_id_user') THEN
    ALTER TABLE bills ADD CONSTRAINT uq_bills_id_user UNIQUE (id, user_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_receipts_id_user') THEN
    ALTER TABLE receipts ADD CONSTRAINT uq_receipts_id_user UNIQUE (id, user_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_transactions_id_user') THEN
    ALTER TABLE transactions ADD CONSTRAINT uq_transactions_id_user UNIQUE (id, user_id);
  END IF;

  -- Cross-tenant ownership foreign keys (PostgreSQL 14+ compatible: ON DELETE RESTRICT for nullable account_id)
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_transactions_account_owner') THEN
    ALTER TABLE transactions
      ADD CONSTRAINT fk_transactions_account_owner
      FOREIGN KEY (account_id, user_id) REFERENCES accounts(id, user_id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_bills_account_owner') THEN
    ALTER TABLE bills
      ADD CONSTRAINT fk_bills_account_owner
      FOREIGN KEY (account_id, user_id) REFERENCES accounts(id, user_id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_subscriptions_account_owner') THEN
    ALTER TABLE subscriptions
      ADD CONSTRAINT fk_subscriptions_account_owner
      FOREIGN KEY (account_id, user_id) REFERENCES accounts(id, user_id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_goal_contributions_goal_owner') THEN
    ALTER TABLE goal_contributions
      ADD CONSTRAINT fk_goal_contributions_goal_owner
      FOREIGN KEY (goal_id, user_id) REFERENCES goals(id, user_id) ON DELETE CASCADE;
  END IF;

  -- Monetary & currency validation CHECK constraints
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_accounts_currency_iso') THEN
    ALTER TABLE accounts ADD CONSTRAINT chk_accounts_currency_iso CHECK (currency ~ '^[A-Z]{3}$');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_accounts_credit_limit_pos') THEN
    ALTER TABLE accounts ADD CONSTRAINT chk_accounts_credit_limit_pos CHECK (credit_limit IS NULL OR credit_limit > 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_accounts_status_valid') THEN
    ALTER TABLE accounts ADD CONSTRAINT chk_accounts_status_valid CHECK (status IN ('ACTIVE', 'INACTIVE', 'CLOSED'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_currency_iso') THEN
    ALTER TABLE profiles ADD CONSTRAINT chk_profiles_currency_iso CHECK (preferred_currency ~ '^[A-Z]{3}$');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_transactions_amount_pos') THEN
    ALTER TABLE transactions ADD CONSTRAINT chk_transactions_amount_pos CHECK (amount > 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_transactions_type_valid') THEN
    ALTER TABLE transactions ADD CONSTRAINT chk_transactions_type_valid CHECK (type IN ('INCOME', 'EXPENSE', 'TRANSFER', 'REFUND', 'ADJUSTMENT'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_budgets_total_nonneg') THEN
    ALTER TABLE budgets ADD CONSTRAINT chk_budgets_total_nonneg CHECK (total_budget >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_goals_amounts_valid') THEN
    ALTER TABLE goals ADD CONSTRAINT chk_goals_amounts_valid CHECK (target_amount > 0 AND current_amount >= 0 AND monthly_contribution >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_goal_contributions_amount_pos') THEN
    ALTER TABLE goal_contributions ADD CONSTRAINT chk_goal_contributions_amount_pos CHECK (amount > 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_bills_amount_pos') THEN
    ALTER TABLE bills ADD CONSTRAINT chk_bills_amount_pos CHECK (amount > 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_bills_status_valid') THEN
    ALTER TABLE bills ADD CONSTRAINT chk_bills_status_valid CHECK (status IN ('UPCOMING', 'DUE_SOON', 'OVERDUE', 'PAID', 'CANCELLED'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_subscriptions_amount_pos') THEN
    ALTER TABLE subscriptions ADD CONSTRAINT chk_subscriptions_amount_pos CHECK (amount > 0 AND (previous_amount IS NULL OR previous_amount > 0));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_subscriptions_status_valid') THEN
    ALTER TABLE subscriptions ADD CONSTRAINT chk_subscriptions_status_valid CHECK (status IN ('ACTIVE', 'PAUSED', 'CANCELLED'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_loans_amounts_valid') THEN
    ALTER TABLE loans ADD CONSTRAINT chk_loans_amounts_valid CHECK (principal > 0 AND outstanding_balance >= 0 AND interest_rate >= 0 AND emi_amount > 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_loans_status_valid') THEN
    ALTER TABLE loans ADD CONSTRAINT chk_loans_status_valid CHECK (status IN ('ACTIVE', 'PAID_OFF', 'CLOSED', 'DEFAULTED'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_receipts_amounts_currency') THEN
    ALTER TABLE receipts ADD CONSTRAINT chk_receipts_amounts_currency CHECK (amount >= 0 AND COALESCE(tax_amount, 0) >= 0 AND currency ~ '^[A-Z]{3}$');
  END IF;
END $$;

-- 5. Composite indexes for SQL-level pagination & financial lookups
CREATE INDEX IF NOT EXISTS idx_tx_user_account_date ON transactions(user_id, account_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_tx_user_type_date ON transactions(user_id, type, date DESC);
CREATE INDEX IF NOT EXISTS idx_tx_user_created ON transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_goal_contrib_goal_user ON goal_contributions(goal_id, user_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_receipts_user_date ON receipts(user_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_notifs_user_unread_time ON notifications(user_id, is_read, timestamp DESC);
