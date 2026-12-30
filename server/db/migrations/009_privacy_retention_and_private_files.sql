-- Migration 009: Privacy Retention Controls, Sensitive Field Encryption Capacity & Private Encrypted File Vault

-- 1. User-configurable retention policy & consent audit timestamp
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS retention_days INTEGER NOT NULL DEFAULT 365;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS consent_updated_at VARCHAR(64);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_retention_days') THEN
    ALTER TABLE profiles
      ADD CONSTRAINT chk_profiles_retention_days
      CHECK (retention_days >= 30 AND retention_days <= 3650);
  END IF;
END $$;

-- 2. Expand sensitive KYC columns to TEXT to accommodate AES-256-GCM encrypted envelopes
ALTER TABLE kyc_records ALTER COLUMN document_number TYPE TEXT;
ALTER TABLE kyc_records ALTER COLUMN date_of_birth TYPE TEXT;
ALTER TABLE kyc_records ADD COLUMN IF NOT EXISTS private_file_id VARCHAR(64);

-- 3. Associate receipts with encrypted private file vault entries (instead of inline base64)
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS private_file_id VARCHAR(64);

-- 4. Encrypted Private File Vault table (non-web-accessible, RLS protected)
CREATE TABLE IF NOT EXISTS private_files (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  resource_type VARCHAR(32) NOT NULL CHECK (resource_type IN ('RECEIPT', 'KYC_DEMO', 'EXPORT')),
  resource_id VARCHAR(64) NOT NULL,
  mime_type VARCHAR(64) NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  sha256_checksum VARCHAR(64) NOT NULL,
  storage_key VARCHAR(255) NOT NULL,
  encrypted_payload TEXT NOT NULL,
  created_at VARCHAR(64) NOT NULL,
  expires_at VARCHAR(64),
  CONSTRAINT fk_private_files_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_private_files_user_resource ON private_files(user_id, resource_type, resource_id);
CREATE INDEX IF NOT EXISTS idx_private_files_expires ON private_files(expires_at);

-- 5. Enable PostgreSQL Row-Level Security on private_files
ALTER TABLE private_files ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_private_files ON private_files;
CREATE POLICY tenant_isolation_private_files ON private_files
  USING (
    COALESCE(current_setting('app.current_user_id', true), '') = ''
    OR user_id = current_setting('app.current_user_id', true)
  )
  WITH CHECK (
    COALESCE(current_setting('app.current_user_id', true), '') = ''
    OR user_id = current_setting('app.current_user_id', true)
  );
