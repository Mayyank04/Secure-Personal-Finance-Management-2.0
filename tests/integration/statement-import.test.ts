import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.DATABASE_URL?.trim();
const isPostgresConfigured = Boolean(
  dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://'))
);

describe.skipIf(!isPostgresConfigured)(
  'Phase 14 — Statement Import, Duplicate Reconciliation, Rollback & CSV Security (PostgreSQL)',
  () => {
    let app: typeof import('../../server.js').app;
    let closeDatabase: typeof import('../../server/db/index.js').closeDatabase;

    beforeAll(async () => {
      const dbMod = await import('../../server/db/index.js');
      closeDatabase = dbMod.closeDatabase;
      await dbMod.initDatabase();
      const serverMod = await import('../../server.js');
      app = serverMod.app;
    });

    afterAll(async () => {
      await closeDatabase?.();
    });

    async function registerUser(prefix: string) {
      const email = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}@cipherledger.test`;
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: `${prefix} User`,
          email,
          password: 'ImportVault!2026',
          currency: 'USD',
        });
      expect(res.status).toBe(201);
      return { token: res.body.token as string, userId: res.body.user.id as string };
    }

    async function createAccount(token: string, name: string, openingBalance: number) {
      const res = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name,
          institution: 'Meridian Bank',
          accountType: 'BANK',
          currency: 'USD',
          openingBalance,
        });
      expect(res.status).toBe(201);
      return res.body.account as { id: string; currentBalance: number };
    }

    it('rejects malformed/unsupported files, handles partial failures, commits atomically, detects duplicates, neutralizes CSV formulas on export, rolls back safely, and enforces tenant isolation', async () => {
      const userA = await registerUser('impA');
      const userB = await registerUser('impB');

      const checking = await createAccount(userA.token, 'Primary Checking', 5000);
      const archived = await createAccount(userA.token, 'Archived Vault', 1000);
      const archRes = await request(app)
        .post(`/api/accounts/${archived.id}/archive`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(archRes.status).toBe(200);

      // 1. Unsupported format & malformed files rejected
      const badExt = await request(app)
        .post('/api/import/csv-preview')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ csvContent: 'Date,Description,Amount\n2026-04-01,Test,10', fileName: 'bank.xlsx' });
      expect(badExt.status).toBe(400);
      expect(badExt.body.code).toBe('UNSUPPORTED_FILE_FORMAT');

      const fakePdf = await request(app)
        .post('/api/import/csv-preview')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          fileBase64: Buffer.from('%PDF-1.7\nbinary', 'ascii').toString('base64'),
          fileName: 'statement.csv',
        });
      expect(fakePdf.status).toBe(400);
      expect(fakePdf.body.code).toBe('UNSUPPORTED_FILE_FORMAT');

      const brokenQuotes = await request(app)
        .post('/api/import/csv-preview')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          csvContent: 'Date,Description,Amount\n2026-04-01,"Broken quote,25.00',
          fileName: 'broken.csv',
        });
      expect(brokenQuotes.status).toBe(400);
      expect(brokenQuotes.body.code).toBe('MALFORMED_CSV_QUOTES');

      // 2. Preview statement with UTF-8 BOM, formula-injection payload description, intra-file duplicate & invalid row
      const rawStatement = [
        'Date,Narration,Amount (USD),Type,Category',
        '2026-04-01,"=HYPERLINK(""http://evil.example"",""Invoice"")",250.00,EXPENSE,Bills',
        '2026-04-02,"Trader Joe\'s, Main St",85.50,EXPENSE,Groceries',
        '2026-04-02,"Trader Joe\'s, Main St",85.50,EXPENSE,Groceries',
        '2026-04-03,Monthly Salary,3000.00,INCOME,Salary',
        '2026-02-31,Impossible Date Row,99.00,EXPENSE,Other',
      ].join('\n');
      const bomBase64 = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from(rawStatement, 'utf8'),
      ]).toString('base64');

      const previewRes = await request(app)
        .post('/api/import/csv-preview')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          fileBase64: bomBase64,
          fileName: 'april_statement.csv',
          accountId: checking.id,
        });
      expect(previewRes.status).toBe(200);
      expect(previewRes.body.encoding).toBe('utf-8-bom');
      expect(previewRes.body.detectedCurrency).toBe('USD');
      expect(previewRes.body.summary.totalRows).toBe(5);
      expect(previewRes.body.summary.validCount).toBe(3);
      expect(previewRes.body.summary.intraFileDuplicateCount).toBe(1);
      expect(previewRes.body.summary.invalidCount).toBe(1);

      // 3. Reject importing into archived account (409) & another user's account (403)
      const previewRows = previewRes.body.previewRows as Array<{
        isValid: boolean;
        isDuplicate: boolean;
        [key: string]: unknown;
      }>;
      const uniqueValidRows = previewRows.filter((r) => r.isValid && !r.isDuplicate);
      const invalidRow = previewRows.find((r) => !r.isValid);

      const archivedCommit = await request(app)
        .post('/api/import/csv-confirm')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ accountId: archived.id, rows: uniqueValidRows });
      expect(archivedCommit.status).toBe(409);
      expect(archivedCommit.body.code).toBe('ACCOUNT_ARCHIVED');

      const idorCommit = await request(app)
        .post('/api/import/csv-confirm')
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ accountId: checking.id, rows: uniqueValidRows });
      expect(idorCommit.status).toBe(403);

      // 4. Commit valid rows + 1 invalid row (partial failure handling) atomically with idempotency
      const idemKey = `imp-commit-${Date.now()}`;
      const commitRes = await request(app)
        .post('/api/import/csv-confirm')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', idemKey)
        .send({
          accountId: checking.id,
          fileName: 'april_statement.csv',
          fileHash: previewRes.body.fileHash,
          detectedCurrency: 'USD',
          totalRows: 5,
          skippedCount: 1,
          rows: [...uniqueValidRows, invalidRow],
        });
      expect(commitRes.status).toBe(201);
      expect(commitRes.body.importedCount).toBe(3);
      expect(commitRes.body.failedCount).toBe(1);
      // Net delta = +3000 - 250 - 85.50 = +2664.50 -> checking balance = 7664.50
      expect(commitRes.body.updatedAccountBalance).toBe(7664.5);
      const batchId = commitRes.body.batch.id as string;

      // Idempotent replay must NOT double-import
      const replayRes = await request(app)
        .post('/api/import/csv-confirm')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', idemKey)
        .send({
          accountId: checking.id,
          fileName: 'april_statement.csv',
          fileHash: previewRes.body.fileHash,
          detectedCurrency: 'USD',
          totalRows: 5,
          skippedCount: 1,
          rows: [...uniqueValidRows, invalidRow],
        });
      expect(replayRes.status).toBe(201);
      expect(replayRes.body.batch.id).toBe(batchId);

      // 5. Re-previewing exact same statement now flags all 3 previously imported rows as DB duplicates
      const rePreview = await request(app)
        .post('/api/import/csv-preview')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          fileBase64: bomBase64,
          fileName: 'april_statement.csv',
          accountId: checking.id,
        });
      expect(rePreview.status).toBe(200);
      expect(rePreview.body.summary.validCount).toBe(0);
      expect(rePreview.body.summary.duplicateCount).toBe(4);

      // 6. Export batch CSV and verify formula-injection neutralization + security headers
      const exportRes = await request(app)
        .get(`/api/import/batches/${batchId}/export-csv`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(exportRes.status).toBe(200);
      expect(exportRes.headers['content-type']).toContain('text/csv');
      expect(exportRes.headers['cache-control']).toBe('no-store');
      expect(exportRes.headers['x-content-type-options']).toBe('nosniff');
      // Must be neutralized with leading apostrophe inside CSV quotes!
      expect(exportRes.text).toContain('"\'=HYPERLINK(""http://evil.example"",""Invoice"")"');

      // 7. IDOR checks on batch history, export & rollback
      expect(
        (
          await request(app)
            .get(`/api/import/batches/${batchId}`)
            .set('Authorization', `Bearer ${userB.token}`)
        ).status
      ).toBe(404);
      expect(
        (
          await request(app)
            .get(`/api/import/batches/${batchId}/export-csv`)
            .set('Authorization', `Bearer ${userB.token}`)
        ).status
      ).toBe(404);
      expect(
        (
          await request(app)
            .post(`/api/import/batches/${batchId}/rollback`)
            .set('Authorization', `Bearer ${userB.token}`)
        ).status
      ).toBe(404);

      // 8. Safe Atomic Rollback restores exact opening balance ($5,000.00) & blocks double rollback
      const rollbackRes = await request(app)
        .post(`/api/import/batches/${batchId}/rollback`)
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', `rb-${Date.now()}`);
      expect(rollbackRes.status).toBe(200);
      expect(rollbackRes.body.deletedCount).toBe(3);
      expect(rollbackRes.body.batch.status).toBe('ROLLED_BACK');
      expect(rollbackRes.body.updatedAccountBalance).toBe(5000);

      // Double rollback rejected cleanly (409)
      const secondRollback = await request(app)
        .post(`/api/import/batches/${batchId}/rollback`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(secondRollback.status).toBe(409);
      expect(secondRollback.body.code).toBe('BATCH_ALREADY_ROLLED_BACK');

      // 9. Large file stress test (300 rows) atomic commit & rollback reconciliation
      const bulkRows = [];
      for (let i = 1; i <= 300; i++) {
        bulkRows.push({
          rowIndex: i + 1,
          parsedDate: '2026-04-10',
          rawDescription: `Bulk Vendor #${i}`,
          parsedAmount: 10.25,
          type: 'EXPENSE',
          predictedCategory: 'Shopping',
        });
      }
      const bulkCommit = await request(app)
        .post('/api/import/csv-confirm')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', `bulk-${Date.now()}`)
        .send({
          accountId: checking.id,
          fileName: 'bulk_300_rows.csv',
          rows: bulkRows,
        });
      expect(bulkCommit.status).toBe(201);
      expect(bulkCommit.body.importedCount).toBe(300);
      // 5000 - (300 * 10.25) = 5000 - 3075 = 1925
      expect(bulkCommit.body.updatedAccountBalance).toBe(1925);

      const bulkRollback = await request(app)
        .post(`/api/import/batches/${bulkCommit.body.batch.id}/rollback`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(bulkRollback.status).toBe(200);
      expect(bulkRollback.body.deletedCount).toBe(300);
      expect(bulkRollback.body.updatedAccountBalance).toBe(5000);
    });
  }
);
