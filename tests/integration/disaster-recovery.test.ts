import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import request from 'supertest';
import { PostgresAdapter, setDatabaseAdapter } from '../../server/db/index.js';
import {
  runPostgresMigrations,
  LATEST_MIGRATION_VERSION,
} from '../../server/db/migrations/index.js';
import {
  exportDatabaseBackup,
  verifyBackupManifest,
  restoreDatabaseBackup,
  reconcileDatabaseIntegrity,
} from '../../server/db/backupRestore.js';
import { db } from '../../server/db.js';
import app from '../../server.js';

const { Pool } = pg;

const TEST_DB_URL = process.env.DATABASE_URL?.trim();
const HAS_POSTGRES = Boolean(
  TEST_DB_URL && (TEST_DB_URL.startsWith('postgres://') || TEST_DB_URL.startsWith('postgresql://'))
);

describe.skipIf(!HAS_POSTGRES)(
  'Phase 24 — DevOps, Migration Idempotency, Disaster Recovery & Outage Fail-Closed Verification',
  () => {
    let adapter: PostgresAdapter;
    let tempDir = '';
    let userAId = '';
    let userAAccountId = '';

    beforeAll(async () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cipherledger-dr-'));

      const adminPool = new Pool({ connectionString: TEST_DB_URL });
      const client = await adminPool.connect();
      try {
        await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
      } finally {
        client.release();
        await adminPool.end();
      }

      db.clearAll();
      adapter = new PostgresAdapter(TEST_DB_URL!);
      await adapter.init();
      setDatabaseAdapter(adapter);
    });

    afterAll(async () => {
      if (adapter) {
        await adapter.close().catch(() => {});
      }
      if (tempDir && fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('applies all PostgreSQL migrations idempotently with zero errors on re-run', async () => {
      const pool = new Pool({ connectionString: TEST_DB_URL });
      const client = await pool.connect();
      try {
        const secondRun = await runPostgresMigrations(client);
        expect(secondRun.applied).toEqual([]);
        expect(secondRun.currentVersion).toBe(LATEST_MIGRATION_VERSION);
      } finally {
        client.release();
        await pool.end();
      }
    });

    it('exposes healthy liveness, readiness & observability fields with no-store caching', async () => {
      const liveRes = await request(app).get('/api/live');
      expect(liveRes.status).toBe(200);
      expect(liveRes.body.status).toBe('ok');
      expect(liveRes.headers['cache-control']).toContain('no-store');

      const readyRes = await request(app).get('/api/ready');
      expect(readyRes.status).toBe(200);
      expect(readyRes.body.ready).toBe(true);
      expect(readyRes.body.database).toBe('connected');
      expect(readyRes.body.provider).toBe('postgresql');
      expect(readyRes.body.migrationVersion).toBe(LATEST_MIGRATION_VERSION);
      expect(typeof readyRes.body.databaseLatencyMs).toBe('number');
      expect(['configured', 'ephemeral']).toContain(readyRes.body.signingKeySource);
      expect(readyRes.headers['cache-control']).toContain('no-store');
    });

    it('performs full logical backup, detects archive tampering, survives full schema wipe, and restores exact monetary reconciliation', async () => {
      const ts = Date.now();
      const regRes = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'DR Continuity User',
          email: `dr_user_${ts}@cipherledger.test`,
          password: 'DrContinuity!2026#Safe',
          currency: 'INR',
        });
      expect(regRes.status).toBe(201);
      const token = regRes.body.token;
      userAId = regRes.body.user.id;

      const accRes = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Primary DR Vault',
          institution: 'HDFC Bank',
          accountType: 'BANK',
          currency: 'INR',
          openingBalance: 150000.75,
        });
      expect(accRes.status).toBe(201);
      userAAccountId = accRes.body.account.id;

      const tx1 = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${token}`)
        .send({
          accountId: userAAccountId,
          amount: 12345.25,
          type: 'EXPENSE',
          description: 'Annual Insurance Premium',
          merchant: 'ShieldInsure',
          category: 'Bills',
          date: '2026-10-05',
        });
      expect(tx1.status).toBe(201);

      const goalRes = await request(app)
        .post('/api/goals')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Disaster Recovery Reserve',
          targetAmount: 300000,
          currentAmount: 25000.5,
          targetDate: '2027-12-31',
          category: 'Emergency',
        });
      expect(goalRes.status).toBe(201);

      const backupPath = path.join(tempDir, 'cipherledger-dr-snapshot.json');
      const manifest = await exportDatabaseBackup(TEST_DB_URL!, backupPath);
      expect(manifest.format).toBe('CIPHERLEDGER_PG_LOGICAL_BACKUP_V1');
      expect(manifest.tableRowCounts.users).toBeGreaterThanOrEqual(1);
      expect(manifest.tableRowCounts.accounts).toBeGreaterThanOrEqual(1);
      expect(manifest.tableRowCounts.transactions).toBeGreaterThanOrEqual(1);

      // Verify genuine backup passes SHA-256 manifest verification
      const validCheck = verifyBackupManifest(backupPath);
      expect(validCheck.valid).toBe(true);

      // Verify tampered backup is rejected before touching PostgreSQL
      const tamperedPath = path.join(tempDir, 'cipherledger-dr-tampered.json');
      const tamperedJson = JSON.parse(fs.readFileSync(backupPath, 'utf-8'));
      tamperedJson.tables.transactions[0].amount = '999999.99';
      fs.writeFileSync(tamperedPath, JSON.stringify(tamperedJson), 'utf-8');
      const badCheck = verifyBackupManifest(tamperedPath);
      expect(badCheck.valid).toBe(false);
      await expect(restoreDatabaseBackup(TEST_DB_URL!, tamperedPath)).rejects.toThrow(/checksum/i);

      // Simulate catastrophic database loss: drop entire public schema
      const wipePool = new Pool({ connectionString: TEST_DB_URL });
      const wipeClient = await wipePool.connect();
      try {
        await wipeClient.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
      } finally {
        wipeClient.release();
        await wipePool.end();
      }

      // Restore from verified backup archive
      const restoreRes = await restoreDatabaseBackup(TEST_DB_URL!, backupPath);
      expect(restoreRes.success).toBe(true);
      expect(restoreRes.monetarySumsMatched).toBe(true);
      expect(restoreRes.restoredRowCounts.accounts).toBe(manifest.tableRowCounts.accounts);
      expect(restoreRes.restoredRowCounts.transactions).toBe(manifest.tableRowCounts.transactions);

      // Run full post-restore integrity & monetary reconciliation audit
      const reconciliation = await reconcileDatabaseIntegrity(TEST_DB_URL!);
      expect(reconciliation.passed).toBe(true);
      expect(reconciliation.nonNumericMonetaryColumns).toEqual([]);
      expect(reconciliation.rlsTablesMissing).toEqual([]);
      expect(reconciliation.crossTenantViolations).toEqual([]);

      // Confirm restored balance matches exact NUMERIC arithmetic (150000.75 - 12345.25 = 137655.50)
      const restoredAccount = await adapter.getAccountForUser(userAAccountId, userAId);
      expect(restoredAccount?.currentBalance).toBeCloseTo(137655.5, 2);
    });

    it('fails closed with safe HTTP 503 Service Unavailable and zero secret/SQL leaks during PostgreSQL outage', async () => {
      // Simulate complete PostgreSQL unavailability via a failing adapter
      const originalAdapter = adapter;
      const outageAdapter = new PostgresAdapter(
        'postgresql://secret_ops_user:SuperSecretDbPass999@127.0.0.1:1/unreachable_db'
      );
      setDatabaseAdapter(outageAdapter);

      try {
        // Liveness still returns 200 (process alive)
        const liveRes = await request(app).get('/api/live');
        expect(liveRes.status).toBe(200);
        expect(liveRes.body.status).toBe('ok');

        // Readiness & Health return HTTP 503 without leaking credentials or stack traces
        const readyRes = await request(app).get('/api/ready');
        expect(readyRes.status).toBe(503);
        expect(readyRes.body.ready).toBe(false);
        expect(readyRes.body.database).toBe('disconnected');
        const readyText = JSON.stringify(readyRes.body);
        expect(readyText).not.toContain('SuperSecretDbPass999');
        expect(readyText).not.toContain('secret_ops_user');
        expect(readyText).not.toContain('ECONNREFUSED');

        const healthRes = await request(app).get('/api/health');
        expect(healthRes.status).toBe(503);
        expect(healthRes.body.database).toBe('disconnected');

        // Auth login fails closed safely without leaking connection strings or stack traces
        const loginRes = await request(app).post('/api/auth/login').send({
          email: 'outage_probe@cipherledger.test',
          password: 'OutagePassword!2026',
        });
        expect([500, 503]).toContain(loginRes.status);
        const loginText = JSON.stringify(loginRes.body);
        expect(loginText).not.toContain('SuperSecretDbPass999');
        expect(loginText).not.toContain('secret_ops_user');
        expect(loginText).not.toContain('SELECT ');
      } finally {
        await outageAdapter.close().catch(() => {});
        setDatabaseAdapter(originalAdapter);
      }
    });
  }
);
