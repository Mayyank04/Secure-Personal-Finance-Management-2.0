import crypto from 'crypto';

export interface MigrationFile {
  version: string;
  name: string;
  sql: string;
}

export const MIGRATION_ADVISORY_LOCK_KEY = 7248192043;
export const LATEST_MIGRATION_VERSION = '019';

export const EMBEDDED_MIGRATIONS: MigrationFile[] = [
  {
    version: '001',
    name: '001_initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(64) PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        checksum VARCHAR(64),
        applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(64) PRIMARY KEY,
        email VARCHAR(255) UNIQUE NOT NULL,
        name VARCHAR(255) NOT NULL,
        password_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        role VARCHAR(32) NOT NULL DEFAULT 'USER',
        mfa_enabled INTEGER NOT NULL DEFAULT 0,
        mfa_secret TEXT,
        mfa_recovery_codes_json TEXT,
        is_email_verified INTEGER NOT NULL DEFAULT 0,
        session_timeout_minutes INTEGER NOT NULL DEFAULT 30,
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        last_login_at VARCHAR(64),
        last_login_ip VARCHAR(64)
      );

      CREATE TABLE IF NOT EXISTS profiles (
        user_id VARCHAR(64) PRIMARY KEY,
        preferred_currency VARCHAR(16) NOT NULL DEFAULT 'INR',
        monthly_income_range VARCHAR(64),
        major_categories_json TEXT,
        budget_thresholds_json TEXT,
        privacy_settings_json TEXT,
        onboarding_completed INTEGER NOT NULL DEFAULT 0,
        CONSTRAINT fk_profiles_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id VARCHAR(64) PRIMARY KEY,
        token VARCHAR(255) UNIQUE NOT NULL,
        user_id VARCHAR(64) NOT NULL,
        device VARCHAR(128),
        browser VARCHAR(128),
        ip VARCHAR(64),
        location VARCHAR(128),
        created_at VARCHAR(64) NOT NULL,
        last_active_at VARCHAR(64) NOT NULL,
        expires_at BIGINT NOT NULL,
        is_current INTEGER NOT NULL DEFAULT 1,
        CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS accounts (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        name VARCHAR(128) NOT NULL,
        institution VARCHAR(128) NOT NULL,
        account_type VARCHAR(64) NOT NULL,
        masked_identifier VARCHAR(64) NOT NULL,
        currency VARCHAR(16) NOT NULL DEFAULT 'INR',
        opening_balance DOUBLE PRECISION NOT NULL DEFAULT 0,
        current_balance DOUBLE PRECISION NOT NULL DEFAULT 0,
        available_balance DOUBLE PRECISION NOT NULL DEFAULT 0,
        credit_limit DOUBLE PRECISION,
        status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_accounts_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS transactions (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        account_id VARCHAR(64),
        receipt_id VARCHAR(64),
        bill_id VARCHAR(64),
        source VARCHAR(32) NOT NULL DEFAULT 'MANUAL',
        date VARCHAR(32) NOT NULL,
        description TEXT NOT NULL,
        clean_description TEXT NOT NULL,
        amount DOUBLE PRECISION NOT NULL,
        type VARCHAR(32) NOT NULL,
        category VARCHAR(64) NOT NULL,
        payment_method VARCHAR(64) NOT NULL,
        merchant VARCHAR(128) NOT NULL,
        notes TEXT,
        is_recurring INTEGER NOT NULL DEFAULT 0,
        recurring_frequency VARCHAR(32),
        ai_confidence DOUBLE PRECISION,
        ai_predicted_category VARCHAR(64),
        user_corrected INTEGER NOT NULL DEFAULT 0,
        blockchain_hash VARCHAR(128) NOT NULL,
        block_number INTEGER NOT NULL,
        blockchain_verified INTEGER NOT NULL DEFAULT 1,
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_transactions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS budgets (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        month VARCHAR(32) NOT NULL,
        total_budget DOUBLE PRECISION NOT NULL,
        category_budgets_json TEXT NOT NULL,
        rollover_enabled INTEGER NOT NULL DEFAULT 1,
        alert_thresholds_json TEXT NOT NULL,
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_budgets_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS goals (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        title VARCHAR(128) NOT NULL,
        target_amount DOUBLE PRECISION NOT NULL,
        current_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        target_date VARCHAR(32),
        monthly_contribution DOUBLE PRECISION NOT NULL DEFAULT 0,
        priority VARCHAR(32) NOT NULL DEFAULT 'MEDIUM',
        category VARCHAR(64),
        estimated_completion_date VARCHAR(32),
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_goals_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS goal_contributions (
        id VARCHAR(64) PRIMARY KEY,
        goal_id VARCHAR(64) NOT NULL,
        user_id VARCHAR(64) NOT NULL,
        transaction_id VARCHAR(64),
        amount DOUBLE PRECISION NOT NULL,
        date VARCHAR(32) NOT NULL,
        notes TEXT,
        created_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_goal_contributions_goal FOREIGN KEY (goal_id) REFERENCES goals(id) ON DELETE CASCADE,
        CONSTRAINT fk_goal_contributions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS bills (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        account_id VARCHAR(64),
        name VARCHAR(128) NOT NULL,
        merchant VARCHAR(128) NOT NULL,
        amount DOUBLE PRECISION NOT NULL,
        category VARCHAR(64) NOT NULL,
        due_date VARCHAR(32) NOT NULL,
        frequency VARCHAR(32) NOT NULL DEFAULT 'MONTHLY',
        auto_paid INTEGER NOT NULL DEFAULT 0,
        status VARCHAR(32) NOT NULL DEFAULT 'UPCOMING',
        linked_transaction_id VARCHAR(64),
        notes TEXT,
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_bills_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS subscriptions (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        account_id VARCHAR(64),
        name VARCHAR(128) NOT NULL,
        merchant VARCHAR(128) NOT NULL,
        amount DOUBLE PRECISION NOT NULL,
        frequency VARCHAR(32) NOT NULL DEFAULT 'MONTHLY',
        category VARCHAR(64) NOT NULL DEFAULT 'Subscriptions',
        next_renewal_date VARCHAR(32) NOT NULL,
        previous_amount DOUBLE PRECISION,
        price_change_detected INTEGER NOT NULL DEFAULT 0,
        status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
        linked_transaction_id VARCHAR(64),
        notes TEXT,
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_subscriptions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS loans (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        name VARCHAR(128) NOT NULL,
        lender VARCHAR(128) NOT NULL,
        principal DOUBLE PRECISION NOT NULL,
        outstanding_balance DOUBLE PRECISION NOT NULL,
        interest_rate DOUBLE PRECISION NOT NULL,
        emi_amount DOUBLE PRECISION NOT NULL,
        due_date VARCHAR(32) NOT NULL,
        tenure_months INTEGER NOT NULL,
        remaining_tenure_months INTEGER NOT NULL,
        status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_loans_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS receipts (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        merchant VARCHAR(128) NOT NULL,
        date VARCHAR(32) NOT NULL,
        amount DOUBLE PRECISION NOT NULL,
        tax_amount DOUBLE PRECISION DEFAULT 0,
        currency VARCHAR(16) NOT NULL DEFAULT 'INR',
        category VARCHAR(64) NOT NULL,
        payment_method VARCHAR(64),
        ocr_confidence DOUBLE PRECISION NOT NULL DEFAULT 0,
        raw_text TEXT,
        line_items_json TEXT,
        image_url TEXT,
        processing_status VARCHAR(32) NOT NULL DEFAULT 'UNLINKED',
        linked_transaction_id VARCHAR(64),
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_receipts_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        type VARCHAR(64) NOT NULL,
        title VARCHAR(255) NOT NULL,
        message TEXT NOT NULL,
        severity VARCHAR(32) NOT NULL DEFAULT 'INFO',
        is_read INTEGER NOT NULL DEFAULT 0,
        related_record_id VARCHAR(64),
        action_url TEXT,
        timestamp VARCHAR(64) NOT NULL,
        CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS audit_events (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        event_type VARCHAR(64) NOT NULL,
        description TEXT NOT NULL,
        ip_address VARCHAR(64),
        sha256_hash VARCHAR(128),
        metadata_json TEXT,
        timestamp VARCHAR(64) NOT NULL,
        CONSTRAINT fk_audit_events_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS ai_category_feedback (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        description TEXT NOT NULL,
        original_prediction VARCHAR(64),
        user_category VARCHAR(64) NOT NULL,
        timestamp VARCHAR(64) NOT NULL,
        CONSTRAINT fk_ai_category_feedback_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS ai_anomaly_feedback (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        anomaly_id VARCHAR(64) NOT NULL,
        transaction_id VARCHAR(64) NOT NULL,
        decision VARCHAR(64) NOT NULL,
        notes TEXT,
        timestamp VARCHAR(64) NOT NULL,
        CONSTRAINT fk_ai_anomaly_feedback_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS ai_recommendation_history (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        recommendation_type VARCHAR(64) NOT NULL,
        title VARCHAR(255) NOT NULL,
        details_json TEXT NOT NULL,
        user_action VARCHAR(64) NOT NULL,
        timestamp VARCHAR(64) NOT NULL,
        CONSTRAINT fk_ai_rec_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS email_verification_tokens (
        token VARCHAR(128) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        expires_at BIGINT NOT NULL,
        used INTEGER NOT NULL DEFAULT 0,
        created_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_email_verif_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        token VARCHAR(128) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        expires_at BIGINT NOT NULL,
        used INTEGER NOT NULL DEFAULT 0,
        created_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_pwd_reset_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS kyc_records (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) UNIQUE NOT NULL,
        full_name VARCHAR(255) NOT NULL,
        date_of_birth VARCHAR(32),
        address TEXT,
        country VARCHAR(64),
        document_type VARCHAR(64) NOT NULL,
        document_number VARCHAR(128) NOT NULL,
        masked_document_number VARCHAR(64) NOT NULL,
        status VARCHAR(32) NOT NULL,
        document_image_uri TEXT,
        ocr_extracted_json TEXT,
        reviewer_notes TEXT,
        submitted_at VARCHAR(64),
        verified_at VARCHAR(64),
        rejection_reason TEXT,
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_kyc_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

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
      CREATE INDEX IF NOT EXISTS idx_notifs_user ON notifications(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token);
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    `,
  },
  {
    version: '002',
    name: '002_blockchain_ledger',
    sql: `
      CREATE TABLE IF NOT EXISTS blockchain_blocks (
        block_number INTEGER PRIMARY KEY,
        channel_id VARCHAR(64) NOT NULL,
        previous_hash VARCHAR(128) NOT NULL,
        merkle_root VARCHAR(128) NOT NULL,
        timestamp VARCHAR(64) NOT NULL,
        transaction_count INTEGER NOT NULL DEFAULT 0,
        endorsements_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS blockchain_records (
        id VARCHAR(64) PRIMARY KEY,
        block_number INTEGER NOT NULL,
        channel_id VARCHAR(64) NOT NULL,
        event_type VARCHAR(64) NOT NULL,
        record_id VARCHAR(64) NOT NULL,
        sha256_hash VARCHAR(128) NOT NULL,
        msp_id VARCHAR(64) NOT NULL,
        timestamp VARCHAR(64) NOT NULL,
        verification_status VARCHAR(32) NOT NULL DEFAULT 'VERIFIED',
        tx_id VARCHAR(128) NOT NULL,
        CONSTRAINT fk_record_block FOREIGN KEY (block_number) REFERENCES blockchain_blocks(block_number) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_blockchain_records_record_id ON blockchain_records(record_id);
      CREATE INDEX IF NOT EXISTS idx_blockchain_records_block ON blockchain_records(block_number);
      CREATE INDEX IF NOT EXISTS idx_blockchain_records_tx_id ON blockchain_records(tx_id);
    `,
  },
  {
    version: '003',
    name: '003_revoked_tokens',
    sql: `
      CREATE TABLE IF NOT EXISTS revoked_tokens (
        token VARCHAR(255) PRIMARY KEY,
        user_id VARCHAR(64),
        revoked_at VARCHAR(64) NOT NULL,
        reason VARCHAR(255)
      );

      CREATE INDEX IF NOT EXISTS idx_revoked_tokens_user ON revoked_tokens(user_id);
    `,
  },
  {
    version: '004',
    name: '004_auth_security_hardening',
    sql: `
      CREATE TABLE IF NOT EXISTS mfa_challenge_tickets (
        ticket VARCHAR(255) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        expires_at BIGINT NOT NULL,
        created_at VARCHAR(64) NOT NULL,
        CONSTRAINT fk_mfa_ticket_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_mfa_tickets_user ON mfa_challenge_tickets(user_id);

      CREATE TABLE IF NOT EXISTS rate_limits (
        key VARCHAR(255) PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 1,
        reset_at BIGINT NOT NULL
      );
    `,
  },
  {
    version: '005',
    name: '005_production_constraints_and_indexes',
    sql: `
      CREATE INDEX IF NOT EXISTS idx_tx_user_date ON transactions(user_id, date DESC);
      CREATE INDEX IF NOT EXISTS idx_tx_user_category ON transactions(user_id, category);
      CREATE INDEX IF NOT EXISTS idx_tx_user_type ON transactions(user_id, type);
      CREATE INDEX IF NOT EXISTS idx_tx_account ON transactions(account_id);
      CREATE INDEX IF NOT EXISTS idx_bills_user_due ON bills(user_id, due_date);
      CREATE INDEX IF NOT EXISTS idx_subs_user_renewal ON subscriptions(user_id, next_renewal_date);
      CREATE INDEX IF NOT EXISTS idx_loans_user_due ON loans(user_id, due_date);
      CREATE INDEX IF NOT EXISTS idx_budgets_user_month ON budgets(user_id, month);
      CREATE INDEX IF NOT EXISTS idx_goals_user_priority ON goals(user_id, priority);
      CREATE INDEX IF NOT EXISTS idx_kyc_user_id ON kyc_records(user_id);
      CREATE INDEX IF NOT EXISTS idx_audit_events_user_time ON audit_events(user_id, timestamp DESC);
    `,
  },
  {
    version: '006',
    name: '006_exact_monetary_numeric_and_constraints',
    sql: `
      ALTER TABLE accounts
        ALTER COLUMN opening_balance TYPE NUMERIC(18,2) USING ROUND(opening_balance::numeric, 2),
        ALTER COLUMN opening_balance SET DEFAULT 0.00,
        ALTER COLUMN current_balance TYPE NUMERIC(18,2) USING ROUND(current_balance::numeric, 2),
        ALTER COLUMN current_balance SET DEFAULT 0.00,
        ALTER COLUMN available_balance TYPE NUMERIC(18,2) USING ROUND(available_balance::numeric, 2),
        ALTER COLUMN available_balance SET DEFAULT 0.00,
        ALTER COLUMN credit_limit TYPE NUMERIC(18,2) USING CASE WHEN credit_limit IS NULL THEN NULL ELSE ROUND(credit_limit::numeric, 2) END;

      ALTER TABLE transactions
        ALTER COLUMN amount TYPE NUMERIC(18,2) USING ROUND(amount::numeric, 2);

      ALTER TABLE budgets
        ALTER COLUMN total_budget TYPE NUMERIC(18,2) USING ROUND(total_budget::numeric, 2);

      ALTER TABLE goals
        ALTER COLUMN target_amount TYPE NUMERIC(18,2) USING ROUND(target_amount::numeric, 2),
        ALTER COLUMN current_amount TYPE NUMERIC(18,2) USING ROUND(current_amount::numeric, 2),
        ALTER COLUMN current_amount SET DEFAULT 0.00,
        ALTER COLUMN monthly_contribution TYPE NUMERIC(18,2) USING ROUND(monthly_contribution::numeric, 2),
        ALTER COLUMN monthly_contribution SET DEFAULT 0.00;

      ALTER TABLE goal_contributions
        ALTER COLUMN amount TYPE NUMERIC(18,2) USING ROUND(amount::numeric, 2);

      ALTER TABLE bills
        ALTER COLUMN amount TYPE NUMERIC(18,2) USING ROUND(amount::numeric, 2);

      ALTER TABLE subscriptions
        ALTER COLUMN amount TYPE NUMERIC(18,2) USING ROUND(amount::numeric, 2),
        ALTER COLUMN previous_amount TYPE NUMERIC(18,2) USING CASE WHEN previous_amount IS NULL THEN NULL ELSE ROUND(previous_amount::numeric, 2) END;

      ALTER TABLE loans
        ALTER COLUMN principal TYPE NUMERIC(18,2) USING ROUND(principal::numeric, 2),
        ALTER COLUMN outstanding_balance TYPE NUMERIC(18,2) USING ROUND(outstanding_balance::numeric, 2),
        ALTER COLUMN interest_rate TYPE NUMERIC(7,4) USING ROUND(interest_rate::numeric, 4),
        ALTER COLUMN emi_amount TYPE NUMERIC(18,2) USING ROUND(emi_amount::numeric, 2);

      ALTER TABLE receipts
        ALTER COLUMN amount TYPE NUMERIC(18,2) USING ROUND(amount::numeric, 2),
        ALTER COLUMN tax_amount TYPE NUMERIC(18,2) USING COALESCE(ROUND(tax_amount::numeric, 2), 0.00),
        ALTER COLUMN tax_amount SET DEFAULT 0.00;

      ALTER TABLE accounts ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE goals ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE bills ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE loans ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

      UPDATE transactions t
      SET account_id = NULL
      WHERE account_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM accounts a WHERE a.id = t.account_id AND a.user_id = t.user_id
        );

      UPDATE bills b
      SET account_id = NULL
      WHERE account_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM accounts a WHERE a.id = b.account_id AND a.user_id = b.user_id
        );

      UPDATE subscriptions s
      SET account_id = NULL
      WHERE account_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM accounts a WHERE a.id = s.account_id AND a.user_id = s.user_id
        );

      DELETE FROM goal_contributions gc
      WHERE NOT EXISTS (
        SELECT 1 FROM goals g WHERE g.id = gc.goal_id AND g.user_id = gc.user_id
      );

      UPDATE accounts SET currency = UPPER(TRIM(currency)) WHERE currency IS NOT NULL;
      UPDATE receipts SET currency = UPPER(TRIM(currency)) WHERE currency IS NOT NULL;
      UPDATE profiles SET preferred_currency = UPPER(TRIM(preferred_currency)) WHERE preferred_currency IS NOT NULL;

      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_accounts_id_user') THEN
          ALTER TABLE accounts ADD CONSTRAINT uq_accounts_id_user UNIQUE (id, user_id);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_goals_id_user') THEN
          ALTER TABLE goals ADD CONSTRAINT uq_goals_id_user UNIQUE (id, user_id);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_bills_id_user') THEN
          ALTER TABLE bills ADD CONSTRAINT uq_bills_id_user UNIQUE (id, user_id);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_receipts_id_user') THEN
          ALTER TABLE receipts ADD CONSTRAINT uq_receipts_id_user UNIQUE (id, user_id);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_transactions_id_user') THEN
          ALTER TABLE transactions ADD CONSTRAINT uq_transactions_id_user UNIQUE (id, user_id);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_transactions_account_owner') THEN
          ALTER TABLE transactions
            ADD CONSTRAINT fk_transactions_account_owner
            FOREIGN KEY (account_id, user_id) REFERENCES accounts(id, user_id) ON DELETE RESTRICT;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_bills_account_owner') THEN
          ALTER TABLE bills
            ADD CONSTRAINT fk_bills_account_owner
            FOREIGN KEY (account_id, user_id) REFERENCES accounts(id, user_id) ON DELETE RESTRICT;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_subscriptions_account_owner') THEN
          ALTER TABLE subscriptions
            ADD CONSTRAINT fk_subscriptions_account_owner
            FOREIGN KEY (account_id, user_id) REFERENCES accounts(id, user_id) ON DELETE RESTRICT;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_goal_contributions_goal_owner') THEN
          ALTER TABLE goal_contributions
            ADD CONSTRAINT fk_goal_contributions_goal_owner
            FOREIGN KEY (goal_id, user_id) REFERENCES goals(id, user_id) ON DELETE CASCADE;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_accounts_currency_iso') THEN
          ALTER TABLE accounts ADD CONSTRAINT chk_accounts_currency_iso CHECK (currency ~ '^[A-Z]{3}$');
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_accounts_credit_limit_pos') THEN
          ALTER TABLE accounts ADD CONSTRAINT chk_accounts_credit_limit_pos CHECK (credit_limit IS NULL OR credit_limit > 0);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_accounts_status_valid') THEN
          ALTER TABLE accounts ADD CONSTRAINT chk_accounts_status_valid CHECK (status IN ('ACTIVE', 'INACTIVE', 'CLOSED'));
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_currency_iso') THEN
          ALTER TABLE profiles ADD CONSTRAINT chk_profiles_currency_iso CHECK (preferred_currency ~ '^[A-Z]{3}$');
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_transactions_amount_pos') THEN
          ALTER TABLE transactions ADD CONSTRAINT chk_transactions_amount_pos CHECK (amount > 0);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_transactions_type_valid') THEN
          ALTER TABLE transactions ADD CONSTRAINT chk_transactions_type_valid CHECK (type IN ('INCOME', 'EXPENSE', 'TRANSFER', 'REFUND', 'ADJUSTMENT'));
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_budgets_total_nonneg') THEN
          ALTER TABLE budgets ADD CONSTRAINT chk_budgets_total_nonneg CHECK (total_budget >= 0);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_goals_amounts_valid') THEN
          ALTER TABLE goals ADD CONSTRAINT chk_goals_amounts_valid CHECK (target_amount > 0 AND current_amount >= 0 AND monthly_contribution >= 0);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_goal_contributions_amount_pos') THEN
          ALTER TABLE goal_contributions ADD CONSTRAINT chk_goal_contributions_amount_pos CHECK (amount > 0);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_bills_amount_pos') THEN
          ALTER TABLE bills ADD CONSTRAINT chk_bills_amount_pos CHECK (amount > 0);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_bills_status_valid') THEN
          ALTER TABLE bills ADD CONSTRAINT chk_bills_status_valid CHECK (status IN ('UPCOMING', 'DUE_SOON', 'OVERDUE', 'PAID', 'CANCELLED'));
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_subscriptions_amount_pos') THEN
          ALTER TABLE subscriptions ADD CONSTRAINT chk_subscriptions_amount_pos CHECK (amount > 0 AND (previous_amount IS NULL OR previous_amount > 0));
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_subscriptions_status_valid') THEN
          ALTER TABLE subscriptions ADD CONSTRAINT chk_subscriptions_status_valid CHECK (status IN ('ACTIVE', 'PAUSED', 'CANCELLED'));
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_loans_amounts_valid') THEN
          ALTER TABLE loans ADD CONSTRAINT chk_loans_amounts_valid CHECK (principal > 0 AND outstanding_balance >= 0 AND interest_rate >= 0 AND emi_amount > 0);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_loans_status_valid') THEN
          ALTER TABLE loans ADD CONSTRAINT chk_loans_status_valid CHECK (status IN ('ACTIVE', 'PAID_OFF', 'CLOSED', 'DEFAULTED'));
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_receipts_amounts_currency') THEN
          ALTER TABLE receipts ADD CONSTRAINT chk_receipts_amounts_currency CHECK (amount >= 0 AND COALESCE(tax_amount, 0) >= 0 AND currency ~ '^[A-Z]{3}$');
        END IF;
      END $$;

      CREATE INDEX IF NOT EXISTS idx_tx_user_account_date ON transactions(user_id, account_id, date DESC);
      CREATE INDEX IF NOT EXISTS idx_tx_user_type_date ON transactions(user_id, type, date DESC);
      CREATE INDEX IF NOT EXISTS idx_tx_user_created ON transactions(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_goal_contrib_goal_user ON goal_contributions(goal_id, user_id, date DESC);
      CREATE INDEX IF NOT EXISTS idx_receipts_user_date ON receipts(user_id, date DESC);
      CREATE INDEX IF NOT EXISTS idx_notifs_user_unread_time ON notifications(user_id, is_read, timestamp DESC);
    `,
  },
  {
    version: '007',
    name: '007_idempotency_and_rls',
    sql: `
      CREATE TABLE IF NOT EXISTS idempotency_keys (
        user_id VARCHAR(64) NOT NULL,
        idempotency_key VARCHAR(128) NOT NULL,
        method VARCHAR(16) NOT NULL,
        path VARCHAR(255) NOT NULL,
        request_hash VARCHAR(64) NOT NULL,
        state VARCHAR(16) NOT NULL DEFAULT 'IN_PROGRESS' CHECK (state IN ('IN_PROGRESS', 'COMPLETED')),
        status_code INTEGER,
        response_body TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (user_id, idempotency_key),
        CONSTRAINT fk_idempotency_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_idempotency_expires_at ON idempotency_keys(expires_at);

      DO $$
      DECLARE
        tbl TEXT;
        tenant_tables TEXT[] := ARRAY[
          'profiles',
          'sessions',
          'accounts',
          'transactions',
          'budgets',
          'goals',
          'goal_contributions',
          'bills',
          'subscriptions',
          'loans',
          'receipts',
          'notifications',
          'audit_events',
          'ai_category_feedback',
          'ai_anomaly_feedback',
          'ai_recommendation_history',
          'kyc_records',
          'idempotency_keys'
        ];
      BEGIN
        FOREACH tbl IN ARRAY tenant_tables
        LOOP
          EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
          EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I;', tbl, tbl);
          EXECUTE format(
            'CREATE POLICY tenant_isolation_%I ON %I
               USING (
                 COALESCE(current_setting(''app.current_user_id'', true), '''') = ''''
                 OR user_id = current_setting(''app.current_user_id'', true)
               )
               WITH CHECK (
                 COALESCE(current_setting(''app.current_user_id'', true), '''') = ''''
                 OR user_id = current_setting(''app.current_user_id'', true)
               );',
            tbl, tbl
          );
        END LOOP;
      END $$;
    `,
  },
  {
    version: '008',
    name: '008_auth_mfa_session_hardening',
    sql: `
      ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_mfa_secret TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_mfa_recovery_codes_json TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_mfa_expires_at BIGINT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_last_used_step BIGINT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at VARCHAR(64);

      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS revoked_at VARCHAR(64);
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS rotated_from_session_id VARCHAR(64);

      CREATE INDEX IF NOT EXISTS idx_sessions_user_active ON sessions(user_id, expires_at);
      CREATE INDEX IF NOT EXISTS idx_email_verif_user ON email_verification_tokens(user_id, expires_at);
      CREATE INDEX IF NOT EXISTS idx_pwd_reset_user ON password_reset_tokens(user_id, expires_at);

      UPDATE sessions
      SET token = 'sha256:' || encode(sha256(convert_to(token, 'UTF8')), 'hex')
      WHERE token IS NOT NULL AND token NOT LIKE 'sha256:%';

      UPDATE revoked_tokens
      SET token = 'sha256:' || encode(sha256(convert_to(token, 'UTF8')), 'hex')
      WHERE token IS NOT NULL AND token NOT LIKE 'sha256:%'
        AND NOT EXISTS (
          SELECT 1 FROM revoked_tokens r2
          WHERE r2.token = 'sha256:' || encode(sha256(convert_to(revoked_tokens.token, 'UTF8')), 'hex')
        );

      UPDATE email_verification_tokens
      SET token = 'sha256:' || encode(sha256(convert_to(token, 'UTF8')), 'hex')
      WHERE token IS NOT NULL AND token NOT LIKE 'sha256:%';

      UPDATE password_reset_tokens
      SET token = 'sha256:' || encode(sha256(convert_to(token, 'UTF8')), 'hex')
      WHERE token IS NOT NULL AND token NOT LIKE 'sha256:%';

      UPDATE mfa_challenge_tickets
      SET ticket = 'sha256:' || encode(sha256(convert_to(ticket, 'UTF8')), 'hex')
      WHERE ticket IS NOT NULL AND ticket NOT LIKE 'sha256:%';
    `,
  },
  {
    version: '009',
    name: '009_privacy_retention_and_private_files',
    sql: `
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

      ALTER TABLE kyc_records ALTER COLUMN document_number TYPE TEXT;
      ALTER TABLE kyc_records ALTER COLUMN date_of_birth TYPE TEXT;
      ALTER TABLE kyc_records ADD COLUMN IF NOT EXISTS private_file_id VARCHAR(64);
      ALTER TABLE receipts ADD COLUMN IF NOT EXISTS private_file_id VARCHAR(64);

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
    `,
  },
  {
    version: '010',
    name: '010_transfers_and_transaction_semantics',
    sql: `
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
    `,
  },
  {
    version: '011',
    name: '011_budgets_and_goals_integrity',
    sql: `
      ALTER TABLE goal_contributions
        ADD COLUMN IF NOT EXISTS entry_type VARCHAR(16) NOT NULL DEFAULT 'CONTRIBUTION';

      ALTER TABLE goals
        ADD COLUMN IF NOT EXISTS linked_account_id VARCHAR(64);

      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_goal_contrib_entry_type') THEN
          ALTER TABLE goal_contributions
            ADD CONSTRAINT chk_goal_contrib_entry_type
            CHECK (entry_type IN ('CONTRIBUTION', 'WITHDRAWAL'));
        END IF;
      END $$;

      CREATE INDEX IF NOT EXISTS idx_budgets_user_month
        ON budgets(user_id, month DESC);

      CREATE INDEX IF NOT EXISTS idx_goals_user_linked_account
        ON goals(user_id, linked_account_id)
        WHERE linked_account_id IS NOT NULL;
    `,
  },
  {
    version: '012',
    name: '012_durable_recurring_schedules',
    sql: `
      ALTER TABLE bills ADD COLUMN IF NOT EXISTS anchor_day INTEGER;
      ALTER TABLE bills ADD COLUMN IF NOT EXISTS timezone VARCHAR(64) NOT NULL DEFAULT 'UTC';
      ALTER TABLE bills ADD COLUMN IF NOT EXISTS reminder_days_before INTEGER NOT NULL DEFAULT 3;

      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS anchor_day INTEGER;
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS timezone VARCHAR(64) NOT NULL DEFAULT 'UTC';
      ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS reminder_days_before INTEGER NOT NULL DEFAULT 3;

      CREATE TABLE IF NOT EXISTS recurring_occurrences (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        source_type VARCHAR(24) NOT NULL,
        source_id VARCHAR(64) NOT NULL,
        occurrence_key VARCHAR(128) NOT NULL,
        scheduled_date VARCHAR(32) NOT NULL,
        amount NUMERIC(18,2) NOT NULL,
        status VARCHAR(24) NOT NULL DEFAULT 'PLANNED',
        linked_transaction_id VARCHAR(64),
        settled_at VARCHAR(64),
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL,
        CONSTRAINT uq_recurring_occ_user_key UNIQUE (user_id, occurrence_key),
        CONSTRAINT chk_recurring_occ_source CHECK (source_type IN ('BILL', 'SUBSCRIPTION')),
        CONSTRAINT chk_recurring_occ_amount CHECK (amount > 0),
        CONSTRAINT chk_recurring_occ_status CHECK (status IN ('PLANNED', 'REMINDER_SENT', 'OVERDUE', 'MISSED', 'PAID', 'SKIPPED', 'CANCELLED')),
        CONSTRAINT fk_recurring_occ_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_recurring_occ_user_date
        ON recurring_occurrences(user_id, scheduled_date ASC);

      CREATE INDEX IF NOT EXISTS idx_recurring_occ_source
        ON recurring_occurrences(user_id, source_type, source_id);

      ALTER TABLE recurring_occurrences ENABLE ROW LEVEL SECURITY;

      DROP POLICY IF EXISTS tenant_isolation_recurring_occurrences ON recurring_occurrences;
      CREATE POLICY tenant_isolation_recurring_occurrences ON recurring_occurrences
        USING (
          current_setting('app.current_user_id', true) IS NULL
          OR current_setting('app.current_user_id', true) = ''
          OR user_id = current_setting('app.current_user_id', true)
        )
        WITH CHECK (
          current_setting('app.current_user_id', true) IS NULL
          OR current_setting('app.current_user_id', true) = ''
          OR user_id = current_setting('app.current_user_id', true)
        );
    `,
  },
  {
    version: '013',
    name: '013_loans_amortization_and_rate_model',
    sql: `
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
    `,
  },
  {
    version: '014',
    name: '014_statement_import_batches',
    sql: `
      CREATE TABLE IF NOT EXISTS import_batches (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        account_id VARCHAR(64) REFERENCES accounts(id) ON DELETE SET NULL,
        file_name VARCHAR(255) NOT NULL,
        file_hash VARCHAR(64) NOT NULL,
        detected_currency VARCHAR(12),
        total_rows INTEGER NOT NULL DEFAULT 0,
        imported_count INTEGER NOT NULL DEFAULT 0,
        skipped_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        net_balance_delta NUMERIC(18,2) NOT NULL DEFAULT 0.00,
        status VARCHAR(24) NOT NULL DEFAULT 'COMPLETED',
        errors_json TEXT,
        imported_tx_ids_json TEXT,
        created_at VARCHAR(64) NOT NULL,
        rolled_back_at VARCHAR(64)
      );

      ALTER TABLE transactions ADD COLUMN IF NOT EXISTS import_batch_id VARCHAR(64);

      CREATE INDEX IF NOT EXISTS idx_import_batches_user_created ON import_batches(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_transactions_import_batch ON transactions(user_id, import_batch_id);

      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_import_batches_status_valid') THEN
          ALTER TABLE import_batches
            ADD CONSTRAINT chk_import_batches_status_valid
            CHECK (status IN ('COMPLETED', 'ROLLED_BACK', 'FAILED'));
        END IF;
      END $$;

      ALTER TABLE import_batches ENABLE ROW LEVEL SECURITY;
      ALTER TABLE import_batches FORCE ROW LEVEL SECURITY;

      DROP POLICY IF EXISTS import_batches_tenant_isolation ON import_batches;
      CREATE POLICY import_batches_tenant_isolation ON import_batches
        USING (user_id = current_setting('app.current_user_id', true))
        WITH CHECK (user_id = current_setting('app.current_user_id', true));
    `,
  },
  {
    version: '015',
    name: '015_exchange_rates_and_fx_metadata',
    sql: `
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
    `,
  },
  {
    version: '016',
    name: '016_ai_assistant_proposals',
    sql: `
      CREATE TABLE IF NOT EXISTS ai_action_proposals (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        action_type VARCHAR(48) NOT NULL,
        status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        executed_record_id VARCHAR(64),
        created_at VARCHAR(64) NOT NULL,
        expires_at VARCHAR(64) NOT NULL,
        confirmed_at VARCHAR(64),
        CONSTRAINT fk_ai_action_proposals_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT chk_ai_action_type CHECK (action_type IN ('CREATE_TRANSACTION', 'UPDATE_TRANSACTION_CATEGORY')),
        CONSTRAINT chk_ai_action_status CHECK (status IN ('PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED'))
      );

      CREATE INDEX IF NOT EXISTS idx_ai_action_proposals_user_created
        ON ai_action_proposals(user_id, created_at DESC);

      ALTER TABLE ai_action_proposals ENABLE ROW LEVEL SECURITY;

      DROP POLICY IF EXISTS tenant_isolation_ai_action_proposals ON ai_action_proposals;
      CREATE POLICY tenant_isolation_ai_action_proposals ON ai_action_proposals
        USING (
          COALESCE(current_setting('app.current_user_id', true), '') = ''
          OR user_id = current_setting('app.current_user_id', true)
        )
        WITH CHECK (
          COALESCE(current_setting('app.current_user_id', true), '') = ''
          OR user_id = current_setting('app.current_user_id', true)
        );
    `,
  },
  {
    version: '017',
    name: '017_audit_ledger_integrity',
    sql: `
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
    `,
  },
  {
    version: '018',
    name: '018_notifications_durability',
    sql: `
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
    `,
  },
  {
    version: '019',
    name: '019_performance_scalability_indexes',
    sql: `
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
    `,
  },
];

export function computeMigrationChecksum(sql: string): string {
  return crypto.createHash('sha256').update(sql.replace(/\s+/g, ' ').trim()).digest('hex');
}

export interface MigrationRunOptions {
  maxVersion?: string;
}

export async function runPostgresMigrations(
  poolOrClient: {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  },
  options?: MigrationRunOptions
): Promise<{ applied: string[]; currentVersion: string; lockAcquired: boolean }> {
  // Serialize concurrent cold-start / multi-instance migrations via PostgreSQL session advisory lock
  await poolOrClient.query('SELECT pg_advisory_lock($1);', [MIGRATION_ADVISORY_LOCK_KEY]);

  try {
    await poolOrClient.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(64) PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        checksum VARCHAR(64),
        applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await poolOrClient.query(
      `ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum VARCHAR(64);`
    );

    const appliedRes = await poolOrClient.query(
      `SELECT version, checksum FROM schema_migrations ORDER BY version ASC;`
    );
    const appliedMap = new Map<string, string | null>(
      appliedRes.rows.map((r) => [String(r.version), r.checksum ? String(r.checksum) : null])
    );

    const newlyApplied: string[] = [];

    for (const mig of EMBEDDED_MIGRATIONS) {
      if (options?.maxVersion && mig.version > options.maxVersion) {
        break;
      }

      const expectedChecksum = computeMigrationChecksum(mig.sql);
      if (appliedMap.has(mig.version)) {
        const storedChecksum = appliedMap.get(mig.version);
        if (!storedChecksum) {
          await poolOrClient.query(
            `UPDATE schema_migrations SET checksum = $1 WHERE version = $2;`,
            [expectedChecksum, mig.version]
          );
        }
        continue;
      }

      console.log(`[Migrations] Applying PostgreSQL migration: ${mig.name}...`);
      await poolOrClient.query('BEGIN');
      try {
        await poolOrClient.query(mig.sql);
        await poolOrClient.query(
          `INSERT INTO schema_migrations (version, name, checksum, applied_at)
           VALUES ($1, $2, $3, CURRENT_TIMESTAMP);`,
          [mig.version, mig.name, expectedChecksum]
        );
        await poolOrClient.query('COMMIT');
        newlyApplied.push(mig.version);
      } catch (err) {
        await poolOrClient.query('ROLLBACK');
        console.error(`[Migrations] Migration ${mig.name} failed:`, err);
        throw err;
      }
    }

    const latestRes = await poolOrClient.query(
      `SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1;`
    );
    const currentVersion = latestRes.rows[0]?.version ? String(latestRes.rows[0].version) : '000';

    return { applied: newlyApplied, currentVersion, lockAcquired: true };
  } finally {
    try {
      await poolOrClient.query('SELECT pg_advisory_unlock($1);', [MIGRATION_ADVISORY_LOCK_KEY]);
    } catch {
      // connection may already be closed on fatal transport error
    }
  }
}
