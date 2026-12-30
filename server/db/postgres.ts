import pg from 'pg';
import { IDatabaseAdapter, IdempotencyClaimResult, TransactionQueryFilters } from './types.js';
import { runPostgresMigrations } from './migrations/index.js';
import { buildPostgresSslConfig } from './tls.js';
import { computeBlockMerkleRoot } from '../canonicalHash.js';
import {
  addMoney,
  subtractMoney,
  roundMoney,
  formatMoneyDecimal,
  computeTransactionBalanceDelta,
} from '../core/money.js';
import {
  hashOpaqueToken,
  verifyAndConsumeRecoveryCode,
  encryptSensitiveField,
  decryptSensitiveField,
} from '../security.js';
import {
  User,
  UserProfile,
  FinancialAccount,
  Transaction,
  Budget,
  GoalContributionRecord,
  RecurringOccurrence,
  RecurringOccurrenceSourceType,
  RecurringOccurrenceStatus,
  SavingsGoal,
  Bill,
  Subscription,
  Loan,
  LoanType,
  LoanRateType,
  LoanStatus,
  ReceiptRecord,
  ExchangeRateRecord,
  CategoryFeedbackRecord,
  AnomalyFeedbackRecord,
  AnomalyFeedbackDecision,
  AiActionProposal,
  AiActionProposalStatus,
  TransactionCategory,
  NotificationItem,
  NotificationPreferences,
  AuditEvent,
  UserSession,
  KycRecord,
  ImportBatchRecord,
  ImportBatchStatus,
  BlockchainBlock,
  BlockchainRecord,
  LedgerCheckpoint,
} from '../types.js';

const { Pool } = pg;

function computeAvailableBalance(
  accountType: string,
  currentBalance: number,
  creditLimit?: number
): number {
  if (accountType === 'CREDIT_CARD' && creditLimit !== undefined && creditLimit !== null) {
    return Math.max(0, addMoney(creditLimit, currentBalance));
  }
  return currentBalance;
}

const TRANSACTION_SORT_COLUMNS: Record<string, string> = {
  date: 'date',
  amount: 'amount',
  category: 'category',
  merchant: 'merchant',
  createdAt: 'created_at',
  created_at: 'created_at',
};

export class PostgresAdapter implements IDatabaseAdapter {
  public readonly provider = 'postgresql' as const;
  private pool: pg.Pool | null = null;
  private client: pg.PoolClient | null = null;
  private connectionString: string;
  private initialized: boolean = false;
  private latestMigrationVersion: string = '000';

  constructor(connectionString?: string, client?: pg.PoolClient) {
    this.connectionString = connectionString || process.env.DATABASE_URL || '';
    if (client) {
      this.client = client;
      this.initialized = true;
    }
  }

  public isInitialized(): boolean {
    return this.initialized && (this.pool !== null || this.client !== null);
  }

  public async init(): Promise<void> {
    if (this.initialized) return;

    if (!this.connectionString) {
      throw new Error('[PostgresAdapter] DATABASE_URL is not set.');
    }

    let cleanConnectionString: string;
    try {
      const parsed = new URL(this.connectionString);
      parsed.searchParams.delete('sslmode');
      cleanConnectionString = parsed.toString();
    } catch {
      cleanConnectionString = this.connectionString
        .replace(/[?&]sslmode=[^&]+/g, '')
        .replace(/\?$/, '');
    }

    const isVercel = Boolean(process.env.VERCEL);
    this.pool = new Pool({
      connectionString: cleanConnectionString,
      ssl: buildPostgresSslConfig(this.connectionString),
      max: isVercel ? 3 : 15,
      idleTimeoutMillis: isVercel ? 10000 : 30000,
      connectionTimeoutMillis: 8000,
      allowExitOnIdle: isVercel,
      statement_timeout: 15000,
    });

    this.pool.on('error', (err) => {
      console.error('[PostgresAdapter] Unexpected idle client error:', err.message);
    });

    // Connection retry loop with backoff for transient cold-start network / DNS handshakes
    let client: pg.PoolClient | null = null;
    let lastErr: any = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        client = await this.pool.connect();
        break;
      } catch (err: any) {
        lastErr = err;
        if (attempt === 1) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    }

    if (!client) {
      throw (
        lastErr || new Error('[PostgresAdapter] Failed to establish connection to PostgreSQL pool.')
      );
    }

