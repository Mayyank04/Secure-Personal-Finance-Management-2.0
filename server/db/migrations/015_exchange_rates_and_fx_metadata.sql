-- Migration 015: Persistent Exchange Rate Cache & Transaction FX Provenance
-- Global exchange_rates table stores verified provider snapshots with fetch & expiry timestamps.
-- Transaction FX columns preserve original foreign currency, amount, exchange rate, and converted currency.

CREATE TABLE IF NOT EXISTS exchange_rates (
  base_currency VARCHAR(3) NOT NULL,
  target_currency VARCHAR(3) NOT NULL,
  rate NUMERIC(18,8) NOT NULL,
  provider VARCHAR(128) NOT NULL,
  provider_url VARCHAR(255),
  fetched_at VARCHAR(64) NOT NULL,
  expires_at VARCHAR(64) NOT NULL,
  PRIMARY KEY (base_currency, target_currency),
  CONSTRAINT chk_exchange_rates_base_iso CHECK (base_currency ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_exchange_rates_target_iso CHECK (target_currency ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_exchange_rates_rate_pos CHECK (rate > 0)
);

CREATE INDEX IF NOT EXISTS idx_exchange_rates_base_expires
  ON exchange_rates(base_currency, expires_at DESC);

ALTER TABLE transactions ADD COLUMN IF NOT EXISTS original_currency VARCHAR(3);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS original_amount NUMERIC(18,2);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS exchange_rate NUMERIC(18,8);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS converted_currency VARCHAR(3);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tx_original_currency_iso') THEN
    ALTER TABLE transactions
      ADD CONSTRAINT chk_tx_original_currency_iso
      CHECK (original_currency IS NULL OR original_currency ~ '^[A-Z]{3}$');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tx_converted_currency_iso') THEN
    ALTER TABLE transactions
      ADD CONSTRAINT chk_tx_converted_currency_iso
      CHECK (converted_currency IS NULL OR converted_currency ~ '^[A-Z]{3}$');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tx_original_amount_pos') THEN
    ALTER TABLE transactions
      ADD CONSTRAINT chk_tx_original_amount_pos
      CHECK (original_amount IS NULL OR original_amount > 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tx_exchange_rate_pos') THEN
    ALTER TABLE transactions
      ADD CONSTRAINT chk_tx_exchange_rate_pos
      CHECK (exchange_rate IS NULL OR exchange_rate > 0);
  END IF;
END $$;
