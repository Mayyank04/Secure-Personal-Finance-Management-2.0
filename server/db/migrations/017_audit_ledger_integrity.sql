-- 017_audit_ledger_integrity.sql
-- Strengthen append-only cryptographic audit chain with revision lineage,
-- deterministic intra-block record ordering, tenant scoping, and signed checkpoints.

ALTER TABLE blockchain_records ADD COLUMN IF NOT EXISTS user_id VARCHAR(64);
ALTER TABLE blockchain_records ADD COLUMN IF NOT EXISTS revision_number INTEGER NOT NULL DEFAULT 1;
ALTER TABLE blockchain_records ADD COLUMN IF NOT EXISTS previous_record_hash VARCHAR(128);
ALTER TABLE blockchain_records ADD COLUMN IF NOT EXISTS supersedes_record_id VARCHAR(64);
ALTER TABLE blockchain_records ADD COLUMN IF NOT EXISTS correction_reason TEXT;
ALTER TABLE blockchain_records ADD COLUMN IF NOT EXISTS record_index INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_blockchain_records_user_block
  ON blockchain_records(user_id, block_number DESC);
CREATE INDEX IF NOT EXISTS idx_blockchain_records_record_rev
  ON blockchain_records(record_id, revision_number ASC);

CREATE TABLE IF NOT EXISTS ledger_checkpoints (
  id VARCHAR(64) PRIMARY KEY,
  block_number INTEGER NOT NULL,
  merkle_root VARCHAR(128) NOT NULL,
  chain_length INTEGER NOT NULL,
  signature_algorithm VARCHAR(64) NOT NULL DEFAULT 'HMAC-SHA256',
  signature VARCHAR(128) NOT NULL,
  anchor_type VARCHAR(48) NOT NULL DEFAULT 'LOCAL_HMAC_CHECKPOINT',
  external_reference TEXT,
  created_at VARCHAR(64) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ledger_checkpoints_block
  ON ledger_checkpoints(block_number DESC);