    try {
      await client.query('SET search_path TO public;');
      await client.query('SELECT 1');
      const { currentVersion } = await runPostgresMigrations(client);
      this.latestMigrationVersion = currentVersion;
      this.initialized = true;
      console.log(
        `[PostgresAdapter] Connected to PostgreSQL (Migration version: ${currentVersion})`
      );
    } finally {
      client.release();
    }
  }

  public async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
    this.initialized = false;
  }

  public async healthCheck(): Promise<{
    status: 'ok' | 'error';
    provider: 'postgresql';
    connected: boolean;
    migrationVersion?: string;
    error?: string;
  }> {
    try {
      const res = await this.query('SELECT 1 as ok');
      return {
        status: res[0]?.ok === 1 ? 'ok' : 'error',
        provider: 'postgresql',
        connected: true,
        migrationVersion: this.latestMigrationVersion,
      };
    } catch (err: any) {
      return {
        status: 'error',
        provider: 'postgresql',
        connected: false,
        error: err.message,
      };
    }
  }

  public async query<T = any>(sql: string, params: any[] = []): Promise<T[]> {
    const executor = this.client || this.pool;
    if (!executor) throw new Error('[PostgresAdapter] Database not initialized');
    const result = await executor.query(sql, params);
    return result.rows as T[];
  }

  public async execute(sql: string, params: any[] = []): Promise<number> {
    const executor = this.client || this.pool;
    if (!executor) throw new Error('[PostgresAdapter] Database not initialized');
    const result = await executor.query(sql, params);
    return result.rowCount || 0;
  }

  public async withTransaction<T>(callback: (client: IDatabaseAdapter) => Promise<T>): Promise<T> {
    if (this.client) {
      return callback(this);
    }
    if (!this.pool) throw new Error('[PostgresAdapter] Database not initialized');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const transactionalAdapter = new PostgresAdapter(this.connectionString, client);
      const result = await callback(transactionalAdapter);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async withTenantContext<T>(
    userId: string,
    callback: (client: IDatabaseAdapter) => Promise<T>
  ): Promise<T> {
    if (!userId) {
      throw new Error('[PostgresAdapter] Tenant userId is required for withTenantContext.');
    }
    return this.withTransaction(async (tx) => {
      await tx.query(`SELECT set_config('app.current_user_id', $1, true);`, [userId]);
      return callback(tx);
    });
  }

  public async getAccountsForUser(userId: string): Promise<FinancialAccount[]> {
    const rows = await this.query(
      `SELECT * FROM accounts WHERE user_id = $1 ORDER BY created_at ASC;`,
      [userId]
    );
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      name: r.name,
      institution: r.institution,
      accountType: r.account_type,
      maskedIdentifier: r.masked_identifier,
      currency: r.currency || 'INR',
      openingBalance: Number(r.opening_balance),
      currentBalance: Number(r.current_balance),
      availableBalance: Number(r.available_balance),
      creditLimit: r.credit_limit !== null ? Number(r.credit_limit) : undefined,
      status: r.status,
      isDemo: Boolean(r.is_demo),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  public async queryTransactionsPaginated(
    userId: string,
    filters: TransactionQueryFilters
  ): Promise<{ transactions: Transaction[]; totalCount: number }> {
    const whereClauses: string[] = ['user_id = $1'];
    const params: unknown[] = [userId];

    const addParam = (val: unknown) => {
      params.push(val);
      return `$${params.length}`;
    };

    if (filters.search && filters.search.trim() !== '') {
      const pattern = `%${filters.search.trim()}%`;
      const p = addParam(pattern);
      whereClauses.push(`(description ILIKE ${p} OR merchant ILIKE ${p} OR category ILIKE ${p})`);
    }
    if (filters.accountId && filters.accountId !== 'ALL') {
      whereClauses.push(`account_id = ${addParam(filters.accountId)}`);
    }
    if (filters.category && filters.category !== 'ALL') {
      whereClauses.push(`LOWER(category) = LOWER(${addParam(filters.category)})`);
    }
    if (filters.type && filters.type !== 'ALL') {
      whereClauses.push(`UPPER(type) = UPPER(${addParam(filters.type)})`);
    }
    if (filters.paymentMethod && filters.paymentMethod !== 'ALL') {
      whereClauses.push(`payment_method = ${addParam(filters.paymentMethod)}`);
    }
    if (filters.startDate) {
      whereClauses.push(`date >= ${addParam(filters.startDate)}`);
    }
    if (filters.endDate) {
      whereClauses.push(`date <= ${addParam(filters.endDate)}`);
    }
    if (filters.minAmount !== undefined && Number.isFinite(filters.minAmount)) {
      whereClauses.push(`amount >= ${addParam(formatMoneyDecimal(filters.minAmount))}`);
    }
    if (filters.maxAmount !== undefined && Number.isFinite(filters.maxAmount)) {
      whereClauses.push(`amount <= ${addParam(formatMoneyDecimal(filters.maxAmount))}`);
    }

    const whereSql = whereClauses.join(' AND ');
    const countRows = await this.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM transactions WHERE ${whereSql};`,
      params
    );
    const totalCount = parseInt(countRows[0]?.count || '0', 10);

    const sortColumn = TRANSACTION_SORT_COLUMNS[filters.sortBy || 'date'] || 'date';
    const sortDirection = filters.sortOrder === 'asc' ? 'ASC' : 'DESC';
    const limitParam = addParam(filters.limit);
    const offsetParam = addParam((filters.page - 1) * filters.limit);

    const rows = await this.query(
      `SELECT * FROM transactions WHERE ${whereSql} ORDER BY ${sortColumn} ${sortDirection}, created_at DESC LIMIT ${limitParam} OFFSET ${offsetParam};`,
      params
    );

    const transactions: Transaction[] = rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      accountId: r.account_id || undefined,
      receiptId: r.receipt_id || undefined,
      billId: r.bill_id || undefined,
      source: r.source || 'MANUAL',
      date: r.date,
      description: r.description,
      cleanDescription: r.clean_description || r.description,
      amount: Number(r.amount),
      type: r.type,
      category: r.category,
      paymentMethod: r.payment_method,
      merchant: r.merchant,
      notes: r.notes || undefined,
      isRecurring: Boolean(r.is_recurring),
      recurringFrequency: r.recurring_frequency || undefined,
      aiConfidence:
        r.ai_confidence !== null && r.ai_confidence !== undefined ? Number(r.ai_confidence) : 95,
      aiPredictedCategory: r.ai_predicted_category || r.category,
      userCorrected: Boolean(r.user_corrected),
      transferGroupId: r.transfer_group_id || undefined,
      transferDirection: r.transfer_direction || undefined,
      counterpartyAccountId: r.counterparty_account_id || undefined,
      adjustmentDirection: r.adjustment_direction || undefined,
      reversedTransactionId: r.reversed_transaction_id || undefined,
      isReversed: Boolean(r.is_reversed),
      importBatchId: r.import_batch_id || undefined,
      originalCurrency: r.original_currency || undefined,
      originalAmount:
        r.original_amount !== null && r.original_amount !== undefined
          ? Number(r.original_amount)
          : undefined,
      exchangeRate:
        r.exchange_rate !== null && r.exchange_rate !== undefined
          ? Number(r.exchange_rate)
          : undefined,
      convertedCurrency: r.converted_currency || undefined,
      blockchainHash: r.blockchain_hash,
      blockNumber: Number(r.block_number),
      blockchainVerified: Boolean(r.blockchain_verified),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));

    return { transactions, totalCount };
  }

  public async getReceiptsForUser(userId: string): Promise<ReceiptRecord[]> {
    const rows = await this.query(
      `SELECT * FROM receipts WHERE user_id = $1 ORDER BY date DESC, created_at DESC;`,
      [userId]
    );
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      merchant: r.merchant,
      date: r.date,
      amount: Number(r.amount),
      tax: Number(r.tax_amount || 0),
      currency: r.currency || 'INR',
      category: r.category,
      paymentMethod: r.payment_method || undefined,
      ocrConfidence: Number(r.ocr_confidence || 0),
      rawText: r.raw_text || undefined,
      ocrText: r.raw_text || undefined,
      items: r.line_items_json ? JSON.parse(r.line_items_json) : [],
      processingStatus: r.processing_status,
      linkedTransactionId: r.linked_transaction_id || undefined,
      privateFileId: r.private_file_id || undefined,
      hasAttachment: Boolean(r.private_file_id),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  public async getNotificationsForUser(userId: string): Promise<NotificationItem[]> {
    const rows = await this.query(
      `SELECT * FROM notifications WHERE user_id = $1 ORDER BY timestamp DESC;`,
      [userId]
    );
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      type: r.type,
      title: r.title,
      message: r.message,
      severity: r.severity || 'INFO',
      isRead: Boolean(r.is_read),
      readAt: r.read_at || undefined,
      relatedRecordId: r.related_record_id || undefined,
      actionUrl: r.action_url || undefined,
      dedupeKey: r.dedupe_key || undefined,
      deliveryChannel: (r.delivery_channel as NotificationItem['deliveryChannel']) || 'IN_APP',
      deliveryStatus: (r.delivery_status as NotificationItem['deliveryStatus']) || 'DELIVERED',
      timestamp: r.timestamp,
    }));
  }

  public async saveReceipt(rcpt: ReceiptRecord): Promise<void> {
    await this.execute(
      `INSERT INTO receipts (id, user_id, merchant, date, amount, tax_amount, currency, category, payment_method, ocr_confidence, raw_text, line_items_json, private_file_id, processing_status, linked_transaction_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
       ON CONFLICT (id) DO UPDATE SET
         merchant = EXCLUDED.merchant, date = EXCLUDED.date, amount = EXCLUDED.amount, tax_amount = EXCLUDED.tax_amount,
         currency = EXCLUDED.currency, category = EXCLUDED.category, payment_method = EXCLUDED.payment_method,
         ocr_confidence = EXCLUDED.ocr_confidence, raw_text = EXCLUDED.raw_text, line_items_json = EXCLUDED.line_items_json,
         private_file_id = EXCLUDED.private_file_id, processing_status = EXCLUDED.processing_status,
         linked_transaction_id = EXCLUDED.linked_transaction_id, updated_at = EXCLUDED.updated_at;`,
      [
        rcpt.id,
        rcpt.userId,
        rcpt.merchant,
        rcpt.date,
        formatMoneyDecimal(rcpt.amount),
        formatMoneyDecimal(rcpt.tax || 0),
        (rcpt.currency || 'INR').toUpperCase(),
        rcpt.category,
        rcpt.paymentMethod || null,
        rcpt.ocrConfidence || 0,
        rcpt.rawText || rcpt.ocrText || null,
        JSON.stringify(rcpt.items || []),
        rcpt.privateFileId || null,
        rcpt.processingStatus || 'UNLINKED',
        rcpt.linkedTransactionId || null,
        rcpt.createdAt,
        rcpt.updatedAt,
      ]
    );
  }

  public async saveNotification(notif: NotificationItem): Promise<void> {
    await this.execute(
      `INSERT INTO notifications (
         id, user_id, type, title, message, severity, is_read, related_record_id, action_url,
         timestamp, dedupe_key, delivery_channel, delivery_status, read_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (id) DO UPDATE SET
         type = EXCLUDED.type, title = EXCLUDED.title, message = EXCLUDED.message, severity = EXCLUDED.severity,
         is_read = EXCLUDED.is_read, related_record_id = EXCLUDED.related_record_id,
         action_url = EXCLUDED.action_url, read_at = EXCLUDED.read_at;`,
      [
        notif.id,
        notif.userId,
        notif.type,
        notif.title,
        notif.message,
        notif.severity || 'INFO',
        notif.isRead ? 1 : 0,
        notif.relatedRecordId || null,
        notif.actionUrl || null,
        notif.timestamp,
        notif.dedupeKey || null,
        notif.deliveryChannel || 'IN_APP',
        notif.deliveryStatus || 'DELIVERED',
        notif.readAt || null,
      ]
    );
  }

  public async saveNotificationIdempotent(notif: NotificationItem): Promise<{
    created: boolean;
    deduplicated: boolean;
    notification: NotificationItem;
  }> {
    if (!notif.dedupeKey) {
      await this.saveNotification(notif);
      return { created: true, deduplicated: false, notification: notif };
    }

    const inserted = await this.query<Record<string, unknown>>(
      `INSERT INTO notifications (
         id, user_id, type, title, message, severity, is_read, related_record_id, action_url,
         timestamp, dedupe_key, delivery_channel, delivery_status, read_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
       RETURNING *;`,
      [
        notif.id,
        notif.userId,
        notif.type,
        notif.title,
        notif.message,
        notif.severity || 'INFO',
        notif.isRead ? 1 : 0,
        notif.relatedRecordId || null,
        notif.actionUrl || null,
        notif.timestamp,
        notif.dedupeKey,
        notif.deliveryChannel || 'IN_APP',
        notif.deliveryStatus || 'DELIVERED',
        notif.readAt || null,
      ]
    );

    if (inserted.length > 0) {
      return { created: true, deduplicated: false, notification: notif };
    }

    const existingRows = await this.query<Record<string, unknown>>(
      `SELECT * FROM notifications WHERE user_id = $1 AND dedupe_key = $2 LIMIT 1;`,
      [notif.userId, notif.dedupeKey]
    );
    const r = existingRows[0];
    if (!r) {
      return { created: false, deduplicated: true, notification: notif };
    }
    return {
      created: false,
      deduplicated: true,
      notification: {
        id: String(r.id),
        userId: String(r.user_id),
        type: String(r.type) as NotificationItem['type'],
        title: String(r.title),
        message: String(r.message),
        severity: String(r.severity || 'INFO'),
        isRead: Boolean(r.is_read),
        readAt: r.read_at ? String(r.read_at) : undefined,
        relatedRecordId: r.related_record_id ? String(r.related_record_id) : undefined,
        actionUrl: r.action_url ? String(r.action_url) : undefined,
        dedupeKey: r.dedupe_key ? String(r.dedupe_key) : undefined,
        deliveryChannel:
          (r.delivery_channel as NotificationItem['deliveryChannel']) || 'IN_APP',
        deliveryStatus:
          (r.delivery_status as NotificationItem['deliveryStatus']) || 'DELIVERED',
        timestamp: String(r.timestamp),
      },
    };
  }

  public async markNotificationRead(
    id: string,
    userId: string,
    isRead: boolean = true
  ): Promise<boolean> {
    const readAt = isRead ? new Date().toISOString() : null;
    const count = await this.execute(
      `UPDATE notifications SET is_read = $1, read_at = $2 WHERE id = $3 AND user_id = $4;`,
      [isRead ? 1 : 0, readAt, id, userId]
    );
    return count > 0;
  }

  public async markAllNotificationsRead(userId: string): Promise<number> {
    return this.execute(
      `UPDATE notifications SET is_read = 1, read_at = $1 WHERE user_id = $2 AND is_read = 0;`,
      [new Date().toISOString(), userId]
    );
  }

  public async getNotificationPreferencesForUser(
    userId: string
  ): Promise<NotificationPreferences | null> {
    const rows = await this.query<Record<string, unknown>>(
      `SELECT * FROM notification_preferences WHERE user_id = $1 LIMIT 1;`,
      [userId]
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      userId: String(r.user_id),
      inAppEnabled: Boolean(r.in_app_enabled),
      budgetAlerts: Boolean(r.budget_alerts),
      billReminders: Boolean(r.bill_reminders),
      anomalyAlerts: Boolean(r.anomaly_alerts),
      subscriptionRenewals: Boolean(r.subscription_renewals),
      securityAlerts: Boolean(r.security_alerts),
      goalMilestones: Boolean(r.goal_milestones),
      emailEnabled: Boolean(r.email_enabled),
      pushEnabled: Boolean(r.push_enabled),
      quietHoursStart: r.quiet_hours_start ? String(r.quiet_hours_start) : undefined,
      quietHoursEnd: r.quiet_hours_end ? String(r.quiet_hours_end) : undefined,
      updatedAt: String(r.updated_at),
    };
  }

  public async saveNotificationPreferences(prefs: NotificationPreferences): Promise<void> {
    await this.execute(
      `INSERT INTO notification_preferences (
         user_id, in_app_enabled, budget_alerts, bill_reminders, anomaly_alerts,
         subscription_renewals, security_alerts, goal_milestones, email_enabled,
         push_enabled, quiet_hours_start, quiet_hours_end, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (user_id) DO UPDATE SET
         in_app_enabled = EXCLUDED.in_app_enabled,
         budget_alerts = EXCLUDED.budget_alerts,
         bill_reminders = EXCLUDED.bill_reminders,
         anomaly_alerts = EXCLUDED.anomaly_alerts,
         subscription_renewals = EXCLUDED.subscription_renewals,
         security_alerts = EXCLUDED.security_alerts,
         goal_milestones = EXCLUDED.goal_milestones,
         email_enabled = EXCLUDED.email_enabled,
         push_enabled = EXCLUDED.push_enabled,
         quiet_hours_start = EXCLUDED.quiet_hours_start,
         quiet_hours_end = EXCLUDED.quiet_hours_end,
         updated_at = EXCLUDED.updated_at;`,
      [
        prefs.userId,
        prefs.inAppEnabled ? 1 : 0,
        prefs.budgetAlerts ? 1 : 0,
        prefs.billReminders ? 1 : 0,
        prefs.anomalyAlerts ? 1 : 0,
        prefs.subscriptionRenewals ? 1 : 0,
        prefs.securityAlerts ? 1 : 0,
        prefs.goalMilestones ? 1 : 0,
        prefs.emailEnabled ? 1 : 0,
        prefs.pushEnabled ? 1 : 0,
        prefs.quietHoursStart || null,
        prefs.quietHoursEnd || null,
        prefs.updatedAt,
      ]
    );
  }

  public async deleteAccountAtomic(
    accountId: string,
    userId: string,
    force: boolean
  ): Promise<{ success: boolean; deletedTransactionsCount: number }> {
    return this.withTransaction(async (tx) => {
      const accRows = await tx.query(
        `SELECT id FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
        [accountId, userId]
      );
      if (accRows.length === 0) {
        throw new Error('ACCOUNT_NOT_FOUND');
      }

      const countRows = await tx.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM transactions WHERE account_id = $1 AND user_id = $2;`,
        [accountId, userId]
      );
      const txCount = parseInt(countRows[0]?.count || '0', 10);

      if (txCount > 0 && !force) {
        throw new Error('ACCOUNT_HAS_DEPENDENT_RECORDS');
      }

      await tx.execute(
        `UPDATE bills SET account_id = NULL WHERE account_id = $1 AND user_id = $2;`,
        [accountId, userId]
      );
      await tx.execute(
        `UPDATE subscriptions SET account_id = NULL WHERE account_id = $1 AND user_id = $2;`,
        [accountId, userId]
      );

      let deletedTransactionsCount = 0;
      if (force && txCount > 0) {
        deletedTransactionsCount = await tx.execute(
          `DELETE FROM transactions WHERE account_id = $1 AND user_id = $2;`,
          [accountId, userId]
        );
      }

      await tx.execute(`DELETE FROM accounts WHERE id = $1 AND user_id = $2;`, [accountId, userId]);
      return { success: true, deletedTransactionsCount };
    });
  }

  public async claimIdempotencyKey(params: {
    userId: string;
    key: string;
    method: string;
    path: string;
    requestHash: string;
    ttlMs?: number;
  }): Promise<IdempotencyClaimResult> {
    const ttlMs = params.ttlMs ?? 24 * 60 * 60 * 1000;
    const expiresAtIso = new Date(Date.now() + ttlMs).toISOString();

    return this.withTransaction(async (tx) => {
      // Remove any expired key before attempting atomic claim
      await tx.execute(
        `DELETE FROM idempotency_keys WHERE user_id = $1 AND idempotency_key = $2 AND expires_at <= CURRENT_TIMESTAMP;`,
        [params.userId, params.key]
      );

      const inserted = await tx.query(
        `INSERT INTO idempotency_keys (user_id, idempotency_key, method, path, request_hash, state, expires_at)
         VALUES ($1, $2, $3, $4, $5, 'IN_PROGRESS', $6::timestamptz)
         ON CONFLICT (user_id, idempotency_key) DO NOTHING
         RETURNING idempotency_key;`,
        [params.userId, params.key, params.method, params.path, params.requestHash, expiresAtIso]
      );

      if (inserted.length > 0) {
        return { status: 'CLAIMED' as const };
      }

      const existingRows = await tx.query(
        `SELECT request_hash, state, status_code, response_body
         FROM idempotency_keys
         WHERE user_id = $1 AND idempotency_key = $2
         LIMIT 1;`,
        [params.userId, params.key]
      );

      if (existingRows.length === 0) {
        return { status: 'IN_PROGRESS' as const };
      }

      const existing = existingRows[0];
      if (existing.request_hash !== params.requestHash) {
        return { status: 'CONFLICT_MISMATCH' as const };
      }
      if (existing.state === 'COMPLETED' && existing.status_code !== null) {
        return {
          status: 'REPLAY' as const,
          statusCode: Number(existing.status_code),
          responseBody: String(existing.response_body || '{}'),
        };
      }
      return { status: 'IN_PROGRESS' as const };
    });
  }

  public async completeIdempotencyKey(params: {
    userId: string;
    key: string;
    statusCode: number;
    responseBody: string;
  }): Promise<void> {
    await this.execute(
      `UPDATE idempotency_keys
       SET state = 'COMPLETED', status_code = $1, response_body = $2
       WHERE user_id = $3 AND idempotency_key = $4;`,
      [params.statusCode, params.responseBody, params.userId, params.key]
    );
  }

  public async releaseIdempotencyKey(userId: string, key: string): Promise<void> {
    await this.execute(
      `DELETE FROM idempotency_keys WHERE user_id = $1 AND idempotency_key = $2 AND state = 'IN_PROGRESS';`,
      [userId, key]
    );
  }

  public async getAccountForUser(
    accountId: string,
    userId: string
  ): Promise<FinancialAccount | null> {
    const rows = await this.query(`SELECT * FROM accounts WHERE id = $1 AND user_id = $2`, [
      accountId,
      userId,
    ]);
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: r.id,
      userId: r.user_id,
      name: r.name,
      institution: r.institution,
      accountType: r.account_type,
      maskedIdentifier: r.masked_identifier,
      currency: r.currency,
      openingBalance: Number(r.opening_balance),
      currentBalance: Number(r.current_balance),
      availableBalance: Number(r.available_balance),
      creditLimit: r.credit_limit !== null ? Number(r.credit_limit) : undefined,
      status: r.status,
      isDemo: Boolean(r.is_demo),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public async getTransactionForUser(
    transactionId: string,
    userId: string
  ): Promise<Transaction | null> {
    const rows = await this.query(`SELECT * FROM transactions WHERE id = $1 AND user_id = $2`, [
      transactionId,
      userId,
    ]);
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: r.id,
      userId: r.user_id,
      accountId: r.account_id || undefined,
      receiptId: r.receipt_id || undefined,
      billId: r.bill_id || undefined,
      source: r.source,
      date: r.date,
      description: r.description,
      cleanDescription: r.clean_description,
      amount: Number(r.amount),
      type: r.type,
      category: r.category,
      paymentMethod: r.payment_method,
      merchant: r.merchant,
      notes: r.notes || undefined,
      isRecurring: Boolean(r.is_recurring),
      recurringFrequency: r.recurring_frequency || undefined,
      aiConfidence:
        r.ai_confidence !== null && r.ai_confidence !== undefined ? Number(r.ai_confidence) : 95,
      aiPredictedCategory: r.ai_predicted_category || undefined,
      userCorrected: Boolean(r.user_corrected),
      transferGroupId: r.transfer_group_id || undefined,
      transferDirection: r.transfer_direction || undefined,
      counterpartyAccountId: r.counterparty_account_id || undefined,
      adjustmentDirection: r.adjustment_direction || undefined,
      reversedTransactionId: r.reversed_transaction_id || undefined,
      isReversed: Boolean(r.is_reversed),
      importBatchId: r.import_batch_id || undefined,
      originalCurrency: r.original_currency || undefined,
      originalAmount:
        r.original_amount !== null && r.original_amount !== undefined
          ? Number(r.original_amount)
          : undefined,
      exchangeRate:
        r.exchange_rate !== null && r.exchange_rate !== undefined
          ? Number(r.exchange_rate)
          : undefined,
      convertedCurrency: r.converted_currency || undefined,
      blockchainHash: r.blockchain_hash,
      blockNumber: Number(r.block_number),
      blockchainVerified: Boolean(r.blockchain_verified),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public async getBillForUser(billId: string, userId: string): Promise<Bill | null> {
    const rows = await this.query(`SELECT * FROM bills WHERE id = $1 AND user_id = $2`, [
      billId,
      userId,
    ]);
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: r.id,
      userId: r.user_id,
      accountId: r.account_id || undefined,
      name: r.name,
      merchant: r.merchant,
      amount: Number(r.amount),
      category: r.category,
      dueDate: r.due_date,
      frequency: r.frequency,
      anchorDay:
        r.anchor_day !== null && r.anchor_day !== undefined ? Number(r.anchor_day) : undefined,
      timezone: r.timezone || 'UTC',
      reminderDaysBefore:
        r.reminder_days_before !== null && r.reminder_days_before !== undefined
          ? Number(r.reminder_days_before)
          : 3,
      autoPaid: Boolean(r.auto_paid),
      status: r.status,
      linkedTransactionId: r.linked_transaction_id || undefined,
      notes: r.notes || undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public async getGoalForUser(goalId: string, userId: string): Promise<SavingsGoal | null> {
    const rows = await this.query(`SELECT * FROM goals WHERE id = $1 AND user_id = $2`, [
      goalId,
      userId,
    ]);
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: r.id,
      userId: r.user_id,
      title: r.title,
      targetAmount: Number(r.target_amount),
      currentAmount: Number(r.current_amount),
      targetDate: r.target_date || undefined,
      monthlyContribution: Number(r.monthly_contribution || 0),
      priority: r.priority,
      category: r.category || undefined,
      linkedAccountId: r.linked_account_id || undefined,
      estimatedCompletionDate: r.estimated_completion_date || undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public async getGoalContributionsForUser(
    goalId: string,
    userId: string
  ): Promise<GoalContributionRecord[]> {
    const rows = await this.query(
      `SELECT id, goal_id, user_id, transaction_id, COALESCE(entry_type, 'CONTRIBUTION') AS entry_type, amount, date, notes, created_at
       FROM goal_contributions
       WHERE goal_id = $1 AND user_id = $2
       ORDER BY date DESC, created_at DESC;`,
      [goalId, userId]
    );
    return rows.map((r) => ({
      id: String(r.id),
      goalId: String(r.goal_id),
      userId: String(r.user_id),
      transactionId: r.transaction_id ? String(r.transaction_id) : undefined,
      entryType:
        String(r.entry_type || 'CONTRIBUTION').toUpperCase() === 'WITHDRAWAL'
          ? 'WITHDRAWAL'
          : 'CONTRIBUTION',
      amount: Number(r.amount),
      date: String(r.date),
      notes: r.notes ? String(r.notes) : undefined,
      createdAt: String(r.created_at),
    }));
  }

  private mapLoanRow(r: any): Loan {
    const defaultStart = r.created_at
      ? String(r.created_at).split('T')[0]
      : new Date().toISOString().split('T')[0];
    return {
      id: r.id,
      userId: r.user_id,
      loanName: r.name,
      lender: r.lender,
      loanType: (r.loan_type || 'PERSONAL_LOAN') as LoanType,
      rateType: (r.rate_type === 'VARIABLE' ? 'VARIABLE' : 'FIXED') as LoanRateType,
      principal: Number(r.principal),
      outstandingBalance: Number(r.outstanding_balance),
      interestRate: Number(r.interest_rate),
      emi: Number(r.emi_amount),
      dueDate: r.due_date,
      startDate: r.start_date || defaultStart,
      maturityDate:
        r.maturity_date || new Date(Date.now() + 5 * 365 * 86400000).toISOString().split('T')[0],
      tenureMonths: Number(r.tenure_months || 60),
      remainingMonths:
        r.remaining_tenure_months !== undefined && r.remaining_tenure_months !== null
          ? Number(r.remaining_tenure_months)
          : Number(r.tenure_months || 60),
      status: r.status as LoanStatus,
      notes: r.notes || undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public async getLoanForUser(loanId: string, userId: string): Promise<Loan | null> {
    const rows = await this.query(`SELECT * FROM loans WHERE id = $1 AND user_id = $2`, [
      loanId,
      userId,
    ]);
    if (rows.length === 0) return null;
    return this.mapLoanRow(rows[0]);
  }

  public async getLoansForUser(userId: string): Promise<Loan[]> {
    const rows = await this.query(
      `SELECT * FROM loans WHERE user_id = $1 ORDER BY created_at DESC;`,
      [userId]
    );
    return rows.map((r) => this.mapLoanRow(r));
  }

  public async getSubscriptionForUser(
    subscriptionId: string,
    userId: string
  ): Promise<Subscription | null> {
    const rows = await this.query(`SELECT * FROM subscriptions WHERE id = $1 AND user_id = $2`, [
      subscriptionId,
      userId,
    ]);
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: r.id,
      userId: r.user_id,
      accountId: r.account_id || undefined,
      name: r.name,
      merchant: r.merchant,
      amount: Number(r.amount),
      frequency: r.frequency,
      anchorDay:
        r.anchor_day !== null && r.anchor_day !== undefined ? Number(r.anchor_day) : undefined,
      timezone: r.timezone || 'UTC',
      reminderDaysBefore:
        r.reminder_days_before !== null && r.reminder_days_before !== undefined
          ? Number(r.reminder_days_before)
          : 3,
      category: r.category,
      nextBillingDate: r.next_renewal_date,
      nextRenewalDate: r.next_renewal_date,
      monthlyCost: Number(r.amount),
      annualCost: r.frequency === 'ANNUAL' ? Number(r.amount) : Number(r.amount) * 12,
      previousAmount: r.previous_amount !== null ? Number(r.previous_amount) : undefined,
      priceChangeDetected: Boolean(r.price_change_detected),
      status: r.status,
      linkedTransactionId: r.linked_transaction_id || undefined,
      notes: r.notes || undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public async getRecurringOccurrencesForUser(userId: string): Promise<RecurringOccurrence[]> {
    const rows = await this.query(
      `SELECT * FROM recurring_occurrences WHERE user_id = $1 ORDER BY scheduled_date ASC, created_at ASC;`,
      [userId]
    );
    return rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      sourceType: String(r.source_type) as RecurringOccurrenceSourceType,
      sourceId: String(r.source_id),
      occurrenceKey: String(r.occurrence_key),
      scheduledDate: String(r.scheduled_date),
      amount: Number(r.amount),
      status: String(r.status) as RecurringOccurrenceStatus,
      linkedTransactionId: r.linked_transaction_id ? String(r.linked_transaction_id) : undefined,
      settledAt: r.settled_at ? String(r.settled_at) : undefined,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  public async upsertRecurringOccurrenceIdempotent(
    occ: RecurringOccurrence
  ): Promise<{ inserted: boolean; occurrence: RecurringOccurrence }> {
    const insRows = await this.query(
      `INSERT INTO recurring_occurrences (id, user_id, source_type, source_id, occurrence_key, scheduled_date, amount, status, linked_transaction_id, settled_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (user_id, occurrence_key) DO NOTHING
       RETURNING *;`,
      [
        occ.id,
        occ.userId,
        occ.sourceType,
        occ.sourceId,
        occ.occurrenceKey,
        occ.scheduledDate,
        formatMoneyDecimal(roundMoney(occ.amount)),
        occ.status,
        occ.linkedTransactionId || null,
        occ.settledAt || null,
        occ.createdAt,
        occ.updatedAt,
      ]
    );

    if (insRows.length > 0) {
      return { inserted: true, occurrence: occ };
    }

    const existingRows = await this.query(
      `SELECT * FROM recurring_occurrences WHERE user_id = $1 AND occurrence_key = $2 LIMIT 1;`,
      [occ.userId, occ.occurrenceKey]
    );
    const r = existingRows[0];
    if (!r) return { inserted: false, occurrence: occ };

    // Refresh overdue/missed/reminder status only if still unpaid & uncancelled
    const curStatus = String(r.status) as RecurringOccurrenceStatus;
    if (
      curStatus !== 'PAID' &&
      curStatus !== 'SKIPPED' &&
      curStatus !== 'CANCELLED' &&
      curStatus !== occ.status
    ) {
      await this.execute(
        `UPDATE recurring_occurrences SET status = $1, amount = $2, updated_at = $3 WHERE id = $4 AND user_id = $5;`,
        [
          occ.status,
          formatMoneyDecimal(roundMoney(occ.amount)),
          new Date().toISOString(),
          String(r.id),
          occ.userId,
        ]
      );
      r.status = occ.status;
      r.amount = occ.amount;
    }

    return {
      inserted: false,
      occurrence: {
        id: String(r.id),
        userId: String(r.user_id),
        sourceType: String(r.source_type) as RecurringOccurrenceSourceType,
        sourceId: String(r.source_id),
        occurrenceKey: String(r.occurrence_key),
        scheduledDate: String(r.scheduled_date),
        amount: Number(r.amount),
        status: String(r.status) as RecurringOccurrenceStatus,
        linkedTransactionId: r.linked_transaction_id ? String(r.linked_transaction_id) : undefined,
        settledAt: r.settled_at ? String(r.settled_at) : undefined,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      },
    };
  }

  public async updateRecurringOccurrenceStatus(
    id: string,
    userId: string,
    status: RecurringOccurrenceStatus,
    linkedTransactionId?: string,
    settledAt?: string
  ): Promise<boolean> {
    const count = await this.execute(
      `UPDATE recurring_occurrences
       SET status = $1, linked_transaction_id = COALESCE($2, linked_transaction_id), settled_at = COALESCE($3, settled_at), updated_at = $4
       WHERE id = $5 AND user_id = $6;`,
      [status, linkedTransactionId || null, settledAt || null, new Date().toISOString(), id, userId]
    );
    return count > 0;
  }

  public async cancelPlannedOccurrencesForSource(
    userId: string,
    sourceType: RecurringOccurrenceSourceType,
    sourceId: string
  ): Promise<number> {
    return this.execute(
      `UPDATE recurring_occurrences
       SET status = 'CANCELLED', updated_at = $1
       WHERE user_id = $2 AND source_type = $3 AND source_id = $4
         AND status IN ('PLANNED', 'REMINDER_SENT', 'OVERDUE', 'MISSED');`,
      [new Date().toISOString(), userId, sourceType, sourceId]
    );
  }

  public async getReceiptForUser(receiptId: string, userId: string): Promise<ReceiptRecord | null> {
    const rows = await this.query(`SELECT * FROM receipts WHERE id = $1 AND user_id = $2`, [
      receiptId,
      userId,
    ]);
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: r.id,
      userId: r.user_id,
      merchant: r.merchant,
      date: r.date,
      amount: Number(r.amount),
      tax: Number(r.tax_amount || 0),
      currency: r.currency,
      category: r.category,
      paymentMethod: r.payment_method || undefined,
      ocrConfidence: Number(r.ocr_confidence || 0),
      rawText: r.raw_text || undefined,
      items: r.line_items_json ? JSON.parse(r.line_items_json) : [],
      processingStatus: r.processing_status,
      linkedTransactionId: r.linked_transaction_id || undefined,
      privateFileId: r.private_file_id || undefined,
      hasAttachment: Boolean(r.private_file_id),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public async getBudgetForUser(budgetId: string, userId: string): Promise<Budget | null> {
    const rows = await this.query(`SELECT * FROM budgets WHERE id = $1 AND user_id = $2;`, [
      budgetId,
      userId,
    ]);
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: r.id,
      userId: r.user_id,
      month: r.month,
      totalBudget: Number(r.total_budget),
      categoryBudgets: r.category_budgets_json ? JSON.parse(r.category_budgets_json) : {},
      rolloverEnabled: Boolean(r.rollover_enabled),
      alertThresholds: r.alert_thresholds_json
        ? JSON.parse(r.alert_thresholds_json)
        : { normal: 70, high: 90, exceeded: 100 },
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private mapKycRow(r: any): KycRecord {
    let ocrExtractedData: KycRecord['ocrExtractedData'] = undefined;
    if (r.ocr_extracted_json) {
      try {
        ocrExtractedData = JSON.parse(decryptSensitiveField(String(r.ocr_extracted_json)));
      } catch {
        ocrExtractedData = undefined;
      }
    }
    return {
      id: r.id,
      userId: r.user_id,
      fullName: r.full_name,
      dateOfBirth: r.date_of_birth ? decryptSensitiveField(String(r.date_of_birth)) : '',
      address: r.address ? decryptSensitiveField(String(r.address)) : '',
      country: r.country || 'India',
      documentType: r.document_type,
      documentNumber: r.document_number ? decryptSensitiveField(String(r.document_number)) : '',
      maskedDocumentNumber: r.masked_document_number,
      status: r.status,
      privateFileId: r.private_file_id || undefined,
      hasDocumentFile: Boolean(r.private_file_id),
      isSimulatedDemo: true,
      ocrExtractedData,
      reviewerNotes: r.reviewer_notes || undefined,
      submittedAt: r.submitted_at || undefined,
      verifiedAt: r.verified_at || undefined,
      rejectionReason: r.rejection_reason || undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public async getKycRecordForUser(userId: string): Promise<KycRecord | null> {
    const rows = await this.query(`SELECT * FROM kyc_records WHERE user_id = $1;`, [userId]);
    if (rows.length === 0) return null;
    return this.mapKycRow(rows[0]);
  }

  public async saveAccount(acc: FinancialAccount): Promise<void> {
    await this.execute(
      `INSERT INTO accounts (id, user_id, name, institution, account_type, masked_identifier, currency, opening_balance, current_balance, available_balance, credit_limit, status, is_demo, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, institution = EXCLUDED.institution, account_type = EXCLUDED.account_type,
         masked_identifier = EXCLUDED.masked_identifier, currency = EXCLUDED.currency,
         opening_balance = EXCLUDED.opening_balance, current_balance = EXCLUDED.current_balance,
         available_balance = EXCLUDED.available_balance, credit_limit = EXCLUDED.credit_limit,
         status = EXCLUDED.status, updated_at = EXCLUDED.updated_at;`,
      [
        acc.id,
        acc.userId,
        acc.name,
        acc.institution,
        acc.accountType,
        acc.maskedIdentifier,
        acc.currency || 'INR',
        acc.openingBalance,
        acc.currentBalance,
        acc.availableBalance,
        acc.creditLimit || null,
        acc.status,
        acc.isDemo ? 1 : 0,
        acc.createdAt,
        acc.updatedAt,
      ]
    );
  }

  public async updateAccount(
    acc: Partial<FinancialAccount> & { id: string; userId: string }
  ): Promise<void> {
    const existing = await this.getAccountForUser(acc.id, acc.userId);
    if (!existing) throw new Error('Account not found');
    const merged = { ...existing, ...acc, updatedAt: new Date().toISOString() };
    await this.saveAccount(merged);
  }

  public async getAccountTransactionsCount(accountId: string, userId: string): Promise<number> {
    const rows = await this.query(
      `SELECT COUNT(*) as count FROM transactions WHERE account_id = $1 AND user_id = $2;`,
      [accountId, userId]
    );
    return Number(rows[0]?.count || 0);
  }

  public async saveBudget(b: Budget): Promise<void> {
    await this.execute(
      `INSERT INTO budgets (id, user_id, month, total_budget, category_budgets_json, rollover_enabled, alert_thresholds_json, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (id) DO UPDATE SET
         month = EXCLUDED.month, total_budget = EXCLUDED.total_budget,
         category_budgets_json = EXCLUDED.category_budgets_json, rollover_enabled = EXCLUDED.rollover_enabled,
         alert_thresholds_json = EXCLUDED.alert_thresholds_json, updated_at = EXCLUDED.updated_at;`,
      [
        b.id,
        b.userId,
        b.month,
        b.totalBudget,
        JSON.stringify(b.categoryBudgets || {}),
        b.rolloverEnabled ? 1 : 0,
        JSON.stringify(b.alertThresholds || { normal: 70, high: 90, exceeded: 100 }),
        b.createdAt,
        b.updatedAt,
      ]
    );
  }

  public async updateBudget(b: Partial<Budget> & { id: string; userId: string }): Promise<void> {
    const existing = await this.getBudgetForUser(b.id, b.userId);
    if (!existing) throw new Error('Budget not found');
    const merged = { ...existing, ...b, updatedAt: new Date().toISOString() };
    await this.saveBudget(merged);
  }

  public async saveGoal(g: SavingsGoal): Promise<void> {
    await this.execute(
      `INSERT INTO goals (id, user_id, title, target_amount, current_amount, target_date, monthly_contribution, priority, category, linked_account_id, estimated_completion_date, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title, target_amount = EXCLUDED.target_amount, current_amount = EXCLUDED.current_amount,
         target_date = EXCLUDED.target_date, monthly_contribution = EXCLUDED.monthly_contribution,
         priority = EXCLUDED.priority, category = EXCLUDED.category, linked_account_id = EXCLUDED.linked_account_id,
         estimated_completion_date = EXCLUDED.estimated_completion_date, updated_at = EXCLUDED.updated_at;`,
      [
        g.id,
        g.userId,
        g.title,
        g.targetAmount,
        g.currentAmount,
        g.targetDate || null,
        g.monthlyContribution || 0,
        g.priority || 'MEDIUM',
        g.category || null,
        g.linkedAccountId || null,
        g.estimatedCompletionDate || null,
        g.createdAt,
        g.updatedAt,
      ]
    );
  }

  public async updateGoal(g: Partial<SavingsGoal> & { id: string; userId: string }): Promise<void> {
    const existing = await this.getGoalForUser(g.id, g.userId);
    if (!existing) throw new Error('Goal not found');
    const merged = { ...existing, ...g, updatedAt: new Date().toISOString() };
    await this.saveGoal(merged);
  }

  public async saveBill(b: Bill): Promise<void> {
    await this.execute(
      `INSERT INTO bills (id, user_id, account_id, name, merchant, amount, category, due_date, frequency, anchor_day, timezone, reminder_days_before, auto_paid, status, linked_transaction_id, notes, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
       ON CONFLICT (id) DO UPDATE SET
         account_id = EXCLUDED.account_id, name = EXCLUDED.name, merchant = EXCLUDED.merchant,
         amount = EXCLUDED.amount, category = EXCLUDED.category, due_date = EXCLUDED.due_date,
         frequency = EXCLUDED.frequency, anchor_day = EXCLUDED.anchor_day, timezone = EXCLUDED.timezone,
         reminder_days_before = EXCLUDED.reminder_days_before, auto_paid = EXCLUDED.auto_paid,
         status = EXCLUDED.status, linked_transaction_id = EXCLUDED.linked_transaction_id,
         notes = EXCLUDED.notes, updated_at = EXCLUDED.updated_at;`,
      [
        b.id,
        b.userId,
        b.accountId || null,
        b.name,
        b.merchant,
        b.amount,
        b.category,
        b.dueDate,
        b.frequency || 'MONTHLY',
        b.anchorDay ?? null,
        b.timezone || 'UTC',
        b.reminderDaysBefore ?? 3,
        b.autoPaid ? 1 : 0,
        b.status,
        b.linkedTransactionId || null,
        b.notes || null,
        b.createdAt,
        b.updatedAt,
      ]
    );
  }

  public async updateBill(b: Partial<Bill> & { id: string; userId: string }): Promise<void> {
    const existing = await this.getBillForUser(b.id, b.userId);
    if (!existing) throw new Error('Bill not found');
    const merged = { ...existing, ...b, updatedAt: new Date().toISOString() };
    await this.saveBill(merged);
  }

  public async saveSubscription(s: Subscription): Promise<void> {
    await this.execute(
      `INSERT INTO subscriptions (id, user_id, account_id, name, merchant, amount, frequency, anchor_day, timezone, reminder_days_before, category, next_renewal_date, previous_amount, price_change_detected, status, linked_transaction_id, notes, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       ON CONFLICT (id) DO UPDATE SET
         account_id = EXCLUDED.account_id, name = EXCLUDED.name, merchant = EXCLUDED.merchant,
         amount = EXCLUDED.amount, frequency = EXCLUDED.frequency, anchor_day = EXCLUDED.anchor_day,
         timezone = EXCLUDED.timezone, reminder_days_before = EXCLUDED.reminder_days_before,
         category = EXCLUDED.category, next_renewal_date = EXCLUDED.next_renewal_date,
         previous_amount = EXCLUDED.previous_amount, price_change_detected = EXCLUDED.price_change_detected,
         status = EXCLUDED.status, linked_transaction_id = EXCLUDED.linked_transaction_id,
         notes = EXCLUDED.notes, updated_at = EXCLUDED.updated_at;`,
      [
        s.id,
        s.userId,
        s.accountId || null,
        s.name,
        s.merchant,
        s.amount,
        s.frequency || 'MONTHLY',
        s.anchorDay ?? null,
        s.timezone || 'UTC',
        s.reminderDaysBefore ?? 3,
        s.category || 'Subscriptions',
        s.nextBillingDate || s.nextRenewalDate || '',
        s.previousAmount || null,
        s.priceChangeDetected ? 1 : 0,
        s.status,
        s.linkedTransactionId || null,
        s.notes || null,
        s.createdAt,
        s.updatedAt,
      ]
    );
  }

  public async updateSubscription(
    s: Partial<Subscription> & { id: string; userId: string }
  ): Promise<void> {
    const existing = await this.getSubscriptionForUser(s.id, s.userId);
    if (!existing) throw new Error('Subscription not found');
    const merged = { ...existing, ...s, updatedAt: new Date().toISOString() };
    await this.saveSubscription(merged);
  }

  public async saveLoan(l: Loan): Promise<void> {
    await this.execute(
      `INSERT INTO loans (id, user_id, name, lender, loan_type, rate_type, principal, outstanding_balance, interest_rate, emi_amount, due_date, start_date, maturity_date, tenure_months, remaining_tenure_months, status, notes, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, lender = EXCLUDED.lender, loan_type = EXCLUDED.loan_type, rate_type = EXCLUDED.rate_type,
         principal = EXCLUDED.principal, outstanding_balance = EXCLUDED.outstanding_balance, interest_rate = EXCLUDED.interest_rate,
         emi_amount = EXCLUDED.emi_amount, due_date = EXCLUDED.due_date, start_date = EXCLUDED.start_date,
         maturity_date = EXCLUDED.maturity_date, tenure_months = EXCLUDED.tenure_months,
         remaining_tenure_months = EXCLUDED.remaining_tenure_months, status = EXCLUDED.status,
         notes = EXCLUDED.notes, updated_at = EXCLUDED.updated_at;`,
      [
        l.id,
        l.userId,
        l.loanName,
        l.lender,
        l.loanType || 'PERSONAL_LOAN',
        l.rateType === 'VARIABLE' ? 'VARIABLE' : 'FIXED',
        formatMoneyDecimal(l.principal),
        formatMoneyDecimal(l.outstandingBalance),
        l.interestRate,
        formatMoneyDecimal(l.emi),
        l.dueDate,
        l.startDate || null,
        l.maturityDate || null,
        l.tenureMonths || 60,
        l.remainingMonths ?? l.tenureMonths ?? 60,
        l.status,
        l.notes || null,
        l.createdAt,
        l.updatedAt,
      ]
    );
  }

  public async updateLoan(l: Partial<Loan> & { id: string; userId: string }): Promise<void> {
    const existing = await this.getLoanForUser(l.id, l.userId);
    if (!existing) throw new Error('Loan not found');
    const merged = { ...existing, ...l, updatedAt: new Date().toISOString() };
    await this.saveLoan(merged);
  }

  public async saveKycRecord(k: KycRecord): Promise<void> {
    const encDob = k.dateOfBirth ? encryptSensitiveField(k.dateOfBirth) : null;
    const encAddress = k.address ? encryptSensitiveField(k.address) : null;
    const encDocNum = k.documentNumber
      ? encryptSensitiveField(k.documentNumber)
      : encryptSensitiveField(k.maskedDocumentNumber);
    const encOcr = k.ocrExtractedData
      ? encryptSensitiveField(JSON.stringify(k.ocrExtractedData))
      : null;

    await this.execute(
      `INSERT INTO kyc_records (id, user_id, full_name, date_of_birth, address, country, document_type, document_number, masked_document_number, status, document_image_uri, private_file_id, ocr_extracted_json, reviewer_notes, submitted_at, verified_at, rejection_reason, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       ON CONFLICT (user_id) DO UPDATE SET
         full_name = EXCLUDED.full_name, date_of_birth = EXCLUDED.date_of_birth, address = EXCLUDED.address,
         country = EXCLUDED.country, document_type = EXCLUDED.document_type, document_number = EXCLUDED.document_number,
         masked_document_number = EXCLUDED.masked_document_number, status = EXCLUDED.status,
         document_image_uri = EXCLUDED.document_image_uri, private_file_id = EXCLUDED.private_file_id,
         ocr_extracted_json = EXCLUDED.ocr_extracted_json,
         reviewer_notes = EXCLUDED.reviewer_notes, submitted_at = EXCLUDED.submitted_at,
         verified_at = EXCLUDED.verified_at, rejection_reason = EXCLUDED.rejection_reason, updated_at = EXCLUDED.updated_at;`,
      [
        k.id,
        k.userId,
        k.fullName,
        encDob,
        encAddress,
        k.country || 'India',
        k.documentType,
        encDocNum,
        k.maskedDocumentNumber,
        k.status,
        null,
        k.privateFileId || null,
        encOcr,
        k.reviewerNotes || null,
        k.submittedAt || null,
        k.verifiedAt || null,
        k.rejectionReason || null,
        k.createdAt,
        k.updatedAt,
      ]
    );
  }

  public async updateKycRecord(
    k: Partial<KycRecord> & { id: string; userId: string }
  ): Promise<void> {
    const existing = await this.getKycRecordForUser(k.userId);
    if (!existing) throw new Error('KYC record not found');
    const merged = { ...existing, ...k, updatedAt: new Date().toISOString() };
    await this.saveKycRecord(merged);
  }

  public async createTransactionAtomic(data: {
    transaction: Transaction;
    account?: FinancialAccount;
    newBalance?: number;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{
    success: boolean;
    transaction: Transaction;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
  }> {
    return this.withTransaction(async (tx) => {
      const t = data.transaction;
      const exactAmount = roundMoney(t.amount, 'Transaction amount');
      t.amount = exactAmount;
      const targetAccountId = t.accountId || data.account?.id || null;

      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;

      if (targetAccountId) {
        const accRows = await tx.query(
          `SELECT current_balance, available_balance, account_type, credit_limit
           FROM accounts
           WHERE id = $1 AND user_id = $2
           FOR UPDATE;`,
          [targetAccountId, t.userId]
        );
        if (accRows.length === 0) {
          throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        }
        const accRow = accRows[0];
        const delta = computeTransactionBalanceDelta(t.type, exactAmount, {
          transferDirection: t.transferDirection,
          adjustmentDirection: t.adjustmentDirection,
        });
        updatedBalance = addMoney(Number(accRow.current_balance), delta);
        updatedAvailableBalance = computeAvailableBalance(
          String(accRow.account_type),
          updatedBalance,
          accRow.credit_limit !== null ? Number(accRow.credit_limit) : undefined
        );

        await tx.execute(
          `UPDATE accounts
           SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
           WHERE id = $4 AND user_id = $5;`,
          [
            formatMoneyDecimal(updatedBalance),
            formatMoneyDecimal(updatedAvailableBalance),
            new Date().toISOString(),
            targetAccountId,
            t.userId,
          ]
        );
      }

      await tx.execute(
        `INSERT INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, transfer_group_id, transfer_direction, counterparty_account_id, adjustment_direction, reversed_transaction_id, is_reversed, original_currency, original_amount, exchange_rate, converted_currency, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35);`,
        [
          t.id,
          t.userId,
          targetAccountId,
          t.receiptId || null,
          t.billId || null,
          t.source || 'MANUAL',
          t.date,
          t.description,
          t.cleanDescription || t.description,
          formatMoneyDecimal(exactAmount),
          t.type,
          t.category,
          t.paymentMethod,
          t.merchant,
          t.notes || null,
          t.isRecurring ? 1 : 0,
          t.recurringFrequency || null,
          t.aiConfidence || 95,
          t.aiPredictedCategory || t.category,
          t.userCorrected ? 1 : 0,
          t.transferGroupId || null,
          t.transferDirection || null,
          t.counterpartyAccountId || null,
          t.adjustmentDirection || null,
          t.reversedTransactionId || null,
          t.isReversed ? 1 : 0,
          t.originalCurrency ? t.originalCurrency.toUpperCase() : null,
          t.originalAmount !== undefined && t.originalAmount !== null
            ? formatMoneyDecimal(t.originalAmount, 'Original transaction amount')
            : null,
          t.exchangeRate !== undefined && t.exchangeRate !== null
            ? Number(t.exchangeRate).toFixed(8)
            : null,
          t.convertedCurrency ? t.convertedCurrency.toUpperCase() : null,
          t.blockchainHash,
          t.blockNumber || 0,
          t.blockchainVerified ? 1 : 0,
          t.createdAt,
          t.updatedAt,
        ]
      );

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
          [
            a.id,
            a.userId,
            a.eventType,
            a.description,
            a.ipAddress,
            a.blockchainTxId || null,
            null,
            a.timestamp,
          ]
        );
      }

      if (data.ledgerRecord) {
        await tx.saveBlockchainRecord(data.ledgerRecord);
      }

      return {
        success: true,
        transaction: t,
        updatedBalance,
        updatedAvailableBalance,
      };
    });
  }

  public async updateTransactionAtomic(data: {
    transaction: Transaction;
    account?: FinancialAccount;
    newBalance?: number;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{
    success: boolean;
    transaction: Transaction;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
    updatedOldBalance?: number;
  }> {
    return this.withTransaction(async (tx) => {
      const t = data.transaction;
      const exactAmount = roundMoney(t.amount, 'Transaction amount');
      t.amount = exactAmount;

      const existingRows = await tx.query(
        `SELECT amount, type, account_id, transfer_direction, adjustment_direction FROM transactions WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
        [t.id, t.userId]
      );
      if (existingRows.length === 0) {
        throw new Error('TRANSACTION_NOT_FOUND');
      }
      const prevTx = existingRows[0];
      const oldAccountId: string | null = prevTx.account_id || null;
      const newAccountId: string | null = t.accountId || data.account?.id || null;

      const oldDelta = computeTransactionBalanceDelta(String(prevTx.type), Number(prevTx.amount), {
        transferDirection: prevTx.transfer_direction,
        adjustmentDirection: prevTx.adjustment_direction,
      });
      const newDelta = computeTransactionBalanceDelta(t.type, exactAmount, {
        transferDirection: t.transferDirection,
        adjustmentDirection: t.adjustmentDirection,
      });

      // Lock involved account rows in deterministic ascending order to avoid deadlocks
      const accountIdsToLock = Array.from(
        new Set([oldAccountId, newAccountId].filter((id): id is string => Boolean(id)))
      ).sort();

      const lockedAccounts = new Map<
        string,
        { currentBalance: number; accountType: string; creditLimit?: number }
      >();

      for (const accId of accountIdsToLock) {
        const rows = await tx.query(
          `SELECT id, current_balance, account_type, credit_limit
           FROM accounts
           WHERE id = $1 AND user_id = $2
           FOR UPDATE;`,
          [accId, t.userId]
        );
        if (rows.length === 0) {
          throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        }
        lockedAccounts.set(accId, {
          currentBalance: Number(rows[0].current_balance),
          accountType: String(rows[0].account_type),
          creditLimit: rows[0].credit_limit !== null ? Number(rows[0].credit_limit) : undefined,
        });
      }

      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;
      let updatedOldBalance: number | undefined;
      const nowIso = new Date().toISOString();

      if (oldAccountId && oldAccountId === newAccountId) {
        const acc = lockedAccounts.get(oldAccountId)!;
        const netDelta = subtractMoney(newDelta, oldDelta);
        updatedBalance = addMoney(acc.currentBalance, netDelta);
        updatedAvailableBalance = computeAvailableBalance(
          acc.accountType,
          updatedBalance,
          acc.creditLimit
        );
        await tx.execute(
          `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
           WHERE id = $4 AND user_id = $5;`,
          [
            formatMoneyDecimal(updatedBalance),
            formatMoneyDecimal(updatedAvailableBalance),
            nowIso,
            oldAccountId,
            t.userId,
          ]
        );
      } else {
        if (oldAccountId) {
          const oldAcc = lockedAccounts.get(oldAccountId)!;
          updatedOldBalance = subtractMoney(oldAcc.currentBalance, oldDelta);
          const oldAvail = computeAvailableBalance(
            oldAcc.accountType,
            updatedOldBalance,
            oldAcc.creditLimit
          );
          await tx.execute(
            `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
             WHERE id = $4 AND user_id = $5;`,
            [
              formatMoneyDecimal(updatedOldBalance),
              formatMoneyDecimal(oldAvail),
              nowIso,
              oldAccountId,
              t.userId,
            ]
          );
        }
        if (newAccountId) {
          const newAcc = lockedAccounts.get(newAccountId)!;
          updatedBalance = addMoney(newAcc.currentBalance, newDelta);
          updatedAvailableBalance = computeAvailableBalance(
            newAcc.accountType,
            updatedBalance,
            newAcc.creditLimit
          );
          await tx.execute(
            `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
             WHERE id = $4 AND user_id = $5;`,
            [
              formatMoneyDecimal(updatedBalance),
              formatMoneyDecimal(updatedAvailableBalance),
              nowIso,
              newAccountId,
              t.userId,
            ]
          );
        }
      }

      await tx.execute(
        `UPDATE transactions SET account_id = $1, receipt_id = $2, date = $3, description = $4, clean_description = $5, amount = $6, type = $7, category = $8, payment_method = $9, merchant = $10, notes = $11, is_recurring = $12, recurring_frequency = $13, ai_confidence = $14, ai_predicted_category = $15, user_corrected = $16, adjustment_direction = $17, blockchain_hash = $18, block_number = $19, blockchain_verified = $20, updated_at = $21
         WHERE id = $22 AND user_id = $23;`,
        [
          newAccountId,
          t.receiptId || null,
          t.date,
          t.description,
          t.cleanDescription || t.description,
          formatMoneyDecimal(exactAmount),
          t.type,
          t.category,
          t.paymentMethod,
          t.merchant,
          t.notes || null,
          t.isRecurring ? 1 : 0,
          t.recurringFrequency || null,
          t.aiConfidence || 95,
          t.aiPredictedCategory || t.category,
          t.userCorrected ? 1 : 0,
          t.adjustmentDirection || null,
          t.blockchainHash,
          t.blockNumber || 0,
          t.blockchainVerified ? 1 : 0,
          t.updatedAt,
          t.id,
          t.userId,
        ]
      );

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
          [
            a.id,
            a.userId,
            a.eventType,
            a.description,
            a.ipAddress,
            a.blockchainTxId || null,
            null,
            a.timestamp,
          ]
        );
      }

      if (data.ledgerRecord) {
        await tx.saveBlockchainRecord(data.ledgerRecord);
      }

      return {
        success: true,
        transaction: t,
        updatedBalance,
        updatedAvailableBalance,
        updatedOldBalance,
      };
    });
  }

  public async deleteTransactionAtomic(data: {
    transactionId: string;
    userId: string;
    account?: FinancialAccount;
    revertedBalance?: number;
    auditEvent?: AuditEvent;
  }): Promise<{
    success: boolean;
    revertedBalance?: number;
    revertedAvailableBalance?: number;
    deletedTransactionIds?: string[];
    updatedAccounts?: Array<{
      accountId: string;
      currentBalance: number;
      availableBalance: number;
    }>;
  }> {
    return this.withTransaction(async (tx) => {
      const txRows = await tx.query(
        `SELECT id, amount, type, account_id, transfer_group_id, transfer_direction, adjustment_direction
         FROM transactions WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
        [data.transactionId, data.userId]
      );
      if (txRows.length === 0) {
        return { success: false };
      }

      const primaryTx = txRows[0];
      const rowsToDelete = primaryTx.transfer_group_id
        ? await tx.query(
            `SELECT id, amount, type, account_id, transfer_group_id, transfer_direction, adjustment_direction
             FROM transactions
             WHERE transfer_group_id = $1 AND user_id = $2
             ORDER BY id ASC
             FOR UPDATE;`,
            [primaryTx.transfer_group_id, data.userId]
          )
        : [primaryTx];

      const accountIdsToLock = Array.from(
        new Set(
          rowsToDelete
            .map((r) => (r.account_id ? String(r.account_id) : null))
            .filter((id): id is string => Boolean(id))
        )
      ).sort();

      const nowIso = new Date().toISOString();
      const updatedAccounts: Array<{
        accountId: string;
        currentBalance: number;
        availableBalance: number;
      }> = [];
      let revertedBalance: number | undefined;
      let revertedAvailableBalance: number | undefined;

      for (const accId of accountIdsToLock) {
        const accRows = await tx.query(
          `SELECT current_balance, account_type, credit_limit FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
          [accId, data.userId]
        );
        if (accRows.length === 0) continue;
        const accRow = accRows[0];
        let nextBal = Number(accRow.current_balance);
        for (const r of rowsToDelete) {
          if (r.account_id !== accId) continue;
          const appliedDelta = computeTransactionBalanceDelta(String(r.type), Number(r.amount), {
            transferDirection: r.transfer_direction,
            adjustmentDirection: r.adjustment_direction,
          });
          nextBal = subtractMoney(nextBal, appliedDelta);
        }
        const nextAvail = computeAvailableBalance(
          String(accRow.account_type),
          nextBal,
          accRow.credit_limit !== null ? Number(accRow.credit_limit) : undefined
        );
        await tx.execute(
          `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
           WHERE id = $4 AND user_id = $5;`,
          [formatMoneyDecimal(nextBal), formatMoneyDecimal(nextAvail), nowIso, accId, data.userId]
        );
        updatedAccounts.push({
          accountId: accId,
          currentBalance: nextBal,
          availableBalance: nextAvail,
        });
        if (accId === primaryTx.account_id) {
          revertedBalance = nextBal;
          revertedAvailableBalance = nextAvail;
        }
      }

      const deletedTransactionIds: string[] = [];
      for (const r of rowsToDelete) {
        await tx.execute(`DELETE FROM transactions WHERE id = $1 AND user_id = $2;`, [
          r.id,
          data.userId,
        ]);
        deletedTransactionIds.push(String(r.id));
      }

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
          [
            a.id,
            a.userId,
            a.eventType,
            a.description,
            a.ipAddress,
            a.blockchainTxId || null,
            null,
            a.timestamp,
          ]
        );
      }

      return {
        success: true,
        revertedBalance,
        revertedAvailableBalance,
        deletedTransactionIds,
        updatedAccounts,
      };
    });
  }

  public async createTransferAtomic(data: {
    userId: string;
    fromAccountId: string;
    toAccountId: string;
    amount: number;
    outgoingTransaction: Transaction;
    incomingTransaction: Transaction;
    auditEvent?: AuditEvent;
    ledgerRecords?: BlockchainRecord[];
  }): Promise<{
    success: boolean;
    outgoingTransaction: Transaction;
    incomingTransaction: Transaction;
    fromAccountBalance: number;
    fromAccountAvailableBalance: number;
    toAccountBalance: number;
    toAccountAvailableBalance: number;
  }> {
    return this.withTransaction(async (tx) => {
      if (data.fromAccountId === data.toAccountId) {
        throw new Error('SAME_ACCOUNT_TRANSFER');
      }
      const exactAmount = roundMoney(data.amount, 'Transfer amount');
      const sortedIds = [data.fromAccountId, data.toAccountId].sort();
      const locked = new Map<
        string,
        {
          currentBalance: number;
          accountType: string;
          creditLimit?: number;
          currency: string;
          status: string;
        }
      >();

      for (const accId of sortedIds) {
        const rows = await tx.query(
          `SELECT id, current_balance, account_type, credit_limit, currency, status
           FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
          [accId, data.userId]
        );
        if (rows.length === 0) {
          throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        }
        const row = rows[0];
        if (String(row.status) === 'CLOSED') {
          throw new Error('ACCOUNT_ARCHIVED');
        }
        locked.set(accId, {
          currentBalance: Number(row.current_balance),
          accountType: String(row.account_type),
          creditLimit: row.credit_limit !== null ? Number(row.credit_limit) : undefined,
          currency: String(row.currency || 'INR'),
          status: String(row.status),
        });
      }

      const fromAcc = locked.get(data.fromAccountId)!;
      const toAcc = locked.get(data.toAccountId)!;
      if (fromAcc.currency !== toAcc.currency) {
        throw new Error('CURRENCY_MISMATCH');
      }

      const fromNewBal = subtractMoney(fromAcc.currentBalance, exactAmount);
      const fromNewAvail = computeAvailableBalance(
        fromAcc.accountType,
        fromNewBal,
        fromAcc.creditLimit
      );
      const toNewBal = addMoney(toAcc.currentBalance, exactAmount);
      const toNewAvail = computeAvailableBalance(toAcc.accountType, toNewBal, toAcc.creditLimit);
      const nowIso = new Date().toISOString();

      await tx.execute(
        `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
         WHERE id = $4 AND user_id = $5;`,
        [
          formatMoneyDecimal(fromNewBal),
          formatMoneyDecimal(fromNewAvail),
          nowIso,
          data.fromAccountId,
          data.userId,
        ]
      );

      await tx.execute(
        `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
         WHERE id = $4 AND user_id = $5;`,
        [
          formatMoneyDecimal(toNewBal),
          formatMoneyDecimal(toNewAvail),
          nowIso,
          data.toAccountId,
          data.userId,
        ]
      );

      for (const leg of [data.outgoingTransaction, data.incomingTransaction]) {
        leg.amount = exactAmount;
        await tx.execute(
          `INSERT INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, transfer_group_id, transfer_direction, counterparty_account_id, adjustment_direction, reversed_transaction_id, is_reversed, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31);`,
          [
            leg.id,
            leg.userId,
            leg.accountId || null,
            leg.receiptId || null,
            leg.billId || null,
            leg.source || 'MANUAL',
            leg.date,
            leg.description,
            leg.cleanDescription || leg.description,
            formatMoneyDecimal(exactAmount),
            leg.type,
            leg.category,
            leg.paymentMethod,
            leg.merchant,
            leg.notes || null,
            0,
            null,
            100,
            leg.category,
            0,
            leg.transferGroupId || null,
            leg.transferDirection || null,
            leg.counterpartyAccountId || null,
            null,
            leg.reversedTransactionId || null,
            0,
            leg.blockchainHash,
            leg.blockNumber || 0,
            leg.blockchainVerified ? 1 : 0,
            leg.createdAt,
            leg.updatedAt,
          ]
        );
      }

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
          [
            a.id,
            a.userId,
            a.eventType,
            a.description,
            a.ipAddress,
            a.blockchainTxId || null,
            null,
            a.timestamp,
          ]
        );
      }

      if (data.ledgerRecords) {
        for (const rec of data.ledgerRecords) {
          await tx.saveBlockchainRecord(rec);
        }
      }

      return {
        success: true,
        outgoingTransaction: data.outgoingTransaction,
        incomingTransaction: data.incomingTransaction,
        fromAccountBalance: fromNewBal,
        fromAccountAvailableBalance: fromNewAvail,
        toAccountBalance: toNewBal,
        toAccountAvailableBalance: toNewAvail,
      };
    });
  }

  public async reverseTransactionAtomic(data: {
    userId: string;
    originalTransactionIds: string[];
    reversalTransactions: Transaction[];
    auditEvent?: AuditEvent;
    ledgerRecords?: BlockchainRecord[];
  }): Promise<{
    success: boolean;
    reversalTransactions: Transaction[];
    updatedAccounts: Array<{
      accountId: string;
      currentBalance: number;
      availableBalance: number;
    }>;
  }> {
    return this.withTransaction(async (tx) => {
      const sortedOrigIds = [...data.originalTransactionIds].sort();
      for (const origId of sortedOrigIds) {
        const origRows = await tx.query(
          `SELECT id, is_reversed FROM transactions WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
          [origId, data.userId]
        );
        if (origRows.length === 0) {
          throw new Error('TRANSACTION_NOT_FOUND');
        }
        if (Number(origRows[0].is_reversed) === 1) {
          throw new Error('ALREADY_REVERSED');
        }
      }

      const accountIdsToLock = Array.from(
        new Set(
          data.reversalTransactions
            .map((t) => t.accountId)
            .filter((id): id is string => Boolean(id))
        )
      ).sort();

      const nowIso = new Date().toISOString();
      const updatedAccounts: Array<{
        accountId: string;
        currentBalance: number;
        availableBalance: number;
      }> = [];

      for (const accId of accountIdsToLock) {
        const accRows = await tx.query(
          `SELECT current_balance, account_type, credit_limit, status
           FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
          [accId, data.userId]
        );
        if (accRows.length === 0) {
          throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        }
        if (String(accRows[0].status) === 'CLOSED') {
          throw new Error('ACCOUNT_ARCHIVED');
        }
        let nextBal = Number(accRows[0].current_balance);
        for (const revTx of data.reversalTransactions) {
          if (revTx.accountId !== accId) continue;
          const exactAmount = roundMoney(revTx.amount, 'Reversal amount');
          const delta = computeTransactionBalanceDelta(revTx.type, exactAmount, {
            transferDirection: revTx.transferDirection,
            adjustmentDirection: revTx.adjustmentDirection,
          });
          nextBal = addMoney(nextBal, delta);
        }
        const nextAvail = computeAvailableBalance(
          String(accRows[0].account_type),
          nextBal,
          accRows[0].credit_limit !== null ? Number(accRows[0].credit_limit) : undefined
        );
        await tx.execute(
          `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
           WHERE id = $4 AND user_id = $5;`,
          [formatMoneyDecimal(nextBal), formatMoneyDecimal(nextAvail), nowIso, accId, data.userId]
        );
        updatedAccounts.push({
          accountId: accId,
          currentBalance: nextBal,
          availableBalance: nextAvail,
        });
      }

      for (const origId of sortedOrigIds) {
        await tx.execute(
          `UPDATE transactions SET is_reversed = 1, updated_at = $1 WHERE id = $2 AND user_id = $3;`,
          [nowIso, origId, data.userId]
        );
      }

      for (const revTx of data.reversalTransactions) {
        const exactAmount = roundMoney(revTx.amount, 'Reversal amount');
        revTx.amount = exactAmount;
        await tx.execute(
          `INSERT INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, transfer_group_id, transfer_direction, counterparty_account_id, adjustment_direction, reversed_transaction_id, is_reversed, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31);`,
          [
            revTx.id,
            revTx.userId,
            revTx.accountId || null,
            null,
            null,
            'MANUAL',
            revTx.date,
            revTx.description,
            revTx.cleanDescription || revTx.description,
            formatMoneyDecimal(exactAmount),
            revTx.type,
            revTx.category,
            revTx.paymentMethod,
            revTx.merchant,
            revTx.notes || null,
            0,
            null,
            100,
            revTx.category,
            0,
            revTx.transferGroupId || null,
            revTx.transferDirection || null,
            revTx.counterpartyAccountId || null,
            revTx.adjustmentDirection || null,
            revTx.reversedTransactionId || null,
            0,
            revTx.blockchainHash,
            revTx.blockNumber || 0,
            revTx.blockchainVerified ? 1 : 0,
            revTx.createdAt,
            revTx.updatedAt,
          ]
        );
      }

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
          [
            a.id,
            a.userId,
            a.eventType,
            a.description,
            a.ipAddress,
            a.blockchainTxId || null,
            null,
            a.timestamp,
          ]
        );
      }

      if (data.ledgerRecords) {
        for (const rec of data.ledgerRecords) {
          await tx.saveBlockchainRecord(rec);
        }
      }

      return {
        success: true,
        reversalTransactions: data.reversalTransactions,
        updatedAccounts,
      };
    });
  }

  public async payBillAtomic(data: {
    bill: Bill;
    transaction: Transaction;
    account: FinancialAccount;
    newBalance?: number;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{ success: boolean; updatedBalance?: number; updatedAvailableBalance?: number }> {
    return this.withTransaction(async (tx) => {
      const billRows = await tx.query(
        `SELECT status, amount FROM bills WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
        [data.bill.id, data.bill.userId]
      );
      if (billRows.length === 0) {
        throw new Error('BILL_NOT_FOUND');
      }
      if (billRows[0].status === 'PAID') {
        throw new Error('BILL_ALREADY_PAID');
      }

      const accRows = await tx.query(
        `SELECT current_balance, account_type, credit_limit FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
        [data.account.id, data.bill.userId]
      );
      if (accRows.length === 0) {
        throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
      }

      const t = data.transaction;
      const exactAmount = roundMoney(t.amount, 'Bill amount');
      t.amount = exactAmount;

      const updatedBalance = subtractMoney(Number(accRows[0].current_balance), exactAmount);
      const updatedAvailableBalance = computeAvailableBalance(
        String(accRows[0].account_type),
        updatedBalance,
        accRows[0].credit_limit !== null ? Number(accRows[0].credit_limit) : undefined
      );
      const nowIso = new Date().toISOString();

      await tx.execute(
        `INSERT INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25);`,
        [
          t.id,
          t.userId,
          data.account.id,
          t.receiptId || null,
          data.bill.id,
          t.source || 'BILL_PAYMENT',
          t.date,
          t.description,
          t.cleanDescription || t.description,
          formatMoneyDecimal(exactAmount),
          t.type,
          t.category,
          t.paymentMethod,
          t.merchant,
          t.notes || null,
          1,
          data.bill.frequency || 'MONTHLY',
          99,
          t.category,
          0,
          t.blockchainHash,
          t.blockNumber || 0,
          1,
          t.createdAt,
          t.updatedAt,
        ]
      );

      await tx.execute(
        `UPDATE bills SET status = 'PAID', linked_transaction_id = $1, version = version + 1, updated_at = $2 WHERE id = $3 AND user_id = $4;`,
        [t.id, nowIso, data.bill.id, data.bill.userId]
      );

      await tx.execute(
        `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3 WHERE id = $4 AND user_id = $5;`,
        [
          formatMoneyDecimal(updatedBalance),
          formatMoneyDecimal(updatedAvailableBalance),
          nowIso,
          data.account.id,
          data.bill.userId,
        ]
      );

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
          [
            a.id,
            a.userId,
            a.eventType,
            a.description,
            a.ipAddress,
            a.blockchainTxId || null,
            null,
            a.timestamp,
          ]
        );
      }

      if (data.ledgerRecord) {
        await tx.saveBlockchainRecord(data.ledgerRecord);
      }

      return { success: true, updatedBalance, updatedAvailableBalance };
    });
  }

  public async renewSubscriptionAtomic(data: {
    subscription: Subscription;
    nextRenewalDate: string;
    occurrence: RecurringOccurrence;
    transaction?: Transaction;
    account?: FinancialAccount;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{
    success: boolean;
    nextRenewalDate: string;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
  }> {
    return this.withTransaction(async (tx) => {
      const subRows = await tx.query(
        `SELECT status, amount FROM subscriptions WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
        [data.subscription.id, data.subscription.userId]
      );
      if (subRows.length === 0) {
        throw new Error('SUBSCRIPTION_NOT_FOUND');
      }
      if (String(subRows[0].status) !== 'ACTIVE') {
        throw new Error('SUBSCRIPTION_NOT_ACTIVE');
      }

      // Guard against settling the exact same scheduled occurrence twice
      const existingOccRows = await tx.query(
        `SELECT id, status FROM recurring_occurrences WHERE user_id = $1 AND occurrence_key = $2 FOR UPDATE;`,
        [data.subscription.userId, data.occurrence.occurrenceKey]
      );
      if (existingOccRows.length > 0 && String(existingOccRows[0].status) === 'PAID') {
        throw new Error('OCCURRENCE_ALREADY_PAID');
      }

      const chargeAmt = roundMoney(Number(subRows[0].amount), 'Subscription renewal amount');
      const nowIso = new Date().toISOString();
      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;

      if (data.account && data.transaction) {
        const accRows = await tx.query(
          `SELECT current_balance, account_type, credit_limit, status FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
          [data.account.id, data.subscription.userId]
        );
        if (accRows.length === 0) {
          throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        }
        if (String(accRows[0].status || 'ACTIVE') === 'CLOSED') {
          throw new Error('ACCOUNT_ARCHIVED');
        }
        updatedBalance = subtractMoney(Number(accRows[0].current_balance), chargeAmt);
        updatedAvailableBalance = computeAvailableBalance(
          String(accRows[0].account_type),
          updatedBalance,
          accRows[0].credit_limit !== null ? Number(accRows[0].credit_limit) : undefined
        );

        const t = data.transaction;
        await tx.execute(
          `INSERT INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25);`,
          [
            t.id,
            t.userId,
            data.account.id,
            null,
            null,
            t.source || 'MANUAL',
            t.date,
            t.description,
            t.cleanDescription || t.description,
            formatMoneyDecimal(chargeAmt),
            t.type,
            t.category,
            t.paymentMethod,
            t.merchant,
            t.notes || null,
            1,
            t.recurringFrequency || null,
            100,
            t.category,
            0,
            t.blockchainHash,
            t.blockNumber || 0,
            1,
            t.createdAt,
            t.updatedAt,
          ]
        );

        await tx.execute(
          `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
           WHERE id = $4 AND user_id = $5;`,
          [
            formatMoneyDecimal(updatedBalance),
            formatMoneyDecimal(updatedAvailableBalance),
            nowIso,
            data.account.id,
            data.subscription.userId,
          ]
        );
      }

      await tx.execute(
        `UPDATE subscriptions SET next_renewal_date = $1, linked_transaction_id = COALESCE($2, linked_transaction_id), updated_at = $3
         WHERE id = $4 AND user_id = $5;`,
        [
          data.nextRenewalDate,
          data.transaction?.id || null,
          nowIso,
          data.subscription.id,
          data.subscription.userId,
        ]
      );

      if (existingOccRows.length > 0) {
        await tx.execute(
          `UPDATE recurring_occurrences SET status = 'PAID', linked_transaction_id = $1, settled_at = $2, updated_at = $3
           WHERE id = $4 AND user_id = $5;`,
          [
            data.transaction?.id || null,
            nowIso,
            nowIso,
            String(existingOccRows[0].id),
            data.subscription.userId,
          ]
        );
      } else {
        await tx.execute(
          `INSERT INTO recurring_occurrences (id, user_id, source_type, source_id, occurrence_key, scheduled_date, amount, status, linked_transaction_id, settled_at, created_at, updated_at)
           VALUES ($1, $2, 'SUBSCRIPTION', $3, $4, $5, $6, 'PAID', $7, $8, $9, $10);`,
          [
            data.occurrence.id,
            data.subscription.userId,
            data.subscription.id,
            data.occurrence.occurrenceKey,
            data.occurrence.scheduledDate,
            formatMoneyDecimal(chargeAmt),
            data.transaction?.id || null,
            nowIso,
            nowIso,
            nowIso,
          ]
        );
      }

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
          [
            a.id,
            a.userId,
            a.eventType,
            a.description,
            a.ipAddress,
            a.blockchainTxId || null,
            null,
            a.timestamp,
          ]
        );
      }

      if (data.ledgerRecord) {
        await tx.saveBlockchainRecord(data.ledgerRecord);
      }

      return {
        success: true,
        nextRenewalDate: data.nextRenewalDate,
        updatedBalance,
        updatedAvailableBalance,
      };
    });
  }

  public async payLoanEmiAtomic(data: {
    loan: Loan;
    paymentAmount?: number;
    principalReduction?: number;
    transaction: Transaction;
    account: FinancialAccount;
    newBalance?: number;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{
    success: boolean;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
    updatedOutstandingBalance?: number;
    updatedRemainingMonths?: number;
    updatedStatus?: LoanStatus;
  }> {
    return this.withTransaction(async (tx) => {
      const loanRows = await tx.query(
        `SELECT outstanding_balance, remaining_tenure_months, status FROM loans WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
        [data.loan.id, data.loan.userId]
      );
      if (loanRows.length === 0) {
        throw new Error('LOAN_NOT_FOUND');
      }

      const currentStatus = String(loanRows[0].status || 'ACTIVE').toUpperCase();
      const currentOutstanding = roundMoney(
        Number(loanRows[0].outstanding_balance),
        'Outstanding balance'
      );
      if (currentStatus === 'CLOSED' || currentStatus === 'PAID_OFF' || currentOutstanding <= 0) {
        throw new Error('LOAN_ALREADY_CLOSED');
      }

      const accRows = await tx.query(
        `SELECT current_balance, account_type, credit_limit, status FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
        [data.account.id, data.loan.userId]
      );
      if (accRows.length === 0) {
        throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
      }
      if (String(accRows[0].status || 'ACTIVE').toUpperCase() === 'CLOSED') {
        throw new Error('ACCOUNT_ARCHIVED');
      }

      const t = data.transaction;
      const payment = roundMoney(data.paymentAmount ?? t.amount, 'Loan payment amount');
      const principalReduction =
        data.principalReduction !== undefined
          ? roundMoney(data.principalReduction, 'Principal reduction')
          : payment;

      if (principalReduction > currentOutstanding) {
        throw new Error('OVERPAYMENT_EXCEEDS_BALANCE');
      }

      t.amount = payment;

      const updatedOutstandingBalance = subtractMoney(currentOutstanding, principalReduction);
      const nextStatus: LoanStatus =
        updatedOutstandingBalance === 0 ? 'CLOSED' : (currentStatus as LoanStatus);
      const nextRemainingMonths =
        updatedOutstandingBalance === 0
          ? 0
          : Math.max(0, Number(loanRows[0].remaining_tenure_months ?? 1) - 1);

      const updatedBalance = subtractMoney(Number(accRows[0].current_balance), payment);
      const updatedAvailableBalance = computeAvailableBalance(
        String(accRows[0].account_type),
        updatedBalance,
        accRows[0].credit_limit !== null ? Number(accRows[0].credit_limit) : undefined
      );
      const nowIso = new Date().toISOString();

      await tx.execute(
        `INSERT INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25);`,
        [
          t.id,
          t.userId,
          data.account.id,
          null,
          null,
          'LOAN_PAYMENT',
          t.date,
          t.description,
          t.cleanDescription || t.description,
          formatMoneyDecimal(payment),
          t.type,
          t.category,
          t.paymentMethod,
          t.merchant,
          t.notes || null,
          1,
          'MONTHLY',
          99,
          'Debt / Loan Payment',
          0,
          t.blockchainHash,
          t.blockNumber || 0,
          1,
          t.createdAt,
          t.updatedAt,
        ]
      );

      await tx.execute(
        `UPDATE loans SET outstanding_balance = $1, remaining_tenure_months = $2, status = $3, version = version + 1, updated_at = $4
         WHERE id = $5 AND user_id = $6;`,
        [
          formatMoneyDecimal(updatedOutstandingBalance),
          nextRemainingMonths,
          nextStatus,
          nowIso,
          data.loan.id,
          data.loan.userId,
        ]
      );

      await tx.execute(
        `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
         WHERE id = $4 AND user_id = $5;`,
        [
          formatMoneyDecimal(updatedBalance),
          formatMoneyDecimal(updatedAvailableBalance),
          nowIso,
          data.account.id,
          data.loan.userId,
        ]
      );

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
          [
            a.id,
            a.userId,
            a.eventType,
            a.description,
            a.ipAddress,
            a.blockchainTxId || null,
            null,
            a.timestamp,
          ]
        );
      }

      if (data.ledgerRecord) {
        await tx.saveBlockchainRecord(data.ledgerRecord);
      }

      return {
        success: true,
        updatedBalance,
        updatedAvailableBalance,
        updatedOutstandingBalance,
        updatedRemainingMonths: nextRemainingMonths,
        updatedStatus: nextStatus,
      };
    });
  }

  public async contributeGoalAtomic(data: {
    goalId: string;
    userId: string;
    amount: number;
    contributionId: string;
    date: string;
    notes?: string;
    transaction?: Transaction;
    account?: FinancialAccount;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{
    success: boolean;
    updatedGoalAmount: number;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
  }> {
    return this.withTransaction(async (tx) => {
      const goalRows = await tx.query(
        `SELECT current_amount FROM goals WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
        [data.goalId, data.userId]
      );
      if (goalRows.length === 0) {
        throw new Error('GOAL_NOT_FOUND');
      }

      const contribution = roundMoney(data.amount, 'Contribution amount');
      const updatedGoalAmount = addMoney(Number(goalRows[0].current_amount), contribution);
      const nowIso = new Date().toISOString();

      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;

      if (data.account && data.transaction) {
        const accRows = await tx.query(
          `SELECT current_balance, account_type, credit_limit, status FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
          [data.account.id, data.userId]
        );
        if (accRows.length === 0) {
          throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        }
        if (String(accRows[0].status || 'ACTIVE') === 'CLOSED') {
          throw new Error('ACCOUNT_ARCHIVED');
        }
        updatedBalance = subtractMoney(Number(accRows[0].current_balance), contribution);
        updatedAvailableBalance = computeAvailableBalance(
          String(accRows[0].account_type),
          updatedBalance,
          accRows[0].credit_limit !== null ? Number(accRows[0].credit_limit) : undefined
        );

        const t = data.transaction;
        await tx.execute(
          `INSERT INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, adjustment_direction, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26);`,
          [
            t.id,
            t.userId,
            data.account.id,
            null,
            null,
            t.source || 'MANUAL',
            t.date,
            t.description,
            t.cleanDescription || t.description,
            formatMoneyDecimal(contribution),
            t.type,
            t.category,
            t.paymentMethod,
            t.merchant,
            t.notes || null,
            0,
            null,
            100,
            t.category,
            0,
            t.adjustmentDirection || (t.type === 'ADJUSTMENT' ? 'DEBIT' : null),
            t.blockchainHash,
            t.blockNumber || 0,
            1,
            t.createdAt,
            t.updatedAt,
          ]
        );

        await tx.execute(
          `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
           WHERE id = $4 AND user_id = $5;`,
          [
            formatMoneyDecimal(updatedBalance),
            formatMoneyDecimal(updatedAvailableBalance),
            nowIso,
            data.account.id,
            data.userId,
          ]
        );
      }

      await tx.execute(
        `UPDATE goals SET current_amount = $1, version = version + 1, updated_at = $2 WHERE id = $3 AND user_id = $4;`,
        [formatMoneyDecimal(updatedGoalAmount), nowIso, data.goalId, data.userId]
      );

      await tx.execute(
        `INSERT INTO goal_contributions (id, goal_id, user_id, transaction_id, entry_type, amount, date, notes, created_at)
         VALUES ($1, $2, $3, $4, 'CONTRIBUTION', $5, $6, $7, $8);`,
        [
          data.contributionId,
          data.goalId,
          data.userId,
          data.transaction?.id || null,
          formatMoneyDecimal(contribution),
          data.date,
          data.notes || null,
          nowIso,
        ]
      );

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
          [
            a.id,
            a.userId,
            a.eventType,
            a.description,
            a.ipAddress,
            a.blockchainTxId || null,
            null,
            a.timestamp,
          ]
        );
      }

      if (data.ledgerRecord) {
        await tx.saveBlockchainRecord(data.ledgerRecord);
      }

      return { success: true, updatedGoalAmount, updatedBalance, updatedAvailableBalance };
    });
  }

  public async withdrawGoalAtomic(data: {
    goalId: string;
    userId: string;
    amount: number;
    contributionId: string;
    date: string;
    notes?: string;
    transaction?: Transaction;
    account?: FinancialAccount;
    auditEvent?: AuditEvent;
    ledgerRecord?: BlockchainRecord;
  }): Promise<{
    success: boolean;
    updatedGoalAmount: number;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
  }> {
    return this.withTransaction(async (tx) => {
      const goalRows = await tx.query(
        `SELECT current_amount FROM goals WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
        [data.goalId, data.userId]
      );
      if (goalRows.length === 0) {
        throw new Error('GOAL_NOT_FOUND');
      }

      const currentGoalAmount = roundMoney(Number(goalRows[0].current_amount));
      const withdrawal = roundMoney(data.amount, 'Withdrawal amount');
      if (withdrawal > currentGoalAmount) {
        throw new Error('INSUFFICIENT_GOAL_BALANCE');
      }

      const updatedGoalAmount = subtractMoney(currentGoalAmount, withdrawal);
      const nowIso = new Date().toISOString();

      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;

      if (data.account && data.transaction) {
        const accRows = await tx.query(
          `SELECT current_balance, account_type, credit_limit, status FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
          [data.account.id, data.userId]
        );
        if (accRows.length === 0) {
          throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        }
        if (String(accRows[0].status || 'ACTIVE') === 'CLOSED') {
          throw new Error('ACCOUNT_ARCHIVED');
        }
        updatedBalance = addMoney(Number(accRows[0].current_balance), withdrawal);
        updatedAvailableBalance = computeAvailableBalance(
          String(accRows[0].account_type),
          updatedBalance,
          accRows[0].credit_limit !== null ? Number(accRows[0].credit_limit) : undefined
        );

        const t = data.transaction;
        await tx.execute(
          `INSERT INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, adjustment_direction, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26);`,
          [
            t.id,
            t.userId,
            data.account.id,
            null,
            null,
            t.source || 'MANUAL',
            t.date,
            t.description,
            t.cleanDescription || t.description,
            formatMoneyDecimal(withdrawal),
            t.type,
            t.category,
            t.paymentMethod,
            t.merchant,
            t.notes || null,
            0,
            null,
            100,
            t.category,
            0,
            t.adjustmentDirection || 'CREDIT',
            t.blockchainHash,
            t.blockNumber || 0,
            1,
            t.createdAt,
            t.updatedAt,
          ]
        );

        await tx.execute(
          `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
           WHERE id = $4 AND user_id = $5;`,
          [
            formatMoneyDecimal(updatedBalance),
            formatMoneyDecimal(updatedAvailableBalance),
            nowIso,
            data.account.id,
            data.userId,
          ]
        );
      }

      await tx.execute(
        `UPDATE goals SET current_amount = $1, version = version + 1, updated_at = $2 WHERE id = $3 AND user_id = $4;`,
        [formatMoneyDecimal(updatedGoalAmount), nowIso, data.goalId, data.userId]
      );

      await tx.execute(
        `INSERT INTO goal_contributions (id, goal_id, user_id, transaction_id, entry_type, amount, date, notes, created_at)
         VALUES ($1, $2, $3, $4, 'WITHDRAWAL', $5, $6, $7, $8);`,
        [
          data.contributionId,
          data.goalId,
          data.userId,
          data.transaction?.id || null,
          formatMoneyDecimal(withdrawal),
          data.date,
          data.notes || null,
          nowIso,
        ]
      );

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
          [
            a.id,
            a.userId,
            a.eventType,
            a.description,
            a.ipAddress,
            a.blockchainTxId || null,
            null,
            a.timestamp,
          ]
        );
      }

      if (data.ledgerRecord) {
        await tx.saveBlockchainRecord(data.ledgerRecord);
      }

      return { success: true, updatedGoalAmount, updatedBalance, updatedAvailableBalance };
    });
  }

  public async deleteTransaction(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM transactions WHERE id = $1 AND user_id = $2;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM transactions WHERE id = $1;`, [id]);
    }
  }

  public async deleteSession(id: string): Promise<void> {
    await this.execute(`DELETE FROM sessions WHERE id = $1;`, [id]);
  }

  public async deleteSessionByToken(token: string): Promise<void> {
    const hashed = hashOpaqueToken(token);
    await this.execute(`DELETE FROM sessions WHERE token = $1;`, [hashed]);
  }

  public async isTokenRevoked(token: string): Promise<boolean> {
    if (!token) return true;
    const hashed = hashOpaqueToken(token);
    try {
      const rows = await this.query(`SELECT token FROM revoked_tokens WHERE token = $1 LIMIT 1;`, [
        hashed,
      ]);
      return rows.length > 0;
    } catch {
      return false;
    }
  }

  public async revokeToken(token: string, userId?: string, reason?: string): Promise<void> {
    if (!token) return;
    const hashed = hashOpaqueToken(token);
    try {
      await this.execute(
        `INSERT INTO revoked_tokens (token, user_id, revoked_at, reason)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (token) DO UPDATE SET revoked_at = EXCLUDED.revoked_at, reason = EXCLUDED.reason;`,
        [hashed, userId || null, new Date().toISOString(), reason || 'MANUAL_REVOCATION']
      );
    } catch (err) {
      console.error('[PostgresAdapter] Failed to record revoked token:', err);
    }
  }

  public async saveEmailVerificationToken(
    token: string,
    userId: string,
    expiresAt: number
  ): Promise<void> {
    const hashed = hashOpaqueToken(token);
    await this.execute(
      `INSERT INTO email_verification_tokens (token, user_id, expires_at, used, created_at)
       VALUES ($1, $2, $3, 0, $4)
       ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at, used = 0;`,
      [hashed, userId, expiresAt, new Date().toISOString()]
    );
  }

  public async getEmailVerificationToken(
    token: string
  ): Promise<{ token: string; userId: string; expiresAt: number; used: boolean } | null> {
    const hashed = hashOpaqueToken(token);
    const rows = await this.query(
      `SELECT token, user_id, expires_at, used FROM email_verification_tokens WHERE token = $1 LIMIT 1;`,
      [hashed]
    );
    if (rows.length === 0) return null;
    return {
      token: rows[0].token,
      userId: rows[0].user_id,
      expiresAt: Number(rows[0].expires_at),
      used: Boolean(rows[0].used),
    };
  }

  public async consumeEmailVerificationToken(token: string): Promise<void> {
    const hashed = hashOpaqueToken(token);
    await this.execute(`UPDATE email_verification_tokens SET used = 1 WHERE token = $1;`, [hashed]);
  }

  public async consumeEmailVerificationTokenAtomic(
    token: string
  ): Promise<{ userId: string } | null> {
    const hashed = hashOpaqueToken(token);
    const now = Date.now();
    const rows = await this.query(
      `UPDATE email_verification_tokens
       SET used = 1
       WHERE token = $1 AND used = 0 AND expires_at > $2
       RETURNING user_id;`,
      [hashed, now]
    );
    if (rows.length === 0) return null;
    return { userId: String(rows[0].user_id) };
  }

  public async savePasswordResetToken(
    token: string,
    userId: string,
    expiresAt: number
  ): Promise<void> {
    const hashed = hashOpaqueToken(token);
    await this.execute(
      `INSERT INTO password_reset_tokens (token, user_id, expires_at, used, created_at)
       VALUES ($1, $2, $3, 0, $4)
       ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at, used = 0;`,
      [hashed, userId, expiresAt, new Date().toISOString()]
    );
  }

  public async getPasswordResetToken(
    token: string
  ): Promise<{ token: string; userId: string; expiresAt: number; used: boolean } | null> {
    const hashed = hashOpaqueToken(token);
    const rows = await this.query(
      `SELECT token, user_id, expires_at, used FROM password_reset_tokens WHERE token = $1 LIMIT 1;`,
      [hashed]
    );
    if (rows.length === 0) return null;
    return {
      token: rows[0].token,
      userId: rows[0].user_id,
      expiresAt: Number(rows[0].expires_at),
      used: Boolean(rows[0].used),
    };
  }

  public async consumePasswordResetToken(token: string): Promise<void> {
    const hashed = hashOpaqueToken(token);
    await this.execute(`UPDATE password_reset_tokens SET used = 1 WHERE token = $1;`, [hashed]);
  }

  public async consumePasswordResetTokenAtomic(token: string): Promise<{ userId: string } | null> {
    const hashed = hashOpaqueToken(token);
    const now = Date.now();
    const rows = await this.query(
      `UPDATE password_reset_tokens
       SET used = 1
       WHERE token = $1 AND used = 0 AND expires_at > $2
       RETURNING user_id;`,
      [hashed, now]
    );
    if (rows.length === 0) return null;
    return { userId: String(rows[0].user_id) };
  }

  public async saveMfaChallengeTicket(
    ticket: string,
    userId: string,
    expiresAt: number
  ): Promise<void> {
    const hashed = hashOpaqueToken(ticket);
    await this.execute(
      `INSERT INTO mfa_challenge_tickets (ticket, user_id, expires_at, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (ticket) DO UPDATE SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at;`,
      [hashed, userId, expiresAt, new Date().toISOString()]
    );
  }

  public async getMfaChallengeTicket(
    ticket: string
  ): Promise<{ ticket: string; userId: string; expiresAt: number } | null> {
    const hashed = hashOpaqueToken(ticket);
    const rows = await this.query(
      `SELECT ticket, user_id, expires_at FROM mfa_challenge_tickets WHERE ticket = $1 LIMIT 1;`,
      [hashed]
    );
    if (rows.length === 0) return null;
    return {
      ticket: rows[0].ticket,
      userId: rows[0].user_id,
      expiresAt: Number(rows[0].expires_at),
    };
  }

  public async consumeMfaChallengeTicket(ticket: string): Promise<void> {
    const hashed = hashOpaqueToken(ticket);
    await this.execute(`DELETE FROM mfa_challenge_tickets WHERE ticket = $1;`, [hashed]);
  }

  public async consumeMfaChallengeTicketAtomic(ticket: string): Promise<{ userId: string } | null> {
    const hashed = hashOpaqueToken(ticket);
    const now = Date.now();
    const rows = await this.query(
      `DELETE FROM mfa_challenge_tickets
       WHERE ticket = $1 AND expires_at > $2
       RETURNING user_id;`,
      [hashed, now]
    );
    if (rows.length === 0) return null;
    return { userId: String(rows[0].user_id) };
  }

  public async claimTotpTimeStepAtomic(userId: string, timeStep: number): Promise<boolean> {
    const rows = await this.query(
      `UPDATE users
       SET mfa_last_used_step = $1, updated_at = $3
       WHERE id = $2 AND (mfa_last_used_step IS NULL OR mfa_last_used_step < $1)
       RETURNING id;`,
      [timeStep, userId, new Date().toISOString()]
    );
    return rows.length > 0;
  }

  public async consumeRecoveryCodeAtomic(
    userId: string,
    inputCode: string
  ): Promise<{ valid: boolean; remainingCount: number }> {
    return this.withTransaction(async (tx) => {
      const rows = await tx.query(
        `SELECT mfa_recovery_codes_json FROM users WHERE id = $1 FOR UPDATE;`,
        [userId]
      );
      if (rows.length === 0 || !rows[0].mfa_recovery_codes_json) {
        return { valid: false, remainingCount: 0 };
      }
      const storedCodes: string[] = JSON.parse(rows[0].mfa_recovery_codes_json);
      const check = verifyAndConsumeRecoveryCode(inputCode, storedCodes);
      if (!check.valid) {
        return { valid: false, remainingCount: storedCodes.length };
      }
      await tx.execute(
        `UPDATE users SET mfa_recovery_codes_json = $1, updated_at = $2 WHERE id = $3;`,
        [JSON.stringify(check.remainingHashedCodes), new Date().toISOString(), userId]
      );
      return { valid: true, remainingCount: check.remainingHashedCodes.length };
    });
  }

  public async checkRateLimit(
    key: string,
    limit: number,
    windowMs: number
  ): Promise<{ allowed: boolean; retryAfterSeconds?: number }> {
    const now = Date.now();
    const nextResetAt = now + windowMs;
    try {
      const rows = await this.query(
        `INSERT INTO rate_limits (key, count, reset_at)
         VALUES ($1, 1, $2)
         ON CONFLICT (key) DO UPDATE SET
           count = CASE WHEN rate_limits.reset_at <= $3 THEN 1 ELSE rate_limits.count + 1 END,
           reset_at = CASE WHEN rate_limits.reset_at <= $3 THEN EXCLUDED.reset_at ELSE rate_limits.reset_at END
         RETURNING count, reset_at;`,
        [key, nextResetAt, now]
      );
      if (rows.length > 0) {
        const count = Number(rows[0].count);
        const resetAt = Number(rows[0].reset_at);
        if (count > limit) {
          const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
          return { allowed: false, retryAfterSeconds };
        }
      }
      return { allowed: true };
    } catch {
      return { allowed: true };
    }
  }

  private mapUserRow(row: any): User {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      passwordHash: row.password_hash,
      salt: row.salt,
      role: row.role || 'USER',
      mfaEnabled: Boolean(row.mfa_enabled),
      mfaSecret: row.mfa_secret || undefined,
      mfaRecoveryCodes: row.mfa_recovery_codes_json
        ? JSON.parse(row.mfa_recovery_codes_json)
        : undefined,
      pendingMfaSecret: row.pending_mfa_secret || undefined,
      pendingMfaRecoveryCodes: row.pending_mfa_recovery_codes_json
        ? JSON.parse(row.pending_mfa_recovery_codes_json)
        : undefined,
      pendingMfaExpiresAt:
        row.pending_mfa_expires_at !== null && row.pending_mfa_expires_at !== undefined
          ? Number(row.pending_mfa_expires_at)
          : undefined,
      mfaLastUsedStep:
        row.mfa_last_used_step !== null && row.mfa_last_used_step !== undefined
          ? Number(row.mfa_last_used_step)
          : undefined,
      passwordChangedAt: row.password_changed_at || undefined,
      isEmailVerified: Boolean(row.is_email_verified),
      sessionTimeoutMinutes: row.session_timeout_minutes || 30,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastLoginAt: row.last_login_at || undefined,
      lastLoginIp: row.last_login_ip || undefined,
    };
  }

  public async getUserById(userId: string): Promise<User | null> {
    if (!userId) return null;
    const rows = await this.query(`SELECT * FROM users WHERE id = $1 LIMIT 1;`, [userId]);
    if (rows.length === 0) return null;
    return this.mapUserRow(rows[0]);
  }

  public async getUserByEmail(email: string): Promise<User | null> {
    if (!email) return null;
    const rows = await this.query(`SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1;`, [
      email.trim(),
    ]);
    if (rows.length === 0) return null;
    return this.mapUserRow(rows[0]);
  }

  public async createUser(user: User): Promise<void> {
    await this.execute(
      `INSERT INTO users (
         id, email, name, password_hash, salt, role, mfa_enabled, mfa_secret, mfa_recovery_codes_json,
         pending_mfa_secret, pending_mfa_recovery_codes_json, pending_mfa_expires_at, mfa_last_used_step, password_changed_at,
         is_email_verified, session_timeout_minutes, created_at, updated_at, last_login_at, last_login_ip
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
       ON CONFLICT (id) DO UPDATE SET
         email = EXCLUDED.email, name = EXCLUDED.name, password_hash = EXCLUDED.password_hash,
         salt = EXCLUDED.salt, role = EXCLUDED.role, mfa_enabled = EXCLUDED.mfa_enabled,
         mfa_secret = EXCLUDED.mfa_secret, mfa_recovery_codes_json = EXCLUDED.mfa_recovery_codes_json,
         pending_mfa_secret = EXCLUDED.pending_mfa_secret,
         pending_mfa_recovery_codes_json = EXCLUDED.pending_mfa_recovery_codes_json,
         pending_mfa_expires_at = EXCLUDED.pending_mfa_expires_at,
         mfa_last_used_step = EXCLUDED.mfa_last_used_step,
         password_changed_at = EXCLUDED.password_changed_at,
         is_email_verified = EXCLUDED.is_email_verified, session_timeout_minutes = EXCLUDED.session_timeout_minutes,
         updated_at = EXCLUDED.updated_at, last_login_at = EXCLUDED.last_login_at, last_login_ip = EXCLUDED.last_login_ip;`,
      [
        user.id,
        user.email,
        user.name,
        user.passwordHash,
        user.salt,
        user.role || 'USER',
        user.mfaEnabled ? 1 : 0,
        user.mfaSecret || null,
        user.mfaRecoveryCodes ? JSON.stringify(user.mfaRecoveryCodes) : null,
        user.pendingMfaSecret || null,
        user.pendingMfaRecoveryCodes ? JSON.stringify(user.pendingMfaRecoveryCodes) : null,
        user.pendingMfaExpiresAt ?? null,
        user.mfaLastUsedStep ?? null,
        user.passwordChangedAt || null,
        user.isEmailVerified ? 1 : 0,
        user.sessionTimeoutMinutes || 30,
        user.createdAt,
        user.updatedAt,
        user.lastLoginAt || new Date().toISOString(),
        user.lastLoginIp || null,
      ]
    );
  }

  public async updateUser(user: Partial<User> & { id: string }): Promise<void> {
    const existing = await this.getUserById(user.id);
    if (!existing) return;
    const merged = { ...existing, ...user, updatedAt: new Date().toISOString() };
    await this.createUser(merged);
  }

  public async getProfileForUser(userId: string): Promise<UserProfile | null> {
    if (!userId) return null;
    const rows = await this.query(`SELECT * FROM profiles WHERE user_id = $1 LIMIT 1;`, [userId]);
    if (rows.length === 0) return null;
    const row = rows[0];
    return {
      userId: row.user_id,
      preferredCurrency: row.preferred_currency || 'INR',
      monthlyIncomeRange: row.monthly_income_range || undefined,
      majorCategories: row.major_categories_json ? JSON.parse(row.major_categories_json) : [],
      budgetThresholds: row.budget_thresholds_json
        ? JSON.parse(row.budget_thresholds_json)
        : { normalWarning: 70, highWarning: 90, critical: 100 },
      privacySettings: row.privacy_settings_json
        ? JSON.parse(row.privacy_settings_json)
        : undefined,
      retentionDays: row.retention_days ? Number(row.retention_days) : 365,
      consentUpdatedAt: row.consent_updated_at || undefined,
      onboardingCompleted: Boolean(row.onboarding_completed),
    };
  }

  public async createProfile(profile: UserProfile): Promise<void> {
    await this.execute(
      `INSERT INTO profiles (user_id, preferred_currency, monthly_income_range, major_categories_json, budget_thresholds_json, privacy_settings_json, retention_days, consent_updated_at, onboarding_completed)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (user_id) DO UPDATE SET
         preferred_currency = EXCLUDED.preferred_currency, monthly_income_range = EXCLUDED.monthly_income_range,
         major_categories_json = EXCLUDED.major_categories_json, budget_thresholds_json = EXCLUDED.budget_thresholds_json,
         privacy_settings_json = EXCLUDED.privacy_settings_json,
         retention_days = COALESCE(EXCLUDED.retention_days, profiles.retention_days),
         consent_updated_at = COALESCE(EXCLUDED.consent_updated_at, profiles.consent_updated_at),
         onboarding_completed = EXCLUDED.onboarding_completed;`,
      [
        profile.userId,
        profile.preferredCurrency || 'INR',
        profile.monthlyIncomeRange || null,
        JSON.stringify(profile.majorCategories || []),
        JSON.stringify(
          profile.budgetThresholds || { normalWarning: 70, highWarning: 90, critical: 100 }
        ),
        profile.privacySettings ? JSON.stringify(profile.privacySettings) : null,
        profile.retentionDays ?? 365,
        profile.consentUpdatedAt || null,
        profile.onboardingCompleted ? 1 : 0,
      ]
    );
  }

  public async updateProfile(profile: Partial<UserProfile> & { userId: string }): Promise<void> {
    const existing = await this.getProfileForUser(profile.userId);
    const merged: UserProfile = {
      userId: profile.userId,
      preferredCurrency: profile.preferredCurrency || existing?.preferredCurrency || 'INR',
      monthlyIncomeRange:
        profile.monthlyIncomeRange !== undefined
          ? profile.monthlyIncomeRange
          : existing?.monthlyIncomeRange || '₹50,000 - ₹100,000',
      majorCategories: profile.majorCategories || existing?.majorCategories || [],
      budgetThresholds: profile.budgetThresholds ||
        existing?.budgetThresholds || { normalWarning: 70, highWarning: 90, critical: 100 },
      privacySettings: profile.privacySettings ||
        existing?.privacySettings || {
          aiPersonalizationConsent: true,
          dataSharingConsent: false,
          analyticsPermission: true,
          blockchainAuditConsent: true,
        },
      onboardingCompleted:
        profile.onboardingCompleted !== undefined
          ? profile.onboardingCompleted
          : (existing?.onboardingCompleted ?? false),
    };
    await this.createProfile(merged);
  }

  private mapSessionRow(row: any): UserSession {
    return {
      id: row.id,
      token: row.token,
      userId: row.user_id,
      device: row.device || 'Web Client',
      browser: row.browser || 'Modern Browser',
      ip: row.ip || '127.0.0.1',
      location: row.location || 'Secured Session',
      createdAt: row.created_at,
      lastActiveAt: row.last_active_at,
      expiresAt: Number(row.expires_at),
      isCurrent: Boolean(row.is_current),
      revokedAt: row.revoked_at || undefined,
      rotatedFromSessionId: row.rotated_from_session_id || undefined,
    };
  }

  public async getSessionByToken(token: string): Promise<UserSession | null> {
    if (!token) return null;
    const hashed = hashOpaqueToken(token);
    const rows = await this.query(
      `SELECT * FROM sessions WHERE token = $1 AND revoked_at IS NULL LIMIT 1;`,
      [hashed]
    );
    if (rows.length === 0) return null;
    return this.mapSessionRow(rows[0]);
  }

  public async getSessionsForUser(userId: string): Promise<UserSession[]> {
    if (!userId) return [];
    const now = Date.now();
    const rows = await this.query(
      `SELECT * FROM sessions
       WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > $2
       ORDER BY last_active_at DESC;`,
      [userId, now]
    );
    return rows.map((r) => this.mapSessionRow(r));
  }

  public async createSession(session: UserSession): Promise<void> {
    const hashedToken = hashOpaqueToken(session.token);
    await this.execute(
      `INSERT INTO sessions (id, token, user_id, device, browser, ip, location, created_at, last_active_at, expires_at, is_current, revoked_at, rotated_from_session_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (id) DO UPDATE SET
         token = EXCLUDED.token, last_active_at = EXCLUDED.last_active_at, expires_at = EXCLUDED.expires_at,
         is_current = EXCLUDED.is_current, revoked_at = EXCLUDED.revoked_at,
         rotated_from_session_id = EXCLUDED.rotated_from_session_id;`,
      [
        session.id,
        hashedToken,
        session.userId,
        session.device || 'Web Client',
        session.browser || 'Modern Browser',
        session.ip || '127.0.0.1',
        session.location || 'Secured Session',
        session.createdAt,
        session.lastActiveAt,
        session.expiresAt || Date.now() + 24 * 3600 * 1000,
        session.isCurrent ? 1 : 0,
        session.revokedAt || null,
        session.rotatedFromSessionId || null,
      ]
    );
  }

  public async updateSessionActivity(sessionId: string, lastActiveAt: string): Promise<void> {
    await this.execute(`UPDATE sessions SET last_active_at = $1 WHERE id = $2;`, [
      lastActiveAt,
      sessionId,
    ]);
  }

  public async revokeSessionByIdForUser(
    sessionId: string,
    userId: string,
    reason = 'SESSION_REVOKED'
  ): Promise<boolean> {
    return this.withTransaction(async (tx) => {
      const rows = await tx.query(
        `SELECT id, token FROM sessions WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
        [sessionId, userId]
      );
      if (rows.length === 0) return false;
      const hashedToken = hashOpaqueToken(String(rows[0].token));
      await tx.execute(
        `INSERT INTO revoked_tokens (token, user_id, revoked_at, reason)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (token) DO UPDATE SET revoked_at = EXCLUDED.revoked_at, reason = EXCLUDED.reason;`,
        [hashedToken, userId, new Date().toISOString(), reason]
      );
      await tx.execute(`DELETE FROM sessions WHERE id = $1 AND user_id = $2;`, [sessionId, userId]);
      return true;
    });
  }

  public async revokeAllSessionsForUser(
    userId: string,
    exceptSessionId?: string,
    reason = 'ALL_SESSIONS_REVOKED'
  ): Promise<number> {
    return this.withTransaction(async (tx) => {
      const rows = exceptSessionId
        ? await tx.query(
            `SELECT id, token FROM sessions WHERE user_id = $1 AND id <> $2 FOR UPDATE;`,
            [userId, exceptSessionId]
          )
        : await tx.query(`SELECT id, token FROM sessions WHERE user_id = $1 FOR UPDATE;`, [userId]);

      const nowIso = new Date().toISOString();
      for (const row of rows) {
        const hashedToken = hashOpaqueToken(String(row.token));
        await tx.execute(
          `INSERT INTO revoked_tokens (token, user_id, revoked_at, reason)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (token) DO UPDATE SET revoked_at = EXCLUDED.revoked_at, reason = EXCLUDED.reason;`,
          [hashedToken, userId, nowIso, reason]
        );
      }

      if (exceptSessionId) {
        await tx.execute(`DELETE FROM sessions WHERE user_id = $1 AND id <> $2;`, [
          userId,
          exceptSessionId,
        ]);
      } else {
        await tx.execute(`DELETE FROM sessions WHERE user_id = $1;`, [userId]);
      }
      return rows.length;
    });
  }

  public async rotateSessionAtomic(
    oldSessionId: string | undefined,
    newSession: UserSession,
    reason = 'SESSION_ROTATED'
  ): Promise<void> {
    await this.withTransaction(async (tx) => {
      if (oldSessionId) {
        const oldRows = await tx.query(
          `SELECT token, user_id FROM sessions WHERE id = $1 FOR UPDATE;`,
          [oldSessionId]
        );
        if (oldRows.length > 0) {
          const hashedOld = hashOpaqueToken(String(oldRows[0].token));
          await tx.execute(
            `INSERT INTO revoked_tokens (token, user_id, revoked_at, reason)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (token) DO UPDATE SET revoked_at = EXCLUDED.revoked_at, reason = EXCLUDED.reason;`,
            [hashedOld, oldRows[0].user_id, new Date().toISOString(), reason]
          );
          await tx.execute(`DELETE FROM sessions WHERE id = $1;`, [oldSessionId]);
        }
      }

      const hashedNew = hashOpaqueToken(newSession.token);
      await tx.execute(
        `INSERT INTO sessions (id, token, user_id, device, browser, ip, location, created_at, last_active_at, expires_at, is_current, revoked_at, rotated_from_session_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL, $12);`,
        [
          newSession.id,
          hashedNew,
          newSession.userId,
          newSession.device || 'Web Client',
          newSession.browser || 'Modern Browser',
          newSession.ip || '127.0.0.1',
          newSession.location || 'Secured Session',
          newSession.createdAt,
          newSession.lastActiveAt,
          newSession.expiresAt || Date.now() + 24 * 3600 * 1000,
          newSession.isCurrent ? 1 : 0,
          oldSessionId || newSession.rotatedFromSessionId || null,
        ]
      );
    });
  }

  public async deleteAccount(id: string, userId?: string): Promise<void> {
    await this.withTransaction(async (tx) => {
      if (userId) {
        await tx.execute(`UPDATE bills SET account_id = NULL WHERE account_id = $1 AND user_id = $2;`, [id, userId]);
        await tx.execute(`UPDATE subscriptions SET account_id = NULL WHERE account_id = $1 AND user_id = $2;`, [id, userId]);
        await tx.execute(`DELETE FROM accounts WHERE id = $1 AND user_id = $2;`, [id, userId]);
      } else {
        await tx.execute(`UPDATE bills SET account_id = NULL WHERE account_id = $1;`, [id]);
        await tx.execute(`UPDATE subscriptions SET account_id = NULL WHERE account_id = $1;`, [id]);
        await tx.execute(`DELETE FROM accounts WHERE id = $1;`, [id]);
      }
    });
  }

  public async deleteBill(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM bills WHERE id = $1 AND user_id = $2;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM bills WHERE id = $1;`, [id]);
    }
  }

  public async deleteSubscription(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM subscriptions WHERE id = $1 AND user_id = $2;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM subscriptions WHERE id = $1;`, [id]);
    }
  }

  public async deleteLoan(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM loans WHERE id = $1 AND user_id = $2;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM loans WHERE id = $1;`, [id]);
    }
  }

  public async deleteGoal(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM goals WHERE id = $1 AND user_id = $2;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM goals WHERE id = $1;`, [id]);
    }
  }

  public async deleteBudget(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM budgets WHERE id = $1 AND user_id = $2;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM budgets WHERE id = $1;`, [id]);
    }
  }

  public async deleteReceipt(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM receipts WHERE id = $1 AND user_id = $2;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM receipts WHERE id = $1;`, [id]);
    }
  }

  public async deleteNotification(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM notifications WHERE id = $1 AND user_id = $2;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM notifications WHERE id = $1;`, [id]);
    }
  }

  public async deleteUserAccountPermanently(
    userId: string
  ): Promise<{ success: boolean; deletedEntitiesCount: number }> {
    return this.withTransaction(async (tx) => {
      let deleted = 0;
      deleted += await tx.execute(`DELETE FROM transactions WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM import_batches WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM bills WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM subscriptions WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM goal_contributions WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM accounts WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM budgets WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM goals WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM loans WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM receipts WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM private_files WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM notifications WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM audit_events WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM ai_category_feedback WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM ai_anomaly_feedback WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM ai_recommendation_history WHERE user_id = $1;`, [
        userId,
      ]);
      deleted += await tx.execute(`DELETE FROM ai_action_proposals WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM email_verification_tokens WHERE user_id = $1;`, [
        userId,
      ]);
      deleted += await tx.execute(`DELETE FROM password_reset_tokens WHERE user_id = $1;`, [
        userId,
      ]);
      deleted += await tx.execute(`DELETE FROM mfa_challenge_tickets WHERE user_id = $1;`, [
        userId,
      ]);
      deleted += await tx.execute(`DELETE FROM revoked_tokens WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM idempotency_keys WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM sessions WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM profiles WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM kyc_records WHERE user_id = $1;`, [userId]);
      deleted += await tx.execute(`DELETE FROM users WHERE id = $1;`, [userId]);
      return { success: true, deletedEntitiesCount: deleted };
    });
  }

  public async hasExistingData(): Promise<boolean> {
    try {
      const rows = await this.query(`SELECT COUNT(*) as cnt FROM users;`);
      return Number(rows[0]?.cnt || 0) > 0;
    } catch {
      return false;
    }
  }

  public async syncFromMemoryDb(dbInstance: any): Promise<void> {
    if (!dbInstance) return;

    await this.withTransaction(async (tx) => {
      for (const [, user] of dbInstance.users || []) {
        await tx.execute(
          `INSERT INTO users (id, email, name, password_hash, salt, role, mfa_enabled, mfa_secret, mfa_recovery_codes_json, is_email_verified, session_timeout_minutes, created_at, updated_at, last_login_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           ON CONFLICT DO NOTHING;`,
          [
            user.id,
            user.email,
            user.name,
            user.passwordHash,
            user.salt,
            user.role || 'USER',
            user.mfaEnabled ? 1 : 0,
            user.mfaSecret || null,
            user.mfaRecoveryCodes ? JSON.stringify(user.mfaRecoveryCodes) : null,
            user.isEmailVerified ? 1 : 0,
            user.sessionTimeoutMinutes || 30,
            user.createdAt,
            user.updatedAt,
            user.lastLoginAt || new Date().toISOString(),
          ]
        );
      }

      for (const [, prof] of dbInstance.profiles || []) {
        await tx.execute(
          `INSERT INTO profiles (user_id, preferred_currency, monthly_income_range, major_categories_json, budget_thresholds_json, privacy_settings_json, onboarding_completed)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (user_id) DO UPDATE SET
             preferred_currency = EXCLUDED.preferred_currency, monthly_income_range = EXCLUDED.monthly_income_range,
             major_categories_json = EXCLUDED.major_categories_json, budget_thresholds_json = EXCLUDED.budget_thresholds_json,
             privacy_settings_json = EXCLUDED.privacy_settings_json, onboarding_completed = EXCLUDED.onboarding_completed;`,
          [
            prof.userId,
            prof.preferredCurrency || 'INR',
            prof.monthlyIncomeRange || null,
            JSON.stringify(prof.majorCategories || []),
            JSON.stringify(
              prof.budgetThresholds || { normalWarning: 70, highWarning: 90, criticalLimit: 100 }
            ),
            prof.privacySettings ? JSON.stringify(prof.privacySettings) : null,
            prof.onboardingCompleted ? 1 : 0,
          ]
        );
      }

      for (const [, sess] of dbInstance.sessions || []) {
        await tx.execute(
          `INSERT INTO sessions (id, token, user_id, device, browser, ip, location, created_at, last_active_at, expires_at, is_current)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (id) DO UPDATE SET
             token = EXCLUDED.token, last_active_at = EXCLUDED.last_active_at, expires_at = EXCLUDED.expires_at, is_current = EXCLUDED.is_current;`,
          [
            sess.id,
            hashOpaqueToken(sess.token),
            sess.userId,
            sess.device || 'Web Browser',
            sess.browser || 'Chrome Engine',
            sess.ip || '127.0.0.1',
            sess.location || 'Local Secure Session',
            sess.createdAt,
            sess.lastActiveAt || sess.createdAt || new Date().toISOString(),
            sess.expiresAt || Date.now() + 30 * 24 * 60 * 60 * 1000,
            sess.isCurrent ? 1 : 0,
          ]
        );
      }

      for (const [, acc] of dbInstance.accounts || []) {
        await tx.execute(
          `INSERT INTO accounts (id, user_id, name, institution, account_type, masked_identifier, currency, opening_balance, current_balance, available_balance, credit_limit, status, is_demo, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name, institution = EXCLUDED.institution, account_type = EXCLUDED.account_type,
             masked_identifier = EXCLUDED.masked_identifier, currency = EXCLUDED.currency,
             current_balance = EXCLUDED.current_balance, available_balance = EXCLUDED.available_balance,
             credit_limit = EXCLUDED.credit_limit, status = EXCLUDED.status, updated_at = EXCLUDED.updated_at;`,
          [
            acc.id,
            acc.userId,
            acc.name,
            acc.institution,
            acc.accountType,
            acc.maskedIdentifier,
            acc.currency,
            acc.openingBalance,
            acc.currentBalance,
            acc.availableBalance,
            acc.creditLimit || null,
            acc.status,
            acc.isDemo ? 1 : 0,
            acc.createdAt,
            acc.updatedAt,
          ]
        );
      }

      for (const [, txData] of dbInstance.transactions || []) {
        await tx.execute(
          `INSERT INTO transactions (id, user_id, account_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
           ON CONFLICT (id) DO UPDATE SET
             account_id = EXCLUDED.account_id, date = EXCLUDED.date, description = EXCLUDED.description,
             clean_description = EXCLUDED.clean_description, amount = EXCLUDED.amount, type = EXCLUDED.type,
             category = EXCLUDED.category, payment_method = EXCLUDED.payment_method, merchant = EXCLUDED.merchant,
             notes = EXCLUDED.notes, is_recurring = EXCLUDED.is_recurring, recurring_frequency = EXCLUDED.recurring_frequency,
             ai_confidence = EXCLUDED.ai_confidence, ai_predicted_category = EXCLUDED.ai_predicted_category,
             user_corrected = EXCLUDED.user_corrected, blockchain_hash = EXCLUDED.blockchain_hash,
             block_number = EXCLUDED.block_number, blockchain_verified = EXCLUDED.blockchain_verified,
             updated_at = EXCLUDED.updated_at;`,
          [
            txData.id,
            txData.userId,
            txData.accountId || null,
            txData.source || 'MANUAL',
            txData.date,
            txData.description,
            txData.cleanDescription || txData.description || '',
            txData.amount,
            txData.type,
            txData.category,
            txData.paymentMethod,
            txData.merchant,
            txData.notes || null,
            txData.isRecurring ? 1 : 0,
            txData.recurringFrequency || null,
            txData.aiConfidence || 95,
            txData.aiPredictedCategory || txData.category || 'Other',
            txData.userCorrected ? 1 : 0,
            txData.blockchainHash,
            txData.blockNumber || 0,
            txData.blockchainVerified ? 1 : 0,
            txData.createdAt,
            txData.updatedAt,
          ]
        );
      }

      for (const [, bill] of dbInstance.bills || []) {
        await tx.execute(
          `INSERT INTO bills (id, user_id, account_id, name, merchant, amount, category, due_date, frequency, auto_paid, status, linked_transaction_id, notes, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
           ON CONFLICT (id) DO UPDATE SET
             account_id = EXCLUDED.account_id, name = EXCLUDED.name, merchant = EXCLUDED.merchant,
             amount = EXCLUDED.amount, category = EXCLUDED.category, due_date = EXCLUDED.due_date,
             frequency = EXCLUDED.frequency, auto_paid = EXCLUDED.auto_paid, status = EXCLUDED.status,
             linked_transaction_id = EXCLUDED.linked_transaction_id, notes = EXCLUDED.notes, updated_at = EXCLUDED.updated_at;`,
          [
            bill.id,
            bill.userId,
            bill.accountId || null,
            bill.name,
            bill.merchant,
            bill.amount,
            bill.category,
            bill.dueDate,
            bill.frequency || 'MONTHLY',
            bill.autoPaid ? 1 : 0,
            bill.status,
            bill.linkedTransactionId || null,
            bill.notes || null,
            bill.createdAt,
            bill.updatedAt,
          ]
        );
      }

      for (const [, sub] of dbInstance.subscriptions || []) {
        await tx.execute(
          `INSERT INTO subscriptions (id, user_id, account_id, name, merchant, amount, frequency, category, next_renewal_date, previous_amount, price_change_detected, status, notes, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
           ON CONFLICT (id) DO UPDATE SET
             account_id = EXCLUDED.account_id, name = EXCLUDED.name, merchant = EXCLUDED.merchant,
             amount = EXCLUDED.amount, frequency = EXCLUDED.frequency, category = EXCLUDED.category,
             next_renewal_date = EXCLUDED.next_renewal_date, previous_amount = EXCLUDED.previous_amount,
             price_change_detected = EXCLUDED.price_change_detected, status = EXCLUDED.status, notes = EXCLUDED.notes, updated_at = EXCLUDED.updated_at;`,
          [
            sub.id,
            sub.userId,
            sub.accountId || null,
            sub.name,
            sub.merchant,
            sub.amount,
            sub.frequency || 'MONTHLY',
            sub.category || 'Subscriptions',
            sub.nextRenewalDate || sub.nextBillingDate || null,
            sub.previousAmount || null,
            sub.priceChangeDetected ? 1 : 0,
            sub.status,
            sub.notes || null,
            sub.createdAt,
            sub.updatedAt,
          ]
        );
      }

      for (const [, loan] of dbInstance.loans || []) {
        await tx.execute(
          `INSERT INTO loans (id, user_id, name, lender, loan_type, rate_type, principal, outstanding_balance, interest_rate, emi_amount, due_date, start_date, maturity_date, tenure_months, remaining_tenure_months, status, notes, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name, lender = EXCLUDED.lender, loan_type = EXCLUDED.loan_type, rate_type = EXCLUDED.rate_type,
             principal = EXCLUDED.principal, outstanding_balance = EXCLUDED.outstanding_balance, interest_rate = EXCLUDED.interest_rate,
             emi_amount = EXCLUDED.emi_amount, due_date = EXCLUDED.due_date, start_date = EXCLUDED.start_date,
             maturity_date = EXCLUDED.maturity_date, tenure_months = EXCLUDED.tenure_months,
             remaining_tenure_months = EXCLUDED.remaining_tenure_months, status = EXCLUDED.status,
             notes = EXCLUDED.notes, updated_at = EXCLUDED.updated_at;`,
          [
            loan.id,
            loan.userId,
            loan.loanName,
            loan.lender,
            loan.loanType || 'PERSONAL_LOAN',
            loan.rateType === 'VARIABLE' ? 'VARIABLE' : 'FIXED',
            formatMoneyDecimal(loan.principal),
            formatMoneyDecimal(loan.outstandingBalance),
            loan.interestRate,
            formatMoneyDecimal(loan.emi),
            loan.dueDate,
            loan.startDate || null,
            loan.maturityDate || null,
            loan.tenureMonths || 60,
            loan.remainingMonths ?? loan.tenureMonths ?? 60,
            loan.status,
            loan.notes || null,
            loan.createdAt,
            loan.updatedAt,
          ]
        );
      }

      for (const [, bud] of dbInstance.budgets || []) {
        await tx.execute(
          `INSERT INTO budgets (id, user_id, month, total_budget, category_budgets_json, rollover_enabled, alert_thresholds_json, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO UPDATE SET
             month = EXCLUDED.month, total_budget = EXCLUDED.total_budget, category_budgets_json = EXCLUDED.category_budgets_json,
             rollover_enabled = EXCLUDED.rollover_enabled, alert_thresholds_json = EXCLUDED.alert_thresholds_json, updated_at = EXCLUDED.updated_at;`,
          [
            bud.id,
            bud.userId,
            bud.month,
            bud.totalBudget,
            JSON.stringify(bud.categoryBudgets || {}),
            bud.rolloverEnabled ? 1 : 0,
            JSON.stringify(bud.alertThresholds || { warning: 70, critical: 90 }),
            bud.createdAt,
            bud.updatedAt,
          ]
        );
      }

      for (const [, goal] of dbInstance.goals || []) {
        await tx.execute(
          `INSERT INTO goals (id, user_id, title, target_amount, current_amount, target_date, monthly_contribution, priority, category, estimated_completion_date, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (id) DO UPDATE SET
             title = EXCLUDED.title, target_amount = EXCLUDED.target_amount, current_amount = EXCLUDED.current_amount,
             target_date = EXCLUDED.target_date, monthly_contribution = EXCLUDED.monthly_contribution,
             priority = EXCLUDED.priority, category = EXCLUDED.category, estimated_completion_date = EXCLUDED.estimated_completion_date,
             updated_at = EXCLUDED.updated_at;`,
          [
            goal.id,
            goal.userId,
            goal.title,
            goal.targetAmount,
            goal.currentAmount,
            goal.targetDate || null,
            goal.monthlyContribution || 0,
            goal.priority || 'MEDIUM',
            goal.category || null,
            goal.estimatedCompletionDate || null,
            goal.createdAt,
            goal.updatedAt,
          ]
        );
      }

      for (const [, rcpt] of dbInstance.receipts || []) {
        await tx.execute(
          `INSERT INTO receipts (id, user_id, merchant, date, amount, tax_amount, currency, category, payment_method, ocr_confidence, raw_text, line_items_json, processing_status, linked_transaction_id, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
           ON CONFLICT (id) DO UPDATE SET
             merchant = EXCLUDED.merchant, date = EXCLUDED.date, amount = EXCLUDED.amount, tax_amount = EXCLUDED.tax_amount,
             currency = EXCLUDED.currency, category = EXCLUDED.category, payment_method = EXCLUDED.payment_method,
             ocr_confidence = EXCLUDED.ocr_confidence, raw_text = EXCLUDED.raw_text, line_items_json = EXCLUDED.line_items_json,
             processing_status = EXCLUDED.processing_status, linked_transaction_id = EXCLUDED.linked_transaction_id, updated_at = EXCLUDED.updated_at;`,
          [
            rcpt.id,
            rcpt.userId,
            rcpt.merchant,
            rcpt.date,
            rcpt.amount,
            rcpt.tax || 0,
            rcpt.currency || 'INR',
            rcpt.category,
            rcpt.paymentMethod || null,
            rcpt.ocrConfidence || 0,
            rcpt.rawText || null,
            JSON.stringify(rcpt.items || []),
            rcpt.processingStatus || 'UNLINKED',
            rcpt.linkedTransactionId || null,
            rcpt.createdAt,
            rcpt.updatedAt,
          ]
        );
      }

      for (const [, notif] of dbInstance.notifications || []) {
        await tx.execute(
          `INSERT INTO notifications (id, user_id, type, title, message, severity, is_read, related_record_id, action_url, timestamp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (id) DO UPDATE SET
             type = EXCLUDED.type, title = EXCLUDED.title, message = EXCLUDED.message, severity = EXCLUDED.severity,
             is_read = EXCLUDED.is_read, related_record_id = EXCLUDED.related_record_id, action_url = EXCLUDED.action_url;`,
          [
            notif.id,
            notif.userId,
            notif.type,
            notif.title,
            notif.message,
            notif.severity || 'INFO',
            notif.isRead ? 1 : 0,
            notif.relatedRecordId || null,
            notif.actionUrl || null,
            notif.timestamp,
          ]
        );
      }

      for (const [, kyc] of dbInstance.kycRecords || []) {
        await tx.execute(
          `INSERT INTO kyc_records (id, user_id, full_name, date_of_birth, address, country, document_type, document_number, masked_document_number, status, document_image_uri, private_file_id, ocr_extracted_json, reviewer_notes, submitted_at, verified_at, rejection_reason, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
           ON CONFLICT (user_id) DO UPDATE SET
             full_name = EXCLUDED.full_name, date_of_birth = EXCLUDED.date_of_birth, address = EXCLUDED.address,
             country = EXCLUDED.country, document_type = EXCLUDED.document_type, document_number = EXCLUDED.document_number,
             masked_document_number = EXCLUDED.masked_document_number, status = EXCLUDED.status,
             document_image_uri = EXCLUDED.document_image_uri, private_file_id = EXCLUDED.private_file_id,
             ocr_extracted_json = EXCLUDED.ocr_extracted_json,
             reviewer_notes = EXCLUDED.reviewer_notes, submitted_at = EXCLUDED.submitted_at,
             verified_at = EXCLUDED.verified_at, rejection_reason = EXCLUDED.rejection_reason, updated_at = EXCLUDED.updated_at;`,
          [
            kyc.id,
            kyc.userId,
            kyc.fullName,
            kyc.dateOfBirth ? encryptSensitiveField(kyc.dateOfBirth) : null,
            kyc.address ? encryptSensitiveField(kyc.address) : null,
            kyc.country || 'India',
            kyc.documentType,
            encryptSensitiveField(kyc.documentNumber || kyc.maskedDocumentNumber),
            kyc.maskedDocumentNumber,
            kyc.status,
            null,
            kyc.privateFileId || null,
            kyc.ocrExtractedData
              ? encryptSensitiveField(JSON.stringify(kyc.ocrExtractedData))
              : null,
            kyc.reviewerNotes || null,
            kyc.submittedAt || null,
            kyc.verifiedAt || null,
            kyc.rejectionReason || null,
            kyc.createdAt,
            kyc.updatedAt,
          ]
        );
      }
    });
  }

  public async hydrateUserTenantData(userId: string, dbInstance: any): Promise<void> {
    if (!dbInstance || !userId) return;

    try {
      const user = await this.getUserById(userId);
      if (user) {
        dbInstance.users.set(user.id, user);
      }

      const profile = await this.getProfileForUser(userId);
      if (profile) {
        dbInstance.profiles.set(profile.userId, profile);
      }

      const accRows = await this.query(`SELECT * FROM accounts WHERE user_id = $1;`, [userId]);
      for (const row of accRows) {
        dbInstance.accounts.set(row.id, {
          id: row.id,
          userId: row.user_id,
          name: row.name,
          institution: row.institution,
          accountType: row.account_type,
          maskedIdentifier: row.masked_identifier,
          currency: row.currency || 'INR',
          openingBalance: Number(row.opening_balance),
          currentBalance: Number(row.current_balance),
          availableBalance: Number(row.available_balance),
          creditLimit: row.credit_limit !== null ? Number(row.credit_limit) : undefined,
          status: row.status,
          isDemo: Boolean(row.is_demo),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const txRows = await this.query(`SELECT * FROM transactions WHERE user_id = $1;`, [userId]);
      for (const row of txRows) {
        dbInstance.transactions.set(row.id, {
          id: row.id,
          userId: row.user_id,
          accountId: row.account_id || undefined,
          receiptId: row.receipt_id || undefined,
          billId: row.bill_id || undefined,
          source: row.source || 'MANUAL',
          date: row.date,
          description: row.description,
          cleanDescription: row.clean_description || row.description,
          amount: Number(row.amount),
          type: row.type,
          category: row.category,
          paymentMethod: row.payment_method,
          merchant: row.merchant,
          notes: row.notes || undefined,
          isRecurring: Boolean(row.is_recurring),
          recurringFrequency: row.recurring_frequency || undefined,
          aiConfidence: row.ai_confidence !== null ? Number(row.ai_confidence) : 95,
          aiPredictedCategory: row.ai_predicted_category || row.category,
          userCorrected: Boolean(row.user_corrected),
          originalCurrency: row.original_currency || undefined,
          originalAmount:
            row.original_amount !== null && row.original_amount !== undefined
              ? Number(row.original_amount)
              : undefined,
          exchangeRate:
            row.exchange_rate !== null && row.exchange_rate !== undefined
              ? Number(row.exchange_rate)
              : undefined,
          convertedCurrency: row.converted_currency || undefined,
          blockchainHash: row.blockchain_hash,
          blockNumber: Number(row.block_number),
          blockchainVerified: Boolean(row.blockchain_verified),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const budRows = await this.query(`SELECT * FROM budgets WHERE user_id = $1;`, [userId]);
      for (const row of budRows) {
        dbInstance.budgets.set(row.id, {
          id: row.id,
          userId: row.user_id,
          month: row.month,
          totalBudget: Number(row.total_budget),
          categoryBudgets: row.category_budgets_json ? JSON.parse(row.category_budgets_json) : {},
          rolloverEnabled: Boolean(row.rollover_enabled),
          alertThresholds: row.alert_thresholds_json
            ? JSON.parse(row.alert_thresholds_json)
            : { warning: 70, critical: 90 },
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const goalRows = await this.query(`SELECT * FROM goals WHERE user_id = $1;`, [userId]);
      for (const row of goalRows) {
        dbInstance.goals.set(row.id, {
          id: row.id,
          userId: row.user_id,
          title: row.title,
          targetAmount: Number(row.target_amount),
          currentAmount: Number(row.current_amount),
          targetDate: row.target_date || undefined,
          monthlyContribution: Number(row.monthly_contribution || 0),
          priority: row.priority || 'MEDIUM',
          category: row.category || undefined,
          estimatedCompletionDate: row.estimated_completion_date || undefined,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const billRows = await this.query(`SELECT * FROM bills WHERE user_id = $1;`, [userId]);
      for (const row of billRows) {
        dbInstance.bills.set(row.id, {
          id: row.id,
          userId: row.user_id,
          accountId: row.account_id || undefined,
          name: row.name,
          merchant: row.merchant,
          amount: Number(row.amount),
          category: row.category,
          dueDate: row.due_date,
          frequency: row.frequency || 'MONTHLY',
          autoPaid: Boolean(row.auto_paid),
          status: row.status,
          linkedTransactionId: row.linked_transaction_id || undefined,
          notes: row.notes || undefined,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const subRows = await this.query(`SELECT * FROM subscriptions WHERE user_id = $1;`, [userId]);
      for (const row of subRows) {
        dbInstance.subscriptions.set(row.id, {
          id: row.id,
          userId: row.user_id,
          accountId: row.account_id || undefined,
          name: row.name,
          merchant: row.merchant,
          amount: Number(row.amount),
          frequency: row.frequency || 'MONTHLY',
          category: row.category || 'Subscriptions',
          nextBillingDate: row.next_renewal_date,
          nextRenewalDate: row.next_renewal_date,
          monthlyCost: Number(row.amount),
          annualCost: row.frequency === 'ANNUAL' ? Number(row.amount) : Number(row.amount) * 12,
          previousAmount: row.previous_amount !== null ? Number(row.previous_amount) : undefined,
          priceChangeDetected: Boolean(row.price_change_detected),
          status: row.status,
          linkedTransactionId: row.linked_transaction_id || undefined,
          notes: row.notes || undefined,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const loanRows = await this.query(`SELECT * FROM loans WHERE user_id = $1;`, [userId]);
      for (const row of loanRows) {
        dbInstance.loans.set(row.id, this.mapLoanRow(row));
      }

      const rcptRows = await this.query(`SELECT * FROM receipts WHERE user_id = $1;`, [userId]);
      for (const row of rcptRows) {
        dbInstance.receipts.set(row.id, {
          id: row.id,
          userId: row.user_id,
          merchant: row.merchant,
          date: row.date,
          amount: Number(row.amount),
          tax: Number(row.tax_amount || 0),
          currency: row.currency || 'INR',
          category: row.category,
          paymentMethod: row.payment_method || undefined,
          ocrConfidence: Number(row.ocr_confidence || 0),
          rawText: row.raw_text || undefined,
          lineItems: row.line_items_json ? JSON.parse(row.line_items_json) : [],
          imageUrl: row.image_url || undefined,
          processingStatus: row.processing_status || 'UNLINKED',
          linkedTransactionId: row.linked_transaction_id || undefined,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const notifRows = await this.query(`SELECT * FROM notifications WHERE user_id = $1;`, [
        userId,
      ]);
      for (const row of notifRows) {
        dbInstance.notifications.set(row.id, {
          id: row.id,
          userId: row.user_id,
          type: row.type,
          title: row.title,
          message: row.message,
          severity: row.severity,
          isRead: Boolean(row.is_read),
          relatedRecordId: row.related_record_id || undefined,
          actionUrl: row.action_url || undefined,
          timestamp: row.timestamp,
        });
      }

      const kycRows = await this.query(`SELECT * FROM kyc_records WHERE user_id = $1;`, [userId]);
      if (kycRows.length > 0) {
        dbInstance.kycRecords.set(kycRows[0].user_id, this.mapKycRow(kycRows[0]));
      }
    } catch (err) {
      console.error(`[PostgresAdapter] Error hydrating tenant data for user ${userId}:`, err);
    }
  }

  public async hydrateMemoryDb(dbInstance: any): Promise<void> {
    if (!dbInstance) return;

    try {
      const userRows = await this.query(`SELECT * FROM users;`);
      for (const row of userRows) {
        dbInstance.users.set(row.id, {
          id: row.id,
          email: row.email,
          name: row.name,
          passwordHash: row.password_hash,
          salt: row.salt,
          role: row.role || 'USER',
          mfaEnabled: Boolean(row.mfa_enabled),
          mfaSecret: row.mfa_secret || undefined,
          mfaRecoveryCodes: row.mfa_recovery_codes_json
            ? JSON.parse(row.mfa_recovery_codes_json)
            : undefined,
          isEmailVerified: Boolean(row.is_email_verified),
          sessionTimeoutMinutes: row.session_timeout_minutes || 30,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          lastLoginAt: row.last_login_at || undefined,
          lastLoginIp: row.last_login_ip || undefined,
        });
      }

      const profRows = await this.query(`SELECT * FROM profiles;`);
      for (const row of profRows) {
        dbInstance.profiles.set(row.user_id, {
          userId: row.user_id,
          preferredCurrency: row.preferred_currency || 'INR',
          monthlyIncomeRange: row.monthly_income_range || undefined,
          majorCategories: row.major_categories_json ? JSON.parse(row.major_categories_json) : [],
          budgetThresholds: row.budget_thresholds_json
            ? JSON.parse(row.budget_thresholds_json)
            : { normalWarning: 70, highWarning: 90, criticalLimit: 100 },
          privacySettings: row.privacy_settings_json
            ? JSON.parse(row.privacy_settings_json)
            : undefined,
          onboardingCompleted: Boolean(row.onboarding_completed),
        });
      }

      const sessRows = await this.query(`SELECT * FROM sessions;`);
      for (const row of sessRows) {
        dbInstance.sessions.set(row.id, {
          id: row.id,
          token: row.token,
          userId: row.user_id,
          device: row.device || 'Web Browser',
          browser: row.browser || 'Chrome Engine',
          ip: row.ip || '127.0.0.1',
          location: row.location || 'Local Secure Session',
          createdAt: row.created_at,
          lastActiveAt: row.last_active_at,
          expiresAt: Number(row.expires_at),
          isCurrent: Boolean(row.is_current),
        });
      }

      const accRows = await this.query(`SELECT * FROM accounts;`);
      for (const row of accRows) {
        dbInstance.accounts.set(row.id, {
          id: row.id,
          userId: row.user_id,
          name: row.name,
          institution: row.institution,
          accountType: row.account_type,
          maskedIdentifier: row.masked_identifier,
          currency: row.currency || 'INR',
          openingBalance: Number(row.opening_balance),
          currentBalance: Number(row.current_balance),
          availableBalance: Number(row.available_balance),
          creditLimit: row.credit_limit !== null ? Number(row.credit_limit) : undefined,
          status: row.status,
          isDemo: Boolean(row.is_demo),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const txRows = await this.query(`SELECT * FROM transactions;`);
      for (const row of txRows) {
        dbInstance.transactions.set(row.id, {
          id: row.id,
          userId: row.user_id,
          accountId: row.account_id || undefined,
          receiptId: row.receipt_id || undefined,
          billId: row.bill_id || undefined,
          source: row.source || 'MANUAL',
          date: row.date,
          description: row.description,
          cleanDescription: row.clean_description || row.description,
          amount: Number(row.amount),
          type: row.type,
          category: row.category,
          paymentMethod: row.payment_method,
          merchant: row.merchant,
          notes: row.notes || undefined,
          isRecurring: Boolean(row.is_recurring),
          recurringFrequency: row.recurring_frequency || undefined,
          aiConfidence: row.ai_confidence !== null ? Number(row.ai_confidence) : 95,
          aiPredictedCategory: row.ai_predicted_category || row.category,
          userCorrected: Boolean(row.user_corrected),
          originalCurrency: row.original_currency || undefined,
          originalAmount:
            row.original_amount !== null && row.original_amount !== undefined
              ? Number(row.original_amount)
              : undefined,
          exchangeRate:
            row.exchange_rate !== null && row.exchange_rate !== undefined
              ? Number(row.exchange_rate)
              : undefined,
          convertedCurrency: row.converted_currency || undefined,
          blockchainHash: row.blockchain_hash,
          blockNumber: Number(row.block_number),
          blockchainVerified: Boolean(row.blockchain_verified),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const budRows = await this.query(`SELECT * FROM budgets;`);
      for (const row of budRows) {
        dbInstance.budgets.set(row.id, {
          id: row.id,
          userId: row.user_id,
          month: row.month,
          totalBudget: Number(row.total_budget),
          categoryBudgets: row.category_budgets_json ? JSON.parse(row.category_budgets_json) : {},
          rolloverEnabled: Boolean(row.rollover_enabled),
          alertThresholds: row.alert_thresholds_json
            ? JSON.parse(row.alert_thresholds_json)
            : { warning: 70, critical: 90 },
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const goalRows = await this.query(`SELECT * FROM goals;`);
      for (const row of goalRows) {
        dbInstance.goals.set(row.id, {
          id: row.id,
          userId: row.user_id,
          title: row.title,
          targetAmount: Number(row.target_amount),
          currentAmount: Number(row.current_amount),
          targetDate: row.target_date || undefined,
          monthlyContribution: Number(row.monthly_contribution || 0),
          priority: row.priority || 'MEDIUM',
          category: row.category || undefined,
          estimatedCompletionDate: row.estimated_completion_date || undefined,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const billRows = await this.query(`SELECT * FROM bills;`);
      for (const row of billRows) {
        dbInstance.bills.set(row.id, {
          id: row.id,
          userId: row.user_id,
          accountId: row.account_id || undefined,
          name: row.name,
          merchant: row.merchant,
          amount: Number(row.amount),
          category: row.category,
          dueDate: row.due_date,
          frequency: row.frequency || 'MONTHLY',
          autoPaid: Boolean(row.auto_paid),
          status: row.status,
          linkedTransactionId: row.linked_transaction_id || undefined,
          notes: row.notes || undefined,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const subRows = await this.query(`SELECT * FROM subscriptions;`);
      for (const row of subRows) {
        dbInstance.subscriptions.set(row.id, {
          id: row.id,
          userId: row.user_id,
          accountId: row.account_id || undefined,
          name: row.name,
          merchant: row.merchant,
          amount: Number(row.amount),
          frequency: row.frequency || 'MONTHLY',
          category: row.category || 'Subscriptions',
          nextBillingDate: row.next_renewal_date,
          nextRenewalDate: row.next_renewal_date,
          monthlyCost: Number(row.amount),
          annualCost: row.frequency === 'ANNUAL' ? Number(row.amount) : Number(row.amount) * 12,
          previousAmount: row.previous_amount !== null ? Number(row.previous_amount) : undefined,
          priceChangeDetected: Boolean(row.price_change_detected),
          status: row.status,
          linkedTransactionId: row.linked_transaction_id || undefined,
          notes: row.notes || undefined,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const loanRows = await this.query(`SELECT * FROM loans;`);
      for (const row of loanRows) {
        dbInstance.loans.set(row.id, this.mapLoanRow(row));
      }

      const rcptRows = await this.query(`SELECT * FROM receipts;`);
      for (const row of rcptRows) {
        dbInstance.receipts.set(row.id, {
          id: row.id,
          userId: row.user_id,
          merchant: row.merchant,
          date: row.date,
          amount: Number(row.amount),
          tax: Number(row.tax_amount || 0),
          currency: row.currency || 'INR',
          category: row.category,
          paymentMethod: row.payment_method || undefined,
          ocrConfidence: Number(row.ocr_confidence || 0),
          rawText: row.raw_text || undefined,
          items: row.line_items_json ? JSON.parse(row.line_items_json) : [],
          processingStatus: row.processing_status || 'UNLINKED',
          linkedTransactionId: row.linked_transaction_id || undefined,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }

      const notifRows = await this.query(`SELECT * FROM notifications;`);
      for (const row of notifRows) {
        dbInstance.notifications.set(row.id, {
          id: row.id,
          userId: row.user_id,
          type: row.type,
          title: row.title,
          message: row.message,
          severity: row.severity || 'INFO',
          isRead: Boolean(row.is_read),
          relatedRecordId: row.related_record_id || undefined,
          actionUrl: row.action_url || undefined,
          timestamp: row.timestamp,
        });
      }

      const audRows = await this.query(`SELECT * FROM audit_events;`);
      for (const row of audRows) {
        dbInstance.auditEvents.set(row.id, {
          id: row.id,
          userId: row.user_id,
          eventType: row.event_type,
          description: row.description,
          ipAddress: row.ip_address || '127.0.0.1',
          userAgent: 'Aegis Client Engine',
          timestamp: row.timestamp,
          blockchainTxId: row.sha256_hash || undefined,
        });
      }

      const kycRows = await this.query(`SELECT * FROM kyc_records;`);
      for (const row of kycRows) {
        dbInstance.kycRecords.set(row.user_id, this.mapKycRow(row));
      }

      console.log(
        `[PostgresAdapter] Successfully hydrated memory cache from PostgreSQL (${dbInstance.users.size} users, ${dbInstance.accounts.size} accounts, ${dbInstance.transactions.size} transactions).`
      );
    } catch (err) {
      console.error('[PostgresAdapter] Hydration from PostgreSQL failed:', err);
    }
  }

  public async saveBlockchainBlock(block: BlockchainBlock): Promise<void> {
    await this.execute(
      `INSERT INTO blockchain_blocks (block_number, channel_id, previous_hash, merkle_root, timestamp, transaction_count, endorsements_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (block_number) DO NOTHING;`,
      [
        block.blockNumber,
        block.channelId,
        block.previousHash,
        block.merkleRoot,
        block.timestamp,
        block.transactionCount,
        JSON.stringify(block.endorsements || []),
      ]
    );
  }

  public async saveBlockchainRecord(record: BlockchainRecord): Promise<void> {
    await this.execute(
      `INSERT INTO blockchain_records (
         id, block_number, channel_id, event_type, record_id, sha256_hash, msp_id, timestamp,
         verification_status, tx_id, user_id, revision_number, previous_record_hash,
         supersedes_record_id, correction_reason, record_index
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       ON CONFLICT (id) DO NOTHING;`,
      [
        record.id,
        record.blockNumber,
        record.channelId,
        record.eventType,
        record.recordId,
        record.sha256Hash,
        record.mspId,
        record.timestamp,
        record.verificationStatus,
        record.txId,
        record.userId || null,
        record.revisionNumber ?? 1,
        record.previousRecordHash || null,
        record.supersedesRecordId || null,
        record.correctionReason || null,
        record.recordIndex ?? 0,
      ]
    );
  }

  public async appendLedgerBlockAtomic(input: {
    genesisBlock: BlockchainBlock;
    channelId: string;
    mspId: string;
    endorsements: string[];
    record: Omit<
      BlockchainRecord,
      'blockNumber' | 'revisionNumber' | 'previousRecordHash' | 'supersedesRecordId' | 'recordIndex'
    > & {
      revisionNumber?: number;
      previousRecordHash?: string;
      supersedesRecordId?: string;
      recordIndex?: number;
    };
  }): Promise<{ block: BlockchainBlock; record: BlockchainRecord }> {
    return this.withTransaction(async (tx) => {
      // Transaction-scoped advisory lock serializes concurrent ledger appends cleanly across workers
      await tx.query(`SELECT pg_advisory_xact_lock(74190231);`);

      let tipRows = await tx.query<{ block_number: number; merkle_root: string }>(
        `SELECT block_number, merkle_root FROM blockchain_blocks ORDER BY block_number DESC LIMIT 1;`
      );

      if (tipRows.length === 0) {
        await tx.saveBlockchainBlock(input.genesisBlock);
        for (const genRec of input.genesisBlock.records || []) {
          await tx.saveBlockchainRecord(genRec);
        }
        tipRows = [
          {
            block_number: input.genesisBlock.blockNumber,
            merkle_root: input.genesisBlock.merkleRoot,
          },
        ];
      }

      const prevBlockNum = Number(tipRows[0].block_number);
      const prevMerkleRoot = String(tipRows[0].merkle_root);
      const nextBlockNumber = prevBlockNum + 1;

      const prevRevRows = await tx.query<{
        id: string;
        sha256_hash: string;
        revision_number: number;
      }>(
        `SELECT id, sha256_hash, revision_number FROM blockchain_records
         WHERE record_id = $1
         ORDER BY revision_number DESC, block_number DESC
         LIMIT 1;`,
        [input.record.recordId]
      );

      const priorRev = prevRevRows[0];
      const revisionNumber =
        input.record.revisionNumber ?? (priorRev ? Number(priorRev.revision_number || 1) + 1 : 1);
      const previousRecordHash =
        input.record.previousRecordHash ?? (priorRev ? String(priorRev.sha256_hash) : undefined);
      const supersedesRecordId =
        input.record.supersedesRecordId ?? (priorRev ? String(priorRev.id) : undefined);

      const eventType =
        priorRev && input.record.eventType === 'TRANSACTION_RECORDED'
          ? 'TRANSACTION_CORRECTED'
          : input.record.eventType;

      const record: BlockchainRecord = {
        ...input.record,
        eventType,
        blockNumber: nextBlockNumber,
        revisionNumber,
        previousRecordHash,
        supersedesRecordId,
        recordIndex: input.record.recordIndex ?? 0,
      };

      const merkleRoot = computeBlockMerkleRoot(prevMerkleRoot, [record]);
      const block: BlockchainBlock = {
        blockNumber: nextBlockNumber,
        channelId: input.channelId,
        previousHash: prevMerkleRoot,
        merkleRoot,
        timestamp: record.timestamp,
        transactionCount: 1,
        endorsements: input.endorsements,
        records: [record],
      };

      await tx.saveBlockchainBlock(block);
      await tx.saveBlockchainRecord(record);

      return { block, record };
    });
  }

  public async getBlockchainRecordHistory(recordId: string): Promise<BlockchainRecord[]> {
    const rows = await this.query<Record<string, unknown>>(
      `SELECT * FROM blockchain_records
       WHERE record_id = $1
       ORDER BY revision_number ASC, block_number ASC, record_index ASC;`,
      [recordId]
    );
    return rows.map((r) => ({
      id: String(r.id),
      blockNumber: Number(r.block_number),
      channelId: String(r.channel_id),
      eventType: String(r.event_type) as BlockchainRecord['eventType'],
      recordId: String(r.record_id),
      sha256Hash: String(r.sha256_hash),
      mspId: String(r.msp_id),
      timestamp: String(r.timestamp),
      verificationStatus: String(r.verification_status) as BlockchainRecord['verificationStatus'],
      txId: String(r.tx_id),
      userId: r.user_id ? String(r.user_id) : undefined,
      revisionNumber: Number(r.revision_number ?? 1),
      previousRecordHash: r.previous_record_hash ? String(r.previous_record_hash) : undefined,
      supersedesRecordId: r.supersedes_record_id ? String(r.supersedes_record_id) : undefined,
      correctionReason: r.correction_reason ? String(r.correction_reason) : undefined,
      recordIndex: Number(r.record_index ?? 0),
    }));
  }

  public async saveLedgerCheckpoint(checkpoint: LedgerCheckpoint): Promise<void> {
    await this.execute(
      `INSERT INTO ledger_checkpoints (
         id, block_number, merkle_root, chain_length, signature_algorithm, signature,
         anchor_type, external_reference, created_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (id) DO NOTHING;`,
      [
        checkpoint.id,
        checkpoint.blockNumber,
        checkpoint.merkleRoot,
        checkpoint.chainLength,
        checkpoint.signatureAlgorithm,
        checkpoint.signature,
        checkpoint.anchorType,
        checkpoint.externalReference || null,
        checkpoint.createdAt,
      ]
    );
  }

  public async getLedgerCheckpoints(limit: number = 25): Promise<LedgerCheckpoint[]> {
    const rows = await this.query<Record<string, unknown>>(
      `SELECT * FROM ledger_checkpoints ORDER BY block_number DESC, created_at DESC LIMIT $1;`,
      [Math.max(1, Math.min(100, limit))]
    );
    return rows.map((r) => ({
      id: String(r.id),
      blockNumber: Number(r.block_number),
      merkleRoot: String(r.merkle_root),
      chainLength: Number(r.chain_length),
      signatureAlgorithm: String(r.signature_algorithm),
      signature: String(r.signature),
      anchorType: String(r.anchor_type) as LedgerCheckpoint['anchorType'],
      externalReference: r.external_reference ? String(r.external_reference) : undefined,
      createdAt: String(r.created_at),
    }));
  }

  public async loadBlockchainState(): Promise<{
    blocks: BlockchainBlock[];
    records: BlockchainRecord[];
  }> {
    try {
      const blockRows = await this.query(
        `SELECT * FROM blockchain_blocks ORDER BY block_number ASC;`
      );
      const recordRows = await this.query(
        `SELECT * FROM blockchain_records ORDER BY block_number ASC, record_index ASC, revision_number ASC;`
      );

      const records: BlockchainRecord[] = recordRows.map((r) => ({
        id: r.id,
        blockNumber: Number(r.block_number),
        channelId: r.channel_id,
        eventType: r.event_type as any,
        recordId: r.record_id,
        sha256Hash: r.sha256_hash,
        mspId: r.msp_id,
        timestamp: r.timestamp,
        verificationStatus: r.verification_status as any,
        txId: r.tx_id,
        userId: r.user_id || undefined,
        revisionNumber: Number(r.revision_number ?? 1),
        previousRecordHash: r.previous_record_hash || undefined,
        supersedesRecordId: r.supersedes_record_id || undefined,
        correctionReason: r.correction_reason || undefined,
        recordIndex: Number(r.record_index ?? 0),
      }));

      const recordMap = new Map<number, BlockchainRecord[]>();
      for (const rec of records) {
        if (!recordMap.has(rec.blockNumber)) {
          recordMap.set(rec.blockNumber, []);
        }
        recordMap.get(rec.blockNumber)!.push(rec);
      }

      const blocks: BlockchainBlock[] = blockRows.map((b) => ({
        blockNumber: Number(b.block_number),
        channelId: b.channel_id,
        previousHash: b.previous_hash,
        merkleRoot: b.merkle_root,
        timestamp: b.timestamp,
        transactionCount: Number(b.transaction_count),
        endorsements: JSON.parse(b.endorsements_json || '[]'),
        records: recordMap.get(Number(b.block_number)) || [],
      }));

      return { blocks, records };
    } catch {
      return { blocks: [], records: [] };
    }
  }

  private mapImportBatchRow(r: any): ImportBatchRecord {
    return {
      id: String(r.id),
      userId: String(r.user_id),
      accountId: r.account_id ? String(r.account_id) : undefined,
      fileName: String(r.file_name),
      fileHash: String(r.file_hash),
      detectedCurrency: r.detected_currency ? String(r.detected_currency) : undefined,
      totalRows: Number(r.total_rows || 0),
      importedCount: Number(r.imported_count || 0),
      skippedCount: Number(r.skipped_count || 0),
      failedCount: Number(r.failed_count || 0),
      netBalanceDelta: Number(r.net_balance_delta || 0),
      status: String(r.status || 'COMPLETED') as ImportBatchStatus,
      errors: r.errors_json ? JSON.parse(String(r.errors_json)) : [],
      importedTransactionIds: r.imported_tx_ids_json
        ? JSON.parse(String(r.imported_tx_ids_json))
        : [],
      createdAt: String(r.created_at),
      rolledBackAt: r.rolled_back_at ? String(r.rolled_back_at) : undefined,
    };
  }

  public async getImportBatchesForUser(userId: string): Promise<ImportBatchRecord[]> {
    const rows = await this.query(
      `SELECT * FROM import_batches WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50;`,
      [userId]
    );
    return rows.map((r) => this.mapImportBatchRow(r));
  }

  public async getImportBatchForUser(
    batchId: string,
    userId: string
  ): Promise<ImportBatchRecord | null> {
    const rows = await this.query(`SELECT * FROM import_batches WHERE id = $1 AND user_id = $2;`, [
      batchId,
      userId,
    ]);
    if (rows.length === 0) return null;
    return this.mapImportBatchRow(rows[0]);
  }

  public async getTransactionsByImportBatch(
    batchId: string,
    userId: string
  ): Promise<Transaction[]> {
    const rows = await this.query(
      `SELECT * FROM transactions WHERE user_id = $1 AND import_batch_id = $2 ORDER BY date DESC, created_at DESC;`,
      [userId, batchId]
    );
    return rows.map((r: any) => ({
      id: r.id,
      userId: r.user_id,
      accountId: r.account_id || undefined,
      receiptId: r.receipt_id || undefined,
      billId: r.bill_id || undefined,
      importBatchId: r.import_batch_id || undefined,
      source: r.source || 'CSV_IMPORT',
      date: r.date,
      description: r.description,
      cleanDescription: r.clean_description || r.description,
      amount: Number(r.amount),
      type: r.type,
      category: r.category,
      paymentMethod: r.payment_method,
      merchant: r.merchant,
      notes: r.notes || undefined,
      isRecurring: Boolean(r.is_recurring),
      recurringFrequency: r.recurring_frequency || undefined,
      aiConfidence: Number(r.ai_confidence || 90),
      aiPredictedCategory: r.ai_predicted_category || r.category,
      userCorrected: Boolean(r.user_corrected),
      isReversed: Boolean(r.is_reversed),
      blockchainHash: r.blockchain_hash,
      blockNumber: Number(r.block_number || 0),
      blockchainVerified: Boolean(r.blockchain_verified),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  public async commitImportBatchAtomic(data: {
    batch: ImportBatchRecord;
    transactions: Transaction[];
    account?: FinancialAccount;
    auditEvent: AuditEvent;
    ledgerRecords: BlockchainRecord[];
  }): Promise<{
    batch: ImportBatchRecord;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
  }> {
    return this.withTransaction(async (tx) => {
      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;
      const nowIso = new Date().toISOString();

      let lockedAccRow: any = null;
      if (data.account) {
        const accRows = await tx.query(
          `SELECT current_balance, account_type, credit_limit, status FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
          [data.account.id, data.batch.userId]
        );
        if (accRows.length === 0) {
          throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        }
        if (String(accRows[0].status || 'ACTIVE').toUpperCase() === 'CLOSED') {
          throw new Error('ACCOUNT_ARCHIVED');
        }
        lockedAccRow = accRows[0];
      }

      let netDelta = 0;
      for (const t of data.transactions) {
        const amt = roundMoney(t.amount, 'Imported transaction amount');
        t.amount = amt;
        const delta = computeTransactionBalanceDelta(t.type, amt, {
          transferDirection: t.transferDirection,
          adjustmentDirection: t.adjustmentDirection,
        });
        netDelta = addMoney(netDelta, delta);
      }

      const persistedBatch: ImportBatchRecord = {
        ...data.batch,
        netBalanceDelta: netDelta,
        importedCount: data.transactions.length,
        importedTransactionIds: data.transactions.map((t) => t.id),
      };

      await tx.execute(
        `INSERT INTO import_batches (id, user_id, account_id, file_name, file_hash, detected_currency, total_rows, imported_count, skipped_count, failed_count, net_balance_delta, status, errors_json, imported_tx_ids_json, created_at, rolled_back_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16);`,
        [
          persistedBatch.id,
          persistedBatch.userId,
          persistedBatch.accountId || null,
          persistedBatch.fileName,
          persistedBatch.fileHash,
          persistedBatch.detectedCurrency || null,
          persistedBatch.totalRows,
          persistedBatch.importedCount,
          persistedBatch.skippedCount,
          persistedBatch.failedCount,
          formatMoneyDecimal(persistedBatch.netBalanceDelta),
          persistedBatch.status,
          JSON.stringify(persistedBatch.errors || []),
          JSON.stringify(persistedBatch.importedTransactionIds || []),
          persistedBatch.createdAt,
          persistedBatch.rolledBackAt || null,
        ]
      );

      for (const t of data.transactions) {
        await tx.execute(
          `INSERT INTO transactions (id, user_id, account_id, receipt_id, bill_id, import_batch_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26);`,
          [
            t.id,
            t.userId,
            data.account?.id || null,
            null,
            null,
            persistedBatch.id,
            'CSV_IMPORT',
            t.date,
            t.description,
            t.cleanDescription || t.description,
            formatMoneyDecimal(t.amount),
            t.type,
            t.category,
            t.paymentMethod,
            t.merchant,
            t.notes || null,
            0,
            null,
            t.aiConfidence ?? 90,
            t.aiPredictedCategory || t.category,
            0,
            t.blockchainHash,
            t.blockNumber || 0,
            1,
            t.createdAt,
            t.updatedAt,
          ]
        );
      }

      if (data.account && lockedAccRow) {
        updatedBalance = addMoney(Number(lockedAccRow.current_balance), netDelta);
        updatedAvailableBalance = computeAvailableBalance(
          String(lockedAccRow.account_type),
          updatedBalance,
          lockedAccRow.credit_limit !== null ? Number(lockedAccRow.credit_limit) : undefined
        );
        await tx.execute(
          `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
           WHERE id = $4 AND user_id = $5;`,
          [
            formatMoneyDecimal(updatedBalance),
            formatMoneyDecimal(updatedAvailableBalance),
            nowIso,
            data.account.id,
            data.batch.userId,
          ]
        );
      }

      const a = data.auditEvent;
      await tx.execute(
        `INSERT INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
        [
          a.id,
          a.userId,
          a.eventType,
          a.description,
          a.ipAddress,
          a.blockchainTxId || null,
          null,
          a.timestamp,
        ]
      );

      for (const rec of data.ledgerRecords) {
        await tx.saveBlockchainRecord(rec);
      }

      return { batch: persistedBatch, updatedBalance, updatedAvailableBalance };
    });
  }

  public async rollbackImportBatchAtomic(data: {
    batchId: string;
    userId: string;
    auditEvent: AuditEvent;
  }): Promise<{
    batch: ImportBatchRecord;
    deletedCount: number;
    deletedTransactionIds: string[];
    accountId?: string;
    updatedBalance?: number;
    updatedAvailableBalance?: number;
  }> {
    return this.withTransaction(async (tx) => {
      const batchRows = await tx.query(
        `SELECT * FROM import_batches WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
        [data.batchId, data.userId]
      );
      if (batchRows.length === 0) {
        throw new Error('IMPORT_BATCH_NOT_FOUND');
      }
      const batch = this.mapImportBatchRow(batchRows[0]);
      if (batch.status === 'ROLLED_BACK') {
        throw new Error('BATCH_ALREADY_ROLLED_BACK');
      }

      const txRows = await tx.query(
        `SELECT id, account_id, amount, type, transfer_direction, adjustment_direction FROM transactions WHERE user_id = $1 AND import_batch_id = $2;`,
        [data.userId, data.batchId]
      );

      const deletedTransactionIds = txRows.map((r: any) => String(r.id));
      const deltasByAccount = new Map<string, number>();

      for (const r of txRows) {
        if (!r.account_id) continue;
        const accId = String(r.account_id);
        const delta = computeTransactionBalanceDelta(String(r.type), Number(r.amount), {
          transferDirection: r.transfer_direction || undefined,
          adjustmentDirection: r.adjustment_direction || undefined,
        });
        deltasByAccount.set(accId, addMoney(deltasByAccount.get(accId) || 0, delta));
      }

      if (deletedTransactionIds.length > 0) {
        await tx.execute(`DELETE FROM transactions WHERE user_id = $1 AND import_batch_id = $2;`, [
          data.userId,
          data.batchId,
        ]);
      }

      const nowIso = new Date().toISOString();
      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;
      let updatedAccountId: string | undefined = batch.accountId;

      const sortedAccountIds = Array.from(deltasByAccount.keys()).sort();
      for (const accId of sortedAccountIds) {
        const appliedDelta = deltasByAccount.get(accId) || 0;
        const accRows = await tx.query(
          `SELECT current_balance, account_type, credit_limit FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE;`,
          [accId, data.userId]
        );
        if (accRows.length === 0) continue;
        const nextBal = subtractMoney(Number(accRows[0].current_balance), appliedDelta);
        const nextAvail = computeAvailableBalance(
          String(accRows[0].account_type),
          nextBal,
          accRows[0].credit_limit !== null ? Number(accRows[0].credit_limit) : undefined
        );
        await tx.execute(
          `UPDATE accounts SET current_balance = $1, available_balance = $2, version = version + 1, updated_at = $3
           WHERE id = $4 AND user_id = $5;`,
          [formatMoneyDecimal(nextBal), formatMoneyDecimal(nextAvail), nowIso, accId, data.userId]
        );
        updatedAccountId = accId;
        updatedBalance = nextBal;
        updatedAvailableBalance = nextAvail;
      }

      await tx.execute(
        `UPDATE import_batches SET status = 'ROLLED_BACK', rolled_back_at = $1 WHERE id = $2 AND user_id = $3;`,
        [nowIso, data.batchId, data.userId]
      );

      const a = data.auditEvent;
      await tx.execute(
        `INSERT INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
        [
          a.id,
          a.userId,
          a.eventType,
          a.description,
          a.ipAddress,
          a.blockchainTxId || null,
          null,
          a.timestamp,
        ]
      );

      return {
        batch: { ...batch, status: 'ROLLED_BACK', rolledBackAt: nowIso },
        deletedCount: deletedTransactionIds.length,
        deletedTransactionIds,
        accountId: updatedAccountId,
        updatedBalance,
        updatedAvailableBalance,
      };
    });
  }

  public async saveExchangeRatesBatch(records: ExchangeRateRecord[]): Promise<void> {
    if (records.length === 0) return;
    await this.withTransaction(async (tx) => {
      for (const r of records) {
        await tx.execute(
          `INSERT INTO exchange_rates (base_currency, target_currency, rate, provider, provider_url, fetched_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (base_currency, target_currency) DO UPDATE SET
             rate = EXCLUDED.rate,
             provider = EXCLUDED.provider,
             provider_url = EXCLUDED.provider_url,
             fetched_at = EXCLUDED.fetched_at,
             expires_at = EXCLUDED.expires_at;`,
          [
            r.baseCurrency.toUpperCase(),
            r.targetCurrency.toUpperCase(),
            Number(r.rate).toFixed(8),
            r.provider,
            r.providerUrl || null,
            r.fetchedAt,
            r.expiresAt,
          ]
        );
      }
    });
  }

  public async getExchangeRates(baseCurrency: string): Promise<ExchangeRateRecord[]> {
    const rows = await this.query(
      `SELECT base_currency, target_currency, rate, provider, provider_url, fetched_at, expires_at
       FROM exchange_rates
       WHERE base_currency = $1
       ORDER BY target_currency ASC;`,
      [baseCurrency.toUpperCase()]
    );
    return rows.map((r: any) => ({
      baseCurrency: String(r.base_currency),
      targetCurrency: String(r.target_currency),
      rate: Number(r.rate),
      provider: String(r.provider),
      providerUrl: r.provider_url ? String(r.provider_url) : undefined,
      fetchedAt: String(r.fetched_at),
      expiresAt: String(r.expires_at),
    }));
  }

  public async clearExchangeRates(baseCurrency?: string): Promise<void> {
    if (baseCurrency) {
      await this.execute(`DELETE FROM exchange_rates WHERE base_currency = $1;`, [
        baseCurrency.toUpperCase(),
      ]);
    } else {
      await this.execute(`DELETE FROM exchange_rates;`);
    }
  }

  public async saveCategoryFeedback(record: CategoryFeedbackRecord): Promise<void> {
    await this.execute(
      `INSERT INTO ai_category_feedback (id, user_id, description, original_prediction, user_category, timestamp)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE SET
         description = EXCLUDED.description,
         original_prediction = EXCLUDED.original_prediction,
         user_category = EXCLUDED.user_category,
         timestamp = EXCLUDED.timestamp;`,
      [
        record.id,
        record.userId,
        record.description,
        record.originalPrediction || null,
        record.userCategory,
        record.timestamp,
      ]
    );
  }

  public async getCategoryFeedbackForUser(userId: string): Promise<CategoryFeedbackRecord[]> {
    const rows = await this.query(
      `SELECT id, user_id, description, original_prediction, user_category, timestamp
       FROM ai_category_feedback
       WHERE user_id = $1
       ORDER BY timestamp DESC;`,
      [userId]
    );
    return rows.map((r: any) => ({
      id: String(r.id),
      userId: String(r.user_id),
      description: String(r.description),
      originalPrediction: r.original_prediction
        ? (String(r.original_prediction) as TransactionCategory)
        : undefined,
      userCategory: String(r.user_category) as TransactionCategory,
      timestamp: String(r.timestamp),
    }));
  }

  public async deleteCategoryFeedbackForUser(id: string, userId: string): Promise<boolean> {
    const count = await this.execute(
      `DELETE FROM ai_category_feedback WHERE id = $1 AND user_id = $2;`,
      [id, userId]
    );
    return count > 0;
  }

  public async saveAnomalyFeedback(record: AnomalyFeedbackRecord): Promise<void> {
    await this.execute(
      `INSERT INTO ai_anomaly_feedback (id, user_id, anomaly_id, transaction_id, decision, notes, timestamp)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET
         decision = EXCLUDED.decision,
         notes = EXCLUDED.notes,
         timestamp = EXCLUDED.timestamp;`,
      [
        record.id,
        record.userId,
        record.anomalyId,
        record.transactionId,
        record.decision,
        record.notes || null,
        record.timestamp,
      ]
    );
  }

  public async getAnomalyFeedbackForUser(userId: string): Promise<AnomalyFeedbackRecord[]> {
    const rows = await this.query(
      `SELECT id, user_id, anomaly_id, transaction_id, decision, notes, timestamp
       FROM ai_anomaly_feedback
       WHERE user_id = $1
       ORDER BY timestamp DESC;`,
      [userId]
    );
    return rows.map((r: any) => ({
      id: String(r.id),
      userId: String(r.user_id),
      anomalyId: String(r.anomaly_id),
      transactionId: String(r.transaction_id),
      decision: String(r.decision) as AnomalyFeedbackDecision,
      notes: r.notes ? String(r.notes) : undefined,
      timestamp: String(r.timestamp),
    }));
  }

  public async saveAiActionProposal(proposal: AiActionProposal): Promise<void> {
    await this.execute(
      `INSERT INTO ai_action_proposals (id, user_id, action_type, status, summary, payload_json, executed_record_id, created_at, expires_at, confirmed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         executed_record_id = EXCLUDED.executed_record_id,
         confirmed_at = EXCLUDED.confirmed_at;`,
      [
        proposal.id,
        proposal.userId,
        proposal.actionType,
        proposal.status,
        proposal.summary,
        JSON.stringify(proposal.payload),
        proposal.executedRecordId || null,
        proposal.createdAt,
        proposal.expiresAt,
        proposal.confirmedAt || null,
      ]
    );
  }

  public async getAiActionProposalForUser(
    id: string,
    userId: string
  ): Promise<AiActionProposal | null> {
    const rows = await this.query(
      `SELECT * FROM ai_action_proposals WHERE id = $1 AND user_id = $2;`,
      [id, userId]
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: String(r.id),
      userId: String(r.user_id),
      actionType: r.action_type,
      status: r.status,
      summary: String(r.summary),
      payload: r.payload_json ? JSON.parse(String(r.payload_json)) : {},
      executedRecordId: r.executed_record_id ? String(r.executed_record_id) : undefined,
      createdAt: String(r.created_at),
      expiresAt: String(r.expires_at),
      confirmedAt: r.confirmed_at ? String(r.confirmed_at) : undefined,
    };
  }

  public async updateAiActionProposalStatus(
    id: string,
    userId: string,
    status: AiActionProposalStatus,
    executedRecordId?: string,
    confirmedAt?: string
  ): Promise<boolean> {
    const count = await this.execute(
      `UPDATE ai_action_proposals
       SET status = $1,
           executed_record_id = COALESCE($2, executed_record_id),
           confirmed_at = COALESCE($3, confirmed_at)
       WHERE id = $4 AND user_id = $5 AND status = 'PENDING';`,
      [status, executedRecordId || null, confirmedAt || null, id, userId]
    );
    return count > 0;
  }
}
