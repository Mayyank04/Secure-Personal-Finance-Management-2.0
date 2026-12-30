-- 010_transfers_and_transaction_semantics.sql
-- Phase 10: Atomic account-to-account transfer pairing, credit/debit adjustment
-- direction, and non-destructive transaction reversal tracking.

ALTER TABLE transactions ADD COLUMN IF NOT EXISTS transfer_group_id VARCHAR(64);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS transfer_direction VARCHAR(8);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS counterparty_account_id VARCHAR(64);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS adjustment_direction VARCHAR(8);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS reversed_transaction_id VARCHAR(64);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS is_reversed INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tx_transfer_direction') THEN
    ALTER TABLE transactions
      ADD CONSTRAINT chk_tx_transfer_direction
      CHECK (transfer_direction IS NULL OR transfer_direction IN ('OUT', 'IN'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tx_adjustment_direction') THEN
    ALTER TABLE transactions
      ADD CONSTRAINT chk_tx_adjustment_direction
      CHECK (adjustment_direction IS NULL OR adjustment_direction IN ('CREDIT', 'DEBIT'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_tx_user_transfer_group
  ON transactions(user_id, transfer_group_id)
  WHERE transfer_group_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tx_user_reversed_ref
  ON transactions(user_id, reversed_transaction_id)
  WHERE reversed_transaction_id IS NOT NULL;
