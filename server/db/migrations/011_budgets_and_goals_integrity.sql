-- Migration 011: Budgets & Savings Goals Integrity
-- Adds contribution/withdrawal ledger classification, optional earmarked linked_account_id on goals,
-- and user-month lookup indexing for authoritative rollover calculation.

ALTER TABLE goal_contributions
  ADD COLUMN IF NOT EXISTS entry_type VARCHAR(16) NOT NULL DEFAULT 'CONTRIBUTION';

ALTER TABLE goals
  ADD COLUMN IF NOT EXISTS linked_account_id VARCHAR(64);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_goal_contrib_entry_type') THEN
    ALTER TABLE goal_contributions
      ADD CONSTRAINT chk_goal_contrib_entry_type
      CHECK (entry_type IN ('CONTRIBUTION', 'WITHDRAWAL'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_budgets_user_month
  ON budgets(user_id, month DESC);

CREATE INDEX IF NOT EXISTS idx_goals_user_linked_account
  ON goals(user_id, linked_account_id)
  WHERE linked_account_id IS NOT NULL;
