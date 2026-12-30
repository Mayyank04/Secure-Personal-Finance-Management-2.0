-- Migration 019: Phase 22 Performance & Scalability Composite Indexes
-- Eliminates sequential scans and incremental sorts on high-volume transaction ledgers,
-- session authentication lookups, unread notification queries, and audit lineage reads.

CREATE INDEX IF NOT EXISTS idx_tx_user_date_created
  ON transactions(user_id, date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tx_user_account_date_created
  ON transactions(user_id, account_id, date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tx_user_import_batch
  ON transactions(user_id, import_batch_id)
  WHERE import_batch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sessions_token_active
  ON sessions(token)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_user_read_time
  ON notifications(user_id, is_read, timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_blockchain_records_user_record_rev
  ON blockchain_records(user_id, record_id, revision_number ASC);

CREATE INDEX IF NOT EXISTS idx_ai_anomaly_feedback_user_tx
  ON ai_anomaly_feedback(user_id, transaction_id);
