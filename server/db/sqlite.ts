import fs from 'fs';
import path from 'path';
import initSqlJs, { Database as SqlJsDatabase } from 'sql.js';
import { IDatabaseAdapter, IdempotencyClaimResult, TransactionQueryFilters } from './types.js';
import { computeBlockMerkleRoot } from '../canonicalHash.js';
import {
  addMoney,
  subtractMoney,
  roundMoney,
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

export class SqliteAdapter implements IDatabaseAdapter {
  public readonly provider = 'sqlite' as const;
  private db: SqlJsDatabase | null = null;
  private dbPath: string;
  private initialized: boolean = false;
  private syncTimeout: NodeJS.Timeout | null = null;
  private transactionDepth: number = 0;

  constructor(storageDir?: string) {
    const defaultDir =
      process.env.SQLITE_STORAGE_DIR ||
      (process.env.VERCEL ? '/tmp/data' : path.join(process.cwd(), 'data'));
    const dir = storageDir || defaultDir;
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    } catch {
      // ignore
    }
    this.dbPath = path.join(dir, 'aegis_finance.sqlite');
  }

  public isInitialized(): boolean {
    return this.initialized && this.db !== null;
  }

  public async init(): Promise<void> {
    if (this.initialized && this.db) return;
    const SQL = await initSqlJs();

    let initialBuffer: Buffer | null = null;
    if (fs.existsSync(this.dbPath)) {
      try {
        initialBuffer = fs.readFileSync(this.dbPath);
      } catch {
        // ignore
      }
    } else if (!process.env.SQLITE_STORAGE_DIR) {
      const bundlePath = path.join(process.cwd(), 'data', 'aegis_finance.sqlite');
      if (fs.existsSync(bundlePath)) {
        try {
          initialBuffer = fs.readFileSync(bundlePath);
        } catch {
          // ignore
        }
      }
    }

    if (initialBuffer) {
      this.db = new SQL.Database(initialBuffer);
    } else {
      this.db = new SQL.Database();
    }

    this.initTables();
    this.initialized = true;
  }

  public async close(): Promise<void> {
    this.saveToDisk();
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this.initialized = false;
  }

  public async healthCheck(): Promise<{
    status: 'ok' | 'error';
    provider: 'sqlite';
    connected: boolean;
    migrationVersion?: string;
    error?: string;
  }> {
    if (!this.db) {
      return {
        status: 'error',
        provider: 'sqlite',
        connected: false,
        error: 'SQLite not initialized',
      };
    }
    return { status: 'ok', provider: 'sqlite', connected: true, migrationVersion: '002' };
  }

  private initTables() {
    if (!this.db) return;

    this.db.run(`
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'USER',
        mfa_enabled INTEGER NOT NULL DEFAULT 0,
        mfa_secret TEXT,
        mfa_recovery_codes_json TEXT,
        pending_mfa_secret TEXT,
        pending_mfa_recovery_codes_json TEXT,
        pending_mfa_expires_at INTEGER,
        mfa_last_used_step INTEGER,
        password_changed_at TEXT,
        is_email_verified INTEGER NOT NULL DEFAULT 0,
        session_timeout_minutes INTEGER NOT NULL DEFAULT 30,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_login_at TEXT,
        last_login_ip TEXT
      );

      CREATE TABLE IF NOT EXISTS profiles (
        user_id TEXT PRIMARY KEY,
        preferred_currency TEXT NOT NULL DEFAULT 'INR',
        monthly_income_range TEXT,
        major_categories_json TEXT,
        budget_thresholds_json TEXT,
        privacy_settings_json TEXT,
        retention_days INTEGER NOT NULL DEFAULT 365,
        consent_updated_at TEXT,
        onboarding_completed INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        token TEXT UNIQUE NOT NULL,
        user_id TEXT NOT NULL,
        device TEXT,
        browser TEXT,
        ip TEXT,
        location TEXT,
        created_at TEXT NOT NULL,
        last_active_at TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        is_current INTEGER NOT NULL DEFAULT 1,
        revoked_at TEXT,
        rotated_from_session_id TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        institution TEXT NOT NULL,
        account_type TEXT NOT NULL,
        masked_identifier TEXT NOT NULL,
        currency TEXT NOT NULL DEFAULT 'INR',
        opening_balance REAL NOT NULL DEFAULT 0,
        current_balance REAL NOT NULL DEFAULT 0,
        available_balance REAL NOT NULL DEFAULT 0,
        credit_limit REAL,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        account_id TEXT,
        receipt_id TEXT,
        bill_id TEXT,
        source TEXT NOT NULL DEFAULT 'MANUAL',
        date TEXT NOT NULL,
        description TEXT NOT NULL,
        clean_description TEXT NOT NULL,
        amount REAL NOT NULL,
        type TEXT NOT NULL,
        category TEXT NOT NULL,
        payment_method TEXT NOT NULL,
        merchant TEXT NOT NULL,
        notes TEXT,
        is_recurring INTEGER NOT NULL DEFAULT 0,
        recurring_frequency TEXT,
        ai_confidence REAL,
        ai_predicted_category TEXT,
        user_corrected INTEGER NOT NULL DEFAULT 0,
        transfer_group_id TEXT,
        transfer_direction TEXT,
        counterparty_account_id TEXT,
        adjustment_direction TEXT,
        reversed_transaction_id TEXT,
        is_reversed INTEGER NOT NULL DEFAULT 0,
        blockchain_hash TEXT NOT NULL,
        block_number INTEGER NOT NULL,
        blockchain_verified INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        month TEXT NOT NULL,
        total_budget REAL NOT NULL,
        category_budgets_json TEXT NOT NULL,
        rollover_enabled INTEGER NOT NULL DEFAULT 1,
        alert_thresholds_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        target_amount REAL NOT NULL,
        current_amount REAL NOT NULL DEFAULT 0,
        target_date TEXT,
        monthly_contribution REAL NOT NULL DEFAULT 0,
        priority TEXT NOT NULL DEFAULT 'MEDIUM',
        category TEXT,
        linked_account_id TEXT,
        estimated_completion_date TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS goal_contributions (
        id TEXT PRIMARY KEY,
        goal_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        transaction_id TEXT,
        entry_type TEXT NOT NULL DEFAULT 'CONTRIBUTION',
        amount REAL NOT NULL,
        date TEXT NOT NULL,
        notes TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (goal_id) REFERENCES goals(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS bills (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        account_id TEXT,
        name TEXT NOT NULL,
        merchant TEXT NOT NULL,
        amount REAL NOT NULL,
        category TEXT NOT NULL,
        due_date TEXT NOT NULL,
        frequency TEXT NOT NULL DEFAULT 'MONTHLY',
        auto_paid INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'UPCOMING',
        linked_transaction_id TEXT,
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        account_id TEXT,
        name TEXT NOT NULL,
        merchant TEXT NOT NULL,
        amount REAL NOT NULL,
        frequency TEXT NOT NULL DEFAULT 'MONTHLY',
        category TEXT NOT NULL DEFAULT 'Subscriptions',
        next_renewal_date TEXT NOT NULL,
        previous_amount REAL,
        price_change_detected INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        linked_transaction_id TEXT,
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS loans (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        lender TEXT NOT NULL,
        loan_type TEXT NOT NULL DEFAULT 'PERSONAL_LOAN',
        rate_type TEXT NOT NULL DEFAULT 'FIXED',
        principal REAL NOT NULL,
        outstanding_balance REAL NOT NULL,
        interest_rate REAL NOT NULL,
        emi_amount REAL NOT NULL,
        due_date TEXT NOT NULL,
        start_date TEXT,
        maturity_date TEXT,
        tenure_months INTEGER NOT NULL,
        remaining_tenure_months INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS receipts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        merchant TEXT NOT NULL,
        date TEXT NOT NULL,
        amount REAL NOT NULL,
        tax_amount REAL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT 'INR',
        category TEXT NOT NULL,
        payment_method TEXT,
        ocr_confidence REAL NOT NULL DEFAULT 0,
        raw_text TEXT,
        line_items_json TEXT,
        image_url TEXT,
        private_file_id TEXT,
        processing_status TEXT NOT NULL DEFAULT 'UNLINKED',
        linked_transaction_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'INFO',
        is_read INTEGER NOT NULL DEFAULT 0,
        related_record_id TEXT,
        action_url TEXT,
        timestamp TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        description TEXT NOT NULL,
        ip_address TEXT,
        sha256_hash TEXT,
        metadata_json TEXT,
        timestamp TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS ai_category_feedback (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        description TEXT NOT NULL,
        original_prediction TEXT,
        user_category TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS ai_anomaly_feedback (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        anomaly_id TEXT NOT NULL,
        transaction_id TEXT NOT NULL,
        decision TEXT NOT NULL,
        notes TEXT,
        timestamp TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS ai_recommendation_history (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        recommendation_type TEXT NOT NULL,
        title TEXT NOT NULL,
        details_json TEXT NOT NULL,
        user_action TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS email_verification_tokens (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS kyc_records (
        id TEXT PRIMARY KEY,
        user_id TEXT UNIQUE NOT NULL,
        full_name TEXT NOT NULL,
        date_of_birth TEXT,
        address TEXT,
        country TEXT,
        document_type TEXT NOT NULL,
        document_number TEXT NOT NULL,
        masked_document_number TEXT NOT NULL,
        status TEXT NOT NULL,
        document_image_uri TEXT,
        private_file_id TEXT,
        ocr_extracted_json TEXT,
        reviewer_notes TEXT,
        submitted_at TEXT,
        verified_at TEXT,
        rejection_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS blockchain_blocks (
        block_number INTEGER PRIMARY KEY,
        channel_id TEXT NOT NULL,
        previous_hash TEXT NOT NULL,
        merkle_root TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        transaction_count INTEGER NOT NULL DEFAULT 0,
        endorsements_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS blockchain_records (
        id TEXT PRIMARY KEY,
        block_number INTEGER NOT NULL,
        channel_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        record_id TEXT NOT NULL,
        sha256_hash TEXT NOT NULL,
        msp_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        verification_status TEXT NOT NULL DEFAULT 'VERIFIED',
        tx_id TEXT NOT NULL,
        FOREIGN KEY (block_number) REFERENCES blockchain_blocks(block_number) ON DELETE CASCADE
      );

      -- Indexes
      CREATE INDEX IF NOT EXISTS idx_tx_user ON transactions(user_id);
      CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
      CREATE INDEX IF NOT EXISTS idx_tx_category ON transactions(category);
      CREATE INDEX IF NOT EXISTS idx_accounts_user ON accounts(user_id);
      CREATE INDEX IF NOT EXISTS idx_budgets_user ON budgets(user_id);
      CREATE INDEX IF NOT EXISTS idx_goals_user ON goals(user_id);
      CREATE INDEX IF NOT EXISTS idx_bills_user ON bills(user_id);
      CREATE INDEX IF NOT EXISTS idx_subs_user ON subscriptions(user_id);
      CREATE INDEX IF NOT EXISTS idx_loans_user ON loans(user_id);
      CREATE INDEX IF NOT EXISTS idx_receipts_user ON receipts(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token);
      CREATE TABLE IF NOT EXISTS revoked_tokens (
        token TEXT PRIMARY KEY,
        user_id TEXT,
        revoked_at TEXT NOT NULL,
        reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_revoked_tokens_user ON revoked_tokens(user_id);

      CREATE TABLE IF NOT EXISTS mfa_challenge_tickets (
        ticket TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_mfa_tickets_user ON mfa_challenge_tickets(user_id);

      CREATE TABLE IF NOT EXISTS rate_limits (
        key TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 1,
        reset_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        user_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'IN_PROGRESS',
        status_code INTEGER,
        response_body TEXT,
        created_at TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS idx_idempotency_expires_at ON idempotency_keys(expires_at);

      CREATE TABLE IF NOT EXISTS private_files (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256_checksum TEXT NOT NULL,
        storage_key TEXT NOT NULL,
        encrypted_payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_private_files_user_resource ON private_files(user_id, resource_type, resource_id);
      CREATE INDEX IF NOT EXISTS idx_private_files_expires ON private_files(expires_at);

      CREATE TABLE IF NOT EXISTS recurring_occurrences (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        source_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        occurrence_key TEXT NOT NULL,
        scheduled_date TEXT NOT NULL,
        amount REAL NOT NULL,
        status TEXT NOT NULL DEFAULT 'PLANNED',
        linked_transaction_id TEXT,
        settled_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, occurrence_key),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_recurring_occ_user_date ON recurring_occurrences(user_id, scheduled_date);

      CREATE TABLE IF NOT EXISTS import_batches (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        account_id TEXT,
        file_name TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        detected_currency TEXT,
        total_rows INTEGER NOT NULL DEFAULT 0,
        imported_count INTEGER NOT NULL DEFAULT 0,
        skipped_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        net_balance_delta REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'COMPLETED',
        errors_json TEXT,
        imported_tx_ids_json TEXT,
        created_at TEXT NOT NULL,
        rolled_back_at TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_import_batches_user_created ON import_batches(user_id, created_at);

      CREATE TABLE IF NOT EXISTS exchange_rates (
        base_currency TEXT NOT NULL,
        target_currency TEXT NOT NULL,
        rate REAL NOT NULL,
        provider TEXT NOT NULL,
        provider_url TEXT,
        fetched_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (base_currency, target_currency)
      );
      CREATE INDEX IF NOT EXISTS idx_exchange_rates_base_expires ON exchange_rates(base_currency, expires_at);

      CREATE TABLE IF NOT EXISTS ai_action_proposals (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        action_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        executed_record_id TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        confirmed_at TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_ai_action_proposals_user_created ON ai_action_proposals(user_id, created_at);

      CREATE TABLE IF NOT EXISTS ledger_checkpoints (
        id TEXT PRIMARY KEY,
        block_number INTEGER NOT NULL,
        merkle_root TEXT NOT NULL,
        chain_length INTEGER NOT NULL,
        signature_algorithm TEXT NOT NULL DEFAULT 'HMAC-SHA256',
        signature TEXT NOT NULL,
        anchor_type TEXT NOT NULL DEFAULT 'LOCAL_HMAC_CHECKPOINT',
        external_reference TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ledger_checkpoints_block ON ledger_checkpoints(block_number DESC);

      CREATE TABLE IF NOT EXISTS notification_preferences (
        user_id TEXT PRIMARY KEY,
        in_app_enabled INTEGER NOT NULL DEFAULT 1,
        budget_alerts INTEGER NOT NULL DEFAULT 1,
        bill_reminders INTEGER NOT NULL DEFAULT 1,
        anomaly_alerts INTEGER NOT NULL DEFAULT 1,
        subscription_renewals INTEGER NOT NULL DEFAULT 1,
        security_alerts INTEGER NOT NULL DEFAULT 1,
        goal_milestones INTEGER NOT NULL DEFAULT 1,
        email_enabled INTEGER NOT NULL DEFAULT 0,
        push_enabled INTEGER NOT NULL DEFAULT 0,
        quiet_hours_start TEXT,
        quiet_hours_end TEXT,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
    `);

    // Ensure Phase 03 & Phase 05 columns exist when loading an older on-disk SQLite snapshot
    const alterStatements = [
      `ALTER TABLE notifications ADD COLUMN dedupe_key TEXT;`,
      `ALTER TABLE notifications ADD COLUMN delivery_channel TEXT NOT NULL DEFAULT 'IN_APP';`,
      `ALTER TABLE notifications ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'DELIVERED';`,
      `ALTER TABLE notifications ADD COLUMN read_at TEXT;`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_user_dedupe ON notifications(user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;`,
      `ALTER TABLE blockchain_records ADD COLUMN user_id TEXT;`,
      `ALTER TABLE blockchain_records ADD COLUMN revision_number INTEGER NOT NULL DEFAULT 1;`,
      `ALTER TABLE blockchain_records ADD COLUMN previous_record_hash TEXT;`,
      `ALTER TABLE blockchain_records ADD COLUMN supersedes_record_id TEXT;`,
      `ALTER TABLE blockchain_records ADD COLUMN correction_reason TEXT;`,
      `ALTER TABLE blockchain_records ADD COLUMN record_index INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE users ADD COLUMN pending_mfa_secret TEXT;`,
      `ALTER TABLE users ADD COLUMN pending_mfa_recovery_codes_json TEXT;`,
      `ALTER TABLE users ADD COLUMN pending_mfa_expires_at INTEGER;`,
      `ALTER TABLE users ADD COLUMN mfa_last_used_step INTEGER;`,
      `ALTER TABLE users ADD COLUMN password_changed_at TEXT;`,
      `ALTER TABLE sessions ADD COLUMN revoked_at TEXT;`,
      `ALTER TABLE sessions ADD COLUMN rotated_from_session_id TEXT;`,
      `ALTER TABLE profiles ADD COLUMN retention_days INTEGER NOT NULL DEFAULT 365;`,
      `ALTER TABLE profiles ADD COLUMN consent_updated_at TEXT;`,
      `ALTER TABLE receipts ADD COLUMN private_file_id TEXT;`,
      `ALTER TABLE kyc_records ADD COLUMN private_file_id TEXT;`,
      `ALTER TABLE transactions ADD COLUMN transfer_group_id TEXT;`,
      `ALTER TABLE transactions ADD COLUMN transfer_direction TEXT;`,
      `ALTER TABLE transactions ADD COLUMN counterparty_account_id TEXT;`,
      `ALTER TABLE transactions ADD COLUMN adjustment_direction TEXT;`,
      `ALTER TABLE transactions ADD COLUMN reversed_transaction_id TEXT;`,
      `ALTER TABLE transactions ADD COLUMN is_reversed INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE goals ADD COLUMN linked_account_id TEXT;`,
      `ALTER TABLE goal_contributions ADD COLUMN entry_type TEXT NOT NULL DEFAULT 'CONTRIBUTION';`,
      `ALTER TABLE bills ADD COLUMN anchor_day INTEGER;`,
      `ALTER TABLE bills ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';`,
      `ALTER TABLE bills ADD COLUMN reminder_days_before INTEGER NOT NULL DEFAULT 3;`,
      `ALTER TABLE subscriptions ADD COLUMN anchor_day INTEGER;`,
      `ALTER TABLE subscriptions ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';`,
      `ALTER TABLE subscriptions ADD COLUMN reminder_days_before INTEGER NOT NULL DEFAULT 3;`,
      `ALTER TABLE loans ADD COLUMN loan_type TEXT NOT NULL DEFAULT 'PERSONAL_LOAN';`,
      `ALTER TABLE loans ADD COLUMN rate_type TEXT NOT NULL DEFAULT 'FIXED';`,
      `ALTER TABLE loans ADD COLUMN start_date TEXT;`,
      `ALTER TABLE loans ADD COLUMN maturity_date TEXT;`,
      `ALTER TABLE loans ADD COLUMN notes TEXT;`,
      `ALTER TABLE transactions ADD COLUMN import_batch_id TEXT;`,
      `ALTER TABLE transactions ADD COLUMN original_currency TEXT;`,
      `ALTER TABLE transactions ADD COLUMN original_amount REAL;`,
      `ALTER TABLE transactions ADD COLUMN exchange_rate REAL;`,
      `ALTER TABLE transactions ADD COLUMN converted_currency TEXT;`,
    ];
    for (const stmt of alterStatements) {
      try {
        this.db.run(stmt);
      } catch {
        // column already exists
      }
    }
    this.scheduleSave();
  }

  public scheduleSave() {
    if (this.syncTimeout) clearTimeout(this.syncTimeout);
    this.syncTimeout = setTimeout(() => {
      this.saveToDisk();
    }, 100);
  }

  public saveToDisk(): void {
    if (!this.db) return;
    try {
      const data = this.db.export();
      const buffer = Buffer.from(data);
      const tmpPath = `${this.dbPath}.tmp`;
      fs.writeFileSync(tmpPath, buffer);
      fs.renameSync(tmpPath, this.dbPath);
    } catch (err) {
      console.error('[SqliteAdapter] Failed to write database to disk:', err);
    }
  }

  public async query<T = any>(sql: string, params: any[] = []): Promise<T[]> {
    if (!this.db) throw new Error('[SqliteAdapter] Database not initialized');
    const cleanParams = params.map((p) => (p === undefined ? null : p));
    const stmt = this.db.prepare(sql);
    stmt.bind(cleanParams);
    const results: T[] = [];
    while (stmt.step()) {
      results.push(stmt.getAsObject() as T);
    }
    stmt.free();
    return results;
  }

  public async execute(sql: string, params: any[] = []): Promise<number> {
    if (!this.db) throw new Error('[SqliteAdapter] Database not initialized');
    const cleanParams = params.map((p) => (p === undefined ? null : p));
    this.db.run(sql, cleanParams);
    this.scheduleSave();
    return 1;
  }

  public async withTransaction<T>(callback: (client: IDatabaseAdapter) => Promise<T>): Promise<T> {
    if (!this.db) throw new Error('[SqliteAdapter] Database not initialized');
    if (this.transactionDepth > 0) {
      return await callback(this);
    }

    this.transactionDepth++;
    this.db.run('BEGIN TRANSACTION;');

    try {
      const result = await callback(this);
      this.db.run('COMMIT;');
      this.scheduleSave();
      return result;
    } catch (err) {
      try {
        this.db.run('ROLLBACK;');
      } catch {}
      throw err;
    } finally {
      this.transactionDepth--;
    }
  }

  public async withTenantContext<T>(
    _userId: string,
    callback: (client: IDatabaseAdapter) => Promise<T>
  ): Promise<T> {
    return this.withTransaction(callback);
  }

  public async getAccountsForUser(userId: string): Promise<FinancialAccount[]> {
    const rows = await this.query(
      `SELECT * FROM accounts WHERE user_id = ? ORDER BY created_at ASC;`,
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
      creditLimit:
        r.credit_limit !== null && r.credit_limit !== undefined
          ? Number(r.credit_limit)
          : undefined,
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
    const whereClauses: string[] = ['user_id = ?'];
    const params: unknown[] = [userId];

    if (filters.search && filters.search.trim() !== '') {
      const pattern = `%${filters.search.trim().toLowerCase()}%`;
      whereClauses.push(
        `(LOWER(description) LIKE ? OR LOWER(merchant) LIKE ? OR LOWER(category) LIKE ?)`
      );
      params.push(pattern, pattern, pattern);
    }
    if (filters.accountId && filters.accountId !== 'ALL') {
      whereClauses.push(`account_id = ?`);
      params.push(filters.accountId);
    }
    if (filters.category && filters.category !== 'ALL') {
      whereClauses.push(`LOWER(category) = LOWER(?)`);
      params.push(filters.category);
    }
    if (filters.type && filters.type !== 'ALL') {
      whereClauses.push(`UPPER(type) = UPPER(?)`);
      params.push(filters.type);
    }
    if (filters.paymentMethod && filters.paymentMethod !== 'ALL') {
      whereClauses.push(`payment_method = ?`);
      params.push(filters.paymentMethod);
    }
    if (filters.startDate) {
      whereClauses.push(`date >= ?`);
      params.push(filters.startDate);
    }
    if (filters.endDate) {
      whereClauses.push(`date <= ?`);
      params.push(filters.endDate);
    }
    if (filters.minAmount !== undefined && Number.isFinite(filters.minAmount)) {
      whereClauses.push(`amount >= ?`);
      params.push(roundMoney(filters.minAmount));
    }
    if (filters.maxAmount !== undefined && Number.isFinite(filters.maxAmount)) {
      whereClauses.push(`amount <= ?`);
      params.push(roundMoney(filters.maxAmount));
    }

    const whereSql = whereClauses.join(' AND ');
    const countRows = await this.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM transactions WHERE ${whereSql};`,
      params
    );
    const totalCount = Number(countRows[0]?.count || 0);

    const allowedSorts: Record<string, string> = {
      date: 'date',
      amount: 'amount',
      category: 'category',
      merchant: 'merchant',
      createdAt: 'created_at',
      created_at: 'created_at',
    };
    const sortColumn = allowedSorts[filters.sortBy || 'date'] || 'date';
    const sortDirection = filters.sortOrder === 'asc' ? 'ASC' : 'DESC';

    const rows = await this.query(
      `SELECT * FROM transactions WHERE ${whereSql} ORDER BY ${sortColumn} ${sortDirection}, created_at DESC LIMIT ? OFFSET ?;`,
      [...params, filters.limit, (filters.page - 1) * filters.limit]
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
      `SELECT * FROM receipts WHERE user_id = ? ORDER BY date DESC, created_at DESC;`,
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
      `SELECT * FROM notifications WHERE user_id = ? ORDER BY timestamp DESC;`,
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
      `INSERT OR REPLACE INTO receipts (id, user_id, merchant, date, amount, tax_amount, currency, category, payment_method, ocr_confidence, raw_text, line_items_json, private_file_id, processing_status, linked_transaction_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        rcpt.id,
        rcpt.userId,
        rcpt.merchant,
        rcpt.date,
        roundMoney(rcpt.amount),
        roundMoney(rcpt.tax || 0),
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
      `INSERT OR REPLACE INTO notifications (
         id, user_id, type, title, message, severity, is_read, related_record_id, action_url,
         timestamp, dedupe_key, delivery_channel, delivery_status, read_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
    if (notif.dedupeKey) {
      const existing = await this.query<Record<string, unknown>>(
        `SELECT * FROM notifications WHERE user_id = ? AND dedupe_key = ? LIMIT 1;`,
        [notif.userId, notif.dedupeKey]
      );
      if (existing.length > 0) {
        const r = existing[0];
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
    }
    await this.saveNotification(notif);
    return { created: true, deduplicated: false, notification: notif };
  }

  public async markNotificationRead(
    id: string,
    userId: string,
    isRead: boolean = true
  ): Promise<boolean> {
    const existing = await this.query(
      `SELECT id FROM notifications WHERE id = ? AND user_id = ? LIMIT 1;`,
      [id, userId]
    );
    if (existing.length === 0) return false;
    await this.execute(
      `UPDATE notifications SET is_read = ?, read_at = ? WHERE id = ? AND user_id = ?;`,
      [isRead ? 1 : 0, isRead ? new Date().toISOString() : null, id, userId]
    );
    return true;
  }

  public async markAllNotificationsRead(userId: string): Promise<number> {
    const rows = await this.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0;`,
      [userId]
    );
    const count = Number(rows[0]?.count || 0);
    await this.execute(
      `UPDATE notifications SET is_read = 1, read_at = ? WHERE user_id = ? AND is_read = 0;`,
      [new Date().toISOString(), userId]
    );
    return count;
  }

  public async getNotificationPreferencesForUser(
    userId: string
  ): Promise<NotificationPreferences | null> {
    const rows = await this.query<Record<string, unknown>>(
      `SELECT * FROM notification_preferences WHERE user_id = ? LIMIT 1;`,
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
      `INSERT OR REPLACE INTO notification_preferences (
         user_id, in_app_enabled, budget_alerts, bill_reminders, anomaly_alerts,
         subscription_renewals, security_alerts, goal_milestones, email_enabled,
         push_enabled, quiet_hours_start, quiet_hours_end, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
      const acc = await tx.getAccountForUser(accountId, userId);
      if (!acc) throw new Error('ACCOUNT_NOT_FOUND');
      const txCount = await tx.getAccountTransactionsCount(accountId, userId);
      if (txCount > 0 && !force) throw new Error('ACCOUNT_HAS_DEPENDENT_RECORDS');
      await tx.execute(`UPDATE bills SET account_id = NULL WHERE account_id = ? AND user_id = ?;`, [
        accountId,
        userId,
      ]);
      await tx.execute(
        `UPDATE subscriptions SET account_id = NULL WHERE account_id = ? AND user_id = ?;`,
        [accountId, userId]
      );
      if (force && txCount > 0) {
        await tx.execute(`DELETE FROM transactions WHERE account_id = ? AND user_id = ?;`, [
          accountId,
          userId,
        ]);
      }
      await tx.execute(`DELETE FROM accounts WHERE id = ? AND user_id = ?;`, [accountId, userId]);
      return { success: true, deletedTransactionsCount: force ? txCount : 0 };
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
    const now = Date.now();
    const expiresAt = now + (params.ttlMs ?? 24 * 60 * 60 * 1000);
    await this.execute(
      `DELETE FROM idempotency_keys WHERE user_id = ? AND idempotency_key = ? AND expires_at <= ?;`,
      [params.userId, params.key, now]
    );
    const existing = await this.query(
      `SELECT request_hash, state, status_code, response_body FROM idempotency_keys WHERE user_id = ? AND idempotency_key = ? LIMIT 1;`,
      [params.userId, params.key]
    );
    if (existing.length > 0) {
      const row = existing[0];
      if (row.request_hash !== params.requestHash) {
        return { status: 'CONFLICT_MISMATCH' };
      }
      if (row.state === 'COMPLETED' && row.status_code !== null) {
        return {
          status: 'REPLAY',
          statusCode: Number(row.status_code),
          responseBody: String(row.response_body || '{}'),
        };
      }
      return { status: 'IN_PROGRESS' };
    }
    await this.execute(
      `INSERT INTO idempotency_keys (user_id, idempotency_key, method, path, request_hash, state, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, 'IN_PROGRESS', ?, ?);`,
      [
        params.userId,
        params.key,
        params.method,
        params.path,
        params.requestHash,
        new Date(now).toISOString(),
        expiresAt,
      ]
    );
    return { status: 'CLAIMED' };
  }

  public async completeIdempotencyKey(params: {
    userId: string;
    key: string;
    statusCode: number;
    responseBody: string;
  }): Promise<void> {
    await this.execute(
      `UPDATE idempotency_keys SET state = 'COMPLETED', status_code = ?, response_body = ? WHERE user_id = ? AND idempotency_key = ?;`,
      [params.statusCode, params.responseBody, params.userId, params.key]
    );
  }

  public async releaseIdempotencyKey(userId: string, key: string): Promise<void> {
    await this.execute(
      `DELETE FROM idempotency_keys WHERE user_id = ? AND idempotency_key = ? AND state = 'IN_PROGRESS';`,
      [userId, key]
    );
  }

  public async getAccountForUser(
    accountId: string,
    userId: string
  ): Promise<FinancialAccount | null> {
    const rows = await this.query(`SELECT * FROM accounts WHERE id = ? AND user_id = ?`, [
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
    const rows = await this.query(`SELECT * FROM transactions WHERE id = ? AND user_id = ?`, [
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
    const rows = await this.query(`SELECT * FROM bills WHERE id = ? AND user_id = ?`, [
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
    const rows = await this.query(`SELECT * FROM goals WHERE id = ? AND user_id = ?`, [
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
       WHERE goal_id = ? AND user_id = ?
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
    const rows = await this.query(`SELECT * FROM loans WHERE id = ? AND user_id = ?`, [
      loanId,
      userId,
    ]);
    if (rows.length === 0) return null;
    return this.mapLoanRow(rows[0]);
  }

  public async getLoansForUser(userId: string): Promise<Loan[]> {
    const rows = await this.query(
      `SELECT * FROM loans WHERE user_id = ? ORDER BY created_at DESC;`,
      [userId]
    );
    return rows.map((r) => this.mapLoanRow(r));
  }

  public async getSubscriptionForUser(
    subscriptionId: string,
    userId: string
  ): Promise<Subscription | null> {
    const rows = await this.query(`SELECT * FROM subscriptions WHERE id = ? AND user_id = ?`, [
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
      `SELECT * FROM recurring_occurrences WHERE user_id = ? ORDER BY scheduled_date ASC, created_at ASC;`,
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
    const existingBefore = await this.query(
      `SELECT * FROM recurring_occurrences WHERE user_id = ? AND occurrence_key = ? LIMIT 1;`,
      [occ.userId, occ.occurrenceKey]
    );
    if (existingBefore.length === 0) {
      await this.execute(
        `INSERT OR IGNORE INTO recurring_occurrences (id, user_id, source_type, source_id, occurrence_key, scheduled_date, amount, status, linked_transaction_id, settled_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          occ.id,
          occ.userId,
          occ.sourceType,
          occ.sourceId,
          occ.occurrenceKey,
          occ.scheduledDate,
          roundMoney(occ.amount),
          occ.status,
          occ.linkedTransactionId || null,
          occ.settledAt || null,
          occ.createdAt,
          occ.updatedAt,
        ]
      );
      return { inserted: true, occurrence: occ };
    }

    const r = existingBefore[0];
    const curStatus = String(r.status) as RecurringOccurrenceStatus;
    if (
      curStatus !== 'PAID' &&
      curStatus !== 'SKIPPED' &&
      curStatus !== 'CANCELLED' &&
      curStatus !== occ.status
    ) {
      await this.execute(
        `UPDATE recurring_occurrences SET status = ?, amount = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
        [occ.status, roundMoney(occ.amount), new Date().toISOString(), String(r.id), occ.userId]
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
       SET status = ?, linked_transaction_id = COALESCE(?, linked_transaction_id), settled_at = COALESCE(?, settled_at), updated_at = ?
       WHERE id = ? AND user_id = ?;`,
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
       SET status = 'CANCELLED', updated_at = ?
       WHERE user_id = ? AND source_type = ? AND source_id = ?
         AND status IN ('PLANNED', 'REMINDER_SENT', 'OVERDUE', 'MISSED');`,
      [new Date().toISOString(), userId, sourceType, sourceId]
    );
  }

  public async getReceiptForUser(receiptId: string, userId: string): Promise<ReceiptRecord | null> {
    const rows = await this.query(`SELECT * FROM receipts WHERE id = ? AND user_id = ?`, [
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
    const rows = await this.query(`SELECT * FROM budgets WHERE id = ? AND user_id = ?;`, [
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
    const rows = await this.query(`SELECT * FROM kyc_records WHERE user_id = ?;`, [userId]);
    if (rows.length === 0) return null;
    return this.mapKycRow(rows[0]);
  }

  public async saveAccount(acc: FinancialAccount): Promise<void> {
    await this.execute(
      `INSERT OR REPLACE INTO accounts (id, user_id, name, institution, account_type, masked_identifier, currency, opening_balance, current_balance, available_balance, credit_limit, status, is_demo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
      `SELECT COUNT(*) as count FROM transactions WHERE account_id = ? AND user_id = ?;`,
      [accountId, userId]
    );
    return Number(rows[0]?.count || 0);
  }

  public async saveBudget(b: Budget): Promise<void> {
    await this.execute(
      `INSERT OR REPLACE INTO budgets (id, user_id, month, total_budget, category_budgets_json, rollover_enabled, alert_thresholds_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
      `INSERT OR REPLACE INTO goals (id, user_id, title, target_amount, current_amount, target_date, monthly_contribution, priority, category, linked_account_id, estimated_completion_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
      `INSERT OR REPLACE INTO bills (id, user_id, account_id, name, merchant, amount, category, due_date, frequency, anchor_day, timezone, reminder_days_before, auto_paid, status, linked_transaction_id, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
      `INSERT OR REPLACE INTO subscriptions (id, user_id, account_id, name, merchant, amount, frequency, anchor_day, timezone, reminder_days_before, category, next_renewal_date, previous_amount, price_change_detected, status, linked_transaction_id, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
      `INSERT OR REPLACE INTO loans (id, user_id, name, lender, loan_type, rate_type, principal, outstanding_balance, interest_rate, emi_amount, due_date, start_date, maturity_date, tenure_months, remaining_tenure_months, status, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        l.id,
        l.userId,
        l.loanName,
        l.lender,
        l.loanType || 'PERSONAL_LOAN',
        l.rateType === 'VARIABLE' ? 'VARIABLE' : 'FIXED',
        l.principal,
        l.outstandingBalance,
        l.interestRate,
        l.emi,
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
      `INSERT OR REPLACE INTO kyc_records (id, user_id, full_name, date_of_birth, address, country, document_type, document_number, masked_document_number, status, document_image_uri, private_file_id, ocr_extracted_json, reviewer_notes, submitted_at, verified_at, rejection_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
      const exactAmount = roundMoney(t.amount);
      t.amount = exactAmount;
      const targetAccountId = t.accountId || data.account?.id || null;
      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;

      if (targetAccountId) {
        const acc = await tx.getAccountForUser(targetAccountId, t.userId);
        if (!acc) throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        const delta = computeTransactionBalanceDelta(t.type, exactAmount, {
          transferDirection: t.transferDirection,
          adjustmentDirection: t.adjustmentDirection,
        });
        updatedBalance = addMoney(acc.currentBalance, delta);
        updatedAvailableBalance =
          acc.accountType === 'CREDIT_CARD' && acc.creditLimit !== undefined
            ? Math.max(0, addMoney(acc.creditLimit, updatedBalance))
            : updatedBalance;
        await tx.execute(
          `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
          [
            updatedBalance,
            updatedAvailableBalance,
            new Date().toISOString(),
            targetAccountId,
            t.userId,
          ]
        );
      }

      await tx.execute(
        `INSERT OR REPLACE INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, transfer_group_id, transfer_direction, counterparty_account_id, adjustment_direction, reversed_transaction_id, is_reversed, original_currency, original_amount, exchange_rate, converted_currency, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
          exactAmount,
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
            ? roundMoney(t.originalAmount)
            : null,
          t.exchangeRate !== undefined && t.exchangeRate !== null ? Number(t.exchangeRate) : null,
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
          `INSERT OR REPLACE INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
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

      return { success: true, transaction: t, updatedBalance, updatedAvailableBalance };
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
      const exactAmount = roundMoney(t.amount);
      t.amount = exactAmount;
      const prevTx = await tx.getTransactionForUser(t.id, t.userId);
      if (!prevTx) throw new Error('TRANSACTION_NOT_FOUND');

      const oldAccountId = prevTx.accountId || null;
      const newAccountId = t.accountId || data.account?.id || null;
      const oldDelta = computeTransactionBalanceDelta(prevTx.type, prevTx.amount, {
        transferDirection: prevTx.transferDirection,
        adjustmentDirection: prevTx.adjustmentDirection,
      });
      const newDelta = computeTransactionBalanceDelta(t.type, exactAmount, {
        transferDirection: t.transferDirection,
        adjustmentDirection: t.adjustmentDirection,
      });
      const nowIso = new Date().toISOString();

      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;
      let updatedOldBalance: number | undefined;

      if (oldAccountId && oldAccountId === newAccountId) {
        const acc = await tx.getAccountForUser(oldAccountId, t.userId);
        if (acc) {
          updatedBalance = addMoney(acc.currentBalance, subtractMoney(newDelta, oldDelta));
          updatedAvailableBalance =
            acc.accountType === 'CREDIT_CARD' && acc.creditLimit !== undefined
              ? Math.max(0, addMoney(acc.creditLimit, updatedBalance))
              : updatedBalance;
          await tx.execute(
            `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
            [updatedBalance, updatedAvailableBalance, nowIso, oldAccountId, t.userId]
          );
        }
      } else {
        if (oldAccountId) {
          const oldAcc = await tx.getAccountForUser(oldAccountId, t.userId);
          if (oldAcc) {
            updatedOldBalance = subtractMoney(oldAcc.currentBalance, oldDelta);
            const oldAvail =
              oldAcc.accountType === 'CREDIT_CARD' && oldAcc.creditLimit !== undefined
                ? Math.max(0, addMoney(oldAcc.creditLimit, updatedOldBalance))
                : updatedOldBalance;
            await tx.execute(
              `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
              [updatedOldBalance, oldAvail, nowIso, oldAccountId, t.userId]
            );
          }
        }
        if (newAccountId) {
          const newAcc = await tx.getAccountForUser(newAccountId, t.userId);
          if (newAcc) {
            updatedBalance = addMoney(newAcc.currentBalance, newDelta);
            updatedAvailableBalance =
              newAcc.accountType === 'CREDIT_CARD' && newAcc.creditLimit !== undefined
                ? Math.max(0, addMoney(newAcc.creditLimit, updatedBalance))
                : updatedBalance;
            await tx.execute(
              `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
              [updatedBalance, updatedAvailableBalance, nowIso, newAccountId, t.userId]
            );
          }
        }
      }

      await tx.execute(
        `UPDATE transactions SET account_id = ?, receipt_id = ?, date = ?, description = ?, clean_description = ?, amount = ?, type = ?, category = ?, payment_method = ?, merchant = ?, notes = ?, is_recurring = ?, recurring_frequency = ?, ai_confidence = ?, ai_predicted_category = ?, user_corrected = ?, adjustment_direction = ?, blockchain_hash = ?, block_number = ?, blockchain_verified = ?, updated_at = ?
         WHERE id = ? AND user_id = ?;`,
        [
          newAccountId,
          t.receiptId || null,
          t.date,
          t.description,
          t.cleanDescription || t.description,
          exactAmount,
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
          `INSERT OR REPLACE INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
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
      const existingTx = await tx.getTransactionForUser(data.transactionId, data.userId);
      if (!existingTx) return { success: false };

      let txsToDelete: Transaction[] = [existingTx];
      if (existingTx.transferGroupId) {
        const groupRows = await tx.query(
          `SELECT * FROM transactions WHERE transfer_group_id = ? AND user_id = ?;`,
          [existingTx.transferGroupId, data.userId]
        );
        if (groupRows.length > 0) {
          txsToDelete = groupRows.map((r) => ({
            ...existingTx,
            id: r.id,
            accountId: r.account_id || undefined,
            amount: Number(r.amount),
            type: r.type,
            transferGroupId: r.transfer_group_id || undefined,
            transferDirection: r.transfer_direction || undefined,
            adjustmentDirection: r.adjustment_direction || undefined,
          }));
        }
      }

      const nowIso = new Date().toISOString();
      const updatedAccounts: Array<{
        accountId: string;
        currentBalance: number;
        availableBalance: number;
      }> = [];
      let revertedBalance: number | undefined;
      let revertedAvailableBalance: number | undefined;

      const involvedAccIds = Array.from(
        new Set(txsToDelete.map((t) => t.accountId).filter((id): id is string => Boolean(id)))
      ).sort();

      for (const accId of involvedAccIds) {
        const acc = await tx.getAccountForUser(accId, data.userId);
        if (!acc) continue;
        let nextBal = acc.currentBalance;
        for (const item of txsToDelete) {
          if (item.accountId !== accId) continue;
          const delta = computeTransactionBalanceDelta(item.type, item.amount, {
            transferDirection: item.transferDirection,
            adjustmentDirection: item.adjustmentDirection,
          });
          nextBal = subtractMoney(nextBal, delta);
        }
        const nextAvail =
          acc.accountType === 'CREDIT_CARD' && acc.creditLimit !== undefined
            ? Math.max(0, addMoney(acc.creditLimit, nextBal))
            : nextBal;
        await tx.execute(
          `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
          [nextBal, nextAvail, nowIso, accId, data.userId]
        );
        updatedAccounts.push({
          accountId: accId,
          currentBalance: nextBal,
          availableBalance: nextAvail,
        });
        if (accId === existingTx.accountId) {
          revertedBalance = nextBal;
          revertedAvailableBalance = nextAvail;
        }
      }

      const deletedTransactionIds: string[] = [];
      for (const item of txsToDelete) {
        await tx.execute(`DELETE FROM transactions WHERE id = ? AND user_id = ?;`, [
          item.id,
          data.userId,
        ]);
        deletedTransactionIds.push(item.id);
      }

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT OR REPLACE INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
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
      const exactAmount = roundMoney(data.amount);
      const fromAcc = await tx.getAccountForUser(data.fromAccountId, data.userId);
      const toAcc = await tx.getAccountForUser(data.toAccountId, data.userId);
      if (!fromAcc || !toAcc) throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
      if (fromAcc.status === 'CLOSED' || toAcc.status === 'CLOSED') {
        throw new Error('ACCOUNT_ARCHIVED');
      }
      if (fromAcc.currency !== toAcc.currency) {
        throw new Error('CURRENCY_MISMATCH');
      }

      const fromNewBal = subtractMoney(fromAcc.currentBalance, exactAmount);
      const fromNewAvail =
        fromAcc.accountType === 'CREDIT_CARD' && fromAcc.creditLimit !== undefined
          ? Math.max(0, addMoney(fromAcc.creditLimit, fromNewBal))
          : fromNewBal;
      const toNewBal = addMoney(toAcc.currentBalance, exactAmount);
      const toNewAvail =
        toAcc.accountType === 'CREDIT_CARD' && toAcc.creditLimit !== undefined
          ? Math.max(0, addMoney(toAcc.creditLimit, toNewBal))
          : toNewBal;
      const nowIso = new Date().toISOString();

      await tx.execute(
        `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
        [fromNewBal, fromNewAvail, nowIso, fromAcc.id, data.userId]
      );
      await tx.execute(
        `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
        [toNewBal, toNewAvail, nowIso, toAcc.id, data.userId]
      );

      for (const leg of [data.outgoingTransaction, data.incomingTransaction]) {
        leg.amount = exactAmount;
        await tx.execute(
          `INSERT OR REPLACE INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, transfer_group_id, transfer_direction, counterparty_account_id, adjustment_direction, reversed_transaction_id, is_reversed, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
          [
            leg.id,
            leg.userId,
            leg.accountId || null,
            null,
            null,
            'MANUAL',
            leg.date,
            leg.description,
            leg.cleanDescription || leg.description,
            exactAmount,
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
          `INSERT OR REPLACE INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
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
      for (const origId of data.originalTransactionIds) {
        const orig = await tx.getTransactionForUser(origId, data.userId);
        if (!orig) throw new Error('TRANSACTION_NOT_FOUND');
        if (orig.isReversed) throw new Error('ALREADY_REVERSED');
      }

      const nowIso = new Date().toISOString();
      const updatedAccounts: Array<{
        accountId: string;
        currentBalance: number;
        availableBalance: number;
      }> = [];
      const accIds = Array.from(
        new Set(
          data.reversalTransactions
            .map((t) => t.accountId)
            .filter((id): id is string => Boolean(id))
        )
      ).sort();

      for (const accId of accIds) {
        const acc = await tx.getAccountForUser(accId, data.userId);
        if (!acc) throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        if (acc.status === 'CLOSED') throw new Error('ACCOUNT_ARCHIVED');
        let nextBal = acc.currentBalance;
        for (const revTx of data.reversalTransactions) {
          if (revTx.accountId !== accId) continue;
          const delta = computeTransactionBalanceDelta(revTx.type, roundMoney(revTx.amount), {
            transferDirection: revTx.transferDirection,
            adjustmentDirection: revTx.adjustmentDirection,
          });
          nextBal = addMoney(nextBal, delta);
        }
        const nextAvail =
          acc.accountType === 'CREDIT_CARD' && acc.creditLimit !== undefined
            ? Math.max(0, addMoney(acc.creditLimit, nextBal))
            : nextBal;
        await tx.execute(
          `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
          [nextBal, nextAvail, nowIso, accId, data.userId]
        );
        updatedAccounts.push({
          accountId: accId,
          currentBalance: nextBal,
          availableBalance: nextAvail,
        });
      }

      for (const origId of data.originalTransactionIds) {
        await tx.execute(
          `UPDATE transactions SET is_reversed = 1, updated_at = ? WHERE id = ? AND user_id = ?;`,
          [nowIso, origId, data.userId]
        );
      }

      for (const revTx of data.reversalTransactions) {
        revTx.amount = roundMoney(revTx.amount);
        await tx.execute(
          `INSERT OR REPLACE INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, transfer_group_id, transfer_direction, counterparty_account_id, adjustment_direction, reversed_transaction_id, is_reversed, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
            revTx.amount,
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
          `INSERT OR REPLACE INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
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
      const existingBill = await tx.getBillForUser(data.bill.id, data.bill.userId);
      if (!existingBill) throw new Error('BILL_NOT_FOUND');
      if (existingBill.status === 'PAID') throw new Error('BILL_ALREADY_PAID');

      const acc = await tx.getAccountForUser(data.account.id, data.bill.userId);
      if (!acc) throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');

      const t = data.transaction;
      const exactAmount = roundMoney(t.amount);
      t.amount = exactAmount;
      const updatedBalance = subtractMoney(acc.currentBalance, exactAmount);
      const updatedAvailableBalance =
        acc.accountType === 'CREDIT_CARD' && acc.creditLimit !== undefined
          ? Math.max(0, addMoney(acc.creditLimit, updatedBalance))
          : updatedBalance;
      const nowIso = new Date().toISOString();

      await tx.execute(
        `INSERT OR REPLACE INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
          exactAmount,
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
        `UPDATE bills SET status = 'PAID', linked_transaction_id = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
        [t.id, nowIso, data.bill.id, data.bill.userId]
      );

      await tx.execute(
        `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
        [updatedBalance, updatedAvailableBalance, nowIso, data.account.id, data.bill.userId]
      );

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT OR REPLACE INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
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
      const existingSub = await tx.getSubscriptionForUser(
        data.subscription.id,
        data.subscription.userId
      );
      if (!existingSub) throw new Error('SUBSCRIPTION_NOT_FOUND');
      if (existingSub.status !== 'ACTIVE') throw new Error('SUBSCRIPTION_NOT_ACTIVE');

      const existingOccRows = await tx.query(
        `SELECT id, status FROM recurring_occurrences WHERE user_id = ? AND occurrence_key = ? LIMIT 1;`,
        [data.subscription.userId, data.occurrence.occurrenceKey]
      );
      if (existingOccRows.length > 0 && String(existingOccRows[0].status) === 'PAID') {
        throw new Error('OCCURRENCE_ALREADY_PAID');
      }

      const chargeAmt = roundMoney(existingSub.amount);
      const nowIso = new Date().toISOString();
      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;

      if (data.account && data.transaction) {
        const acc = await tx.getAccountForUser(data.account.id, data.subscription.userId);
        if (!acc) throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        if (acc.status === 'CLOSED') throw new Error('ACCOUNT_ARCHIVED');
        updatedBalance = subtractMoney(acc.currentBalance, chargeAmt);
        updatedAvailableBalance =
          acc.accountType === 'CREDIT_CARD' && acc.creditLimit !== undefined
            ? Math.max(0, addMoney(acc.creditLimit, updatedBalance))
            : updatedBalance;

        const t = data.transaction;
        await tx.execute(
          `INSERT OR REPLACE INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
            chargeAmt,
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
          `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
          [
            updatedBalance,
            updatedAvailableBalance,
            nowIso,
            data.account.id,
            data.subscription.userId,
          ]
        );
      }

      await tx.execute(
        `UPDATE subscriptions SET next_renewal_date = ?, linked_transaction_id = COALESCE(?, linked_transaction_id), updated_at = ? WHERE id = ? AND user_id = ?;`,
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
          `UPDATE recurring_occurrences SET status = 'PAID', linked_transaction_id = ?, settled_at = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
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
           VALUES (?, ?, 'SUBSCRIPTION', ?, ?, ?, ?, 'PAID', ?, ?, ?, ?);`,
          [
            data.occurrence.id,
            data.subscription.userId,
            data.subscription.id,
            data.occurrence.occurrenceKey,
            data.occurrence.scheduledDate,
            chargeAmt,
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
          `INSERT OR REPLACE INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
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
      const existingLoan = await tx.getLoanForUser(data.loan.id, data.loan.userId);
      if (!existingLoan) throw new Error('LOAN_NOT_FOUND');
      const currentStatus = String(existingLoan.status || 'ACTIVE').toUpperCase();
      const currentOutstanding = roundMoney(existingLoan.outstandingBalance, 'Outstanding balance');
      if (currentStatus === 'CLOSED' || currentStatus === 'PAID_OFF' || currentOutstanding <= 0) {
        throw new Error('LOAN_ALREADY_CLOSED');
      }

      const acc = await tx.getAccountForUser(data.account.id, data.loan.userId);
      if (!acc) throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
      if (String(acc.status || 'ACTIVE').toUpperCase() === 'CLOSED') {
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
        updatedOutstandingBalance === 0 ? 'CLOSED' : (existingLoan.status as LoanStatus);
      const nextRemaining =
        updatedOutstandingBalance === 0 ? 0 : Math.max(0, (existingLoan.remainingMonths ?? 1) - 1);
      const updatedBalance = subtractMoney(acc.currentBalance, payment);
      const updatedAvailableBalance =
        acc.accountType === 'CREDIT_CARD' && acc.creditLimit !== undefined
          ? Math.max(0, addMoney(acc.creditLimit, updatedBalance))
          : updatedBalance;
      const nowIso = new Date().toISOString();

      await tx.execute(
        `INSERT OR REPLACE INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
          payment,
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
        `UPDATE loans SET outstanding_balance = ?, remaining_tenure_months = ?, status = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
        [
          updatedOutstandingBalance,
          nextRemaining,
          nextStatus,
          nowIso,
          data.loan.id,
          data.loan.userId,
        ]
      );

      await tx.execute(
        `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
        [updatedBalance, updatedAvailableBalance, nowIso, data.account.id, data.loan.userId]
      );

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT OR REPLACE INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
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
        updatedRemainingMonths: nextRemaining,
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
      const existingGoal = await tx.getGoalForUser(data.goalId, data.userId);
      if (!existingGoal) throw new Error('GOAL_NOT_FOUND');

      const contribution = roundMoney(data.amount);
      const updatedGoalAmount = addMoney(existingGoal.currentAmount, contribution);
      const nowIso = new Date().toISOString();

      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;

      if (data.account && data.transaction) {
        const acc = await tx.getAccountForUser(data.account.id, data.userId);
        if (!acc) throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        if (acc.status === 'CLOSED') throw new Error('ACCOUNT_ARCHIVED');
        updatedBalance = subtractMoney(acc.currentBalance, contribution);
        updatedAvailableBalance =
          acc.accountType === 'CREDIT_CARD' && acc.creditLimit !== undefined
            ? Math.max(0, addMoney(acc.creditLimit, updatedBalance))
            : updatedBalance;

        const t = data.transaction;
        await tx.execute(
          `INSERT OR REPLACE INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, adjustment_direction, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
            contribution,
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
          `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
          [updatedBalance, updatedAvailableBalance, nowIso, data.account.id, data.userId]
        );
      }

      await tx.execute(
        `UPDATE goals SET current_amount = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
        [updatedGoalAmount, nowIso, data.goalId, data.userId]
      );

      await tx.execute(
        `INSERT INTO goal_contributions (id, goal_id, user_id, transaction_id, entry_type, amount, date, notes, created_at)
         VALUES (?, ?, ?, ?, 'CONTRIBUTION', ?, ?, ?, ?);`,
        [
          data.contributionId,
          data.goalId,
          data.userId,
          data.transaction?.id || null,
          contribution,
          data.date,
          data.notes || null,
          nowIso,
        ]
      );

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT OR REPLACE INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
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
      const existingGoal = await tx.getGoalForUser(data.goalId, data.userId);
      if (!existingGoal) throw new Error('GOAL_NOT_FOUND');

      const withdrawal = roundMoney(data.amount);
      if (withdrawal > existingGoal.currentAmount) {
        throw new Error('INSUFFICIENT_GOAL_BALANCE');
      }

      const updatedGoalAmount = subtractMoney(existingGoal.currentAmount, withdrawal);
      const nowIso = new Date().toISOString();

      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;

      if (data.account && data.transaction) {
        const acc = await tx.getAccountForUser(data.account.id, data.userId);
        if (!acc) throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        if (acc.status === 'CLOSED') throw new Error('ACCOUNT_ARCHIVED');
        updatedBalance = addMoney(acc.currentBalance, withdrawal);
        updatedAvailableBalance =
          acc.accountType === 'CREDIT_CARD' && acc.creditLimit !== undefined
            ? Math.max(0, addMoney(acc.creditLimit, updatedBalance))
            : updatedBalance;

        const t = data.transaction;
        await tx.execute(
          `INSERT OR REPLACE INTO transactions (id, user_id, account_id, receipt_id, bill_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, adjustment_direction, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
            withdrawal,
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
          `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
          [updatedBalance, updatedAvailableBalance, nowIso, data.account.id, data.userId]
        );
      }

      await tx.execute(
        `UPDATE goals SET current_amount = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
        [updatedGoalAmount, nowIso, data.goalId, data.userId]
      );

      await tx.execute(
        `INSERT INTO goal_contributions (id, goal_id, user_id, transaction_id, entry_type, amount, date, notes, created_at)
         VALUES (?, ?, ?, ?, 'WITHDRAWAL', ?, ?, ?, ?);`,
        [
          data.contributionId,
          data.goalId,
          data.userId,
          data.transaction?.id || null,
          withdrawal,
          data.date,
          data.notes || null,
          nowIso,
        ]
      );

      if (data.auditEvent) {
        const a = data.auditEvent;
        await tx.execute(
          `INSERT OR REPLACE INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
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
      await this.execute(`DELETE FROM transactions WHERE id = ? AND user_id = ?;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM transactions WHERE id = ?;`, [id]);
    }
  }

  public async deleteSession(id: string): Promise<void> {
    await this.execute(`DELETE FROM sessions WHERE id = ?;`, [id]);
  }

  public async deleteSessionByToken(token: string): Promise<void> {
    const hashed = hashOpaqueToken(token);
    await this.execute(`DELETE FROM sessions WHERE token = ?;`, [hashed]);
  }

  public async isTokenRevoked(token: string): Promise<boolean> {
    if (!token) return true;
    const hashed = hashOpaqueToken(token);
    try {
      const rows = await this.query(`SELECT token FROM revoked_tokens WHERE token = ? LIMIT 1;`, [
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
        `INSERT OR REPLACE INTO revoked_tokens (token, user_id, revoked_at, reason)
         VALUES (?, ?, ?, ?);`,
        [hashed, userId || null, new Date().toISOString(), reason || 'MANUAL_REVOCATION']
      );
    } catch (err) {
      console.error('[SqliteAdapter] Failed to record revoked token:', err);
    }
  }

  public async saveEmailVerificationToken(
    token: string,
    userId: string,
    expiresAt: number
  ): Promise<void> {
    const hashed = hashOpaqueToken(token);
    await this.execute(
      `INSERT OR REPLACE INTO email_verification_tokens (token, user_id, expires_at, used, created_at)
       VALUES (?, ?, ?, 0, ?);`,
      [hashed, userId, expiresAt, new Date().toISOString()]
    );
  }

  public async getEmailVerificationToken(
    token: string
  ): Promise<{ token: string; userId: string; expiresAt: number; used: boolean } | null> {
    const hashed = hashOpaqueToken(token);
    const rows = await this.query(
      `SELECT token, user_id, expires_at, used FROM email_verification_tokens WHERE token = ? LIMIT 1;`,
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
    await this.execute(`UPDATE email_verification_tokens SET used = 1 WHERE token = ?;`, [hashed]);
  }

  public async consumeEmailVerificationTokenAtomic(
    token: string
  ): Promise<{ userId: string } | null> {
    const hashed = hashOpaqueToken(token);
    const now = Date.now();
    return this.withTransaction(async (tx) => {
      const rows = await tx.query(
        `SELECT user_id FROM email_verification_tokens WHERE token = ? AND used = 0 AND expires_at > ? LIMIT 1;`,
        [hashed, now]
      );
      if (rows.length === 0) return null;
      const updated = await tx.execute(
        `UPDATE email_verification_tokens SET used = 1 WHERE token = ? AND used = 0;`,
        [hashed]
      );
      if (updated === 0) return null;
      return { userId: String(rows[0].user_id) };
    });
  }

  public async savePasswordResetToken(
    token: string,
    userId: string,
    expiresAt: number
  ): Promise<void> {
    const hashed = hashOpaqueToken(token);
    await this.execute(
      `INSERT OR REPLACE INTO password_reset_tokens (token, user_id, expires_at, used, created_at)
       VALUES (?, ?, ?, 0, ?);`,
      [hashed, userId, expiresAt, new Date().toISOString()]
    );
  }

  public async getPasswordResetToken(
    token: string
  ): Promise<{ token: string; userId: string; expiresAt: number; used: boolean } | null> {
    const hashed = hashOpaqueToken(token);
    const rows = await this.query(
      `SELECT token, user_id, expires_at, used FROM password_reset_tokens WHERE token = ? LIMIT 1;`,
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
    await this.execute(`UPDATE password_reset_tokens SET used = 1 WHERE token = ?;`, [hashed]);
  }

  public async consumePasswordResetTokenAtomic(token: string): Promise<{ userId: string } | null> {
    const hashed = hashOpaqueToken(token);
    const now = Date.now();
    return this.withTransaction(async (tx) => {
      const rows = await tx.query(
        `SELECT user_id FROM password_reset_tokens WHERE token = ? AND used = 0 AND expires_at > ? LIMIT 1;`,
        [hashed, now]
      );
      if (rows.length === 0) return null;
      const updated = await tx.execute(
        `UPDATE password_reset_tokens SET used = 1 WHERE token = ? AND used = 0;`,
        [hashed]
      );
      if (updated === 0) return null;
      return { userId: String(rows[0].user_id) };
    });
  }

  public async saveMfaChallengeTicket(
    ticket: string,
    userId: string,
    expiresAt: number
  ): Promise<void> {
    const hashed = hashOpaqueToken(ticket);
    await this.execute(
      `INSERT OR REPLACE INTO mfa_challenge_tickets (ticket, user_id, expires_at, created_at)
       VALUES (?, ?, ?, ?);`,
      [hashed, userId, expiresAt, new Date().toISOString()]
    );
  }

  public async getMfaChallengeTicket(
    ticket: string
  ): Promise<{ ticket: string; userId: string; expiresAt: number } | null> {
    const hashed = hashOpaqueToken(ticket);
    const rows = await this.query(
      `SELECT ticket, user_id, expires_at FROM mfa_challenge_tickets WHERE ticket = ? LIMIT 1;`,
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
    await this.execute(`DELETE FROM mfa_challenge_tickets WHERE ticket = ?;`, [hashed]);
  }

  public async consumeMfaChallengeTicketAtomic(ticket: string): Promise<{ userId: string } | null> {
    const hashed = hashOpaqueToken(ticket);
    const now = Date.now();
    return this.withTransaction(async (tx) => {
      const rows = await tx.query(
        `SELECT user_id FROM mfa_challenge_tickets WHERE ticket = ? AND expires_at > ? LIMIT 1;`,
        [hashed, now]
      );
      if (rows.length === 0) return null;
      const deleted = await tx.execute(`DELETE FROM mfa_challenge_tickets WHERE ticket = ?;`, [
        hashed,
      ]);
      if (deleted === 0) return null;
      return { userId: String(rows[0].user_id) };
    });
  }

  public async claimTotpTimeStepAtomic(userId: string, timeStep: number): Promise<boolean> {
    return this.withTransaction(async (tx) => {
      const updated = await tx.execute(
        `UPDATE users SET mfa_last_used_step = ?, updated_at = ?
         WHERE id = ? AND (mfa_last_used_step IS NULL OR mfa_last_used_step < ?);`,
        [timeStep, new Date().toISOString(), userId, timeStep]
      );
      return updated > 0;
    });
  }

  public async consumeRecoveryCodeAtomic(
    userId: string,
    inputCode: string
  ): Promise<{ valid: boolean; remainingCount: number }> {
    return this.withTransaction(async (tx) => {
      const rows = await tx.query(
        `SELECT mfa_recovery_codes_json FROM users WHERE id = ? LIMIT 1;`,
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
        `UPDATE users SET mfa_recovery_codes_json = ?, updated_at = ? WHERE id = ?;`,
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
    try {
      const rows = await this.query(
        `SELECT count, reset_at FROM rate_limits WHERE key = ? LIMIT 1;`,
        [key]
      );
      if (rows.length > 0) {
        const record = rows[0];
        const resetAt = Number(record.reset_at);
        const count = Number(record.count);

        if (now < resetAt) {
          if (count >= limit) {
            const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
            return { allowed: false, retryAfterSeconds };
          }
          await this.execute(`UPDATE rate_limits SET count = count + 1 WHERE key = ?;`, [key]);
          return { allowed: true };
        }
      }

      const resetAt = now + windowMs;
      await this.execute(
        `INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?);`,
        [key, resetAt]
      );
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
    const rows = await this.query(`SELECT * FROM users WHERE id = ? LIMIT 1;`, [userId]);
    if (rows.length === 0) return null;
    return this.mapUserRow(rows[0]);
  }

  public async getUserByEmail(email: string): Promise<User | null> {
    if (!email) return null;
    const rows = await this.query(`SELECT * FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1;`, [
      email.trim(),
    ]);
    if (rows.length === 0) return null;
    return this.mapUserRow(rows[0]);
  }

  public async createUser(user: User): Promise<void> {
    await this.execute(
      `INSERT OR REPLACE INTO users (
         id, email, name, password_hash, salt, role, mfa_enabled, mfa_secret, mfa_recovery_codes_json,
         pending_mfa_secret, pending_mfa_recovery_codes_json, pending_mfa_expires_at, mfa_last_used_step, password_changed_at,
         is_email_verified, session_timeout_minutes, created_at, updated_at, last_login_at, last_login_ip
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
    const rows = await this.query(`SELECT * FROM profiles WHERE user_id = ? LIMIT 1;`, [userId]);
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
      `INSERT OR REPLACE INTO profiles (user_id, preferred_currency, monthly_income_range, major_categories_json, budget_thresholds_json, privacy_settings_json, retention_days, consent_updated_at, onboarding_completed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
      `SELECT * FROM sessions WHERE token = ? AND revoked_at IS NULL LIMIT 1;`,
      [hashed]
    );
    if (rows.length === 0) return null;
    return this.mapSessionRow(rows[0]);
  }

  public async getSessionsForUser(userId: string): Promise<UserSession[]> {
    if (!userId) return [];
    const now = Date.now();
    const rows = await this.query(
      `SELECT * FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_active_at DESC;`,
      [userId, now]
    );
    return rows.map((r) => this.mapSessionRow(r));
  }

  public async createSession(session: UserSession): Promise<void> {
    const hashedToken = hashOpaqueToken(session.token);
    await this.execute(
      `INSERT OR REPLACE INTO sessions (id, token, user_id, device, browser, ip, location, created_at, last_active_at, expires_at, is_current, revoked_at, rotated_from_session_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
    await this.execute(`UPDATE sessions SET last_active_at = ? WHERE id = ?;`, [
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
        `SELECT id, token FROM sessions WHERE id = ? AND user_id = ? LIMIT 1;`,
        [sessionId, userId]
      );
      if (rows.length === 0) return false;
      const hashedToken = hashOpaqueToken(String(rows[0].token));
      await tx.execute(
        `INSERT OR REPLACE INTO revoked_tokens (token, user_id, revoked_at, reason) VALUES (?, ?, ?, ?);`,
        [hashedToken, userId, new Date().toISOString(), reason]
      );
      await tx.execute(`DELETE FROM sessions WHERE id = ? AND user_id = ?;`, [sessionId, userId]);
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
        ? await tx.query(`SELECT id, token FROM sessions WHERE user_id = ? AND id <> ?;`, [
            userId,
            exceptSessionId,
          ])
        : await tx.query(`SELECT id, token FROM sessions WHERE user_id = ?;`, [userId]);

      const nowIso = new Date().toISOString();
      for (const row of rows) {
        const hashedToken = hashOpaqueToken(String(row.token));
        await tx.execute(
          `INSERT OR REPLACE INTO revoked_tokens (token, user_id, revoked_at, reason) VALUES (?, ?, ?, ?);`,
          [hashedToken, userId, nowIso, reason]
        );
      }

      if (exceptSessionId) {
        await tx.execute(`DELETE FROM sessions WHERE user_id = ? AND id <> ?;`, [
          userId,
          exceptSessionId,
        ]);
      } else {
        await tx.execute(`DELETE FROM sessions WHERE user_id = ?;`, [userId]);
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
          `SELECT token, user_id FROM sessions WHERE id = ? LIMIT 1;`,
          [oldSessionId]
        );
        if (oldRows.length > 0) {
          const hashedOld = hashOpaqueToken(String(oldRows[0].token));
          await tx.execute(
            `INSERT OR REPLACE INTO revoked_tokens (token, user_id, revoked_at, reason) VALUES (?, ?, ?, ?);`,
            [hashedOld, oldRows[0].user_id, new Date().toISOString(), reason]
          );
          await tx.execute(`DELETE FROM sessions WHERE id = ?;`, [oldSessionId]);
        }
      }

      const hashedNew = hashOpaqueToken(newSession.token);
      await tx.execute(
        `INSERT OR REPLACE INTO sessions (id, token, user_id, device, browser, ip, location, created_at, last_active_at, expires_at, is_current, revoked_at, rotated_from_session_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?);`,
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
    if (userId) {
      await this.execute(`DELETE FROM accounts WHERE id = ? AND user_id = ?;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM accounts WHERE id = ?;`, [id]);
    }
  }

  public async deleteBill(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM bills WHERE id = ? AND user_id = ?;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM bills WHERE id = ?;`, [id]);
    }
  }

  public async deleteSubscription(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM subscriptions WHERE id = ? AND user_id = ?;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM subscriptions WHERE id = ?;`, [id]);
    }
  }

  public async deleteLoan(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM loans WHERE id = ? AND user_id = ?;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM loans WHERE id = ?;`, [id]);
    }
  }

  public async deleteGoal(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM goals WHERE id = ? AND user_id = ?;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM goals WHERE id = ?;`, [id]);
    }
  }

  public async deleteBudget(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM budgets WHERE id = ? AND user_id = ?;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM budgets WHERE id = ?;`, [id]);
    }
  }

  public async deleteReceipt(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM receipts WHERE id = ? AND user_id = ?;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM receipts WHERE id = ?;`, [id]);
    }
  }

  public async deleteNotification(id: string, userId?: string): Promise<void> {
    if (userId) {
      await this.execute(`DELETE FROM notifications WHERE id = ? AND user_id = ?;`, [id, userId]);
    } else {
      await this.execute(`DELETE FROM notifications WHERE id = ?;`, [id]);
    }
  }

  public async deleteUserAccountPermanently(
    userId: string
  ): Promise<{ success: boolean; deletedEntitiesCount: number }> {
    return this.withTransaction(async (tx) => {
      let deleted = 0;
      deleted += await tx.execute(`DELETE FROM import_batches WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM accounts WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM transactions WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM budgets WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM goals WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM bills WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM subscriptions WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM loans WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM receipts WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM private_files WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM notifications WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM audit_events WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM ai_category_feedback WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM ai_anomaly_feedback WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM ai_recommendation_history WHERE user_id = ?;`, [
        userId,
      ]);
      deleted += await tx.execute(`DELETE FROM ai_action_proposals WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM email_verification_tokens WHERE user_id = ?;`, [
        userId,
      ]);
      deleted += await tx.execute(`DELETE FROM password_reset_tokens WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM mfa_challenge_tickets WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM revoked_tokens WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM idempotency_keys WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM sessions WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM profiles WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM kyc_records WHERE user_id = ?;`, [userId]);
      deleted += await tx.execute(`DELETE FROM users WHERE id = ?;`, [userId]);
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
    const sqliteDb = this.db;
    if (!sqliteDb || !dbInstance) return;

    const cleanRow = (params: any[]): any[] => params.map((v) => (v === undefined ? null : v));

    try {
      sqliteDb.run('PRAGMA foreign_keys = OFF;');
      await this.withTransaction(async () => {
        for (const [, user] of dbInstance.users || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO users (id, email, name, password_hash, salt, role, mfa_enabled, mfa_secret, mfa_recovery_codes_json, is_email_verified, session_timeout_minutes, created_at, updated_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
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
            ])
          );
        }

        for (const [, acc] of dbInstance.accounts || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO accounts (id, user_id, name, institution, account_type, masked_identifier, currency, opening_balance, current_balance, available_balance, credit_limit, status, is_demo, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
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
            ])
          );
        }

        for (const [, tx] of dbInstance.transactions || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO transactions (id, user_id, account_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
              tx.id,
              tx.userId,
              tx.accountId || null,
              tx.source || 'MANUAL',
              tx.date,
              tx.description,
              tx.cleanDescription || tx.description || '',
              tx.amount,
              tx.type,
              tx.category,
              tx.paymentMethod,
              tx.merchant,
              tx.notes || null,
              tx.isRecurring ? 1 : 0,
              tx.recurringFrequency || null,
              tx.aiConfidence || 95,
              tx.aiPredictedCategory || tx.category || 'Other',
              tx.userCorrected ? 1 : 0,
              tx.blockchainHash,
              tx.blockNumber || 0,
              tx.blockchainVerified ? 1 : 0,
              tx.createdAt,
              tx.updatedAt,
            ])
          );
        }

        for (const [, bill] of dbInstance.bills || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO bills (id, user_id, account_id, name, merchant, amount, category, due_date, frequency, auto_paid, status, linked_transaction_id, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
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
            ])
          );
        }

        for (const [, sub] of dbInstance.subscriptions || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO subscriptions (id, user_id, account_id, name, merchant, amount, frequency, category, next_renewal_date, previous_amount, price_change_detected, status, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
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
            ])
          );
        }

        for (const [, loan] of dbInstance.loans || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO loans (id, user_id, name, lender, loan_type, rate_type, principal, outstanding_balance, interest_rate, emi_amount, due_date, start_date, maturity_date, tenure_months, remaining_tenure_months, status, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
              loan.id,
              loan.userId,
              loan.loanName,
              loan.lender,
              loan.loanType || 'PERSONAL_LOAN',
              loan.rateType === 'VARIABLE' ? 'VARIABLE' : 'FIXED',
              loan.principal,
              loan.outstandingBalance,
              loan.interestRate,
              loan.emi,
              loan.dueDate,
              loan.startDate || null,
              loan.maturityDate || null,
              loan.tenureMonths || 60,
              loan.remainingMonths ?? loan.tenureMonths ?? 60,
              loan.status,
              loan.notes || null,
              loan.createdAt,
              loan.updatedAt,
            ])
          );
        }

        for (const [, sess] of dbInstance.sessions || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO sessions (id, token, user_id, device, browser, ip, location, created_at, last_active_at, expires_at, is_current)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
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
            ])
          );
        }

        for (const [, prof] of dbInstance.profiles || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO profiles (user_id, preferred_currency, monthly_income_range, major_categories_json, budget_thresholds_json, privacy_settings_json, onboarding_completed)
           VALUES (?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
              prof.userId,
              prof.preferredCurrency || 'INR',
              prof.monthlyIncomeRange || null,
              JSON.stringify(prof.majorCategories || []),
              JSON.stringify(
                prof.budgetThresholds || { normalWarning: 70, highWarning: 90, criticalLimit: 100 }
              ),
              prof.privacySettings ? JSON.stringify(prof.privacySettings) : null,
              prof.onboardingCompleted ? 1 : 0,
            ])
          );
        }

        for (const [, bud] of dbInstance.budgets || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO budgets (id, user_id, month, total_budget, category_budgets_json, rollover_enabled, alert_thresholds_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
              bud.id,
              bud.userId,
              bud.month,
              bud.totalBudget,
              JSON.stringify(bud.categoryBudgets || {}),
              bud.rolloverEnabled ? 1 : 0,
              JSON.stringify(bud.alertThresholds || { warning: 70, critical: 90 }),
              bud.createdAt,
              bud.updatedAt,
            ])
          );
        }

        for (const [, goal] of dbInstance.goals || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO goals (id, user_id, title, target_amount, current_amount, target_date, monthly_contribution, priority, category, estimated_completion_date, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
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
            ])
          );
        }

        for (const [, rcpt] of dbInstance.receipts || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO receipts (id, user_id, merchant, date, amount, tax_amount, currency, category, payment_method, ocr_confidence, raw_text, line_items_json, processing_status, linked_transaction_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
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
            ])
          );
        }

        for (const [, notif] of dbInstance.notifications || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO notifications (id, user_id, type, title, message, severity, is_read, related_record_id, action_url, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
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
            ])
          );
        }

        for (const [, kyc] of dbInstance.kycRecords || []) {
          sqliteDb.run(
            `INSERT OR REPLACE INTO kyc_records (id, user_id, full_name, date_of_birth, address, country, document_type, document_number, masked_document_number, status, document_image_uri, private_file_id, ocr_extracted_json, reviewer_notes, submitted_at, verified_at, rejection_reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            cleanRow([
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
            ])
          );
        }
      });
      sqliteDb.run('PRAGMA foreign_keys = ON;');
      this.saveToDisk();
    } catch (err) {
      console.error('[SqliteAdapter] syncFromMemoryDb failed:', err);
    }
  }

  public async hydrateUserTenantData(userId: string, dbInstance: any): Promise<void> {
    if (!this.db || !dbInstance || !userId) return;

    try {
      const user = await this.getUserById(userId);
      if (user) {
        dbInstance.users.set(user.id, user);
      }

      const profile = await this.getProfileForUser(userId);
      if (profile) {
        dbInstance.profiles.set(profile.userId, profile);
      }

      const accRows = await this.query(`SELECT * FROM accounts WHERE user_id = ?;`, [userId]);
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

      const txRows = await this.query(`SELECT * FROM transactions WHERE user_id = ?;`, [userId]);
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

      const budRows = await this.query(`SELECT * FROM budgets WHERE user_id = ?;`, [userId]);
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

      const goalRows = await this.query(`SELECT * FROM goals WHERE user_id = ?;`, [userId]);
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

      const billRows = await this.query(`SELECT * FROM bills WHERE user_id = ?;`, [userId]);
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

      const subRows = await this.query(`SELECT * FROM subscriptions WHERE user_id = ?;`, [userId]);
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

      const loanRows = await this.query(`SELECT * FROM loans WHERE user_id = ?;`, [userId]);
      for (const row of loanRows) {
        dbInstance.loans.set(row.id, this.mapLoanRow(row));
      }

      const rcptRows = await this.query(`SELECT * FROM receipts WHERE user_id = ?;`, [userId]);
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

      const notifRows = await this.query(`SELECT * FROM notifications WHERE user_id = ?;`, [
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

      const kycRows = await this.query(`SELECT * FROM kyc_records WHERE user_id = ?;`, [userId]);
      if (kycRows.length > 0) {
        dbInstance.kycRecords.set(kycRows[0].user_id, this.mapKycRow(kycRows[0]));
      }
    } catch (err) {
      console.error(`[SqliteAdapter] Error hydrating tenant data for user ${userId}:`, err);
    }
  }

  public async hydrateMemoryDb(dbInstance: any): Promise<void> {
    if (!this.db || !dbInstance) return;

    try {
      const userStmt = this.db.prepare('SELECT * FROM users');
      while (userStmt.step()) {
        const row = userStmt.getAsObject() as any;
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
      userStmt.free();

      const profStmt = this.db.prepare('SELECT * FROM profiles');
      while (profStmt.step()) {
        const row = profStmt.getAsObject() as any;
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
      profStmt.free();

      const sessStmt = this.db.prepare('SELECT * FROM sessions');
      while (sessStmt.step()) {
        const row = sessStmt.getAsObject() as any;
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
      sessStmt.free();

      const accStmt = this.db.prepare('SELECT * FROM accounts');
      while (accStmt.step()) {
        const row = accStmt.getAsObject() as any;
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
          creditLimit: row.credit_limit ? Number(row.credit_limit) : undefined,
          status: row.status,
          isDemo: Boolean(row.is_demo),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }
      accStmt.free();

      const txStmt = this.db.prepare('SELECT * FROM transactions');
      while (txStmt.step()) {
        const row = txStmt.getAsObject() as any;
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
          aiConfidence: row.ai_confidence ? Number(row.ai_confidence) : 95,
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
      txStmt.free();

      const budStmt = this.db.prepare('SELECT * FROM budgets');
      while (budStmt.step()) {
        const row = budStmt.getAsObject() as any;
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
      budStmt.free();

      const goalStmt = this.db.prepare('SELECT * FROM goals');
      while (goalStmt.step()) {
        const row = goalStmt.getAsObject() as any;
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
      goalStmt.free();

      const billStmt = this.db.prepare('SELECT * FROM bills');
      while (billStmt.step()) {
        const row = billStmt.getAsObject() as any;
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
      billStmt.free();

      const subStmt = this.db.prepare('SELECT * FROM subscriptions');
      while (subStmt.step()) {
        const row = subStmt.getAsObject() as any;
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
          previousAmount: row.previous_amount ? Number(row.previous_amount) : undefined,
          priceChangeDetected: Boolean(row.price_change_detected),
          status: row.status,
          linkedTransactionId: row.linked_transaction_id || undefined,
          notes: row.notes || undefined,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      }
      subStmt.free();

      const loanStmt = this.db.prepare('SELECT * FROM loans');
      while (loanStmt.step()) {
        const row = loanStmt.getAsObject() as any;
        dbInstance.loans.set(row.id, this.mapLoanRow(row));
      }
      loanStmt.free();

      const rcptStmt = this.db.prepare('SELECT * FROM receipts');
      while (rcptStmt.step()) {
        const row = rcptStmt.getAsObject() as any;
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
      rcptStmt.free();

      const notifStmt = this.db.prepare('SELECT * FROM notifications');
      while (notifStmt.step()) {
        const row = notifStmt.getAsObject() as any;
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
      notifStmt.free();

      const audStmt = this.db.prepare('SELECT * FROM audit_events');
      while (audStmt.step()) {
        const row = audStmt.getAsObject() as any;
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
      audStmt.free();

      const kycStmt = this.db.prepare('SELECT * FROM kyc_records');
      while (kycStmt.step()) {
        const row = kycStmt.getAsObject() as any;
        dbInstance.kycRecords.set(row.user_id, this.mapKycRow(row));
      }
      kycStmt.free();

      console.log(
        `[SqliteAdapter] Successfully hydrated memory cache from SQLite disk tables (${dbInstance.users.size} users, ${dbInstance.accounts.size} accounts, ${dbInstance.transactions.size} transactions).`
      );
    } catch (err) {
      console.error('[SqliteAdapter] Hydration from SQLite failed:', err);
    }
  }

  public async saveBlockchainBlock(block: BlockchainBlock): Promise<void> {
    await this.execute(
      `INSERT OR IGNORE INTO blockchain_blocks (block_number, channel_id, previous_hash, merkle_root, timestamp, transaction_count, endorsements_json)
       VALUES (?, ?, ?, ?, ?, ?, ?);`,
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
      `INSERT OR IGNORE INTO blockchain_records (
         id, block_number, channel_id, event_type, record_id, sha256_hash, msp_id, timestamp,
         verification_status, tx_id, user_id, revision_number, previous_record_hash,
         supersedes_record_id, correction_reason, record_index
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
         WHERE record_id = ?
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
       WHERE record_id = ?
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
      `INSERT OR IGNORE INTO ledger_checkpoints (
         id, block_number, merkle_root, chain_length, signature_algorithm, signature,
         anchor_type, external_reference, created_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
      `SELECT * FROM ledger_checkpoints ORDER BY block_number DESC, created_at DESC LIMIT ?;`,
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
      `SELECT * FROM import_batches WHERE user_id = ? ORDER BY created_at DESC LIMIT 50;`,
      [userId]
    );
    return rows.map((r) => this.mapImportBatchRow(r));
  }

  public async getImportBatchForUser(
    batchId: string,
    userId: string
  ): Promise<ImportBatchRecord | null> {
    const rows = await this.query(`SELECT * FROM import_batches WHERE id = ? AND user_id = ?;`, [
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
      `SELECT * FROM transactions WHERE user_id = ? AND import_batch_id = ? ORDER BY date DESC, created_at DESC;`,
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

      let acc: FinancialAccount | null = null;
      if (data.account) {
        acc = await tx.getAccountForUser(data.account.id, data.batch.userId);
        if (!acc) throw new Error('TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED');
        if (String(acc.status || 'ACTIVE').toUpperCase() === 'CLOSED') {
          throw new Error('ACCOUNT_ARCHIVED');
        }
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
        `INSERT OR REPLACE INTO import_batches (id, user_id, account_id, file_name, file_hash, detected_currency, total_rows, imported_count, skipped_count, failed_count, net_balance_delta, status, errors_json, imported_tx_ids_json, created_at, rolled_back_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
          persistedBatch.netBalanceDelta,
          persistedBatch.status,
          JSON.stringify(persistedBatch.errors || []),
          JSON.stringify(persistedBatch.importedTransactionIds || []),
          persistedBatch.createdAt,
          persistedBatch.rolledBackAt || null,
        ]
      );

      for (const t of data.transactions) {
        await tx.execute(
          `INSERT OR REPLACE INTO transactions (id, user_id, account_id, receipt_id, bill_id, import_batch_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, recurring_frequency, ai_confidence, ai_predicted_category, user_corrected, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
          [
            t.id,
            t.userId,
            acc?.id || null,
            null,
            null,
            persistedBatch.id,
            'CSV_IMPORT',
            t.date,
            t.description,
            t.cleanDescription || t.description,
            t.amount,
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

      if (acc) {
        updatedBalance = addMoney(acc.currentBalance, netDelta);
        updatedAvailableBalance =
          acc.accountType === 'CREDIT_CARD' && acc.creditLimit !== undefined
            ? Math.max(0, addMoney(acc.creditLimit, updatedBalance))
            : updatedBalance;
        await tx.execute(
          `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
          [updatedBalance, updatedAvailableBalance, nowIso, acc.id, data.batch.userId]
        );
      }

      const a = data.auditEvent;
      await tx.execute(
        `INSERT OR REPLACE INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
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
      const batch = await tx.getImportBatchForUser(data.batchId, data.userId);
      if (!batch) throw new Error('IMPORT_BATCH_NOT_FOUND');
      if (batch.status === 'ROLLED_BACK') throw new Error('BATCH_ALREADY_ROLLED_BACK');

      const txRows = await tx.query(
        `SELECT id, account_id, amount, type, transfer_direction, adjustment_direction FROM transactions WHERE user_id = ? AND import_batch_id = ?;`,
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
        await tx.execute(`DELETE FROM transactions WHERE user_id = ? AND import_batch_id = ?;`, [
          data.userId,
          data.batchId,
        ]);
      }

      const nowIso = new Date().toISOString();
      let updatedBalance: number | undefined;
      let updatedAvailableBalance: number | undefined;
      let updatedAccountId: string | undefined = batch.accountId;

      for (const [accId, appliedDelta] of deltasByAccount.entries()) {
        const acc = await tx.getAccountForUser(accId, data.userId);
        if (!acc) continue;
        const nextBal = subtractMoney(acc.currentBalance, appliedDelta);
        const nextAvail =
          acc.accountType === 'CREDIT_CARD' && acc.creditLimit !== undefined
            ? Math.max(0, addMoney(acc.creditLimit, nextBal))
            : nextBal;
        await tx.execute(
          `UPDATE accounts SET current_balance = ?, available_balance = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
          [nextBal, nextAvail, nowIso, accId, data.userId]
        );
        updatedAccountId = accId;
        updatedBalance = nextBal;
        updatedAvailableBalance = nextAvail;
      }

      await tx.execute(
        `UPDATE import_batches SET status = 'ROLLED_BACK', rolled_back_at = ? WHERE id = ? AND user_id = ?;`,
        [nowIso, data.batchId, data.userId]
      );

      const a = data.auditEvent;
      await tx.execute(
        `INSERT OR REPLACE INTO audit_events (id, user_id, event_type, description, ip_address, sha256_hash, metadata_json, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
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
          `INSERT OR REPLACE INTO exchange_rates (base_currency, target_currency, rate, provider, provider_url, fetched_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?);`,
          [
            r.baseCurrency.toUpperCase(),
            r.targetCurrency.toUpperCase(),
            Number(r.rate),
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
       WHERE base_currency = ?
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
      await this.execute(`DELETE FROM exchange_rates WHERE base_currency = ?;`, [
        baseCurrency.toUpperCase(),
      ]);
    } else {
      await this.execute(`DELETE FROM exchange_rates;`);
    }
  }

  public async saveCategoryFeedback(record: CategoryFeedbackRecord): Promise<void> {
    await this.execute(
      `INSERT OR REPLACE INTO ai_category_feedback (id, user_id, description, original_prediction, user_category, timestamp)
       VALUES (?, ?, ?, ?, ?, ?);`,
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
       WHERE user_id = ?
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
      `DELETE FROM ai_category_feedback WHERE id = ? AND user_id = ?;`,
      [id, userId]
    );
    return count > 0;
  }

  public async saveAnomalyFeedback(record: AnomalyFeedbackRecord): Promise<void> {
    await this.execute(
      `INSERT OR REPLACE INTO ai_anomaly_feedback (id, user_id, anomaly_id, transaction_id, decision, notes, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?);`,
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
       WHERE user_id = ?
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
      `INSERT OR REPLACE INTO ai_action_proposals (id, user_id, action_type, status, summary, payload_json, executed_record_id, created_at, expires_at, confirmed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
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
      `SELECT * FROM ai_action_proposals WHERE id = ? AND user_id = ?;`,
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
       SET status = ?,
           executed_record_id = COALESCE(?, executed_record_id),
           confirmed_at = COALESCE(?, confirmed_at)
       WHERE id = ? AND user_id = ? AND status = 'PENDING';`,
      [status, executedRecordId || null, confirmedAt || null, id, userId]
    );
    return count > 0;
  }
}
