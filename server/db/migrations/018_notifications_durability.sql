-- 018_notifications_durability.sql
-- Add retry-safe deduplication, delivery metadata, read timestamps, and persisted
-- per-user notification preferences with PostgreSQL Row-Level Security.

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS dedupe_key VARCHAR(128);
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS delivery_channel VARCHAR(32) NOT NULL DEFAULT 'IN_APP';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(32) NOT NULL DEFAULT 'DELIVERED';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS read_at VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_user_dedupe
  ON notifications(user_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id VARCHAR(64) PRIMARY KEY,
  in_app_enabled INTEGER NOT NULL DEFAULT 1,
  budget_alerts INTEGER NOT NULL DEFAULT 1,
  bill_reminders INTEGER NOT NULL DEFAULT 1,
  anomaly_alerts INTEGER NOT NULL DEFAULT 1,
  subscription_renewals INTEGER NOT NULL DEFAULT 1,
  security_alerts INTEGER NOT NULL DEFAULT 1,
  goal_milestones INTEGER NOT NULL DEFAULT 1,
  email_enabled INTEGER NOT NULL DEFAULT 0,
  push_enabled INTEGER NOT NULL DEFAULT 0,
  quiet_hours_start VARCHAR(16),
  quiet_hours_end VARCHAR(16),
  updated_at VARCHAR(64) NOT NULL,
  CONSTRAINT fk_notification_preferences_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_notification_preferences ON notification_preferences;
CREATE POLICY tenant_isolation_notification_preferences ON notification_preferences
  USING (
    COALESCE(current_setting('app.current_user_id', true), '') = ''
    OR user_id = current_setting('app.current_user_id', true)
  )
  WITH CHECK (
    COALESCE(current_setting('app.current_user_id', true), '') = ''
    OR user_id = current_setting('app.current_user_id', true)
  );
