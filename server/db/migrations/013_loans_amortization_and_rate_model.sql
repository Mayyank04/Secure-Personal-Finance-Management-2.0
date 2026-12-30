-- Migration 013: Loan Type, Fixed/Variable Rate Model & Schedule Metadata
-- Adds explicit loan_type, rate_type (FIXED | VARIABLE), start_date, maturity_date, and notes to loans.

ALTER TABLE loans ADD COLUMN IF NOT EXISTS loan_type VARCHAR(32) NOT NULL DEFAULT 'PERSONAL_LOAN';
ALTER TABLE loans ADD COLUMN IF NOT EXISTS rate_type VARCHAR(16) NOT NULL DEFAULT 'FIXED';
ALTER TABLE loans ADD COLUMN IF NOT EXISTS start_date VARCHAR(32);
ALTER TABLE loans ADD COLUMN IF NOT EXISTS maturity_date VARCHAR(32);
ALTER TABLE loans ADD COLUMN IF NOT EXISTS notes TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_loans_rate_type_valid') THEN
    ALTER TABLE loans
      ADD CONSTRAINT chk_loans_rate_type_valid
      CHECK (rate_type IN ('FIXED', 'VARIABLE'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_loans_interest_rate_bounds') THEN
    ALTER TABLE loans
      ADD CONSTRAINT chk_loans_interest_rate_bounds
      CHECK (interest_rate >= 0 AND interest_rate <= 100);
  END IF;
END $$;
