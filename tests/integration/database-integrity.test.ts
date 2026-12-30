import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import pg from 'pg';
import request from 'supertest';
import {
  runPostgresMigrations,
  LATEST_MIGRATION_VERSION,
} from '../../server/db/migrations/index.js';
import {
  PostgresAdapter,
  setDatabaseAdapter,
  createDatabaseAdapter,
} from '../../server/db/index.js';
import {
  collectMonetarySums,
  exportDatabaseBackup,
  verifyBackupManifest,
  restoreDatabaseBackup,
  reconcileDatabaseIntegrity,
} from '../../server/db/backupRestore.js';
import { db } from '../../server/db.js';
import { blockchainAdapter } from '../../server/blockchain.js';
import app from '../../server.js';

const { Pool } = pg;

const TEST_DB_URL = process.env.DATABASE_URL?.trim();
const HAS_POSTGRES = Boolean(
  TEST_DB_URL && (TEST_DB_URL.startsWith('postgres://') || TEST_DB_URL.startsWith('postgresql://'))
);

describe.skipIf(!HAS_POSTGRES)('Phase 02 — PostgreSQL Integrity, Concurrency, RLS & Backup', () => {
  let adapter: PostgresAdapter;
  let tempDir: string;
  let userAToken = '';
  let userAId = '';
  let userBToken = '';
  let userBId = '';
  let userAAccountId = '';
  let userBAccountId = '';

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cipherledger-p02-'));
    // Clean DB so test 1 verifies true migration from legacy v005 DOUBLE PRECISION -> v007 NUMERIC(18,2)
    const adminPool = new Pool({ connectionString: TEST_DB_URL });
    const client = await adminPool.connect();
    try {
      await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    } finally {
      client.release();
      await adminPool.end();
    }
  });

  afterAll(async () => {
    if (adapter) {
      await adapter.close();
    }
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('migrates legacy v005 DOUBLE PRECISION financial rows to v007 NUMERIC(18,2) with exact reconciliation', async () => {
    const pool = new Pool({ connectionString: TEST_DB_URL });
    const client = await pool.connect();

    try {
      // 1. Apply legacy migrations 001..005 (DOUBLE PRECISION columns)
      const legacyRun = await runPostgresMigrations(client, { maxVersion: '005' });
      expect(legacyRun.currentVersion).toBe('005');

      const now = new Date().toISOString();
      await client.query(
        `INSERT INTO users (id, email, name, password_hash, salt, role, created_at, updated_at)
         VALUES ('usr-legacy-01', 'legacy@cipherledger.test', 'Legacy User', 'hash', 'salt', 'USER', $1, $1);`,
        [now]
      );
      await client.query(
        `INSERT INTO accounts (id, user_id, name, institution, account_type, masked_identifier, currency, opening_balance, current_balance, available_balance, status, created_at, updated_at)
         VALUES ('acc-legacy-01', 'usr-legacy-01', 'Legacy Checking', 'Bank', 'BANK', '•••• 1111', 'inr', 10000.10, 9749.77, 9749.77, 'ACTIVE', $1, $1);`,
        [now]
      );
      await client.query(
        `INSERT INTO transactions (id, user_id, account_id, date, description, clean_description, amount, type, category, payment_method, merchant, blockchain_hash, block_number, created_at, updated_at)
         VALUES ('tx-legacy-01', 'usr-legacy-01', 'acc-legacy-01', '2026-08-01', 'Legacy Groceries', 'Legacy Groceries', 250.33, 'EXPENSE', 'Groceries', 'UPI', 'Market', 'hash-legacy', 1, $1, $1);`,
        [now]
      );
      await client.query(
        `INSERT INTO loans (id, user_id, name, lender, principal, outstanding_balance, interest_rate, emi_amount, due_date, tenure_months, remaining_tenure_months, status, created_at, updated_at)
         VALUES ('loan-legacy-01', 'usr-legacy-01', 'Car Loan', 'Bank', 500000.55, 412345.67, 8.75, 11250.40, '2026-09-05', 60, 48, 'ACTIVE', $1, $1);`,
        [now]
      );

      // Capture pre-migration exact sums
      const preSums = await collectMonetarySums(client);

      // 2. Fire 4 concurrent migration runs (006 & 007) to verify advisory lock serialization
      const parallelClients = await Promise.all([
        pool.connect(),
        pool.connect(),
        pool.connect(),
        pool.connect(),
      ]);
      try {
        const results = await Promise.all(parallelClients.map((c) => runPostgresMigrations(c)));
        for (const r of results) {
          expect(r.currentVersion).toBe(LATEST_MIGRATION_VERSION);
          expect(r.lockAcquired).toBe(true);
        }
      } finally {
        for (const c of parallelClients) c.release();
      }

      // 3. Reconcile post-migration sums and verify zero DOUBLE PRECISION monetary columns remain
      const postSums = await collectMonetarySums(client);
      expect(postSums).toEqual(preSums);

      const report = await reconcileDatabaseIntegrity(TEST_DB_URL!);
      expect(report.passed).toBe(true);
      expect(report.nonNumericMonetaryColumns).toEqual([]);
      expect(report.rlsTablesMissing).toEqual([]);
      expect(report.crossTenantViolations).toEqual([]);

      // Verify exact decimal preservation & normalized uppercase currency
      const accRes = await client.query(
        `SELECT current_balance::text AS bal, currency FROM accounts WHERE id = 'acc-legacy-01';`
      );
      expect(accRes.rows[0].bal).toBe('9749.77');
      expect(accRes.rows[0].currency).toBe('INR');

      const loanRes = await client.query(
        `SELECT outstanding_balance::text AS bal, interest_rate::text AS rate FROM loans WHERE id = 'loan-legacy-01';`
      );
      expect(loanRes.rows[0].bal).toBe('412345.67');
      expect(loanRes.rows[0].rate).toBe('8.7500');
    } finally {
      client.release();
      await pool.end();
    }

    // Bind active PostgresAdapter for API integration tests
    adapter = new PostgresAdapter(TEST_DB_URL);
    await adapter.init();
    setDatabaseAdapter(adapter);
    db.clearAll();
    await adapter.hydrateMemoryDb(db);
    await blockchainAdapter.loadFromDatabase();
  });

  it('enforces database CHECK constraints and cross-tenant composite ownership foreign keys', async () => {
    const now = new Date().toISOString();

    // Register two independent users via API
    const regA = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Tenant Alice',
        email: `alice.${crypto.randomBytes(4).toString('hex')}@cipherledger.test`,
        password: 'StrongPassword!2026',
        currency: 'INR',
      });
    expect(regA.status).toBe(201);
    userAToken = regA.body.token;
    userAId = regA.body.user.id;

    const regB = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Tenant Bob',
        email: `bob.${crypto.randomBytes(4).toString('hex')}@cipherledger.test`,
        password: 'StrongPassword!2026',
        currency: 'USD',
      });
    expect(regB.status).toBe(201);
    userBToken = regB.body.token;
    userBId = regB.body.user.id;

    // Create independent accounts
    const accA = await request(app)
      .post('/api/accounts')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        name: 'Alice Primary Checking',
        institution: 'HDFC Bank',
        accountType: 'BANK',
        currency: 'INR',
        openingBalance: 10000.0,
      });
    expect(accA.status).toBe(201);
    userAAccountId = accA.body.account.id;

    const accB = await request(app)
      .post('/api/accounts')
      .set('Authorization', `Bearer ${userBToken}`)
      .send({
        name: 'Bob Primary Checking',
        institution: 'Chase Bank',
        accountType: 'BANK',
        currency: 'USD',
        openingBalance: 5000.0,
      });
    expect(accB.status).toBe(201);
    userBAccountId = accB.body.account.id;

    // Negative transaction amount rejected by DB CHECK constraint
    await expect(
      adapter.execute(
        `INSERT INTO transactions (id, user_id, account_id, date, description, clean_description, amount, type, category, payment_method, merchant, blockchain_hash, block_number, created_at, updated_at)
         VALUES ('tx-neg-01', $1, $2, '2026-08-15', 'Neg', 'Neg', -50.00, 'EXPENSE', 'Food', 'UPI', 'Shop', 'h', 1, $3, $3);`,
        [userAId, userAAccountId, now]
      )
    ).rejects.toThrow(/chk_transactions_amount_pos/i);

    // Invalid currency rejected by DB CHECK constraint
    await expect(
      adapter.execute(
        `INSERT INTO accounts (id, user_id, name, institution, account_type, masked_identifier, currency, opening_balance, current_balance, available_balance, status, created_at, updated_at)
         VALUES ('acc-bad-curr', $1, 'Bad', 'Bank', 'BANK', '•••• 0000', 'INVALID', 0, 0, 0, 'ACTIVE', $2, $2);`,
        [userAId, now]
      )
    ).rejects.toThrow(/chk_accounts_currency_iso/i);

    // Cross-tenant ownership FK blocks User B transaction pointing to User A account!
    await expect(
      adapter.execute(
        `INSERT INTO transactions (id, user_id, account_id, date, description, clean_description, amount, type, category, payment_method, merchant, blockchain_hash, block_number, created_at, updated_at)
         VALUES ('tx-cross-tenant', $1, $2, '2026-08-15', 'Steal', 'Steal', 100.00, 'EXPENSE', 'Food', 'UPI', 'Shop', 'h', 1, $3, $3);`,
        [userBId, userAAccountId, now]
      )
    ).rejects.toThrow(/fk_transactions_account_owner/i);
  });

  it('enforces PostgreSQL Row-Level Security (RLS) under a non-superuser NOBYPASSRLS role', async () => {
    const roleName = `cipherledger_rls_test_${crypto.randomBytes(3).toString('hex')}`;
    const pool = new Pool({ connectionString: TEST_DB_URL });
    const client = await pool.connect();

    try {
      await client.query(
        `CREATE ROLE ${roleName} NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;`
      );
      await client.query(`GRANT USAGE ON SCHEMA public TO ${roleName};`);
      await client.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON accounts, transactions, goals, bills TO ${roleName};`
      );

      // Switch into least-privilege role with tenant context = userAId
      await client.query('BEGIN;');
      await client.query(`SET LOCAL ROLE ${roleName};`);
      await client.query(`SELECT set_config('app.current_user_id', $1, true);`, [userAId]);

      // Bare SELECT with NO WHERE clause MUST return ONLY Alice's accounts (ZERO of Bob's!)
      const visibleAccounts = await client.query(`SELECT id, user_id FROM accounts;`);
      expect(visibleAccounts.rows.length).toBeGreaterThanOrEqual(1);
      expect(visibleAccounts.rows.every((r) => r.user_id === userAId)).toBe(true);
      expect(visibleAccounts.rows.some((r) => r.id === userBAccountId)).toBe(false);

      // Attempting to UPDATE Bob's account under Alice's RLS context affects 0 rows
      const updateBob = await client.query(
        `UPDATE accounts SET current_balance = 0.00 WHERE id = $1;`,
        [userBAccountId]
      );
      expect(updateBob.rowCount).toBe(0);

      // Attempting to INSERT a row owned by Bob under Alice's RLS context is rejected by RLS WITH CHECK
      let rlsInsertRejected = false;
      try {
        await client.query(`SAVEPOINT sp_rls;`);
        await client.query(
          `INSERT INTO accounts (id, user_id, name, institution, account_type, masked_identifier, currency, opening_balance, current_balance, available_balance, status, created_at, updated_at)
           VALUES ('acc-rls-forged', $1, 'Forged', 'Bank', 'BANK', '•••• 9999', 'USD', 0, 0, 0, 'ACTIVE', $2, $2);`,
          [userBId, new Date().toISOString()]
        );
      } catch (err: unknown) {
        rlsInsertRejected = /row-level security policy/i.test(
          err instanceof Error ? err.message : String(err)
        );
        await client.query(`ROLLBACK TO SAVEPOINT sp_rls;`);
      }
      expect(rlsInsertRejected).toBe(true);
      await client.query('COMMIT;');
    } finally {
      await client.query('ROLLBACK;').catch(() => {});
      await client
        .query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${roleName};`)
        .catch(() => {});
      await client.query(`REVOKE USAGE ON SCHEMA public FROM ${roleName};`).catch(() => {});
      await client.query(`DROP ROLE IF EXISTS ${roleName};`).catch(() => {});
      client.release();
      await pool.end();
    }
  });

  it('prevents lost updates under 10 concurrent debits with exact decimal arithmetic', async () => {
    // Account starts at exactly 10000.00. Fire 10 simultaneous 100.25 expenses = 1002.50 total debit.
    const concurrentRequests = Array.from({ length: 10 }, (_, idx) =>
      request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({
          description: `Concurrent Debit #${idx + 1}`,
          amount: 100.25,
          type: 'EXPENSE',
          category: 'Food',
          merchant: 'Bistro',
          accountId: userAAccountId,
          date: '2026-08-18',
        })
    );

    const responses = await Promise.all(concurrentRequests);
    for (const res of responses) {
      expect(res.status).toBe(201);
    }

    // Exact expected balance in PostgreSQL: 10000.00 - (10 * 100.25) = 8997.50
    const accRows = await adapter.query<{ current_balance: string; version: number }>(
      `SELECT current_balance::text, version FROM accounts WHERE id = $1 AND user_id = $2;`,
      [userAAccountId, userAId]
    );
    expect(accRows[0].current_balance).toBe('8997.50');
    expect(Number(accRows[0].version)).toBeGreaterThanOrEqual(11);
  });

  it('enforces durable idempotency for duplicate sequential & concurrent operations', async () => {
    const idemKey = `tx-idem-${crypto.randomBytes(8).toString('hex')}`;
    const payload = {
      description: 'Idempotent Utility Payment',
      amount: 333.33,
      type: 'EXPENSE',
      category: 'Utilities',
      merchant: 'PowerGrid',
      accountId: userAAccountId,
      date: '2026-08-19',
    };

    // 1. First request executes and debits 8997.50 -> 8664.17
    const first = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', idemKey)
      .send(payload);
    expect(first.status).toBe(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    const createdId = first.body.transaction.id;

    // 2. Sequential duplicate with same key & body replays identical response without re-debiting
    const replay = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', idemKey)
      .send(payload);
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.transaction.id).toBe(createdId);

    // 3. Reusing same key with modified amount returns 409 IDEMPOTENCY_KEY_REUSE_MISMATCH
    const mismatch = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${userAToken}`)
      .set('Idempotency-Key', idemKey)
      .send({ ...payload, amount: 999.99 });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.code).toBe('IDEMPOTENCY_KEY_REUSE_MISMATCH');

    // 4. Concurrent 5x burst with one fresh idempotency key creates exactly 1 debit (8664.17 - 50.00 = 8614.17)
    const burstKey = `tx-burst-${crypto.randomBytes(8).toString('hex')}`;
    const burstPayload = { ...payload, description: 'Concurrent Burst Payment', amount: 50.0 };
    const burstResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post('/api/transactions')
          .set('Authorization', `Bearer ${userAToken}`)
          .set('Idempotency-Key', burstKey)
          .send(burstPayload)
      )
    );
    const createdResponses = burstResponses.filter(
      (r) => r.status === 201 && !r.headers['idempotent-replayed']
    );
    expect(createdResponses.length).toBe(1);

    const accRows = await adapter.query<{ current_balance: string }>(
      `SELECT current_balance::text FROM accounts WHERE id = $1;`,
      [userAAccountId]
    );
    expect(accRows[0].current_balance).toBe('8614.17');
  });

  it('rolls back failed ACID transactions completely and supports SQL-level pagination', async () => {
    const beforeBal = (
      await adapter.query<{ current_balance: string }>(
        `SELECT current_balance::text FROM accounts WHERE id = $1;`,
        [userAAccountId]
      )
    )[0].current_balance;

    await expect(
      adapter.withTransaction(async (tx) => {
        await tx.execute(
          `UPDATE accounts SET current_balance = 0.00 WHERE id = $1 AND user_id = $2;`,
          [userAAccountId, userAId]
        );
        // Trigger CHECK constraint failure inside same transaction
        await tx.execute(
          `INSERT INTO transactions (id, user_id, account_id, date, description, clean_description, amount, type, category, payment_method, merchant, blockchain_hash, block_number, created_at, updated_at)
           VALUES ('tx-rollback-fail', $1, $2, '2026-08-20', 'Fail', 'Fail', -1.00, 'EXPENSE', 'Food', 'UPI', 'Shop', 'h', 1, $3, $3);`,
          [userAId, userAAccountId, new Date().toISOString()]
        );
      })
    ).rejects.toThrow();

    const afterBal = (
      await adapter.query<{ current_balance: string }>(
        `SELECT current_balance::text FROM accounts WHERE id = $1;`,
        [userAAccountId]
      )
    )[0].current_balance;
    expect(afterBal).toBe(beforeBal);

    // SQL-level pagination returns exact slices & total count for Alice (12 txs) and 0 for Bob
    const page1 = await request(app)
      .get('/api/transactions?page=1&limit=5&sortBy=amount&sortOrder=desc')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(page1.status).toBe(200);
    expect(page1.body.transactions.length).toBe(5);
    expect(page1.body.pagination.totalCount).toBe(12);
    expect(page1.body.pagination.totalPages).toBe(3);

    const bobList = await request(app)
      .get('/api/transactions?page=1&limit=10')
      .set('Authorization', `Bearer ${userBToken}`);
    expect(bobList.status).toBe(200);
    expect(bobList.body.transactions.length).toBe(0);
  });

  it('completes logical backup, manifest verification, full wipe, ACID restore, and restart rehydration', async () => {
    const backupFile = path.join(tempDir, 'cipherledger-backup.json');
    const manifest = await exportDatabaseBackup(TEST_DB_URL!, backupFile);
    expect(manifest.migrationVersion).toBe(LATEST_MIGRATION_VERSION);
    expect(manifest.tableRowCounts.accounts).toBeGreaterThanOrEqual(3);

    const verification = verifyBackupManifest(backupFile);
    expect(verification.valid).toBe(true);

    // Simulate catastrophic wipe + restore from backup
    const restoreResult = await restoreDatabaseBackup(TEST_DB_URL!, backupFile);
    expect(restoreResult.success).toBe(true);
    expect(restoreResult.monetarySumsMatched).toBe(true);

    // Simulate full cold server restart: clear all in-memory maps and rehydrate from PostgreSQL
    db.clearAll();
    expect(db.users.size).toBe(0);
    expect(db.accounts.size).toBe(0);

    await adapter.hydrateMemoryDb(db);
    const reloadedAcc = await adapter.getAccountForUser(userAAccountId, userAId);
    expect(reloadedAcc?.currentBalance).toBe(8614.17);

    // Authenticated API request after simulated restart serves authoritative PostgreSQL data
    const meAfterRestart = await request(app)
      .get('/api/accounts')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(meAfterRestart.status).toBe(200);
    expect(meAfterRestart.body.accounts[0].currentBalance).toBe(8614.17);

    // Final production fail-closed check: missing DATABASE_URL in production MUST throw
    const prevEnv = process.env.NODE_ENV;
    const prevUrl = process.env.DATABASE_URL;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.DATABASE_URL;
      expect(() => createDatabaseAdapter()).toThrow(/PRODUCTION ERROR/i);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevUrl) process.env.DATABASE_URL = prevUrl;
    }
  });
});
