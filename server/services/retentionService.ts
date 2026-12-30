import { getEnvConfig } from '../config/env.js';
import { getDatabaseAdapter, type IDatabaseAdapter } from '../db/index.js';

export interface RetentionPolicy {
  userId: string;
  retentionDays: number;
  minDays: number;
  maxDays: number;
  ephemeralTokensAutoPurged: boolean;
  consentUpdatedAt?: string;
}

export interface RetentionCleanupReport {
  executedAt: string;
  userId?: string;
  retentionDays: number;
  purged: {
    expiredSessions: number;
    expiredEmailTokens: number;
    expiredPasswordResetTokens: number;
    expiredMfaTickets: number;
    expiredIdempotencyKeys: number;
    expiredPrivateFiles: number;
    agedReadNotifications: number;
  };
}

export const MIN_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 3650;

export async function getRetentionPolicyForUser(userId: string): Promise<RetentionPolicy> {
  const cfg = getEnvConfig();
  const adapter = getDatabaseAdapter();
  const sql =
    adapter.provider === 'postgresql'
      ? `SELECT retention_days, consent_updated_at FROM profiles WHERE user_id = $1 LIMIT 1;`
      : `SELECT retention_days, consent_updated_at FROM profiles WHERE user_id = ? LIMIT 1;`;

  try {
    const rows = await adapter.query(sql, [userId]);
    const rawDays = Number(rows[0]?.retention_days);
    const retentionDays =
      Number.isFinite(rawDays) && rawDays >= MIN_RETENTION_DAYS && rawDays <= MAX_RETENTION_DAYS
        ? Math.floor(rawDays)
        : cfg.defaultRetentionDays;

    return {
      userId,
      retentionDays,
      minDays: MIN_RETENTION_DAYS,
      maxDays: MAX_RETENTION_DAYS,
      ephemeralTokensAutoPurged: true,
      consentUpdatedAt: rows[0]?.consent_updated_at || undefined,
    };
  } catch {
    return {
      userId,
      retentionDays: cfg.defaultRetentionDays,
      minDays: MIN_RETENTION_DAYS,
      maxDays: MAX_RETENTION_DAYS,
      ephemeralTokensAutoPurged: true,
    };
  }
}

export async function updateRetentionPolicyForUser(
  userId: string,
  retentionDays: number
): Promise<RetentionPolicy> {
  const normalized = Math.floor(Number(retentionDays));
  if (
    !Number.isFinite(normalized) ||
    normalized < MIN_RETENTION_DAYS ||
    normalized > MAX_RETENTION_DAYS
  ) {
    throw new Error(
      `Retention window must be between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS} days.`
    );
  }

  const adapter = getDatabaseAdapter();
  const nowIso = new Date().toISOString();
  const sql =
    adapter.provider === 'postgresql'
      ? `UPDATE profiles SET retention_days = $1, consent_updated_at = $2 WHERE user_id = $3;`
      : `UPDATE profiles SET retention_days = ?, consent_updated_at = ? WHERE user_id = ?;`;

  await adapter.execute(sql, [normalized, nowIso, userId]);
  return getRetentionPolicyForUser(userId);
}

/**
 * Purges expired authentication artifacts, expired idempotency records, expired private files,
 * and aged read notifications beyond the user's configured retention window.
 */
export async function runRetentionCleanup(
  adapter: IDatabaseAdapter = getDatabaseAdapter(),
  userId?: string,
  overrideRetentionDays?: number
): Promise<RetentionCleanupReport> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let retentionDays = overrideRetentionDays ?? getEnvConfig().defaultRetentionDays;
  if (userId && overrideRetentionDays === undefined) {
    const policy = await getRetentionPolicyForUser(userId);
    retentionDays = policy.retentionDays;
  }

  const cutoffIso = new Date(nowMs - retentionDays * 24 * 3600 * 1000).toISOString();

  const isPg = adapter.provider === 'postgresql';
  const p = (idx: number) => (isPg ? `$${idx}` : '?');

  let expiredSessions: number;
  let expiredEmailTokens: number;
  let expiredPasswordResetTokens: number;
  let expiredMfaTickets: number;
  let expiredIdempotencyKeys: number;
  let expiredPrivateFiles: number;
  let agedReadNotifications: number;

  if (userId) {
    expiredSessions = await adapter.execute(
      `DELETE FROM sessions WHERE user_id = ${p(1)} AND expires_at < ${p(2)};`,
      [userId, nowMs]
    );
    expiredEmailTokens = await adapter.execute(
      `DELETE FROM email_verification_tokens WHERE user_id = ${p(1)} AND (expires_at < ${p(2)} OR used = 1);`,
      [userId, nowMs]
    );
    expiredPasswordResetTokens = await adapter.execute(
      `DELETE FROM password_reset_tokens WHERE user_id = ${p(1)} AND (expires_at < ${p(2)} OR used = 1);`,
      [userId, nowMs]
    );
    expiredMfaTickets = await adapter.execute(
      `DELETE FROM mfa_challenge_tickets WHERE user_id = ${p(1)} AND expires_at < ${p(2)};`,
      [userId, nowMs]
    );
    expiredIdempotencyKeys = await adapter.execute(
      isPg
        ? `DELETE FROM idempotency_keys WHERE user_id = $1 AND expires_at < CURRENT_TIMESTAMP;`
        : `DELETE FROM idempotency_keys WHERE user_id = ? AND expires_at < ?;`,
      isPg ? [userId] : [userId, nowMs]
    );
    expiredPrivateFiles = await adapter.execute(
      `DELETE FROM private_files WHERE user_id = ${p(1)} AND expires_at IS NOT NULL AND expires_at < ${p(2)};`,
      [userId, nowIso]
    );
    agedReadNotifications = await adapter.execute(
      `DELETE FROM notifications WHERE user_id = ${p(1)} AND is_read = 1 AND timestamp < ${p(2)};`,
      [userId, cutoffIso]
    );
  } else {
    expiredSessions = await adapter.execute(`DELETE FROM sessions WHERE expires_at < ${p(1)};`, [
      nowMs,
    ]);
    expiredEmailTokens = await adapter.execute(
      `DELETE FROM email_verification_tokens WHERE expires_at < ${p(1)} OR used = 1;`,
      [nowMs]
    );
    expiredPasswordResetTokens = await adapter.execute(
      `DELETE FROM password_reset_tokens WHERE expires_at < ${p(1)} OR used = 1;`,
      [nowMs]
    );
    expiredMfaTickets = await adapter.execute(
      `DELETE FROM mfa_challenge_tickets WHERE expires_at < ${p(1)};`,
      [nowMs]
    );
    expiredIdempotencyKeys = await adapter.execute(
      isPg
        ? `DELETE FROM idempotency_keys WHERE expires_at < CURRENT_TIMESTAMP;`
        : `DELETE FROM idempotency_keys WHERE expires_at < ?;`,
      isPg ? [] : [nowMs]
    );
    expiredPrivateFiles = await adapter.execute(
      `DELETE FROM private_files WHERE expires_at IS NOT NULL AND expires_at < ${p(1)};`,
      [nowIso]
    );
    agedReadNotifications = await adapter.execute(
      `DELETE FROM notifications WHERE is_read = 1 AND timestamp < ${p(1)};`,
      [cutoffIso]
    );
  }

  return {
    executedAt: nowIso,
    ...(userId ? { userId } : {}),
    retentionDays,
    purged: {
      expiredSessions,
      expiredEmailTokens,
      expiredPasswordResetTokens,
      expiredMfaTickets,
      expiredIdempotencyKeys,
      expiredPrivateFiles,
      agedReadNotifications,
    },
  };
}
